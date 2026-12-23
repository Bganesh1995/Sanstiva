import type {
  EmployeeRole,
  ResourceGrantRecord,
  ResourceVisibility,
} from "@/lib/auth/types";
import type { DocumentCitation } from "@/lib/documents/types";

export interface ConversationRecord {
  id: string;
  ownerId: string;
  ownerName?: string;
  title: string;
  visibility: ResourceVisibility;
  department: string | null;
  modelId: string | null;
  rollingSummary: string | null;
  summarizedUpToMessageId: string | null;
  summarizedMessageCount: number;
  projectId?: string | null;
  clientOrgId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedMessageRecord {
  id: string;
  conversationId: string;
  authorId: string | null;
  role: "system" | "user" | "assistant";
  content: string;
  modelId: string | null;
  inferenceRunId: number | null;
  isError: boolean;
  citations?: DocumentCitation[] | null;
  createdAt: string;
}

export type TaskStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export type ProjectStatus =
  | "active"
  | "at_risk"
  | "blocked"
  | "completed"
  | "on_hold";

export type TaskExecutionMode = "manual" | "durable_worker";

export type ProjectOrganizationType = "internal" | "client";

export interface ProjectRecord {
  id: string;
  ownerId: string;
  ownerName?: string;
  name: string;
  description: string;
  status: ProjectStatus;
  visibility: ResourceVisibility;
  department: string | null;
  organizationType: ProjectOrganizationType;
  clientOrgId: string;
  clientOrgName: string;
  targetDate: string | null;
  taskCount: number;
  overdueTaskCount: number;
  completedTaskCount: number;
  activeTaskCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRecord {
  id: string;
  ownerId: string;
  ownerName?: string;
  conversationId: string | null;
  projectId: string | null;
  projectName?: string | null;
  dueDate: string | null;
  isOverdue: boolean;
  title: string;
  description: string;
  status: TaskStatus;
  visibility: ResourceVisibility;
  department: string | null;
  assignedAgent: string | null;
  modelId: string | null;
  executionMode: TaskExecutionMode;
  approvalRequired: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  cancelRequestedAt: string | null;
  finalOutput: string | null;
  lastError: string | null;
  workerJobId: number | null;
  maxTotalTokens: number;
  usedTokens: number;
  reservedTokens: number;
  maxSteps: number;
  stepCount: number;
  reservedSteps: number;
  maxDurationMs: number;
  usedDurationMs: number;
  reservedDurationMs: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TaskEventRecord {
  id: number;
  taskId: string;
  actorId: string;
  actorName?: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface EmployeeDirectoryItem {
  id: string;
  displayName: string;
  email: string;
  role: EmployeeRole;
  department: string;
  groups: string[];
  isActive: boolean;
  lastLoginAt: string | null;
}

export type RepoAccessResult<T> =
  | { ok: true; data: T; grants: ResourceGrantRecord[] }
  | { ok: false; status: 403 | 404; error: string };
