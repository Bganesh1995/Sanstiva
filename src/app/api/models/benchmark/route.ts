import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { ConfigValidationError, getServerConfig } from "@/lib/config";
import { DatabaseError } from "@/lib/db/pool";
import {
  completeChatCompletion,
  getInferenceProvider,
  getSchedulerRuntimeStatus,
  InferenceError,
  isInferenceError,
} from "@/lib/inference";
import {
  getModelRegistryEntryById,
  listModelRegistryWithRuntimeState,
  listRecentInferenceRuns,
  recordBenchmarkResult,
  recordInferenceRun,
} from "@/lib/models/registryService";
import type { ModelBenchmarkSummary } from "@/lib/models/types";

interface BenchmarkBody {
  modelId?: unknown;
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:benchmark",
  });
  if (!auth.ok) return auth.response;

  let body: BenchmarkBody;
  try {
    body = (await req.json()) as BenchmarkBody;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_REQUEST" },
      { status: 400 }
    );
  }

  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
  if (!modelId) {
    return NextResponse.json(
      { error: "modelId is required to execute a benchmark.", code: "INVALID_REQUEST" },
      { status: 400 }
    );
  }

  try {
    const config = getServerConfig();
    const { model, readiness } = await getModelRegistryEntryById(modelId, req.signal);

    if (!model) {
      return NextResponse.json(
        { error: `Model "${modelId}" was not found in registry.`, code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (!model.downloaded) {
      return NextResponse.json(
        {
          error: `Model "${model.id}" is not downloaded on disk (${model.filePath}).`,
          code: "MODEL_NOT_DOWNLOADED",
        },
        { status: 409 }
      );
    }

    if (!model.validated) {
      return NextResponse.json(
        {
          error: `Model "${model.id}" failed GGUF validation: ${
            model.validationError ?? "invalid header"
          }`,
          code: "MODEL_INVALID",
        },
        { status: 409 }
      );
    }

    if (!model.loaded || !model.healthy) {
      return NextResponse.json(
        {
          error: readiness.ready
            ? `Model "${model.id}" is not loaded in llama.cpp (loaded: "${readiness.activeModel}"). Automatic model swapping is disabled.`
            : `Inference server is not ready: ${readiness.message}`,
          code: readiness.ready ? "MODEL_NOT_LOADED" : "UNAVAILABLE",
        },
        { status: readiness.ready ? 409 : 503 }
      );
    }

    const provider = getInferenceProvider(model.endpointUrl);
    const boundedTimeoutMs = Math.min(config.requestTimeoutMs, 30_000);

    const { stream, metricsPromise } = await provider.streamChatCompletion(
      {
        model: model.id,
        enforceLoadedMatch: true,
        temperature: 0,
        maxTokens: 48,
        messages: [
          {
            role: "system",
            content: "You are running a concise local latency and token throughput check.",
          },
          {
            role: "user",
            content:
              "Respond in one short sentence confirming local GGUF streaming is operational.",
          },
        ],
      },
      {
        signal: req.signal,
        timeoutMs: boundedTimeoutMs,
        maxQueueSize: config.maxQueueSize,
        queueTimeoutMs: config.queueTimeoutMs,
      }
    );

    const reader = stream.getReader();
    let sampleOutput = "";
    let chunkCount = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.token) {
          chunkCount++;
          if (sampleOutput.length < 280) {
            sampleOutput += value.token;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    const metrics = await metricsPromise;
    const benchmarkedAt = new Date().toISOString();
    const tokensPerSecond =
      metrics.usage.completionTokens !== null &&
      metrics.usage.completionTokens > 0 &&
      metrics.generationDurationMs !== null &&
      metrics.generationDurationMs > 0
        ? Math.round(
            (metrics.usage.completionTokens / (metrics.generationDurationMs / 1000)) * 10
          ) / 10
        : null;

    const summary: ModelBenchmarkSummary = {
      benchmarkedAt,
      queueTimeMs: metrics.queueTimeMs,
      ttftMs: metrics.ttftMs,
      generationDurationMs: metrics.generationDurationMs,
      promptTokens: metrics.usage.promptTokens,
      completionTokens: metrics.usage.completionTokens,
      totalTokens: metrics.usage.totalTokens,
      tokensPerSecond,
      sampleOutput: sampleOutput.trim() || null,
      error: metrics.status === "completed" ? null : metrics.errorMessage ?? metrics.status,
    };

    // Execute bounded capability probes only when base streaming benchmark succeeded.
    let structuredProbe: {
      status: "verified" | "unavailable" | "failed";
      detail: string;
    } = {
      status: "unavailable",
      detail: "Skipped structured JSON probe because base streaming benchmark failed.",
    };
    let toolCallingProbe: {
      status: "verified" | "unavailable" | "failed";
      detail: string;
    } = {
      status: "unavailable",
      detail: "Skipped tool-calling probe because base streaming benchmark failed.",
    };

    if (summary.error === null) {
      // 1. Bounded structured JSON probe
      try {
        const jsonRes = await completeChatCompletion(
          provider,
          {
            model: model.id,
            enforceLoadedMatch: true,
            temperature: 0,
            maxTokens: 48,
            responseFormat: { type: "json_object" },
            messages: [
              {
                role: "system",
                content:
                  'Return valid JSON only with keys "ok" (boolean true) and "probe" (string "json"). No markdown.',
              },
              {
                role: "user",
                content: 'Output {"ok": true, "probe": "json"}',
              },
            ],
          },
          {
            signal: req.signal,
            timeoutMs: Math.min(config.requestTimeoutMs, 15_000),
            maxQueueSize: config.maxQueueSize,
            queueTimeoutMs: config.queueTimeoutMs,
          }
        );

        await recordInferenceRun({
          modelId: model.id,
          requestType: "benchmark",
          callKind: "capability_check",
          status: jsonRes.metrics.status,
          queueTimeMs: jsonRes.metrics.queueTimeMs,
          ttftMs: jsonRes.metrics.ttftMs,
          generationDurationMs: jsonRes.metrics.generationDurationMs,
          promptTokens: jsonRes.metrics.usage.promptTokens,
          completionTokens: jsonRes.metrics.usage.completionTokens,
          totalTokens: jsonRes.metrics.usage.totalTokens,
          errorCode: jsonRes.metrics.errorCode,
          errorMessage: jsonRes.metrics.errorMessage,
        });

        const parsedObj = JSON.parse(jsonRes.text.trim()) as Record<string, unknown>;
        if (
          parsedObj &&
          typeof parsedObj === "object" &&
          !Array.isArray(parsedObj) &&
          parsedObj.ok === true
        ) {
          structuredProbe = {
            status: "verified",
            detail: "Verified valid JSON response_format output via capability probe.",
          };
        } else {
          structuredProbe = {
            status: "failed",
            detail: `Model returned JSON without expected fields: ${jsonRes.text.slice(0, 120)}`,
          };
        }
      } catch (probeErr) {
        structuredProbe = {
          status: "failed",
          detail: `Structured JSON check failed: ${
            probeErr instanceof Error ? probeErr.message : String(probeErr)
          }`,
        };
      }

      // 2. Bounded OpenAI function/tool-calling probe
      try {
        const toolRes = await completeChatCompletion(
          provider,
          {
            model: model.id,
            enforceLoadedMatch: true,
            temperature: 0,
            maxTokens: 96,
            tools: [
              {
                type: "function",
                function: {
                  name: "sanctiva_capability_ping",
                  description: "Verify structured tool call generation with echo string.",
                  parameters: {
                    type: "object",
                    properties: {
                      echo: { type: "string" },
                    },
                    required: ["echo"],
                    additionalProperties: false,
                  },
                },
              },
            ],
            toolChoice: "auto",
            messages: [
              {
                role: "system",
                content:
                  "You must invoke the tool sanctiva_capability_ping when asked to run a tool probe.",
              },
              {
                role: "user",
                content:
                  'Call sanctiva_capability_ping with {"echo": "ok"} now.',
              },
            ],
          },
          {
            signal: req.signal,
            timeoutMs: Math.min(config.requestTimeoutMs, 15_000),
            maxQueueSize: config.maxQueueSize,
            queueTimeoutMs: config.queueTimeoutMs,
          }
        );

        await recordInferenceRun({
          modelId: model.id,
          requestType: "benchmark",
          callKind: "capability_check",
          status: toolRes.metrics.status,
          queueTimeMs: toolRes.metrics.queueTimeMs,
          ttftMs: toolRes.metrics.ttftMs,
          generationDurationMs: toolRes.metrics.generationDurationMs,
          promptTokens: toolRes.metrics.usage.promptTokens,
          completionTokens: toolRes.metrics.usage.completionTokens,
          totalTokens: toolRes.metrics.usage.totalTokens,
          errorCode: toolRes.metrics.errorCode,
          errorMessage: toolRes.metrics.errorMessage,
        });

        const pingCall = toolRes.toolCalls.find(
          (tc) => tc.function.name === "sanctiva_capability_ping"
        );
        if (pingCall) {
          const pingArgs = JSON.parse(pingCall.function.arguments || "{}") as {
            echo?: unknown;
          };
          if (typeof pingArgs.echo === "string" && pingArgs.echo.length > 0) {
            toolCallingProbe = {
              status: "verified",
              detail: `Verified tool_calls emission (${pingCall.function.name}) against loaded template.`,
            };
          } else {
            toolCallingProbe = {
              status: "failed",
              detail: `Tool call emitted without valid "echo" argument: ${pingCall.function.arguments}`,
            };
          }
        } else {
          toolCallingProbe = {
            status: "failed",
            detail: `Model did not emit tool_calls payload (text: ${
              toolRes.text.slice(0, 100) || "empty"
            }). Model-driven tool calling remains disabled.`,
          };
        }
      } catch (probeErr) {
        toolCallingProbe = {
          status: "failed",
          detail: `Tool calling probe failed: ${
            probeErr instanceof Error ? probeErr.message : String(probeErr)
          }`,
        };
      }
    }

    await Promise.all([
      recordInferenceRun({
        modelId: model.id,
        requestType: "benchmark",
        status: metrics.status,
        queueTimeMs: metrics.queueTimeMs,
        ttftMs: metrics.ttftMs,
        generationDurationMs: metrics.generationDurationMs,
        promptTokens: metrics.usage.promptTokens,
        completionTokens: metrics.usage.completionTokens,
        totalTokens: metrics.usage.totalTokens,
        errorCode: metrics.errorCode,
        errorMessage: metrics.errorMessage,
      }),
      recordBenchmarkResult(model.id, summary, chunkCount > 0, {
        structuredOutput: structuredProbe,
        toolCalling: toolCallingProbe,
      }),
      recordAuditEvent({
        actorId: auth.session.employee.id,
        actorRole: auth.session.employee.role,
        action: "model.benchmark",
        resourceType: "model",
        resourceId: model.id,
        decision: summary.error ? "error" : "allow",
        reason: summary.error
          ? `Benchmark completed with error: ${summary.error}`
          : "Bounded model benchmark verified.",
        metadata: {
          ttftMs: summary.ttftMs,
          generationDurationMs: summary.generationDurationMs,
          completionTokens: summary.completionTokens,
        },
      }),
    ]);

    const [{ models }, recentRuns] = await Promise.all([
      listModelRegistryWithRuntimeState(req.signal),
      listRecentInferenceRuns(15),
    ]);

    return NextResponse.json(
      {
        benchmark: summary,
        model: models.find((m) => m.id === model.id) ?? model,
        models,
        scheduler: getSchedulerRuntimeStatus(),
        recentRuns,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        { error: err.message, code: "CONFIG_ERROR" },
        { status: 500 }
      );
    }
    if (err instanceof DatabaseError) {
      return NextResponse.json(
        { error: err.message, code: "DATABASE_UNAVAILABLE" },
        { status: err.statusCode }
      );
    }
    if (isInferenceError(err)) {
      const status =
        err.code === "OVERLOADED"
          ? "overloaded"
          : err.code === "CANCELLED"
          ? "cancelled"
          : err.code === "TIMEOUT" || err.code === "QUEUE_TIMEOUT"
          ? "timed_out"
          : "failed";

      await recordInferenceRun({
        modelId,
        requestType: "benchmark",
        status,
        queueTimeMs: 0,
        ttftMs: null,
        generationDurationMs: null,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        errorCode: err.code,
        errorMessage: err.message,
      });

      const headers: Record<string, string> = { "Cache-Control": "no-store" };
      if (err.code === "OVERLOADED") {
        headers["Retry-After"] = "5";
      }

      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers }
      );
    }

    const message =
      err instanceof Error ? err.message : "Unexpected benchmark error.";
    return NextResponse.json(
      { error: message, code: "INTERNAL_ERROR" },
      { status: 500 }
    );
  }
}
