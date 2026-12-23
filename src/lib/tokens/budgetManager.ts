import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getPgPool, dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type {
  InferenceCallKind,
  PromptRoleKey,
  TaskBudgetSnapshot,
  TokenizerSource,
} from "@/lib/prompts/types";

export type BudgetErrorCode =
  | "REQUEST_EXCEEDS_INPUT_BUDGET"
  | "BUDGET_EXHAUSTED"
  | "STEP_LIMIT_EXCEEDED"
  | "DURATION_LIMIT_EXCEEDED";

export class TokenBudgetError extends Error {
  readonly code: BudgetErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: BudgetErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "TokenBudgetError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface TokenReservationRecord {
  id: string;
  taskId: string | null;
  conversationId: string | null;
  callKind: InferenceCallKind;
  promptRole: string | null;
  promptVersion: number | null;
  reservedTokens: number;
  actualPromptTokens: number | null;
  actualCompletionTokens: number | null;
  actualTotalTokens: number | null;
  actualDurationMs: number | null;
  tokenizerSource: string;
  status: "reserved" | "reconciled" | "released";
  createdAt: string;
  reconciledAt: string | null;
}

interface DbTaskBudgetRow {
  id: string;
  max_total_tokens: number;
  used_tokens: number;
  reserved_tokens: number;
  max_steps: number;
  step_count: number;
  reserved_steps: number;
  max_duration_ms: number;
  used_duration_ms: number;
  reserved_duration_ms: number;
}

interface DbReservationRow {
  id: string;
  task_id: string | null;
  conversation_id: string | null;
  call_kind: InferenceCallKind;
  prompt_role: string | null;
  prompt_version: number | null;
  reserved_tokens: number;
  reserved_steps: number;
  reserved_duration_ms: number;
  actual_prompt_tokens: number | null;
  actual_completion_tokens: number | null;
  actual_total_tokens: number | null;
  actual_duration_ms: number | null;
  tokenizer_source: string;
  status: "reserved" | "reconciled" | "released";
  created_at: Date | string;
  reconciled_at: Date | string | null;
}

function mapTaskBudgetRow(row: DbTaskBudgetRow): TaskBudgetSnapshot {
  const remainingTokens = Math.max(
    0,
    row.max_total_tokens - row.used_tokens - row.reserved_tokens
  );
  const remainingSteps = Math.max(
    0,
    row.max_steps - row.step_count - row.reserved_steps
  );
  const remainingDurationMs = Math.max(
    0,
    row.max_duration_ms - row.used_duration_ms - row.reserved_duration_ms
  );

  return {
    taskId: row.id,
    maxTotalTokens: row.max_total_tokens,
    usedTokens: row.used_tokens,
    reservedTokens: row.reserved_tokens,
    remainingTokens,
    maxSteps: row.max_steps,
    stepCount: row.step_count,
    reservedSteps: row.reserved_steps,
    remainingSteps,
    maxDurationMs: row.max_duration_ms,
    usedDurationMs: row.used_duration_ms,
    reservedDurationMs: row.reserved_duration_ms,
    remainingDurationMs,
  };
}

export async function getTaskBudgetSnapshot(
  taskId: string
): Promise<TaskBudgetSnapshot | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbTaskBudgetRow>(
    `SELECT id, max_total_tokens, used_tokens, reserved_tokens,
            max_steps, step_count, reserved_steps,
            max_duration_ms, used_duration_ms, reserved_duration_ms
     FROM tasks WHERE id = $1 LIMIT 1`,
    [taskId]
  );
  return res.rows[0] ? mapTaskBudgetRow(res.rows[0]) : null;
}

export async function reserveBudgetBeforeDispatch(input: {
  actor: AuthenticatedEmployee;
  taskId: string | null;
  conversationId?: string | null;
  callKind: InferenceCallKind;
  promptRole: PromptRoleKey;
  promptVersion: number;
  reserveTokens: number;
  reserveDurationMs?: number;
  tokenizerSource: TokenizerSource;
}): Promise<{ reservationId: string; taskBudget: TaskBudgetSnapshot | null }> {
  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();

  const reservationId = crypto.randomUUID();
  const safeReserveTokens = Math.max(1, Math.round(input.reserveTokens));
  const safeReserveDuration = Math.max(0, Math.round(input.reserveDurationMs ?? 0));

  try {
    await client.query("BEGIN");

    let snapshot: TaskBudgetSnapshot | null = null;

    if (input.taskId) {
      // Row-level FOR UPDATE lock guarantees concurrent calls share one serialized budget view.
      const taskRes = await client.query<DbTaskBudgetRow>(
        `SELECT id, max_total_tokens, used_tokens, reserved_tokens,
                max_steps, step_count, reserved_steps,
                max_duration_ms, used_duration_ms, reserved_duration_ms
         FROM tasks
         WHERE id = $1
         FOR UPDATE`,
        [input.taskId]
      );

      const taskRow = taskRes.rows[0];
      if (!taskRow) {
        throw new TokenBudgetError(
          "BUDGET_EXHAUSTED",
          404,
          `Task "${input.taskId}" not found for budget reservation.`
        );
      }

      const projectedSteps = taskRow.step_count + taskRow.reserved_steps + 1;
      if (projectedSteps > taskRow.max_steps) {
        await client.query("ROLLBACK");
        await recordAuditEvent({
          actorId: input.actor.id,
          actorRole: input.actor.role,
          action: "task.step_limit_exceeded",
          resourceType: "task",
          resourceId: input.taskId,
          decision: "deny",
          reason: `Step limit exceeded (${taskRow.step_count} used + ${taskRow.reserved_steps} active + 1 > ${taskRow.max_steps} max).`,
        });
        throw new TokenBudgetError(
          "STEP_LIMIT_EXCEEDED",
          409,
          `Task step limit reached (${taskRow.step_count} used, ${taskRow.reserved_steps} active of ${taskRow.max_steps} max steps). Further model calls are blocked.`,
          { snapshot: mapTaskBudgetRow(taskRow) }
        );
      }

      const activeDuration = taskRow.used_duration_ms + taskRow.reserved_duration_ms;
      if (activeDuration >= taskRow.max_duration_ms) {
        await client.query("ROLLBACK");
        await recordAuditEvent({
          actorId: input.actor.id,
          actorRole: input.actor.role,
          action: "task.duration_limit_exceeded",
          resourceType: "task",
          resourceId: input.taskId,
          decision: "deny",
          reason: `Duration limit reached (${activeDuration}ms >= ${taskRow.max_duration_ms}ms).`,
        });
        throw new TokenBudgetError(
          "DURATION_LIMIT_EXCEEDED",
          409,
          `Task execution duration budget exhausted (${activeDuration}ms of ${taskRow.max_duration_ms}ms max). Further model calls are blocked.`,
          { snapshot: mapTaskBudgetRow(taskRow) }
        );
      }

      const committedTokens = taskRow.used_tokens + taskRow.reserved_tokens;
      const projectedTokens = committedTokens + safeReserveTokens;
      if (projectedTokens > taskRow.max_total_tokens) {
        await client.query("ROLLBACK");
        await recordAuditEvent({
          actorId: input.actor.id,
          actorRole: input.actor.role,
          action: "task.token_budget_exhausted",
          resourceType: "task",
          resourceId: input.taskId,
          decision: "deny",
          reason: `Insufficient task token budget: need ${safeReserveTokens}, only ${Math.max(
            0,
            taskRow.max_total_tokens - committedTokens
          )} remaining of ${taskRow.max_total_tokens}.`,
        });
        throw new TokenBudgetError(
          "BUDGET_EXHAUSTED",
          409,
          `Task token budget exhausted: call requires reserving ${safeReserveTokens} tokens (${committedTokens}/${taskRow.max_total_tokens} already used or reserved).`,
          { snapshot: mapTaskBudgetRow(taskRow), requiredReserveTokens: safeReserveTokens }
        );
      }

      const updatedTask = await client.query<DbTaskBudgetRow>(
        `UPDATE tasks
         SET reserved_tokens = reserved_tokens + $2,
             reserved_steps = reserved_steps + 1,
             reserved_duration_ms = reserved_duration_ms + $3,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, max_total_tokens, used_tokens, reserved_tokens,
                   max_steps, step_count, reserved_steps,
                   max_duration_ms, used_duration_ms, reserved_duration_ms`,
        [input.taskId, safeReserveTokens, safeReserveDuration]
      );
      snapshot = mapTaskBudgetRow(updatedTask.rows[0]);
    }

    await client.query(
      `INSERT INTO token_reservations (
         id, task_id, conversation_id, actor_id, call_kind,
         prompt_role, prompt_version, reserved_tokens, reserved_steps,
         reserved_duration_ms, tokenizer_source, status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10,'reserved')`,
      [
        reservationId,
        input.taskId,
        input.conversationId ?? null,
        input.actor.id,
        input.callKind,
        input.promptRole,
        input.promptVersion,
        safeReserveTokens,
        safeReserveDuration,
        input.tokenizerSource,
      ]
    );

    await client.query("COMMIT");
    return { reservationId, taskBudget: snapshot };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Already rolled back
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function reconcileTaskReservation(input: {
  reservationId: string;
  actorId: string;
  actualPromptTokens: number | null;
  actualCompletionTokens: number | null;
  actualTotalTokens: number | null;
  actualDurationMs: number | null;
  fallbackTokensOnPartialRun?: number;
  outcome: "completed" | "cancelled" | "failed" | "released_unstarted";
}): Promise<TaskBudgetSnapshot | null> {
  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const resRow = await client.query<DbReservationRow>(
      `SELECT * FROM token_reservations WHERE id = $1 FOR UPDATE`,
      [input.reservationId]
    );
    const reservation = resRow.rows[0];
    if (!reservation || reservation.status !== "reserved") {
      await client.query("COMMIT");
      return reservation?.task_id
        ? getTaskBudgetSnapshot(reservation.task_id)
        : null;
    }

    const isUnstartedRelease = input.outcome === "released_unstarted";
    const resolvedTotal = isUnstartedRelease
      ? 0
      : input.actualTotalTokens ??
        (input.actualPromptTokens !== null || input.actualCompletionTokens !== null
          ? (input.actualPromptTokens ?? 0) + (input.actualCompletionTokens ?? 0)
          : input.fallbackTokensOnPartialRun ?? 0);

    const stepIncrement = isUnstartedRelease ? 0 : 1;
    const billedDuration = isUnstartedRelease
      ? 0
      : Math.max(0, Math.round(input.actualDurationMs ?? 0));
    const nextStatus = isUnstartedRelease ? "released" : "reconciled";

    await client.query(
      `UPDATE token_reservations
       SET actual_prompt_tokens = $2,
           actual_completion_tokens = $3,
           actual_total_tokens = $4,
           actual_duration_ms = $5,
           status = $6,
           reconciled_at = NOW()
       WHERE id = $1`,
      [
        input.reservationId,
        input.actualPromptTokens,
        input.actualCompletionTokens,
        resolvedTotal,
        billedDuration,
        nextStatus,
      ]
    );

    let snapshot: TaskBudgetSnapshot | null = null;
    if (reservation.task_id) {
      const updatedTask = await client.query<DbTaskBudgetRow>(
        `UPDATE tasks
         SET reserved_tokens = GREATEST(0, reserved_tokens - $2),
             used_tokens = used_tokens + $3,
             reserved_steps = GREATEST(0, reserved_steps - $4),
             step_count = step_count + $5,
             reserved_duration_ms = GREATEST(0, reserved_duration_ms - $6),
             used_duration_ms = used_duration_ms + $7,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, max_total_tokens, used_tokens, reserved_tokens,
                   max_steps, step_count, reserved_steps,
                   max_duration_ms, used_duration_ms, reserved_duration_ms`,
        [
          reservation.task_id,
          reservation.reserved_tokens,
          Math.max(0, resolvedTotal),
          reservation.reserved_steps,
          stepIncrement,
          reservation.reserved_duration_ms,
          billedDuration,
        ]
      );
      snapshot = updatedTask.rows[0]
        ? mapTaskBudgetRow(updatedTask.rows[0])
        : null;

      await client.query(
        `INSERT INTO task_events (task_id, actor_id, event_type, payload)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [
          reservation.task_id,
          input.actorId,
          isUnstartedRelease ? "budget_released" : "budget_reconciled",
          JSON.stringify({
            reservationId: input.reservationId,
            callKind: reservation.call_kind,
            promptRole: reservation.prompt_role,
            promptVersion: reservation.prompt_version,
            reservedTokens: reservation.reserved_tokens,
            actualPromptTokens: input.actualPromptTokens,
            actualCompletionTokens: input.actualCompletionTokens,
            billedTotalTokens: resolvedTotal,
            durationMs: billedDuration,
            outcome: input.outcome,
          }),
        ]
      );
    }

    await client.query("COMMIT");
    return snapshot;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function listTaskReservations(
  taskId: string,
  limit = 30
): Promise<TokenReservationRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbReservationRow>(
    `SELECT *
     FROM token_reservations
     WHERE task_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [taskId, limit]
  );

  return res.rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    callKind: row.call_kind,
    promptRole: row.prompt_role,
    promptVersion: row.prompt_version,
    reservedTokens: row.reserved_tokens,
    actualPromptTokens: row.actual_prompt_tokens,
    actualCompletionTokens: row.actual_completion_tokens,
    actualTotalTokens: row.actual_total_tokens,
    actualDurationMs: row.actual_duration_ms,
    tokenizerSource: row.tokenizer_source,
    status: row.status,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    reconciledAt:
      row.reconciled_at instanceof Date
        ? row.reconciled_at.toISOString()
        : row.reconciled_at
        ? String(row.reconciled_at)
        : null,
  }));
}
