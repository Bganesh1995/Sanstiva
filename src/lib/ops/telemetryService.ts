import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getSchedulerRuntimeStatus } from "@/lib/inference";
import { listModelRegistryWithRuntimeState } from "@/lib/models/registryService";
import { getAgentWorkerHeartbeatStatus } from "@/lib/agents/tasksQueueRepo";
import { getWorkerHeartbeatStatus } from "@/lib/documents/documentsRepo";
import { getLogRetentionPolicy, redactSecretsFromText } from "./logging";

export type TelemetryWindow = "1h" | "24h" | "7d" | "30d";

const WINDOW_HOURS: Record<TelemetryWindow, number> = {
  "1h": 1,
  "24h": 24,
  "7d": 168,
  "30d": 720,
};

export function parseTelemetryWindow(raw: string | null): TelemetryWindow {
  if (raw === "1h" || raw === "24h" || raw === "7d" || raw === "30d") {
    return raw;
  }
  return "24h";
}

export async function getAdminOperationsTelemetry(
  windowKey: TelemetryWindow = "24h",
  signal?: AbortSignal
) {
  await ensureDatabaseSchema();
  const hours = WINDOW_HOURS[windowKey];

  const [
    modelState,
    agentWorker,
    docWorker,
    taskCountsRes,
    coordCountsRes,
    docCountsRes,
    approvalCountsRes,
    latencyRes,
    tokensByKindRes,
    recentFailuresRes,
    retentionRes,
  ] = await Promise.all([
    listModelRegistryWithRuntimeState(signal),
    getAgentWorkerHeartbeatStatus(),
    getWorkerHeartbeatStatus(),
    dbQuery<{
      total: string;
      queued: string;
      running: string;
      awaiting_approval: string;
      completed: string;
      failed: string;
      cancelled: string;
      overdue_active: string;
    }>(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE status = 'queued') AS queued,
         COUNT(*) FILTER (WHERE status = 'running') AS running,
         COUNT(*) FILTER (WHERE status = 'awaiting_approval') AS awaiting_approval,
         COUNT(*) FILTER (WHERE status = 'completed') AS completed,
         COUNT(*) FILTER (WHERE status = 'failed') AS failed,
         COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled,
         COUNT(*) FILTER (WHERE due_date IS NOT NULL AND due_date < NOW() AND status NOT IN ('completed','cancelled')) AS overdue_active
       FROM tasks
       WHERE created_at >= NOW() - ($1::int * INTERVAL '1 hour')`,
      [hours]
    ),
    dbQuery<{
      total: string;
      planning: string;
      awaiting_clarification: string;
      queued: string;
      running: string;
      completed: string;
      failed: string;
      cancelled: string;
    }>(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE status = 'planning') AS planning,
         COUNT(*) FILTER (WHERE status = 'awaiting_clarification') AS awaiting_clarification,
         COUNT(*) FILTER (WHERE status = 'queued') AS queued,
         COUNT(*) FILTER (WHERE status = 'running') AS running,
         COUNT(*) FILTER (WHERE status = 'completed') AS completed,
         COUNT(*) FILTER (WHERE status = 'failed') AS failed,
         COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled
       FROM coordination_runs
       WHERE created_at >= NOW() - ($1::int * INTERVAL '1 hour')`,
      [hours]
    ),
    dbQuery<{
      pending: string;
      processing: string;
      indexed: string;
      failed: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending') AS pending,
         COUNT(*) FILTER (WHERE status = 'processing') AS processing,
         COUNT(*) FILTER (WHERE status = 'indexed') AS indexed,
         COUNT(*) FILTER (WHERE status = 'failed') AS failed
       FROM documents`
    ),
    dbQuery<{
      pending: string;
      approved: string;
      executed: string;
      rejected: string;
      expired: string;
      failed: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending_approval') AS pending,
         COUNT(*) FILTER (WHERE status = 'approved') AS approved,
         COUNT(*) FILTER (WHERE status = 'executed') AS executed,
         COUNT(*) FILTER (WHERE status = 'rejected') AS rejected,
         COUNT(*) FILTER (WHERE status = 'expired') AS expired,
         COUNT(*) FILTER (WHERE status = 'failed') AS failed
       FROM action_approvals`
    ),
    dbQuery<{
      total_calls: string;
      completed_calls: string;
      failed_calls: string;
      overloaded_calls: string;
      timed_out_calls: string;
      avg_queue_ms: string | null;
      p50_duration_ms: string | null;
      p95_duration_ms: string | null;
      p99_duration_ms: string | null;
      p50_ttft_ms: string | null;
      total_prompt_tokens: string;
      total_completion_tokens: string;
      total_tokens: string;
    }>(
      `SELECT
         COUNT(*) AS total_calls,
         COUNT(*) FILTER (WHERE status = 'completed') AS completed_calls,
         COUNT(*) FILTER (WHERE status = 'failed') AS failed_calls,
         COUNT(*) FILTER (WHERE status = 'overloaded') AS overloaded_calls,
         COUNT(*) FILTER (WHERE status = 'timed_out') AS timed_out_calls,
         ROUND(AVG(queue_time_ms)) AS avg_queue_ms,
         ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY generation_duration_ms) FILTER (WHERE status = 'completed' AND generation_duration_ms IS NOT NULL)) AS p50_duration_ms,
         ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY generation_duration_ms) FILTER (WHERE status = 'completed' AND generation_duration_ms IS NOT NULL)) AS p95_duration_ms,
         ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY generation_duration_ms) FILTER (WHERE status = 'completed' AND generation_duration_ms IS NOT NULL)) AS p99_duration_ms,
         ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE status = 'completed' AND ttft_ms IS NOT NULL)) AS p50_ttft_ms,
         COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
         COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
         COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM inference_runs
       WHERE created_at >= NOW() - ($1::int * INTERVAL '1 hour')`,
      [hours]
    ),
    dbQuery<{
      call_kind: string;
      calls: string;
      total_tokens: string;
    }>(
      `SELECT
         call_kind,
         COUNT(*) AS calls,
         COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM inference_runs
       WHERE created_at >= NOW() - ($1::int * INTERVAL '1 hour')
       GROUP BY call_kind
       ORDER BY total_tokens DESC, calls DESC`,
      [hours]
    ),
    dbQuery<{
      source: string;
      id: string;
      status: string;
      message: string | null;
      created_at: Date | string;
    }>(
      `SELECT source, id, status, message, created_at FROM (
         SELECT 'inference' AS source, id::text AS id, status, error_message AS message, created_at
         FROM inference_runs
         WHERE status IN ('failed','overloaded','timed_out')
         UNION ALL
         SELECT 'task' AS source, id, status, last_error AS message, updated_at AS created_at
         FROM tasks
         WHERE status = 'failed'
         UNION ALL
         SELECT 'coordination' AS source, id, status, error_message AS message, updated_at AS created_at
         FROM coordination_runs
         WHERE status = 'failed'
         UNION ALL
         SELECT 'audit_deny' AS source, id::text AS id, action AS status, reason AS message, created_at
         FROM audit_records
         WHERE decision IN ('deny','error')
       ) sub
       ORDER BY created_at DESC
       LIMIT 25`
    ),
    dbQuery<{
      id: string;
      actor_id: string | null;
      deleted_counts_json: Record<string, unknown>;
      created_at: Date | string;
    }>(
      `SELECT id, actor_id, deleted_counts_json, created_at
       FROM log_retention_runs
       ORDER BY created_at DESC
       LIMIT 5`
    ),
  ]);

  const tc = taskCountsRes.rows[0];
  const cc = coordCountsRes.rows[0];
  const dc = docCountsRes.rows[0];
  const ac = approvalCountsRes.rows[0];
  const lat = latencyRes.rows[0];
  const scheduler = getSchedulerRuntimeStatus();

  const taskFinished = Number(tc.completed) + Number(tc.failed);
  const taskSuccessRatePct =
    taskFinished > 0
      ? Math.round((Number(tc.completed) / taskFinished) * 1000) / 10
      : null;

  const coordFinished = Number(cc.completed) + Number(cc.failed);
  const coordinationSuccessRatePct =
    coordFinished > 0
      ? Math.round((Number(cc.completed) / coordFinished) * 1000) / 10
      : null;

  return {
    window: windowKey,
    generatedAt: new Date().toISOString(),
    queues: {
      inferenceScheduler: scheduler,
      agentWorker,
      documentWorker: docWorker,
      tasks: {
        queued: Number(tc.queued),
        running: Number(tc.running),
        awaitingApproval: Number(tc.awaiting_approval),
        overdueActive: Number(tc.overdue_active),
      },
      coordination: {
        planning: Number(cc.planning),
        awaitingClarification: Number(cc.awaiting_clarification),
        queued: Number(cc.queued),
        running: Number(cc.running),
      },
      documents: {
        pending: Number(dc.pending),
        processing: Number(dc.processing),
        indexed: Number(dc.indexed),
        failed: Number(dc.failed),
      },
      controlledApprovals: {
        pendingApproval: Number(ac.pending),
        approved: Number(ac.approved),
        executed: Number(ac.executed),
        rejected: Number(ac.rejected),
        expired: Number(ac.expired),
        failed: Number(ac.failed),
      },
    },
    modelHealth: {
      readiness: modelState.readiness,
      models: modelState.models.map((m) => ({
        id: m.id,
        loaded: m.loaded,
        healthy: m.healthy,
        benchmarked: m.benchmarked,
        configuredContextLimit: m.configuredContextLimit,
        toolCalling: m.capabilities.toolCalling.status,
        structuredOutput: m.capabilities.structuredOutput.status,
      })),
    },
    latency: {
      totalCalls: Number(lat.total_calls),
      completedCalls: Number(lat.completed_calls),
      failedCalls: Number(lat.failed_calls),
      overloadedCalls: Number(lat.overloaded_calls),
      timedOutCalls: Number(lat.timed_out_calls),
      avgQueueTimeMs: lat.avg_queue_ms !== null ? Number(lat.avg_queue_ms) : null,
      p50DurationMs: lat.p50_duration_ms !== null ? Number(lat.p50_duration_ms) : null,
      p95DurationMs: lat.p95_duration_ms !== null ? Number(lat.p95_duration_ms) : null,
      p99DurationMs: lat.p99_duration_ms !== null ? Number(lat.p99_duration_ms) : null,
      p50TtftMs: lat.p50_ttft_ms !== null ? Number(lat.p50_ttft_ms) : null,
    },
    taskSuccess: {
      tasksTotal: Number(tc.total),
      tasksCompleted: Number(tc.completed),
      tasksFailed: Number(tc.failed),
      tasksCancelled: Number(tc.cancelled),
      taskSuccessRatePct,
      coordinationTotal: Number(cc.total),
      coordinationCompleted: Number(cc.completed),
      coordinationFailed: Number(cc.failed),
      coordinationCancelled: Number(cc.cancelled),
      coordinationSuccessRatePct,
    },
    tokenUsage: {
      promptTokens: Number(lat.total_prompt_tokens),
      completionTokens: Number(lat.total_completion_tokens),
      totalTokens: Number(lat.total_tokens),
      byCallKind: tokensByKindRes.rows.map((r) => ({
        callKind: r.call_kind,
        calls: Number(r.calls),
        totalTokens: Number(r.total_tokens),
      })),
    },
    recentFailures: recentFailuresRes.rows.map((f) => ({
      source: f.source,
      id: f.id,
      status: f.status,
      message: redactSecretsFromText(f.message, 240),
      createdAt:
        f.created_at instanceof Date
          ? f.created_at.toISOString()
          : String(f.created_at),
    })),
    logRetention: {
      policy: getLogRetentionPolicy(),
      recentRuns: retentionRes.rows.map((r) => ({
        id: Number(r.id),
        actorId: r.actor_id,
        deletedCounts: r.deleted_counts_json,
        createdAt:
          r.created_at instanceof Date
            ? r.created_at.toISOString()
            : String(r.created_at),
      })),
    },
  };
}
