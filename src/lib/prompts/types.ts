export type PromptRoleKey =
  | "coordinator"
  | "knowledge"
  | "project"
  | "reporting"
  | "developer";

export type InferenceCallKind =
  | "chat"
  | "routing"
  | "routing_fallback"
  | "summary"
  | "retry"
  | "final_answer"
  | "benchmark"
  | "eval_benchmark"
  | "agent_step"
  | "capability_check"
  | "coordination_plan"
  | "coordination_verify"
  | "coordination_synthesis"
  | "optimization_proposal"
  | "optimization_eval"
  | "coding_plan"
  | "coding_edit"
  | "coding_repair"
  | "coding_summarize";

export interface PromptTemplateSummary {
  roleKey: PromptRoleKey;
  displayName: string;
  description: string;
  publishedVersion: number | null;
  latestVersion: number;
  activeInstructions: string;
  updatedAt: string;
}

export interface PromptTemplateVersionRecord {
  id: number;
  roleKey: PromptRoleKey;
  version: number;
  systemInstructions: string;
  changeNotes: string;
  status: "draft" | "published" | "archived";
  createdBy: string | null;
  publishedBy: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export type TokenizerSource = "llama.cpp:/tokenize" | "heuristic-estimate";

export interface TokenCountResult {
  tokens: number;
  exact: boolean;
  source: TokenizerSource;
  label: string;
}

export interface ContextBudgetLimits {
  modelContextLimit: number;
  reservedOutputTokens: number;
  perCallOutputLimit: number;
  inputContextBudget: number;
  maxTaskTokens?: number;
  maxTaskSteps?: number;
  maxTaskDurationMs?: number;
}

export interface AuthorizedDocumentInput {
  id: string;
  title: string;
  source: string;
  content: string;
}

export interface ToolResultInput {
  toolName: string;
  callId?: string;
  status?: "ok" | "error";
  output: string;
}

export interface AssembledContextStats {
  promptRole: PromptRoleKey;
  promptVersion: number;
  promptVersionId: number;
  tokenizerSource: TokenizerSource;
  tokenizerExact: boolean;
  tokenizerLabel: string;
  modelContextLimit: number;
  inputContextBudget: number;
  reservedOutputTokens: number;
  perCallOutputLimit: number;
  systemTokens: number;
  taskRequirementTokens: number;
  requestTokens: number;
  historyTokens: number;
  summaryTokens: number;
  documentsTokens: number;
  toolResultsTokens: number;
  totalInputTokens: number;
  historyIncludedCount: number;
  historyTotalCount: number;
  historySummarizedCount: number;
  summarizationTriggered: boolean;
  boundedDocumentCount: number;
  boundedToolCount: number;
}

export interface TaskBudgetSnapshot {
  taskId: string;
  maxTotalTokens: number;
  usedTokens: number;
  reservedTokens: number;
  remainingTokens: number;
  maxSteps: number;
  stepCount: number;
  reservedSteps: number;
  remainingSteps: number;
  maxDurationMs: number;
  usedDurationMs: number;
  reservedDurationMs: number;
  remainingDurationMs: number;
}
