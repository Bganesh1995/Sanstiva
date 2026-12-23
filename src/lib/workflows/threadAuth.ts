import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee, GrantPermission } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { getAuthorizedTask } from "@/lib/persistence/tasksRepo";
import type { TaskRecord } from "@/lib/persistence/types";
import {
  PROJECT_REPORT_SCHEMA_VERSION,
  PROJECT_REPORT_WORKFLOW_NAME,
  PROJECT_REPORT_WORKFLOW_VERSION,
  type WorkflowThreadRecord,
  type WorkflowThreadStatus,
} from "./types";

interface DbWorkflowThreadRow {
  thread_id: string;
  task_id: string;
  owner_id: string;
  workflow_name: string;
  workflow_version: string;
  schema_version: number;
  execution_engine: "langgraph" | "legacy";
  status: WorkflowThreadStatus;
  current_node: string | null;
  last_checkpoint_id: string | null;
  interrupt_payload: Record<string, unknown> | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

export function mapWorkflowThreadRow(
  row: DbWorkflowThreadRow
): WorkflowThreadRecord {
  return {
    threadId: row.thread_id,
    taskId: row.task_id,
    ownerId: row.owner_id,
    workflowName: row.workflow_name,
    workflowVersion: row.workflow_version,
    schemaVersion: row.schema_version,
    executionEngine: row.execution_engine,
    status: row.status,
    currentNode: row.current_node,
    lastCheckpointId: row.last_checkpoint_id,
    interruptPayload: row.interrupt_payload ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function buildTaskThreadId(taskId: string): string {
  const clean = taskId.trim();
  const threadId = `task:${clean}`;
  if (threadId.length > 240) {
    throw new Error(`Thread ID exceeds safe PostgreSQL length (${threadId.length}).`);
  }
  return threadId;
}

export function checkWorkflowCompatibility(input: {
  thread: WorkflowThreadRecord;
  checkpointValues?: Record<string, unknown> | null;
}): { compatible: true } | { compatible: false; reason: string } {
  if (
    input.thread.workflowName !== PROJECT_REPORT_WORKFLOW_NAME ||
    input.thread.workflowVersion !== PROJECT_REPORT_WORKFLOW_VERSION ||
    input.thread.schemaVersion !== PROJECT_REPORT_SCHEMA_VERSION
  ) {
    return {
      compatible: false,
      reason: `Incompatible workflow checkpoint version: stored (${input.thread.workflowName}@${input.thread.workflowVersion}, schema v${input.thread.schemaVersion}) does not match active (${PROJECT_REPORT_WORKFLOW_NAME}@${PROJECT_REPORT_WORKFLOW_VERSION}, schema v${PROJECT_REPORT_SCHEMA_VERSION}).`,
    };
  }

  const vals = input.checkpointValues;
  if (vals && Object.keys(vals).length > 0) {
    const ckVer = vals.workflowVersion;
    const ckSchema = vals.schemaVersion;
    if (
      ckVer !== undefined &&
      ckVer !== PROJECT_REPORT_WORKFLOW_VERSION
    ) {
      return {
        compatible: false,
        reason: `Incompatible checkpoint state workflowVersion="${String(ckVer)}" (expected "${PROJECT_REPORT_WORKFLOW_VERSION}").`,
      };
    }
    if (
      ckSchema !== undefined &&
      ckSchema !== PROJECT_REPORT_SCHEMA_VERSION
    ) {
      return {
        compatible: false,
        reason: `Incompatible checkpoint state schemaVersion="${String(ckSchema)}" (expected ${PROJECT_REPORT_SCHEMA_VERSION}).`,
      };
    }
  }

  return { compatible: true };
}

export async function getWorkflowThreadByTaskId(
  taskId: string
): Promise<WorkflowThreadRecord | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbWorkflowThreadRow>(
    `SELECT * FROM langgraph_workflow_threads WHERE task_id = $1 LIMIT 1`,
    [taskId]
  );
  return res.rows[0] ? mapWorkflowThreadRow(res.rows[0]) : null;
}

export async function getWorkflowThreadByThreadId(
  threadId: string
): Promise<WorkflowThreadRecord | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbWorkflowThreadRow>(
    `SELECT * FROM langgraph_workflow_threads WHERE thread_id = $1 LIMIT 1`,
    [threadId]
  );
  return res.rows[0] ? mapWorkflowThreadRow(res.rows[0]) : null;
}

/**
 * Registers or loads a thread bound strictly to `(taskId, ownerId)`.
 * Refuses to resume if ownership drifted or if persisted workflow/schema version is incompatible.
 */
export async function registerOrLoadWorkflowThread(input: {
  taskId: string;
  ownerId: string;
}): Promise<
  | { ok: true; thread: WorkflowThreadRecord; isExisting: boolean }
  | {
      ok: false;
      code: "THREAD_OWNERSHIP_MISMATCH" | "INCOMPATIBLE_CHECKPOINT";
      reason: string;
      thread?: WorkflowThreadRecord;
    }
> {
  await ensureDatabaseSchema();
  const threadId = buildTaskThreadId(input.taskId);
  const existing = await getWorkflowThreadByThreadId(threadId);

  if (existing) {
    if (existing.ownerId !== input.ownerId || existing.taskId !== input.taskId) {
      return {
        ok: false,
        code: "THREAD_OWNERSHIP_MISMATCH",
        reason: `Thread "${threadId}" is bound to owner "${existing.ownerId}", not "${input.ownerId}".`,
        thread: existing,
      };
    }
    const compat = checkWorkflowCompatibility({ thread: existing });
    if (!compat.compatible) {
      return {
        ok: false,
        code: "INCOMPATIBLE_CHECKPOINT",
        reason: compat.reason,
        thread: existing,
      };
    }
    return { ok: true, thread: existing, isExisting: true };
  }

  const inserted = await dbQuery<DbWorkflowThreadRow>(
    `INSERT INTO langgraph_workflow_threads (
      thread_id, task_id, owner_id, workflow_name, workflow_version, schema_version,
      execution_engine, status, current_node
    ) VALUES ($1,$2,$3,$4,$5,$6,'langgraph','running','request')
    ON CONFLICT (thread_id) DO UPDATE SET updated_at = NOW()
    RETURNING *`,
    [
      threadId,
      input.taskId,
      input.ownerId,
      PROJECT_REPORT_WORKFLOW_NAME,
      PROJECT_REPORT_WORKFLOW_VERSION,
      PROJECT_REPORT_SCHEMA_VERSION,
    ]
  );

  await dbQuery(
    `UPDATE tasks
     SET workflow_version = $2,
         langgraph_thread_id = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [input.taskId, PROJECT_REPORT_WORKFLOW_VERSION, threadId]
  );

  return {
    ok: true,
    thread: mapWorkflowThreadRow(inserted.rows[0]),
    isExisting: false,
  };
}

export async function updateWorkflowThreadState(input: {
  threadId: string;
  status?: WorkflowThreadStatus;
  currentNode?: string | null;
  lastCheckpointId?: string | null;
  interruptPayload?: Record<string, unknown> | null;
}): Promise<void> {
  await dbQuery(
    `UPDATE langgraph_workflow_threads
     SET status = COALESCE($2, status),
         current_node = COALESCE($3, current_node),
         last_checkpoint_id = COALESCE($4, last_checkpoint_id),
         interrupt_payload = CASE WHEN $5::boolean THEN $6::jsonb ELSE interrupt_payload END,
         updated_at = NOW()
     WHERE thread_id = $1`,
    [
      input.threadId,
      input.status ?? null,
      input.currentNode ?? null,
      input.lastCheckpointId ?? null,
      input.interruptPayload !== undefined,
      input.interruptPayload ? JSON.stringify(input.interruptPayload) : null,
    ]
  );
}

/**
 * Authorizes graph thread reads, streaming, and resume against live employee status,
 * task ownership/grants/visibility, and thread-owner binding.
 */
export async function authorizeWorkflowThreadAccess(
  actor: AuthenticatedEmployee,
  threadId: string,
  requiredPermission: GrantPermission = "read"
): Promise<
  | {
      ok: true;
      liveActor: AuthenticatedEmployee;
      thread: WorkflowThreadRecord;
      task: TaskRecord;
    }
  | { ok: false; status: 403 | 404; code: string; error: string }
> {
  await ensureDatabaseSchema();
  const liveActor = await getActiveEmployeeById(actor.id);
  if (!liveActor) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "workflow.thread_denied",
      resourceType: "task",
      resourceId: threadId,
      decision: "deny",
      reason: "Employee account is inactive or missing.",
    });
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "Employee account is inactive or missing.",
    };
  }

  const thread = await getWorkflowThreadByThreadId(threadId);
  if (!thread) {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      error: `Workflow thread "${threadId}" not found.`,
    };
  }

  const taskAccess = await getAuthorizedTask(
    liveActor,
    thread.taskId,
    requiredPermission
  );
  if (!taskAccess.ok) {
    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "workflow.thread_denied",
      resourceType: "task",
      resourceId: thread.taskId,
      decision: "deny",
      reason: taskAccess.error,
      metadata: { threadId, requiredPermission },
    });
    return {
      ok: false,
      status: taskAccess.status,
      code: taskAccess.status === 403 ? "FORBIDDEN" : "NOT_FOUND",
      error: taskAccess.error,
    };
  }

  if (thread.ownerId !== taskAccess.data.task.ownerId) {
    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "workflow.thread_ownership_mismatch",
      resourceType: "task",
      resourceId: thread.taskId,
      decision: "deny",
      reason: `Thread owner "${thread.ownerId}" does not match task owner "${taskAccess.data.task.ownerId}".`,
      metadata: { threadId },
    });
    return {
      ok: false,
      status: 403,
      code: "THREAD_OWNERSHIP_MISMATCH",
      error: "Workflow thread ownership binding verification failed.",
    };
  }

  return {
    ok: true,
    liveActor,
    thread,
    task: taskAccess.data.task,
  };
}
