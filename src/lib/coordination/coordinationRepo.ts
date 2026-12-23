import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type {
  CoordinationEventRecord,
  CoordinationRunRecord,
  CoordinationSourceRef,
  CoordinationSubtaskRecord,
} from "./types";

export interface DbCoordinationRunRow {
  id: string;
  owner_id: string;
  owner_name?: string;
  prompt: string;
  model_id: string | null;
  routing_decision_id?: string | null;
  status: CoordinationRunRecord["status"];
  complexity_mode: CoordinationRunRecord["complexityMode"];
  clarification_question: string | null;
  clarification_answer: string | null;
  plan_json: Record<string, unknown>;
  validation_report: Record<string, unknown>;
  evidence_report: Record<string, unknown>;
  sources_json: CoordinationSourceRef[];
  final_answer: string | null;
  draft_id: string | null;
  max_total_tokens: number;
  used_tokens: number;
  reserved_tokens: number;
  max_steps: number;
  used_steps: number;
  max_duration_ms: number;
  attempt_count: number;
  max_attempts: number;
  lease_owner: string | null;
  lease_expires_at: Date | string | null;
  cancel_requested_at: Date | string | null;
  error_message: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
}

export interface DbCoordinationSubtaskRow {
  id: string;
  run_id: string;
  step_key: string;
  title: string;
  agent_id: string;
  depends_on: string[];
  instruction: string;
  requires_tools: boolean;
  estimated_tokens: number;
  status: CoordinationSubtaskRecord["status"];
  task_id: string | null;
  result_summary: string | null;
  evidence_json: Record<string, unknown>;
  sources_json: CoordinationSourceRef[];
  used_tokens: number;
  duration_ms: number;
  error_message: string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
}

interface DbCoordinationEventRow {
  id: string | number;
  run_id: string;
  actor_id: string | null;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: Date | string;
}

const toIso = (val: Date | string): string =>
  val instanceof Date ? val.toISOString() : String(val);

const toOptIso = (val: Date | string | null | undefined): string | null =>
  val instanceof Date ? val.toISOString() : val ? String(val) : null;

export function mapCoordinationRunRow(
  row: DbCoordinationRunRow
): CoordinationRunRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    prompt: row.prompt,
    modelId: row.model_id,
    routingDecisionId: row.routing_decision_id ?? null,
    status: row.status,
    complexityMode: row.complexity_mode,
    clarificationQuestion: row.clarification_question,
    clarificationAnswer: row.clarification_answer,
    planJson: row.plan_json ?? {},
    validationReport: row.validation_report ?? {},
    evidenceReport: row.evidence_report ?? {},
    sourcesJson: Array.isArray(row.sources_json) ? row.sources_json : [],
    finalAnswer: row.final_answer,
    draftId: row.draft_id,
    maxTotalTokens: row.max_total_tokens,
    usedTokens: row.used_tokens,
    reservedTokens: row.reserved_tokens,
    maxSteps: row.max_steps,
    usedSteps: row.used_steps,
    maxDurationMs: row.max_duration_ms,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: toOptIso(row.lease_expires_at),
    cancelRequestedAt: toOptIso(row.cancel_requested_at),
    errorMessage: row.error_message,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    startedAt: toOptIso(row.started_at),
    completedAt: toOptIso(row.completed_at),
  };
}

export function mapCoordinationSubtaskRow(
  row: DbCoordinationSubtaskRow
): CoordinationSubtaskRecord {
  return {
    id: row.id,
    runId: row.run_id,
    stepKey: row.step_key,
    title: row.title,
    agentId: row.agent_id,
    dependsOn: Array.isArray(row.depends_on) ? row.depends_on : [],
    instruction: row.instruction,
    requiresTools: Boolean(row.requires_tools),
    estimatedTokens: row.estimated_tokens,
    status: row.status,
    taskId: row.task_id,
    resultSummary: row.result_summary,
    evidenceJson: row.evidence_json ?? {},
    sourcesJson: Array.isArray(row.sources_json) ? row.sources_json : [],
    usedTokens: row.used_tokens ?? 0,
    durationMs: row.duration_ms ?? 0,
    errorMessage: row.error_message,
    startedAt: toOptIso(row.started_at),
    completedAt: toOptIso(row.completed_at),
  };
}

export function mapCoordinationEventRow(
  row: DbCoordinationEventRow
): CoordinationEventRecord {
  return {
    id: Number(row.id),
    runId: row.run_id,
    actorId: row.actor_id,
    eventType: row.event_type,
    payload: row.payload ?? {},
    createdAt: toIso(row.created_at),
  };
}

export async function appendCoordinationEvent(input: {
  runId: string;
  actorId: string | null;
  eventType: string;
  payload?: Record<string, unknown>;
}): Promise<CoordinationEventRecord> {
  const res = await dbQuery<DbCoordinationEventRow>(
    `INSERT INTO coordination_events (run_id, actor_id, event_type, payload)
     VALUES ($1,$2,$3,$4::jsonb)
     RETURNING *`,
    [
      input.runId,
      input.actorId,
      input.eventType,
      JSON.stringify(input.payload ?? {}),
    ]
  );
  return mapCoordinationEventRow(res.rows[0]);
}

export async function listCoordinationRunsForEmployee(
  actor: AuthenticatedEmployee
): Promise<CoordinationRunRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbCoordinationRunRow>(
    `SELECT cr.*, e.display_name AS owner_name
     FROM coordination_runs cr
     LEFT JOIN employees e ON e.id = cr.owner_id
     WHERE cr.owner_id = $1
     ORDER BY cr.created_at DESC
     LIMIT 30`,
    [actor.id]
  );
  return res.rows.map(mapCoordinationRunRow);
}

export async function getAuthorizedCoordinationRun(
  actor: AuthenticatedEmployee,
  runId: string
): Promise<
  | {
      ok: true;
      run: CoordinationRunRecord;
      subtasks: CoordinationSubtaskRecord[];
      events: CoordinationEventRecord[];
    }
  | { ok: false; status: 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbCoordinationRunRow>(
    `SELECT cr.*, e.display_name AS owner_name
     FROM coordination_runs cr
     LEFT JOIN employees e ON e.id = cr.owner_id
     WHERE cr.id = $1
     LIMIT 1`,
    [runId]
  );
  const row = res.rows[0];
  if (!row) {
    return { ok: false, status: 404, error: "Coordination run not found." };
  }

  if (row.owner_id !== actor.id) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "coordination.access_denied",
      resourceType: "task",
      resourceId: runId,
      decision: "deny",
      reason: `Employee "${actor.id}" is not the owner of coordination run "${runId}".`,
    });
    return {
      ok: false,
      status: 403,
      error: "Access denied: coordination requests are strictly isolated per requesting employee.",
    };
  }

  const [subRes, evtRes] = await Promise.all([
    dbQuery<DbCoordinationSubtaskRow>(
      `SELECT * FROM coordination_subtasks WHERE run_id = $1 ORDER BY id ASC`,
      [runId]
    ),
    dbQuery<DbCoordinationEventRow>(
      `SELECT * FROM coordination_events WHERE run_id = $1 ORDER BY id ASC LIMIT 200`,
      [runId]
    ),
  ]);

  return {
    ok: true,
    run: mapCoordinationRunRow(row),
    subtasks: subRes.rows.map(mapCoordinationSubtaskRow),
    events: evtRes.rows.map(mapCoordinationEventRow),
  };
}

export async function listCoordinationEventsAfterCursor(
  runId: string,
  afterId: number
): Promise<CoordinationEventRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbCoordinationEventRow>(
    `SELECT * FROM coordination_events
     WHERE run_id = $1 AND id > $2
     ORDER BY id ASC
     LIMIT 100`,
    [runId, afterId]
  );
  return res.rows.map(mapCoordinationEventRow);
}
