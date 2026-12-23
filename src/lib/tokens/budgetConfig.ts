import type { ContextBudgetLimits } from "@/lib/prompts/types";

export const DEFAULT_MODEL_CONTEXT_LIMIT = 4096;
export const DEFAULT_RESERVED_OUTPUT_TOKENS = 512;
export const DEFAULT_PER_CALL_OUTPUT_LIMIT = 512;
export const MAX_PER_CALL_OUTPUT_LIMIT = 2048;

export const DEFAULT_TASK_MAX_TOTAL_TOKENS = 12_000;
export const DEFAULT_TASK_MAX_STEPS = 12;
export const DEFAULT_TASK_MAX_DURATION_MS = 180_000;

export const MAX_DOCUMENT_ITEM_TOKENS = 320;
export const MAX_DOCUMENTS_TOTAL_TOKENS = 900;
export const MAX_TOOL_ITEM_TOKENS = 320;
export const MAX_TOOLS_TOTAL_TOKENS = 700;
export const MAX_SUMMARY_TOKENS = 360;

export function resolveContextBudgetLimits(input: {
  modelContextLimit?: number | null;
  requestedReservedOutputTokens?: number;
  requestedPerCallOutputLimit?: number;
}): ContextBudgetLimits {
  const modelContextLimit =
    typeof input.modelContextLimit === "number" &&
    Number.isInteger(input.modelContextLimit) &&
    input.modelContextLimit >= 256
      ? input.modelContextLimit
      : DEFAULT_MODEL_CONTEXT_LIMIT;

  const capOutput = Math.min(
    MAX_PER_CALL_OUTPUT_LIMIT,
    Math.max(64, Math.floor(modelContextLimit * 0.5))
  );

  const requestedPerCall =
    typeof input.requestedPerCallOutputLimit === "number" &&
    Number.isInteger(input.requestedPerCallOutputLimit) &&
    input.requestedPerCallOutputLimit >= 16
      ? Math.min(capOutput, input.requestedPerCallOutputLimit)
      : Math.min(capOutput, DEFAULT_PER_CALL_OUTPUT_LIMIT);

  const requestedReserve =
    typeof input.requestedReservedOutputTokens === "number" &&
    Number.isInteger(input.requestedReservedOutputTokens) &&
    input.requestedReservedOutputTokens >= 16
      ? Math.min(capOutput, input.requestedReservedOutputTokens)
      : Math.min(capOutput, Math.max(requestedPerCall, DEFAULT_RESERVED_OUTPUT_TOKENS));

  const perCallOutputLimit = Math.min(requestedPerCall, requestedReserve);
  const reservedOutputTokens = Math.max(perCallOutputLimit, requestedReserve);
  const inputContextBudget = Math.max(128, modelContextLimit - reservedOutputTokens);

  return {
    modelContextLimit,
    reservedOutputTokens,
    perCallOutputLimit,
    inputContextBudget,
  };
}
