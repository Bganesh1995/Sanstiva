export type ControlledActionType =
  | "delete_project"
  | "delete_document"
  | "dispatch_internal_webhook"
  | "archive_completed_tasks";

export type ActionApprovalStatus =
  | "pending_approval"
  | "approved"
  | "executing"
  | "executed"
  | "rejected"
  | "expired"
  | "failed";

export interface ActionApprovalRecord {
  id: string;
  requesterId: string;
  requesterName?: string;
  actionType: ControlledActionType;
  resourceType: string;
  resourceId: string;
  payloadJson: Record<string, unknown>;
  payloadSha256: string;
  status: ActionApprovalStatus;
  expiresAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  approvedBindingSha256: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  executedBy: string | null;
  executedAt: string | null;
  executionResultJson: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}
