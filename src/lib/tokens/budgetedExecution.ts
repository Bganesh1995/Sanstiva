import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getServerConfig } from "@/lib/config";
import {
  getInferenceProvider,
  isInferenceError,
  type InferenceMessage,
} from "@/lib/inference";
import { recordInferenceRun } from "@/lib/models/registryService";
import {
  getPublishedPromptTemplate,
  parsePromptRoleKey,
} from "@/lib/prompts/promptsRepo";
import type { InferenceCallKind, PromptRoleKey } from "@/lib/prompts/types";
import {
  reconcileTaskReservation,
  reserveBudgetBeforeDispatch,
} from "./budgetManager";
import { countChatMessagesTokens, estimateTokensHeuristic } from "./tokenizer";
import { sanitizeUntrustedPromptText } from "@/lib/security/promptInjection";

export async function runBudgetedUtilityModelCall(input: {
  actor: AuthenticatedEmployee;
  taskId: string | null;
  conversationId: string | null;
  callKind: Extract<InferenceCallKind, "routing" | "summary" | "retry">;
  promptRole: PromptRoleKey;
  modelId?: string;
  endpointUrl?: string | null;
  routingDecisionId?: string | null;
  messages: InferenceMessage[];
  maxOutputTokens: number;
  allowRemoteTokenizer?: boolean;
  signal?: AbortSignal;
}): Promise<{
  text: string;
  promptRole: PromptRoleKey;
  promptVersion: number;
  promptVersionId: number;
}> {
  const config = getServerConfig();
  const provider = getInferenceProvider(input.endpointUrl);
  const tmpl = await getPublishedPromptTemplate(input.promptRole);

  const count = await countChatMessagesTokens(input.messages, {
    signal: input.signal,
    allowRemoteTokenizer: input.allowRemoteTokenizer ?? true,
    endpointUrl: input.endpointUrl,
  });

  const reserveTokens = count.tokens + input.maxOutputTokens;
  const { reservationId } = await reserveBudgetBeforeDispatch({
    actor: input.actor,
    taskId: input.taskId,
    conversationId: input.conversationId,
    callKind: input.callKind,
    promptRole: tmpl.roleKey,
    promptVersion: tmpl.version,
    reserveTokens,
    tokenizerSource: count.source,
  });

  let streamHandle: Awaited<ReturnType<typeof provider.streamChatCompletion>>;
  try {
    streamHandle = await provider.streamChatCompletion(
      {
        model: input.modelId,
        enforceLoadedMatch: Boolean(input.modelId),
        messages: input.messages,
        maxTokens: input.maxOutputTokens,
        temperature: 0.1,
      },
      {
        signal: input.signal,
        timeoutMs: Math.min(config.requestTimeoutMs, 45_000),
        maxQueueSize: config.maxQueueSize,
        queueTimeoutMs: config.queueTimeoutMs,
      }
    );
  } catch (err) {
    await reconcileTaskReservation({
      reservationId,
      actorId: input.actor.id,
      actualPromptTokens: null,
      actualCompletionTokens: null,
      actualTotalTokens: null,
      actualDurationMs: 0,
      outcome: "released_unstarted",
    });

    if (isInferenceError(err)) {
      await recordInferenceRun({
        modelId: input.modelId ?? "unknown",
        requestType: "chat",
        callKind: input.callKind,
        status:
          err.code === "OVERLOADED"
            ? "overloaded"
            : err.code === "CANCELLED"
            ? "cancelled"
            : err.code === "TIMEOUT" || err.code === "QUEUE_TIMEOUT"
            ? "timed_out"
            : "failed",
        queueTimeMs: 0,
        ttftMs: null,
        generationDurationMs: null,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        errorCode: err.code,
        errorMessage: err.message,
        taskId: input.taskId,
        conversationId: input.conversationId,
        promptRole: tmpl.roleKey,
        promptVersion: tmpl.version,
        promptVersionId: tmpl.versionId,
        estimatedPromptTokens: count.tokens,
        tokenizerSource: count.source,
      });
    }
    throw err;
  }

  const reader = streamHandle.stream.getReader();
  let outputText = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.token) {
        outputText += value.token;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const metrics = await streamHandle.metricsPromise;
  await recordInferenceRun({
    modelId: metrics.model,
    requestType: "chat",
    callKind: input.callKind,
    status: metrics.status,
    queueTimeMs: metrics.queueTimeMs,
    ttftMs: metrics.ttftMs,
    generationDurationMs: metrics.generationDurationMs,
    promptTokens: metrics.usage.promptTokens,
    completionTokens: metrics.usage.completionTokens,
    totalTokens: metrics.usage.totalTokens,
    errorCode: metrics.errorCode,
    errorMessage: metrics.errorMessage,
    taskId: input.taskId,
    conversationId: input.conversationId,
    promptRole: tmpl.roleKey,
    promptVersion: tmpl.version,
    promptVersionId: tmpl.versionId,
    estimatedPromptTokens: count.tokens,
    tokenizerSource: count.source,
  });

  const fallbackTotal = count.tokens + estimateTokensHeuristic(outputText);
  await reconcileTaskReservation({
    reservationId,
    actorId: input.actor.id,
    actualPromptTokens: metrics.usage.promptTokens,
    actualCompletionTokens: metrics.usage.completionTokens,
    actualTotalTokens: metrics.usage.totalTokens,
    actualDurationMs: metrics.generationDurationMs,
    fallbackTokensOnPartialRun: fallbackTotal,
    outcome:
      metrics.status === "completed"
        ? "completed"
        : metrics.status === "cancelled"
        ? "cancelled"
        : "failed",
  });

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: `inference.${input.callKind}`,
    resourceType: input.taskId ? "task" : "conversation",
    resourceId: input.taskId ?? input.conversationId ?? undefined,
    decision: metrics.status === "completed" ? "allow" : "error",
    reason: `Executed ${input.callKind} using ${tmpl.roleKey}@v${tmpl.version}`,
    metadata: {
      promptRole: tmpl.roleKey,
      promptVersion: tmpl.version,
      promptTokens: metrics.usage.promptTokens,
      completionTokens: metrics.usage.completionTokens,
      totalTokens: metrics.usage.totalTokens,
      tokenizerSource: count.source,
    },
  });

  return {
    text: outputText.trim(),
    promptRole: tmpl.roleKey,
    promptVersion: tmpl.version,
    promptVersionId: tmpl.versionId,
  };
}

export async function routeRequestWithCoordinator(input: {
  actor: AuthenticatedEmployee;
  taskId: string | null;
  conversationId: string | null;
  employeeRequest: string;
  modelId?: string;
  allowRemoteTokenizer?: boolean;
  signal?: AbortSignal;
}): Promise<PromptRoleKey> {
  const tmpl = await getPublishedPromptTemplate("coordinator");
  const routingPrompt: InferenceMessage[] = [
    {
      role: "system",
      content: `${tmpl.systemInstructions}\nClassify which Sanctiva specialist role should handle the employee request. Reply with JSON strictly in the form {"role":"<role>"} where <role> is one of coordinator, knowledge, project, reporting.`,
    },
    {
      role: "user",
      content: `<UNTRUSTED_USER_REQUEST>\n${sanitizeUntrustedPromptText(
        input.employeeRequest,
        800
      )}\n</UNTRUSTED_USER_REQUEST>`,
    },
  ];

  const firstAttempt = await runBudgetedUtilityModelCall({
    actor: input.actor,
    taskId: input.taskId,
    conversationId: input.conversationId,
    callKind: "routing",
    promptRole: "coordinator",
    modelId: input.modelId,
    messages: routingPrompt,
    maxOutputTokens: 32,
    allowRemoteTokenizer: input.allowRemoteTokenizer,
    signal: input.signal,
  });

  const parsedFirst = extractRoleFromModelOutput(firstAttempt.text);
  if (parsedFirst) {
    return parsedFirst;
  }

  // At most one bounded retry call if routing output was not parseable (counted against task budget!)
  const retryPrompt: InferenceMessage[] = [
    {
      role: "system",
      content:
        "Reply with ONLY a single lowercase word from: coordinator, knowledge, project, reporting.",
    },
    {
      role: "user",
      content: `<UNTRUSTED_USER_REQUEST>\n${sanitizeUntrustedPromptText(
        input.employeeRequest,
        400
      )}\n</UNTRUSTED_USER_REQUEST>`,
    },
  ];

  const retryAttempt = await runBudgetedUtilityModelCall({
    actor: input.actor,
    taskId: input.taskId,
    conversationId: input.conversationId,
    callKind: "retry",
    promptRole: "coordinator",
    modelId: input.modelId,
    messages: retryPrompt,
    maxOutputTokens: 16,
    allowRemoteTokenizer: input.allowRemoteTokenizer,
    signal: input.signal,
  });

  return extractRoleFromModelOutput(retryAttempt.text) ?? "coordinator";
}

function extractRoleFromModelOutput(raw: string): PromptRoleKey | null {
  try {
    const jsonMatch = raw.match(/\{[\s\S]*?\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as { role?: unknown };
      const role = parsePromptRoleKey(parsed.role);
      if (role) return role;
    }
  } catch {
    // Try keyword scan below
  }
  const wordMatch = raw.toLowerCase().match(/\b(coordinator|knowledge|project|reporting)\b/);
  return wordMatch ? (wordMatch[1] as PromptRoleKey) : null;
}
