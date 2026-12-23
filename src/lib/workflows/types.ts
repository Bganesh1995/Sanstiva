export const PROJECT_REPORT_WORKFLOW_NAME = "project_report_workflow" as const;
export const PROJECT_REPORT_WORKFLOW_VERSION = "project-report-v1" as const;
export const PROJECT_REPORT_SCHEMA_VERSION = 1 as const;

export type WorkflowNodeName =
  | "request"
  | "plan"
  | "retrieve"
  | "analyze"
  | "draft"
  | "validate"
  | "prepare_approval"
  | "approval_gate"
  | "complete";

export type WorkflowThreadStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "incompatible_checkpoint";

export interface WorkflowThreadRecord {
  threadId: string;
  taskId: string;
  ownerId: string;
  workflowName: string;
  workflowVersion: string;
  schemaVersion: number;
  executionEngine: "langgraph" | "legacy";
  status: WorkflowThreadStatus;
  currentNode: string | null;
  lastCheckpointId: string | null;
  interruptPayload: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectReportPlan {
  checkProjects: boolean;
  checkDocuments: boolean;
  queryTerms: string;
  rationale: string;
}

export interface ProjectReportDraftPayload {
  title: string;
  contentMarkdown: string;
  citations: string[];
  idempotencyKey: string;
}

export interface ProjectReportValidationReport {
  valid: boolean;
  issues: string[];
  groundedEntityIds: string[];
  sideEffectGuarantee: "private_draft_only_nothing_sent";
  checkedAt: string;
}

export interface WorkflowInterruptPayload {
  kind: "tool_approval";
  toolName: "create_report_draft";
  taskId: string;
  threadId: string;
  title: string;
  payloadSha256: string;
  idempotencyKey: string;
  workflowVersion: string;
}

export interface WorkflowApprovalResume {
  approved: boolean;
  approvedBy: string;
  approvedAt: string;
  payloadSha256: string;
}
