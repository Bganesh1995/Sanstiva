import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { timingSafeEqualHex } from "@/lib/auth/crypto";
import type { AuthenticatedEmployee, ResourceVisibility } from "@/lib/auth/types";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { getAuthorizedConversation } from "@/lib/persistence/conversationsRepo";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { getAuthorizedTask, mapTaskRow } from "@/lib/persistence/tasksRepo";
import {
  buildTaskToolApprovalBinding,
  clampTaskBudgetLimits,
  resolveTrustedDepartmentScope,
} from "@/lib/security/guardrails";
import type { RepoAccessResult, TaskEventRecord, TaskRecord } from "@/lib/persistence/types";
import {
  checkWorkflowCompatibility,
  getWorkflowThreadByTaskId,
} from "@/lib/workflows/threadAuth";
import type { WorkflowThreadRecord } from "@/lib/workflows/types";
import { getAgentWorkerConfig } from "./config";
import { getAgentDefinitionById } from "./registry";
import { listPrivateReportDraftsForEmployee } from "./tools";
import type {
  AgentTaskJobRecord,
  AgentTaskStepRecord,
  AgentToolCallRecord,
  AgentWorkerHeartbeat,
  ReportDraftRecord,
} from "./types";

interface DbAgentJobRow {
  id: string | number;
  task_id: string;
  agent_id: string;
  requested_by: string;
  preferred_model_id: string | null;
  status: AgentTaskJobRecord["status"];
  attempt_count: number;
  max_attempts: number;
  lease_owner: string | null;
  lease_expires_at: Date | string | null;
  heartbeat_at: Date | string | null;
  available_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  error_message: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbAgentStepRow {
  id: string | number;
  task_id: string;
  job_id: string | number;
  step_number: number;
  action_kind: AgentTaskStepRecord["actionKind"];
  status: AgentTaskStepRecord["status"];
  agent_id: string;
  prompt_role: string | null;
  prompt_version: number | null;
  model_id: string | null;
  inference_run_id: string | number | null;
  decision_summary: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  duration_ms: number;
  error_message: string | null;
  created_at: Date | string;
  completed_at: Date | string | null;
}

interface DbAgentToolCallRow {
  id: string | number;
  task_id: string;
  step_id: string | number | null;
  idempotency_key: string;
  tool_name: string;
  arguments_json: Record<string, unknown>;
  status: AgentToolCallRecord["status"];
  result_json: Record<string, unknown> | null;
  deduplicated_hits: number;
  error_message: string | null;
  approved_payload_sha256?: string | null;
  approval_expires_at?: Date | string | null;
  duration_ms: number;
  created_at: Date | string;
  completed_at: Date | string | null;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function toOptIso(val: Date | string | null | undefined): string | null {
  return val instanceof Date ? val.toISOString() : val ? String(val) : null;
}

export function mapJobRow(row: DbAgentJobRow): AgentTaskJobRecord {
  return {
    id: Number(row.id),
    taskId: row.task_id,
    agentId: row.agent_id,
    requestedBy: row.requested_by,
    preferredModelId: row.preferred_model_id,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: toOptIso(row.lease_expires_at),
    heartbeatAt: toOptIso(row.heartbeat_at),
    availableAt: toIso(row.available_at),
    startedAt: toOptIso(row.started_at),
    completedAt: toOptIso(row.completed_at),
    errorMessage: row.error_message,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapStepRow(row: DbAgentStepRow): AgentTaskStepRecord {
  return {
    id: Number(row.id),
    taskId: row.task_id,
    jobId: Number(row.job_id),
    stepNumber: row.step_number,
    actionKind: row.action_kind,
    status: row.status,
    agentId: row.agent_id,
    promptRole: row.prompt_role,
    promptVersion: row.prompt_version,
    modelId: row.model_id,
    inferenceRunId:
      row.inference_run_id !== null ? Number(row.inference_run_id) : null,
    decisionSummary: row.decision_summary,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    durationMs: row.duration_ms,
    errorMessage: row.error_message,
    createdAt: toIso(row.created_at),
    completedAt: toOptIso(row.completed_at),
  };
}

export function mapToolCallRow(row: DbAgentToolCallRow): AgentToolCallRecord {
  return {
    id: Number(row.id),
    taskId: row.task_id,
    stepId: row.step_id !== null ? Number(row.step_id) : null,
    idempotencyKey: row.idempotency_key,
    toolName: row.tool_name,
    argumentsJson: row.arguments_json ?? {},
    status: row.status,
    resultJson: row.result_json ?? null,
    deduplicatedHits: row.deduplicated_hits ?? 0,
    errorMessage: row.error_message,
    approvedPayloadSha256: row.approved_payload_sha256 ?? null,
    approvalExpiresAt: toOptIso(row.approval_expires_at),
    durationMs: row.duration_ms ?? 0,
    createdAt: toIso(row.created_at),
    completedAt: toOptIso(row.completed_at),
  };
}

export async function createDurableAgentTask(
  actor: AuthenticatedEmployee,
  input: {
    title: string;
    description?: string;
    agentId: string;
    modelId?: string | null;
    visibility?: ResourceVisibility;
    department?: string | null;
    conversationId?: string | null;
    projectId?: string | null;
    dueDate?: string | null;
    approvalRequired?: boolean;
    maxTotalTokens?: number;
    maxSteps?: number;
    maxDurationMs?: number;
  }
): Promise<
  | {
      ok: true;
      task: TaskRecord;
      job: AgentTaskJobRecord;
      events: TaskEventRecord[];
    }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  await ensureDatabaseSchema();

  const agent = await getAgentDefinitionById(input.agentId);
  if (!agent || !agent.isEnabled) {
    return {
      ok: false,
      status: 400,
      error: `Agent "${input.agentId}" is not registered or is disabled.`,
    };
  }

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
    const projAccess = await getAuthorizedProject(actor, input.projectId, "write");
    if (!projAccess.ok) {
      return {
        ok: false,
        status: projAccess.status,
        error: `Cannot link unauthorized project: ${projAccess.error}`,
      };
    }
    linkedProjectName = projAccess.data.project.name;
  }

  let parsedDueDate: string | null = null;
  if (input.dueDate) {
    const ms = Date.parse(input.dueDate);
    if (!Number.isFinite(ms)) {
      return { ok: false, status: 400, error: "Invalid dueDate timestamp." };
    }
    parsedDueDate = new Date(ms).toISOString();
  }

  const workerConfig = getAgentWorkerConfig();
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
    agent.defaultBudgets
  );

  const pool = getPgPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const taskInsert = await client.query(
      `INSERT INTO tasks (
        id, owner_id, conversation_id, project_id, due_date, title, description, status, visibility,
        department, assigned_agent, model_id, execution_mode, approval_required,
        max_total_tokens, max_steps, max_duration_ms
      ) VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7,'queued',$8,$9,$10,$11,'durable_worker',$12,$13,$14,$15)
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
        agent.id,
        input.modelId?.trim() || null,
        Boolean(input.approvalRequired),
        maxTotalTokens,
        maxSteps,
        maxDurationMs,
      ]
    );

    const jobInsert = await client.query<DbAgentJobRow>(
      `INSERT INTO agent_task_jobs (
        task_id, agent_id, requested_by, preferred_model_id, status, max_attempts
      ) VALUES ($1,$2,$3,$4,'queued',$5)
      RETURNING *`,
      [
        id,
        agent.id,
        actor.id,
        input.modelId?.trim() || null,
        workerConfig.maxAttempts,
      ]
    );

    const jobRow = jobInsert.rows[0];
    const taskUpdate = await client.query(
      `UPDATE tasks SET worker_job_id = $2 WHERE id = $1 RETURNING *`,
      [id, jobRow.id]
    );

    const eventRes = await client.query<{
      id: string | number;
      task_id: string;
      actor_id: string;
      event_type: string;
      payload: Record<string, unknown>;
      created_at: Date | string;
    }>(
      `INSERT INTO task_events (task_id, actor_id, event_type, payload)
       VALUES ($1,$2,'queued',$3::jsonb)
       RETURNING *`,
      [
        id,
        actor.id,
        JSON.stringify({
          agentId: agent.id,
          promptRole: agent.promptRole,
          promptVersion: agent.promptVersion,
          jobId: Number(jobRow.id),
          approvalRequired: Boolean(input.approvalRequired),
          maxTotalTokens,
          maxSteps,
          maxDurationMs,
        }),
      ]
    );

    await client.query("COMMIT");

    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "task.agent_queued",
      resourceType: "task",
      resourceId: id,
      decision: "allow",
      reason: `Queued durable task for agent "${agent.id}" (job #${jobRow.id})`,
      metadata: {
        agentId: agent.id,
        jobId: Number(jobRow.id),
        approvalRequired: Boolean(input.approvalRequired),
      },
    });

    const ev = eventRes.rows[0];
    return {
      ok: true,
      task: {
        ...mapTaskRow(taskUpdate.rows[0] ?? taskInsert.rows[0]),
        ownerName: actor.displayName,
        projectName: linkedProjectName,
      },
      job: mapJobRow(jobRow),
      events: [
        {
          id: Number(ev.id),
          taskId: ev.task_id,
          actorId: ev.actor_id,
          actorName: actor.displayName,
          eventType: ev.event_type,
          payload: ev.payload ?? {},
          createdAt: toIso(ev.created_at),
        },
      ],
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function listTaskStepsAndToolCalls(taskId: string): Promise<{
  steps: AgentTaskStepRecord[];
  toolCalls: AgentToolCallRecord[];
}> {
  await ensureDatabaseSchema();
  const [stepsRes, toolRes] = await Promise.all([
    dbQuery<DbAgentStepRow>(
      `SELECT * FROM agent_task_steps WHERE task_id = $1 ORDER BY step_number ASC, id ASC`,
      [taskId]
    ),
    dbQuery<DbAgentToolCallRow>(
      `SELECT * FROM agent_tool_calls WHERE task_id = $1 ORDER BY id ASC`,
      [taskId]
    ),
  ]);
  return {
    steps: stepsRes.rows.map(mapStepRow),
    toolCalls: toolRes.rows.map(mapToolCallRow),
  };
}

export async function getTaskExecutionDetails(
  actor: AuthenticatedEmployee,
  taskId: string
): Promise<
  RepoAccessResult<{
    task: TaskRecord;
    job: AgentTaskJobRecord | null;
    steps: AgentTaskStepRecord[];
    toolCalls: AgentToolCallRecord[];
    drafts: ReportDraftRecord[];
    events: TaskEventRecord[];
    reservations: Awaited<
      ReturnType<typeof import("@/lib/tokens/budgetManager").listTaskReservations>
    >;
    workflowThread: WorkflowThreadRecord | null;
  }>
> {
  const base = await getAuthorizedTask(actor, taskId, "read");
  if (!base.ok) return base;

  const [jobRes, stepsRes, toolRes, drafts, rawThread] = await Promise.all([
    dbQuery<DbAgentJobRow>(
      `SELECT * FROM agent_task_jobs WHERE task_id = $1 LIMIT 1`,
      [taskId]
    ),
    dbQuery<DbAgentStepRow>(
      `SELECT * FROM agent_task_steps WHERE task_id = $1 ORDER BY step_number ASC, id ASC`,
      [taskId]
    ),
    dbQuery<DbAgentToolCallRow>(
      `SELECT * FROM agent_tool_calls WHERE task_id = $1 ORDER BY id ASC`,
      [taskId]
    ),
    listPrivateReportDraftsForEmployee(actor, taskId),
    getWorkflowThreadByTaskId(taskId),
  ]);

  const workflowThread =
    rawThread && rawThread.ownerId === base.data.task.ownerId
      ? rawThread
      : null;

  return {
    ok: true,
    data: {
      task: base.data.task,
      job: jobRes.rows[0] ? mapJobRow(jobRes.rows[0]) : null,
      steps: stepsRes.rows.map(mapStepRow),
      toolCalls: toolRes.rows.map(mapToolCallRow),
      drafts,
      events: base.data.events,
      reservations: base.data.reservations,
      workflowThread,
    },
    grants: base.grants,
  };
}

export async function approveTaskExecution(
  actor: AuthenticatedEmployee,
  taskId: string,
  expectedPayloadSha256?: string
): Promise<
  | {
      ok: true;
      data: { task: TaskRecord; job: AgentTaskJobRecord | null };
      grants: Awaited<ReturnType<typeof getAuthorizedTask>> extends infer R
        ? R extends { ok: true; grants: infer G }
          ? G
          : never
        : never;
    }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  const liveActor = await getActiveEmployeeById(actor.id);
  if (!liveActor) {
    return {
      ok: false,
      status: 403,
      error: "Employee account is inactive or missing.",
    };
  }

  const auth = await getAuthorizedTask(liveActor, taskId, "write");
  if (!auth.ok) return auth;

  if (auth.data.task.ownerId !== liveActor.id) {
    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "task.approval_denied_actor_mismatch",
      resourceType: "task",
      resourceId: taskId,
      decision: "deny",
      reason: `Task approval is restricted strictly to task owner "${auth.data.task.ownerId}".`,
    });
    return {
      ok: false,
      status: 403,
      error: "Access denied: only the owning employee can approve task actions.",
    };
  }

  if (auth.data.task.status !== "awaiting_approval") {
    return {
      ok: false,
      status: 409,
      error: `Task is currently "${auth.data.task.status}", not awaiting_approval.`,
    };
  }

  const existingThread = await getWorkflowThreadByTaskId(taskId);
  if (existingThread) {
    if (existingThread.ownerId !== auth.data.task.ownerId) {
      return {
        ok: false,
        status: 403,
        error: "Workflow thread ownership mismatch; cannot approve resume.",
      };
    }
    const compat = checkWorkflowCompatibility({ thread: existingThread });
    if (!compat.compatible) {
      return {
        ok: false,
        status: 403,
        error: compat.reason,
      };
    }
  }

  const pool = getPgPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const pendingTcRes = await client.query<DbAgentToolCallRow>(
      `SELECT * FROM agent_tool_calls
       WHERE task_id = $1 AND status = 'pending'
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [taskId]
    );
    const pendingTc = pendingTcRes.rows[0];
    if (!pendingTc) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: "No pending approval-gated tool action found for this task.",
      };
    }

    const bindingSha = buildTaskToolApprovalBinding({
      ownerId: auth.data.task.ownerId,
      taskId,
      toolName: pendingTc.tool_name,
      argumentsJson: pendingTc.arguments_json ?? {},
    });
    if (
      expectedPayloadSha256 &&
      !timingSafeEqualHex(expectedPayloadSha256.trim(), bindingSha)
    ) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 403,
        error: "Stale approval: tool call payload digest mismatch.",
      };
    }
    await client.query(
      `UPDATE agent_tool_calls
       SET approved_payload_sha256 = $2,
           approval_expires_at = NOW() + INTERVAL '10 minutes'
       WHERE id = $1`,
      [pendingTc.id, bindingSha]
    );

    const tRes = await client.query(
      `UPDATE tasks
       SET status = 'queued',
           approved_by = $2,
           approved_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status = 'awaiting_approval'
       RETURNING *`,
      [taskId, liveActor.id]
    );
    if (!tRes.rows[0]) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: "Task approval state changed concurrently.",
      };
    }

    const jRes = await client.query<DbAgentJobRow>(
      `UPDATE agent_task_jobs
       SET status = 'queued',
           available_at = NOW(),
           lease_owner = NULL,
           lease_expires_at = NULL,
           updated_at = NOW()
       WHERE task_id = $1
       RETURNING *`,
      [taskId]
    );

    await client.query(
      `INSERT INTO task_events (task_id, actor_id, event_type, payload)
       VALUES ($1,$2,'approval_granted',$3::jsonb)`,
      [
        taskId,
        liveActor.id,
        JSON.stringify({ approvedBy: liveActor.id, toolName: pendingTc.tool_name }),
      ]
    );

    await client.query("COMMIT");

    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "task.approved",
      resourceType: "task",
      resourceId: taskId,
      decision: "allow",
      reason: `Approved pending tool "${pendingTc.tool_name}" and re-queued durable job.`,
    });

    return {
      ok: true,
      data: {
        task: { ...mapTaskRow(tRes.rows[0]), ownerName: auth.data.task.ownerName },
        job: jRes.rows[0] ? mapJobRow(jRes.rows[0]) : null,
      },
      grants: auth.grants,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function cancelTaskExecution(
  actor: AuthenticatedEmployee,
  taskId: string
): Promise<
  RepoAccessResult<{ task: TaskRecord; job: AgentTaskJobRecord | null }>
> {
  const auth = await getAuthorizedTask(actor, taskId, "write");
  if (!auth.ok) return auth;

  const currentStatus = auth.data.task.status;
  if (
    currentStatus === "completed" ||
    currentStatus === "cancelled" ||
    currentStatus === "failed"
  ) {
    return {
      ok: true,
      data: {
        task: auth.data.task,
        job: null,
      },
      grants: auth.grants,
    };
  }

  const pool = getPgPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const tRes = await client.query(
      `UPDATE tasks
       SET status = 'cancelled',
           cancel_requested_at = COALESCE(cancel_requested_at, NOW()),
           completed_at = COALESCE(completed_at, NOW()),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [taskId]
    );

    const jRes = await client.query<DbAgentJobRow>(
      `UPDATE agent_task_jobs
       SET status = 'cancelled',
           lease_owner = NULL,
           lease_expires_at = NULL,
           completed_at = COALESCE(completed_at, NOW()),
           error_message = 'Cancelled by employee.',
           updated_at = NOW()
       WHERE task_id = $1
       RETURNING *`,
      [taskId]
    );

    await client.query(
      `UPDATE langgraph_workflow_threads
       SET status = 'cancelled', updated_at = NOW()
       WHERE task_id = $1 AND status NOT IN ('completed','failed','cancelled','incompatible_checkpoint')`,
      [taskId]
    );

    await client.query(
      `INSERT INTO task_events (task_id, actor_id, event_type, payload)
       VALUES ($1,$2,'cancel_requested',$3::jsonb)`,
      [
        taskId,
        actor.id,
        JSON.stringify({ previousStatus: currentStatus }),
      ]
    );

    await client.query("COMMIT");

    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "task.cancelled",
      resourceType: "task",
      resourceId: taskId,
      decision: "allow",
      reason: `Cancelled task (previous status: ${currentStatus})`,
    });

    return {
      ok: true,
      data: {
        task: { ...mapTaskRow(tRes.rows[0]), ownerName: auth.data.task.ownerName },
        job: jRes.rows[0] ? mapJobRow(jRes.rows[0]) : null,
      },
      grants: auth.grants,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function retryOrQueueExistingTask(
  actor: AuthenticatedEmployee,
  taskId: string,
  options?: { agentId?: string; preferredModelId?: string | null }
): Promise<
  RepoAccessResult<{ task: TaskRecord; job: AgentTaskJobRecord }>
> {
  const liveActor = await getActiveEmployeeById(actor.id);
  if (!liveActor) {
    return { ok: false, status: 403, error: "Employee account is inactive or missing." };
  }
  const auth = await getAuthorizedTask(liveActor, taskId, "write");
  if (!auth.ok) return auth;

  const agentId = options?.agentId?.trim() || auth.data.task.assignedAgent || "knowledge-analyst";
  const agent = await getAgentDefinitionById(agentId);
  if (!agent || !agent.isEnabled) {
    return {
      ok: false,
      status: 403,
      error: `Agent "${agentId}" is not available.`,
    };
  }

  const workerCfg = getAgentWorkerConfig();
  const pool = getPgPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const jRes = await client.query<DbAgentJobRow>(
      `INSERT INTO agent_task_jobs (
        task_id, agent_id, requested_by, preferred_model_id, status, attempt_count, max_attempts, available_at
      ) VALUES ($1,$2,$3,$4,'queued',0,$5,NOW())
      ON CONFLICT (task_id) DO UPDATE SET
        agent_id = EXCLUDED.agent_id,
        preferred_model_id = COALESCE(EXCLUDED.preferred_model_id, agent_task_jobs.preferred_model_id),
        status = 'queued',
        attempt_count = 0,
        lease_owner = NULL,
        lease_expires_at = NULL,
        available_at = NOW(),
        completed_at = NULL,
        error_message = NULL,
        updated_at = NOW()
      RETURNING *`,
      [
        taskId,
        agent.id,
        actor.id,
        options?.preferredModelId ?? auth.data.task.modelId,
        workerCfg.maxAttempts,
      ]
    );

    const tRes = await client.query(
      `UPDATE tasks
       SET status = 'queued',
           assigned_agent = $2,
           execution_mode = 'durable_worker',
           worker_job_id = $3,
           approved_by = NULL,
           approved_at = NULL,
           cancel_requested_at = NULL,
           completed_at = NULL,
           last_error = NULL,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [taskId, agent.id, jRes.rows[0].id]
    );

    await client.query(
      `INSERT INTO task_events (task_id, actor_id, event_type, payload)
       VALUES ($1,$2,'requeued',$3::jsonb)`,
      [taskId, actor.id, JSON.stringify({ agentId: agent.id })]
    );

    await client.query("COMMIT");

    return {
      ok: true,
      data: {
        task: { ...mapTaskRow(tRes.rows[0]), ownerName: auth.data.task.ownerName },
        job: mapJobRow(jRes.rows[0]),
      },
      grants: auth.grants,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function listTaskEventsAfterCursor(
  taskId: string,
  afterEventId: number
): Promise<TaskEventRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    id: string | number;
    task_id: string;
    actor_id: string;
    actor_name?: string;
    event_type: string;
    payload: Record<string, unknown>;
    created_at: Date | string;
  }>(
    `SELECT te.*, e.display_name AS actor_name
     FROM task_events te
     LEFT JOIN employees e ON e.id = te.actor_id
     WHERE te.task_id = $1 AND te.id > $2
     ORDER BY te.id ASC`,
    [taskId, afterEventId]
  );

  return res.rows.map((r) => ({
    id: Number(r.id),
    taskId: r.task_id,
    actorId: r.actor_id,
    actorName: r.actor_name,
    eventType: r.event_type,
    payload: r.payload ?? {},
    createdAt: toIso(r.created_at),
  }));
}

export async function getAgentWorkerHeartbeatStatus(): Promise<AgentWorkerHeartbeat> {
  await ensureDatabaseSchema();

  const [hbRes, countsRes, coordCountsRes] = await Promise.all([
    dbQuery<{
      worker_id: string;
      status: "idle" | "running" | "stopped";
      current_job_id: string | number | null;
      current_task_id: string | null;
      last_heartbeat_at: Date | string;
    }>(
      `SELECT worker_id, status, current_job_id, current_task_id, last_heartbeat_at
       FROM agent_worker_heartbeats
       ORDER BY last_heartbeat_at DESC
       LIMIT 1`
    ),
    dbQuery<{
      queued_cnt: string | number;
      running_cnt: string | number;
      approval_cnt: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'queued') AS queued_cnt,
         COUNT(*) FILTER (WHERE status = 'running') AS running_cnt,
         COUNT(*) FILTER (WHERE status = 'awaiting_approval') AS approval_cnt
       FROM agent_task_jobs`
    ),
    dbQuery<{
      queued_cnt: string | number;
      running_cnt: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'queued') AS queued_cnt,
         COUNT(*) FILTER (WHERE status = 'running') AS running_cnt
       FROM coordination_runs`
    ),
  ]);

  const counts = countsRes.rows[0] ?? {
    queued_cnt: 0,
    running_cnt: 0,
    approval_cnt: 0,
  };
  const coordCounts = coordCountsRes.rows[0] ?? {
    queued_cnt: 0,
    running_cnt: 0,
  };
  const hb = hbRes.rows[0];
  if (!hb) {
    return {
      workerId: null,
      status: "offline",
      currentJobId: null,
      currentTaskId: null,
      lastHeartbeatAt: null,
      stale: true,
      queuedJobs: Number(counts.queued_cnt ?? 0),
      runningJobs: Number(counts.running_cnt ?? 0),
      awaitingApprovalJobs: Number(counts.approval_cnt ?? 0),
      queuedCoordinationRuns: Number(coordCounts.queued_cnt ?? 0),
      runningCoordinationRuns: Number(coordCounts.running_cnt ?? 0),
    };
  }

  const lastAt =
    hb.last_heartbeat_at instanceof Date
      ? hb.last_heartbeat_at
      : new Date(String(hb.last_heartbeat_at));
  const stale = hb.status === "stopped" || Date.now() - lastAt.getTime() > 15_000;

  return {
    workerId: hb.worker_id,
    status: stale ? "offline" : hb.status,
    currentJobId:
      hb.current_job_id !== null ? Number(hb.current_job_id) : null,
    currentTaskId: hb.current_task_id,
    lastHeartbeatAt: lastAt.toISOString(),
    stale,
    queuedJobs: Number(counts.queued_cnt ?? 0),
    runningJobs: Number(counts.running_cnt ?? 0),
    awaitingApprovalJobs: Number(counts.approval_cnt ?? 0),
    queuedCoordinationRuns: Number(coordCounts.queued_cnt ?? 0),
    runningCoordinationRuns: Number(coordCounts.running_cnt ?? 0),
  };
}
