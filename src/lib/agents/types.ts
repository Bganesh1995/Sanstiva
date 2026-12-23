import type { TaskStatus } from "@/lib/persistence/types";
import type { PromptRoleKey } from "@/lib/prompts/types";

export type RegisteredToolName =
  | "search_documents"
  | "read_projects"
  | "create_report_draft";

export interface ToolParameterSchema {
  type: "string" | "integer" | "array" | "boolean";
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  itemType?: "string";
  maxItems?: number;
  description?: string;
}

export interface ToolSchemaSpec {
  description: string;
  required: string[];
  properties: Record<string, ToolParameterSchema>;
}

export interface AgentModelRequirements {
  requiresVerifiedToolCalling: boolean;
  minContextLimit: number;
}

export interface AgentDefaultBudgets {
  maxTotalTokens: number;
  maxSteps: number;
  maxDurationMs: number;
  perCallOutputLimit: number;
}

export interface AgentDefinitionRecord {
  id: string;
  name: string;
  purpose: string;
  promptRole: PromptRoleKey;
  promptVersion: number;
  permittedTools: RegisteredToolName[];
  toolSchemas: Record<string, ToolSchemaSpec>;
  modelRequirements: AgentModelRequirements;
  defaultBudgets: AgentDefaultBudgets;
  requiresApprovalForTools: RegisteredToolName[];
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTaskJobRecord {
  id: number;
  taskId: string;
  agentId: string;
  requestedBy: string;
  preferredModelId: string | null;
  status: TaskStatus;
  attemptCount: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  availableAt: string;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTaskStepRecord {
  id: number;
  taskId: string;
  jobId: number;
  stepNumber: number;
  actionKind:
    | "decide"
    | "tool_call"
    | "final_answer"
    | "approval_gate"
    | "retry"
    | "cancelled"
    | "failed";
  status:
    | "running"
    | "completed"
    | "awaiting_approval"
    | "failed"
    | "cancelled"
    | "skipped";
  agentId: string;
  promptRole: string | null;
  promptVersion: number | null;
  modelId: string | null;
  inferenceRunId: number | null;
  decisionSummary: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  durationMs: number;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface AgentToolCallRecord {
  id: number;
  taskId: string;
  stepId: number | null;
  idempotencyKey: string;
  toolName: string;
  argumentsJson: Record<string, unknown>;
  status:
    | "pending"
    | "running"
    | "completed"
    | "validation_failed"
    | "denied"
    | "failed";
  resultJson: Record<string, unknown> | null;
  deduplicatedHits: number;
  errorMessage: string | null;
  approvedPayloadSha256?: string | null;
  approvalExpiresAt?: string | null;
  durationMs: number;
  createdAt: string;
  completedAt: string | null;
}

export interface ReportDraftRecord {
  id: string;
  ownerId: string;
  taskId: string | null;
  coordinationRunId?: string | null;
  idempotencyKey: string;
  title: string;
  contentMarkdown: string;
  citations: string[];
  visibility: "private";
  createdAt: string;
  updatedAt: string;
}

export interface AgentWorkerHeartbeat {
  workerId: string | null;
  status: "idle" | "running" | "stopped" | "offline";
  currentJobId: number | null;
  currentTaskId: string | null;
  lastHeartbeatAt: string | null;
  stale: boolean;
  queuedJobs: number;
  runningJobs: number;
  awaitingApprovalJobs: number;
  queuedCoordinationRuns?: number;
  runningCoordinationRuns?: number;
}
