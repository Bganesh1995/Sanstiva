export type CoordinationRunStatus =
  | "planning"
  | "awaiting_clarification"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type CoordinationComplexityMode =
  | "direct"
  | "simple_workflow"
  | "structured_plan";

export type SpecialistAgentId = "knowledge" | "project" | "reporting";

export type CoordinationSubtaskStatus =
  | "pending"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export interface PlannedSubtaskSpec {
  stepKey: string;
  title: string;
  agentId: SpecialistAgentId;
  dependsOn: string[];
  instruction: string;
  requiresTools: boolean;
  estimatedTokens: number;
}

export interface CoordinationPlan {
  mode: CoordinationComplexityMode;
  rationale: string;
  referencedProjectIds: string[];
  referencedTaskIds: string[];
  referencedDocumentIds: string[];
  subtasks: PlannedSubtaskSpec[];
}

export interface PlanValidationReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  checksRun: string[];
  estimatedTotalTokens: number;
  reservedSynthesisTokens: number;
  verifiedModelId: string | null;
  toolCallingVerified: boolean;
  routingDecisionId?: string | null;
  routingPolicyVersion?: number | null;
  selectionReason?: string | null;
  maxConcurrentSubtasks: number;
  validatedAt: string;
}

export interface CoordinationSourceRef {
  kind: "project" | "task" | "document" | "report_draft";
  id: string;
  title: string;
  detail: string;
  dueDate?: string | null;
  isOverdue?: boolean;
  version?: number;
  pageNumber?: number | null;
}

export interface EvidenceVerificationReport {
  verified: boolean;
  checkedAt: string;
  repairAttempted: boolean;
  unsupportedClaims: string[];
  groundedEntitiesCount: number;
  sourcesCount: number;
  sideEffectGuarantee:
    | "private_draft_only_nothing_sent"
    | "read_only_nothing_sent";
  summary: string;
}

export interface CoordinationSubtaskRecord {
  id: string;
  runId: string;
  stepKey: string;
  title: string;
  agentId: string;
  dependsOn: string[];
  instruction: string;
  requiresTools: boolean;
  estimatedTokens: number;
  status: CoordinationSubtaskStatus;
  taskId: string | null;
  resultSummary: string | null;
  evidenceJson: Record<string, unknown>;
  sourcesJson: CoordinationSourceRef[];
  usedTokens: number;
  durationMs: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface CoordinationRunRecord {
  id: string;
  ownerId: string;
  ownerName?: string;
  prompt: string;
  modelId: string | null;
  routingDecisionId?: string | null;
  status: CoordinationRunStatus;
  complexityMode: CoordinationComplexityMode | null;
  clarificationQuestion: string | null;
  clarificationAnswer: string | null;
  planJson: CoordinationPlan | Record<string, unknown>;
  validationReport: PlanValidationReport | Record<string, unknown>;
  evidenceReport: EvidenceVerificationReport | Record<string, unknown>;
  sourcesJson: CoordinationSourceRef[];
  finalAnswer: string | null;
  draftId: string | null;
  maxTotalTokens: number;
  usedTokens: number;
  reservedTokens: number;
  maxSteps: number;
  usedSteps: number;
  maxDurationMs: number;
  attemptCount: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  cancelRequestedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface CoordinationEventRecord {
  id: number;
  runId: string;
  actorId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
