import { fetchLlamaCppModels } from "./readiness";
import { inferenceScheduler } from "./scheduler";
import {
  InferenceChatRequest,
  InferenceError,
  InferenceModelInfo,
  InferenceProviderAdapter,
  InferenceRunMetrics,
  InferenceStreamChunk,
  InferenceStreamOptions,
  InferenceToolCall,
  InferenceUsage,
  isInferenceError,
} from "./types";

interface OpenAIChatStreamToolCallDelta {
  index?: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface OpenAIChatStreamDelta {
  content?: string | null;
  tool_calls?: OpenAIChatStreamToolCallDelta[];
}

interface OpenAIChatStreamChoice {
  delta?: OpenAIChatStreamDelta;
  finish_reason?: string | null;
}

interface OpenAIChatStreamUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
}

interface OpenAIChatTimings {
  prompt_n?: unknown;
  predicted_n?: unknown;
}

interface OpenAIChatStreamEvent {
  model?: string;
  choices?: OpenAIChatStreamChoice[];
  usage?: OpenAIChatStreamUsage | null;
  timings?: OpenAIChatTimings | null;
  error?: {
    message?: string;
  };
}

interface UpstreamErrorResponse {
  error?: {
    message?: string;
  };
  message?: string;
}

function createAbortContext(
  timeoutMs: number,
  externalSignal?: AbortSignal
): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
  wasCancelledByCaller: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  let cancelledByCaller = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Inference request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    cancelledByCaller = true;
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      cancelledByCaller = true;
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    wasCancelledByCaller: () => cancelledByCaller,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

function normalizeModelIdentifier(id: string): string {
  return id.toLowerCase().replace(/\.gguf$/i, "").replace(/[^a-z0-9]+/g, "");
}

function asIntOrNull(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? Math.round(val) : null;
}

export class LlamaCppAdapter implements InferenceProviderAdapter {
  readonly providerName = "llama.cpp" as const;

  constructor(
    private readonly baseUrl: string,
    private readonly defaultRequestTimeoutMs: number,
    private readonly readinessTimeoutMs: number,
    private readonly defaultMaxQueueSize: number,
    private readonly defaultQueueTimeoutMs: number,
    private readonly defaultModelAlias?: string
  ) {}

  async listModels(signal?: AbortSignal): Promise<InferenceModelInfo[]> {
    try {
      return await fetchLlamaCppModels(this.baseUrl, this.readinessTimeoutMs, signal);
    } catch (err) {
      if (signal?.aborted) {
        throw new InferenceError("CANCELLED", 499, "Model listing was cancelled.");
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new InferenceError(
        "UNAVAILABLE",
        503,
        `Could not query llama.cpp /v1/models at ${this.baseUrl}: ${detail}`
      );
    }
  }

  private async resolveLoadedModel(
    requestedModel: string | undefined,
    enforceLoadedMatch: boolean,
    signal?: AbortSignal
  ): Promise<string> {
    const models = await this.listModels(signal);
    if (models.length === 0) {
      throw new InferenceError(
        "NO_MODELS_LOADED",
        503,
        "Inference server is reachable, but no local model is loaded in llama.cpp."
      );
    }

    const loaded = models[0];
    const targetCandidate = requestedModel?.trim();

    if (targetCandidate) {
      const exact = models.find((m) => m.id === targetCandidate);
      if (exact) return exact.id;

      const normReq = normalizeModelIdentifier(targetCandidate);
      const fuzzy = models.find((m) => {
        const normLoaded = normalizeModelIdentifier(m.id);
        return (
          normLoaded === normReq ||
          normLoaded.includes(normReq) ||
          normReq.includes(normLoaded)
        );
      });
      if (fuzzy) return fuzzy.id;

      if (enforceLoadedMatch) {
        throw new InferenceError(
          "MODEL_NOT_LOADED",
          409,
          `Requested model "${targetCandidate}" is not currently loaded in llama.cpp (loaded: "${loaded.id}"). Automatic model swapping is disabled.`
        );
      }
    }

    if (this.defaultModelAlias) {
      const aliasMatch = models.find(
        (m) =>
          m.id === this.defaultModelAlias ||
          normalizeModelIdentifier(m.id) === normalizeModelIdentifier(this.defaultModelAlias!)
      );
      if (aliasMatch) return aliasMatch.id;
    }

    return loaded.id;
  }

  async streamChatCompletion(
    request: InferenceChatRequest,
    options?: InferenceStreamOptions
  ): Promise<{
    model: string;
    queueTimeMs: number;
    stream: ReadableStream<InferenceStreamChunk>;
    metricsPromise: Promise<InferenceRunMetrics>;
  }> {
    const timeoutMs = options?.timeoutMs ?? this.defaultRequestTimeoutMs;
    const maxQueueSize = options?.maxQueueSize ?? this.defaultMaxQueueSize;
    const queueTimeoutMs = options?.queueTimeoutMs ?? this.defaultQueueTimeoutMs;
    const callerSignal = options?.signal;

    const slot = await inferenceScheduler.acquire({
      signal: callerSignal,
      maxQueueSize,
      queueTimeoutMs,
    });

    const abortCtx = createAbortContext(timeoutMs, callerSignal);

    let upstreamRes: Response;
    let resolvedModel: string;

    try {
      resolvedModel = await this.resolveLoadedModel(
        request.model,
        request.enforceLoadedMatch ?? true,
        abortCtx.signal
      );
      slot.setActiveModelId(resolvedModel);

      upstreamRes = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          model: resolvedModel,
          messages: request.messages,
          stream: true,
          stream_options: { include_usage: true },
          temperature: request.temperature ?? 0.6,
          max_tokens: request.maxTokens ?? 2048,
          ...(request.tools && request.tools.length > 0
            ? {
                tools: request.tools,
                tool_choice: request.toolChoice ?? "auto",
              }
            : {}),
          ...(request.responseFormat
            ? { response_format: request.responseFormat }
            : {}),
        }),
        redirect: "error",
        signal: abortCtx.signal,
      });
    } catch (err) {
      abortCtx.cleanup();
      slot.release();

      if (isInferenceError(err)) {
        throw err;
      }
      if (abortCtx.wasCancelledByCaller()) {
        throw new InferenceError(
          "CANCELLED",
          499,
          "Chat request was cancelled by the client."
        );
      }
      if (abortCtx.didTimeout()) {
        throw new InferenceError(
          "TIMEOUT",
          504,
          `Inference server timed out after ${timeoutMs}ms.`
        );
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new InferenceError(
        "UNAVAILABLE",
        503,
        `Local llama.cpp server is unavailable at ${this.baseUrl}: ${detail}`
      );
    }

    if (!upstreamRes.ok || !upstreamRes.body) {
      let errMessage = `llama.cpp /v1/chat/completions returned HTTP ${upstreamRes.status}.`;
      try {
        const bodyText = await upstreamRes.text();
        if (bodyText) {
          const parsed = JSON.parse(bodyText) as UpstreamErrorResponse;
          errMessage = parsed.error?.message || parsed.message || bodyText;
        }
      } catch {
        // Keep HTTP fallback message
      }

      abortCtx.cleanup();
      slot.release();

      if (upstreamRes.status === 503) {
        throw new InferenceError("MODEL_LOADING", 503, errMessage);
      }
      throw new InferenceError("UPSTREAM_ERROR", 502, errMessage);
    }

    let resolveMetrics!: (metrics: InferenceRunMetrics) => void;
    const metricsPromise = new Promise<InferenceRunMetrics>((resolve) => {
      resolveMetrics = resolve;
    });

    const reader = upstreamRes.body.getReader();
    const decoder = new TextDecoder("utf-8");

    let firstTokenMs: number | null = null;
    const reportedUsage: InferenceUsage = {
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
    };
    let finalMetricsSettled = false;

    const finalizeMetrics = (
      status: InferenceRunMetrics["status"],
      errorCode?: string,
      errorMessage?: string
    ) => {
      if (finalMetricsSettled) return;
      finalMetricsSettled = true;
      resolveMetrics({
        model: resolvedModel,
        status,
        queueTimeMs: slot.queueTimeMs,
        ttftMs: firstTokenMs,
        generationDurationMs: Date.now() - slot.startedAt,
        usage: { ...reportedUsage },
        errorCode,
        errorMessage,
      });
    };

    const stream = new ReadableStream<InferenceStreamChunk>({
      async start(controller) {
        let buffer = "";

        const handleSseLine = (rawLine: string): boolean => {
          const line = rawLine.trim();
          if (!line || line.startsWith(":")) return false;
          if (!line.startsWith("data:")) return false;

          const dataStr = line.slice(5).trim();
          if (dataStr === "[DONE]") {
            return true;
          }

          let parsed: OpenAIChatStreamEvent;
          try {
            parsed = JSON.parse(dataStr) as OpenAIChatStreamEvent;
          } catch {
            return false;
          }

          if (parsed.error?.message) {
            throw new InferenceError("UPSTREAM_ERROR", 502, parsed.error.message);
          }

          if (parsed.usage) {
            const p = asIntOrNull(parsed.usage.prompt_tokens);
            const c = asIntOrNull(parsed.usage.completion_tokens);
            const t = asIntOrNull(parsed.usage.total_tokens);
            if (p !== null) reportedUsage.promptTokens = p;
            if (c !== null) reportedUsage.completionTokens = c;
            if (t !== null) {
              reportedUsage.totalTokens = t;
            } else if (p !== null && c !== null) {
              reportedUsage.totalTokens = p + c;
            }
          } else if (parsed.timings) {
            const p = asIntOrNull(parsed.timings.prompt_n);
            const c = asIntOrNull(parsed.timings.predicted_n);
            if (p !== null && reportedUsage.promptTokens === null) {
              reportedUsage.promptTokens = p;
            }
            if (c !== null && reportedUsage.completionTokens === null) {
              reportedUsage.completionTokens = c;
            }
            if (
              reportedUsage.promptTokens !== null &&
              reportedUsage.completionTokens !== null &&
              reportedUsage.totalTokens === null
            ) {
              reportedUsage.totalTokens =
                reportedUsage.promptTokens + reportedUsage.completionTokens;
            }
          }

          const choice = parsed.choices?.[0];
          const token = choice?.delta?.content ?? "";
          const rawToolDeltas = Array.isArray(choice?.delta?.tool_calls)
            ? choice.delta.tool_calls
            : [];
          const toolCallDeltas = rawToolDeltas.map((tc) => ({
            index: typeof tc.index === "number" ? tc.index : 0,
            id: typeof tc.id === "string" ? tc.id : undefined,
            name:
              typeof tc.function?.name === "string"
                ? tc.function.name
                : undefined,
            argumentsDelta:
              typeof tc.function?.arguments === "string"
                ? tc.function.arguments
                : undefined,
          }));

          if (
            (token || toolCallDeltas.length > 0) &&
            firstTokenMs === null
          ) {
            firstTokenMs = Date.now() - slot.startedAt;
          }

          if (token || toolCallDeltas.length > 0 || choice?.finish_reason) {
            controller.enqueue({
              token,
              finishReason: choice?.finish_reason ?? null,
              model: parsed.model ?? resolvedModel,
              toolCallDeltas:
                toolCallDeltas.length > 0 ? toolCallDeltas : undefined,
            });
          }

          return false;
        };

        try {
          let doneReceived = false;
          while (!doneReceived) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              if (handleSseLine(line)) {
                doneReceived = true;
                break;
              }
            }
          }

          if (!doneReceived && buffer.trim()) {
            handleSseLine(buffer);
          }

          if (abortCtx.wasCancelledByCaller()) {
            finalizeMetrics("cancelled", "CANCELLED", "Cancelled by caller.");
          } else {
            finalizeMetrics("completed");
          }

          controller.close();
        } catch (err) {
          if (abortCtx.wasCancelledByCaller()) {
            finalizeMetrics("cancelled", "CANCELLED", "Cancelled by caller.");
            controller.close();
            return;
          }
          if (abortCtx.didTimeout()) {
            const msg = `Inference stream timed out after ${timeoutMs}ms.`;
            finalizeMetrics("timed_out", "TIMEOUT", msg);
            controller.error(new InferenceError("TIMEOUT", 504, msg));
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          const wrappedErr = isInferenceError(err)
              ? err
              : new InferenceError(
                  "UNAVAILABLE",
                  503,
                  `Inference stream interrupted (${msg || "connection closed"}).`
                );
          finalizeMetrics("failed", wrappedErr.code, wrappedErr.message);
          controller.error(wrappedErr);
        } finally {
          abortCtx.cleanup();
          slot.release();
          reader.releaseLock();
        }
      },
      async cancel() {
        abortCtx.cleanup();
        finalizeMetrics("cancelled", "CANCELLED", "Client closed stream.");
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancel errors
        } finally {
          slot.release();
        }
      },
    });

    return {
      model: resolvedModel,
      queueTimeMs: slot.queueTimeMs,
      stream,
      metricsPromise,
    };
  }
}

export async function completeChatCompletion(
  provider: InferenceProviderAdapter,
  request: InferenceChatRequest,
  options?: InferenceStreamOptions
): Promise<{
  model: string;
  queueTimeMs: number;
  text: string;
  toolCalls: InferenceToolCall[];
  finishReason: string | null;
  metrics: InferenceRunMetrics;
}> {
  const { model, queueTimeMs, stream, metricsPromise } =
    await provider.streamChatCompletion(request, options);

  const reader = stream.getReader();
  let text = "";
  let finishReason: string | null = null;
  const toolMap = new Map<
    number,
    { id: string; name: string; arguments: string }
  >();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.token) {
        text += value.token;
      }
      if (value.finishReason) {
        finishReason = value.finishReason;
      }
      if (value.toolCallDeltas) {
        for (const delta of value.toolCallDeltas) {
          const existing = toolMap.get(delta.index) ?? {
            id: delta.id || `call_${delta.index}`,
            name: "",
            arguments: "",
          };
          if (delta.id) existing.id = delta.id;
          if (delta.name) existing.name += delta.name;
          if (delta.argumentsDelta) existing.arguments += delta.argumentsDelta;
          toolMap.set(delta.index, existing);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  const metrics = await metricsPromise;
  const toolCalls: InferenceToolCall[] = Array.from(toolMap.entries())
    .sort((a, b) => a[0] - b[0])
    .filter(([, tc]) => tc.name.trim().length > 0)
    .map(([, tc]) => ({
      id: tc.id,
      type: "function" as const,
      function: {
        name: tc.name.trim(),
        arguments: tc.arguments,
      },
    }));

  return {
    model,
    queueTimeMs,
    text,
    toolCalls,
    finishReason,
    metrics,
  };
}
