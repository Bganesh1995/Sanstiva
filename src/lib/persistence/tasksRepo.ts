import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { authorizeResourceAccess } from "@/lib/auth/policy";
import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceVisibility,
} from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { listTaskReservations } from "@/lib/tokens/budgetManager";
import {
  DEFAULT_TASK_MAX_DURATION_MS,
  DEFAULT_TASK_MAX_STEPS,
  DEFAULT_TASK_MAX_TOTAL_TOKENS,
} from "@/lib/tokens/budgetConfig";
import {
  clampTaskBudgetLimits,
  resolveTrustedDepartmentScope,
} from "@/lib/security/guardrails";
import { getAuthorizedConversation } from "./conversationsRepo";
import { listResourceGrants } from "./grantsRepo";
import type {
  RepoAccessResult,
  TaskEventRecord,
  TaskExecutionMode,
  TaskRecord,
  TaskStatus,
} from "./types";

interface DbTaskRow {
  id: string;
  owner_id: string;
  owner_name?: string;
  project_name?: string | null;
  conversation_id: string | null;
  project_id?: string | null;
  due_date?: Date | string | null;
  title: string;
  description: string;
  status: TaskStatus;
  visibility: ResourceVisibility;
  department: string | null;
  assigned_agent: string | null;
  model_id: string | null;
  execution_mode: TaskExecutionMode | null;
  approval_required: boolean | null;
  approved_by: string | null;
  approved_at: Date | string | null;
  cancel_requested_at: Date | string | null;
  final_output: string | null;
  last_error: string | null;
  worker_job_id: string | number | null;
  max_total_tokens: number;
  used_tokens: number;
  reserved_tokens: number;
  max_steps: number;
  step_count: number;
  reserved_steps: number;
  max_duration_ms: number;
  used_duration_ms: number;
  reserved_duration_ms: number;
  created_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
}

interface DbTaskEventRow {
  id: string | number;
  task_id: string;
  actor_id: string;
  actor_name?: string;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: Date | string;
}

export function mapTaskRow(row: DbTaskRow): TaskRecord {
  const toOptIso = (val: Date | string | null | undefined): string | null =>
    val instanceof Date ? val.toISOString() : val ? String(val) : null;

  const dueDate = toOptIso(row.due_date);
  const dueMs = dueDate ? Date.parse(dueDate) : NaN;
  const isOverdue =
    Number.isFinite(dueMs) &&
    dueMs < Date.now() &&
    row.status !== "completed" &&
    row.status !== "cancelled";

  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    conversationId: row.conversation_id,
    projectId: row.project_id ?? null,
    projectName: row.project_name ?? null,
    dueDate,
    isOverdue,
    title: row.title,
    description: row.description,
    status: row.status,
    visibility: row.visibility,
    department: row.department,
    assignedAgent: row.assigned_agent,
    modelId: row.model_id ?? null,
    executionMode: row.execution_mode ?? "manual",
    approvalRequired: Boolean(row.approval_required),
    approvedBy: row.approved_by ?? null,
    approvedAt: toOptIso(row.approved_at),
    cancelRequestedAt: toOptIso(row.cancel_requested_at),
    finalOutput: row.final_output ?? null,
    lastError: row.last_error ?? null,
    workerJobId:
      row.worker_job_id !== null && row.worker_job_id !== undefined
        ? Number(row.worker_job_id)
        : null,
    maxTotalTokens: row.max_total_tokens ?? 12000,
    usedTokens: row.used_tokens ?? 0,
    reservedTokens: row.reserved_tokens ?? 0,
    maxSteps: row.max_steps ?? 12,
    stepCount: row.step_count ?? 0,
    reservedSteps: row.reserved_steps ?? 0,
    maxDurationMs: row.max_duration_ms ?? 180000,
    usedDurationMs: row.used_duration_ms ?? 0,
    reservedDurationMs: row.reserved_duration_ms ?? 0,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
    completedAt:
      row.completed_at instanceof Date
        ? row.completed_at.toISOString()
        : row.completed_at
        ? String(row.completed_at)
        : null,
  };
}

function mapTaskEventRow(row: DbTaskEventRow): TaskEventRecord {
  return {
    id: Number(row.id),
    taskId: row.task_id,
    actorId: row.actor_id,
    actorName: row.actor_name,
    eventType: row.event_type,
    payload: row.payload ?? {},
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

async function verifyProjectWriteAccess(
  actor: AuthenticatedEmployee,
  projectId: string
): Promise<{ ok: true; name: string } | { ok: false; status: 403 | 404; error: string }> {
  const res = await dbQuery<{
    name: string;
    owner_id: string;
    visibility: ResourceVisibility;
    department: string | null;
  }>(
    `SELECT name, owner_id, visibility, department FROM projects WHERE id = $1 LIMIT 1`,
    [projectId]
  );
  const row = res.rows[0];
  if (!row) {
    return { ok: false, status: 404, error: `Project "${projectId}" not found.` };
  }
  const grants = await listResourceGrants("project", projectId);
  const decision = authorizeResourceAccess(
    actor,
    {
      ownerId: row.owner_id,
      visibility: row.visibility,
      department: row.department,
    },
    "write",
    grants
  );
  if (!decision.allowed) {
    return {
      ok: false,
      status: 403,
      error: `Cannot link unauthorized project: ${decision.reason}`,
    };
  }
  return { ok: true, name: row.name };
}

export async function listAccessibleTasks(
  actor: AuthenticatedEmployee
): Promise<TaskRecord[]> {
  await ensureDatabaseSchema();

  const res = await dbQuery<DbTaskRow>(
    `SELECT DISTINCT t.*, e.display_name AS owner_name,
        CASE
          WHEN p.id IS NOT NULL AND (
            p.owner_id = $1
            OR p.visibility = 'shared'
            OR (
              p.visibility = 'department'
              AND (
                LOWER(p.department) = LOWER($2)
                OR LOWER(p.department) = ANY($3::text[])
              )
            )
            OR EXISTS (
              SELECT 1 FROM resource_grants prg
              WHERE prg.resource_type = 'project'
                AND prg.resource_id = p.id
                AND (
                  (prg.grantee_type = 'employee' AND prg.grantee_id = $1)
                  OR (prg.grantee_type = 'department' AND LOWER(prg.grantee_id) = LOWER($2))
                  OR (prg.grantee_type = 'group' AND LOWER(prg.grantee_id) = ANY($3::text[]))
                )
            )
          ) THEN p.name
          ELSE NULL
        END AS project_name
     FROM tasks t
     LEFT JOIN employees e ON e.id = t.owner_id
     LEFT JOIN projects p ON p.id = t.project_id
     LEFT JOIN resource_grants rg
       ON rg.resource_type = 'task' AND rg.resource_id = t.id
     WHERE t.owner_id = $1
        OR t.visibility = 'shared'
        OR (
          t.visibility = 'department'
          AND (
            LOWER(t.department) = LOWER($2)
            OR LOWER(t.department) = ANY($3::text[])
          )
        )
        OR (rg.grantee_type = 'employee' AND rg.grantee_id = $1)
        OR (rg.grantee_type = 'department' AND LOWER(rg.grantee_id) = LOWER($2))
        OR (rg.grantee_type = 'group' AND LOWER(rg.grantee_id) = ANY($3::text[]))
     ORDER BY t.updated_at DESC`,
    [
      actor.id,
      actor.department,
      actor.groups.map((g) => g.toLowerCase()),
    ]
  );

  return res.rows.map(mapTaskRow);
}

export async function createTask(
  actor: AuthenticatedEmployee,
  input: {
    title: string;
    description?: string;
    visibility?: ResourceVisibility;
    department?: string | null;
    assignedAgent?: string | null;
    conversationId?: string | null;
    projectId?: string | null;
    dueDate?: string | null;
    maxTotalTokens?: number;
    maxSteps?: number;
    maxDurationMs?: number;
  }
): Promise<
  | { ok: true; task: TaskRecord; events: TaskEventRecord[] }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  await ensureDatabaseSchema();

  if (input.conversationId) {
    const convAccess = await getAuthorizedConversation(
      actor,
      input.conversationId,
      "read"
    );
    if (!convAccess.ok) {
      return {
        ok: false,
        status: convAccess.status,
        error: `Cannot link unauthorized conversation: ${convAccess.error}`,
      };
    }
  }

  let linkedProjectName: string | null = null;
  if (input.projectId) {
    const projAccess = await verifyProjectWriteAccess(actor, input.projectId);
    if (!projAccess.ok) return projAccess;
    linkedProjectName = projAccess.name;
  }

  let parsedDueDate: string | null = null;
  if (input.dueDate) {
    const ms = Date.parse(input.dueDate);
    if (!Number.isFinite(ms)) {
      return { ok: false, status: 400, error: "Invalid dueDate timestamp." };
    }
    parsedDueDate = new Date(ms).toISOString();
  }

  const id = crypto.randomUUID();
  const visibility: ResourceVisibility = input.visibility ?? "private";
  const department = resolveTrustedDepartmentScope(
    actor,
    visibility,
    input.department
  );

  const { maxTotalTokens, maxSteps, maxDurationMs } = clampTaskBudgetLimits(
    {
      maxTotalTokens: input.maxTotalTokens,
      maxSteps: input.maxSteps,
      maxDurationMs: input.maxDurationMs,
    },
    {
      maxTotalTokens: DEFAULT_TASK_MAX_TOTAL_TOKENS,
      maxSteps: DEFAULT_TASK_MAX_STEPS,
      maxDurationMs: DEFAULT_TASK_MAX_DURATION_MS,
    }
  );

  const taskRes = await dbQuery<DbTaskRow>(
    `INSERT INTO tasks (
       id, owner_id, conversation_id, project_id, due_date, title, description,
       status, visibility, department, assigned_agent,
       max_total_tokens, max_steps, max_duration_ms
     ) VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7,'queued',$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      id,
      actor.id,
      input.conversationId ?? null,
      input.projectId ?? null,
      parsedDueDate,
      input.title.trim().slice(0, 200),
      (input.description ?? "").trim(),
      visibility,
      department,
      input.assignedAgent ?? null,
      maxTotalTokens,
      maxSteps,
      maxDurationMs,
    ]
  );

  const eventRes = await dbQuery<DbTaskEventRow>(
    `INSERT INTO task_events (task_id, actor_id, event_type, payload)
     VALUES ($1,$2,'created',$3::jsonb)
     RETURNING *`,
    [
      id,
      actor.id,
      JSON.stringify({
        visibility,
        department,
        projectId: input.projectId ?? null,
        dueDate: parsedDueDate,
        status: "queued",
        maxTotalTokens,
        maxSteps,
        maxDurationMs,
      }),
    ]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "task.create",
    resourceType: "task",
    resourceId: id,
    decision: "allow",
    reason: `Created ${visibility} task`,
  });

  return {
    ok: true,
    task: {
      ...mapTaskRow(taskRes.rows[0]),
      ownerName: actor.displayName,
      projectName: linkedProjectName,
    },
    events: [
      { ...mapTaskEventRow(eventRes.rows[0]), actorName: actor.displayName },
    ],
  };
}

export async function getAuthorizedTask(
  actor: AuthenticatedEmployee,
  taskId: string,
  requiredPermission: GrantPermission = "read"
): Promise<
  RepoAccessResult<{
    task: TaskRecord;
    events: TaskEventRecord[];
    reservations: Awaited<ReturnType<typeof listTaskReservations>>;
  }>
> {
  await ensureDatabaseSchema();
  const taskRes = await dbQuery<DbTaskRow>(
    `SELECT t.*, e.display_name AS owner_name,
        CASE
          WHEN p.id IS NOT NULL AND (
            p.owner_id = $2
            OR p.visibility = 'shared'
            OR (
              p.visibility = 'department'
              AND (
                LOWER(p.department) = LOWER($3)
                OR LOWER(p.department) = ANY($4::text[])
              )
            )
            OR EXISTS (
              SELECT 1 FROM resource_grants prg
              WHERE prg.resource_type = 'project'
                AND prg.resource_id = p.id
                AND (
                  (prg.grantee_type = 'employee' AND prg.grantee_id = $2)
                  OR (prg.grantee_type = 'department' AND LOWER(prg.grantee_id) = LOWER($3))
                  OR (prg.grantee_type = 'group' AND LOWER(prg.grantee_id) = ANY($4::text[]))
                )
            )
          ) THEN p.name
          ELSE NULL
        END AS project_name
     FROM tasks t
     LEFT JOIN employees e ON e.id = t.owner_id
     LEFT JOIN projects p ON p.id = t.project_id
     WHERE t.id = $1
     LIMIT 1`,
    [taskId, actor.id, actor.department, actor.groups.map((g) => g.toLowerCase())]
  );

  const row = taskRes.rows[0];
  if (!row) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "task.lookup_missing",
      resourceType: "task",
      resourceId: taskId,
      decision: "deny",
      reason: "Task ID does not exist.",
    });
    return { ok: false, status: 404, error: "Task not found." };
  }

  const grants = await listResourceGrants("task", taskId);
  const decision = authorizeResourceAccess(
    actor,
    {
      ownerId: row.owner_id,
      visibility: row.visibility,
      department: row.department,
    },
    requiredPermission,
    grants
  );

  if (!decision.allowed) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "task.access_denied",
      resourceType: "task",
      resourceId: taskId,
      decision: "deny",
      reason: decision.reason,
      metadata: { requiredPermission, rule: decision.rule },
    });
    return { ok: false, status: 403, error: decision.reason };
  }

  const [eventsRes, reservations] = await Promise.all([
    dbQuery<DbTaskEventRow>(
      `SELECT te.*, e.display_name AS actor_name
       FROM task_events te
       LEFT JOIN employees e ON e.id = te.actor_id
       WHERE te.task_id = $1
       ORDER BY te.created_at ASC, te.id ASC`,
      [taskId]
    ),
    listTaskReservations(taskId, 30),
  ]);

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action:
      requiredPermission === "read" ? "task.read" : `task.${requiredPermission}`,
    resourceType: "task",
    resourceId: taskId,
    decision: "allow",
    reason: decision.reason,
  });

  return {
    ok: true,
    data: {
      task: mapTaskRow(row),
      events: eventsRes.rows.map(mapTaskEventRow),
      reservations,
    },
    grants,
  };
}

export async function updateTask(
  actor: AuthenticatedEmployee,
  taskId: string,
  updates: {
    title?: string;
    description?: string;
    status?: TaskStatus;
    visibility?: ResourceVisibility;
    department?: string | null;
    projectId?: string | null;
    dueDate?: string | null;
  }
): Promise<
  RepoAccessResult<{ task: TaskRecord; events: TaskEventRecord[] }>
> {
  const requiredPerm: GrantPermission =
    updates.visibility !== undefined ? "admin" : "write";
  const auth = await getAuthorizedTask(actor, taskId, requiredPerm);
  if (!auth.ok) return auth;

  const current = auth.data.task;
  const nextTitle = updates.title?.trim() || current.title;
  const nextDesc =
    updates.description !== undefined ? updates.description.trim() : current.description;
  const nextStatus = updates.status ?? current.status;
  const nextVisibility = updates.visibility ?? current.visibility;
  const nextDepartment =
    nextVisibility === "department"
      ? updates.department?.trim() || current.department || actor.department
      : null;

  let nextProjectId = current.projectId;
  let nextProjectName = current.projectName ?? null;
  if (updates.projectId !== undefined) {
    if (!updates.projectId) {
      nextProjectId = null;
      nextProjectName = null;
    } else {
      const projCheck = await verifyProjectWriteAccess(actor, updates.projectId);
      if (!projCheck.ok) return projCheck;
      nextProjectId = updates.projectId;
      nextProjectName = projCheck.name;
    }
  }

  let nextDueDate = current.dueDate;
  if (updates.dueDate !== undefined) {
    if (!updates.dueDate) {
      nextDueDate = null;
    } else {
      const ms = Date.parse(updates.dueDate);
      if (Number.isFinite(ms)) {
        nextDueDate = new Date(ms).toISOString();
      }
    }
  }

  const completedAtExpr =
    nextStatus === "completed" || nextStatus === "cancelled" || nextStatus === "failed"
      ? current.completedAt ?? new Date().toISOString()
      : null;

  const updatedRes = await dbQuery<DbTaskRow>(
    `UPDATE tasks
     SET title = $2,
         description = $3,
         status = $4,
         visibility = $5,
         department = $6,
         project_id = $7,
         due_date = $8::timestamptz,
         completed_at = $9::timestamptz,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      taskId,
      nextTitle.slice(0, 200),
      nextDesc,
      nextStatus,
      nextVisibility,
      nextDepartment,
      nextProjectId,
      nextDueDate,
      completedAtExpr,
    ]
  );

  const evtType =
    updates.status && updates.status !== current.status
      ? "status_changed"
      : "updated";
  const evtRes = await dbQuery<DbTaskEventRow>(
    `INSERT INTO task_events (task_id, actor_id, event_type, payload)
     VALUES ($1,$2,$3,$4::jsonb)
     RETURNING *`,
    [
      taskId,
      actor.id,
      evtType,
      JSON.stringify({
        previousStatus: current.status,
        nextStatus,
        visibility: nextVisibility,
      }),
    ]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "task.updated",
    resourceType: "task",
    resourceId: taskId,
    decision: "allow",
    reason: `Updated task (${evtType})`,
  });

  return {
    ok: true,
    data: {
      task: { ...mapTaskRow(updatedRes.rows[0]), ownerName: current.ownerName },
      events: [
        ...auth.data.events,
        { ...mapTaskEventRow(evtRes.rows[0]), actorName: actor.displayName },
      ],
    },
    grants: auth.grants,
  };
}

export async function appendTaskEvent(
  actor: AuthenticatedEmployee,
  taskId: string,
  input: { eventType: string; payload?: Record<string, unknown> }
): Promise<RepoAccessResult<TaskEventRecord>> {
  const auth = await getAuthorizedTask(actor, taskId, "write");
  if (!auth.ok) return auth;

  const evtRes = await dbQuery<DbTaskEventRow>(
    `INSERT INTO task_events (task_id, actor_id, event_type, payload)
     VALUES ($1,$2,$3,$4::jsonb)
     RETURNING *`,
    [taskId, actor.id, input.eventType.trim(), JSON.stringify(input.payload ?? {})]
  );

  await dbQuery(`UPDATE tasks SET updated_at = NOW() WHERE id = $1`, [taskId]);

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "task.event_added",
    resourceType: "task",
    resourceId: taskId,
    decision: "allow",
    reason: `Added task event ${input.eventType}`,
  });

  return {
    ok: true,
    data: { ...mapTaskEventRow(evtRes.rows[0]), actorName: actor.displayName },
    grants: auth.grants,
  };
}

export async function deleteTask(
  actor: AuthenticatedEmployee,
  taskId: string
): Promise<{ ok: true } | { ok: false; status: 403 | 404; error: string }> {
  const auth = await getAuthorizedTask(actor, taskId, "admin");
  if (!auth.ok) return auth;

  await dbQuery(`DELETE FROM tasks WHERE id = $1`, [taskId]);
  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "task.deleted",
    resourceType: "task",
    resourceId: taskId,
    decision: "allow",
    reason: "Deleted task.",
  });

  return { ok: true };
}
