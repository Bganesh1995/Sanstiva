export type CodingJobState =
  | "clarifying"
  | "planned"
  | "queued"
  | "building"
  | "testing"
  | "preview_ready"
  | "awaiting_review"
  | "completed"
  | "failed"
  | "cancelled";

export type CodingToolName =
  | "ws_list_files"
  | "ws_read_file"
  | "ws_apply_patch"
  | "ws_search_source"
  | "ws_run_command"
  | "ws_inspect_process"
  | "ws_manage_preview";

export interface CodingRequirementItem {
  id: string;
  description: string;
  priority: "must" | "should";
  source: "user_prompt" | "clarification" | "followup";
}

export interface CodingAcceptanceCriterion {
  id: string;
  criterion: string;
  verificationMethod: "build" | "test" | "static_check" | "manual_preview";
  status: "pending" | "passed" | "failed" | "blocked";
  evidenceNote?: string;
}

export interface CodingProposedPlan {
  summary: string;
  stack: string;
  architectureNotes: string[];
  filesToCreateOrUpdate: Array<{
    path: string;
    purpose: string;
  }>;
  testPlan: string[];
  plannedAt: string;
}

export interface CodingCommandEvidence {
  id: string;
  purpose: "install" | "build" | "test" | "lint" | "typecheck";
  command: string;
  status: "passed" | "failed" | "timed_out" | "cancelled" | "blocked";
  exitCode: number | null;
  durationMs: number;
  stdoutExcerpt: string;
  stderrExcerpt: string;
  outputTruncated: boolean;
  blockerReason: string | null;
  executedInSandbox: boolean;
  ranAt: string;
}

export interface CodingToolCallEvidence {
  toolName: CodingToolName;
  argsSummary: string;
  status: "completed" | "blocked" | "failed";
  detail: string;
  at: string;
}

export interface CodingExecutionEvidence {
  changedFiles: string[];
  diffStat: string;
  gitRevisionStart: string | null;
  gitRevisionEnd: string | null;
  sourceRepoUrl?: string | null;
  sourceRef?: string | null;
  commands: CodingCommandEvidence[];
  toolCalls: CodingToolCallEvidence[];
  repairAttempts: number;
  sandboxBackend: string;
  sandboxExecutionEnabled: boolean;
  sandboxBlockerReason: string | null;
  lastError: string | null;
}

export interface CodingDeliveryStatus {
  summaryMarkdown: string;
  readyForReview: boolean;
  meetsAcceptanceCriteria: boolean;
  partialWorkPreserved: boolean;
  followUpCount: number;
  deliveredAt: string | null;
}

export interface CodingWorkspaceRecord {
  id: string;
  projectId: string;
  ownerId: string;
  clientOrg: string;
  workspaceRelPath: string;
  templateStack: string;
  baseGitCommit: string | null;
  headGitCommit: string | null;
  sourceType: "scaffold" | "git_import" | "archive_upload";
  sourceRepoUrl: string | null;
  sourceRef: string | null;
  workingBranch: string;
  preservedDirtyCommit: string | null;
  protectedBaselineSha: string | null;
  guidanceSummary: {
    authority: "advisory_untrusted";
    filesRead: string[];
    flaggedPromptInjections: boolean;
    excerpt: string;
  } | null;
  status: "active" | "expired" | "archived" | "cleaned";
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CodingPreviewRecord {
  id: string;
  jobId: string;
  workspaceId: string;
  projectId: string;
  ownerId: string;
  status: "starting" | "running" | "stopped" | "expired" | "blocked" | "failed";
  targetHost: string | null;
  targetPort: number | null;
  previewUrl: string;
  containerId: string | null;
  blockerReason: string | null;
  expiresAt: string;
  lastAccessedAt: string | null;
  stoppedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CodingJobRecord {
  id: string;
  taskId: string | null;
  threadId: string;
  employeeId: string;
  projectId: string;
  workspaceId: string | null;
  clientOrg: string;
  promptVersion: number;
  modelId: string | null;
  routingDecisionId: string | null;
  state: CodingJobState;
  userPrompt: string;
  clarificationQuestion: string | null;
  clarificationAnswer: string | null;
  requirements: CodingRequirementItem[];
  acceptanceCriteria: CodingAcceptanceCriterion[];
  proposedPlan: CodingProposedPlan | null;
  executionEvidence: CodingExecutionEvidence;
  deliveryStatus: CodingDeliveryStatus;
  workflowVersion: string;
  checkpointCount: number;
  repairAttempt: number;
  maxRepairs: number;
  iterationCount: number;
  maxIterations: number;
  cancelRequested: boolean;
  cancelledBy: string | null;
  errorMessage: string | null;
  gitRevisionStart: string | null;
  gitRevisionEnd: string | null;
  sourceType: "scaffold" | "git_import" | "archive_upload";
  workingBranch: string;
  activeRevisionId: string | null;
  protectedReviewRequired: boolean;
  protectedReviewStatus: "not_needed" | "pending" | "approved" | "rejected";
  protectedReviewedBy: string | null;
  protectedReviewedAt: string | null;
  protectedPathsTouched: Array<{ relPath: string; category: string; changeType: string }>;
  testTamperDetected: boolean;
  secretScanStatus: "unscanned" | "clean" | "blocked";
  evidenceValid: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CodingJobEventRecord {
  id: number;
  jobId: string;
  actorId: string | null;
  eventType: string;
  state: CodingJobState;
  stepName: string | null;
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
