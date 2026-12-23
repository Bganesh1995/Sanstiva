import os from "os";
import { validateServerConfig } from "@/lib/config";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAgentWorkerConfig } from "./config";
import {
  executeClaimedAgentJob,
  TaskCancelledError,
  TransientExecutionError,
  type ClaimedAgentJob,
} from "./executor";
import { executeProjectReportLangGraphJob } from "@/lib/workflows/projectReportGraph";
import {
  getPilotWorkflowRollout,
  isActorInPilotScope,
} from "@/lib/workflows/pilotRepo";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import {
  mapCoordinationRunRow,
  type DbCoordinationRunRow,
} from "@/lib/coordination/coordinationRepo";
import { executeClaimedCoordinationRun } from "@/lib/coordination/coordinatorEngine";
import type { CoordinationRunRecord } from "@/lib/coordination/types";
import { mapJobRow as mapBenchmarkJobRow } from "@/lib/benchmarks/benchmarksRepo";
import { executeClaimedBenchmarkJob } from "@/lib/benchmarks/runner";
import type { BenchmarkJobRecord } from "@/lib/benchmarks/types";
import {
  claimNextOptimizationRun,
  executeClaimedOptimizationRun,
  recoverExpiredOptimizationLeases,
} from "@/lib/improvement/improvementEngine";
import {
  claimNextCodingJob,
  finalizeCodingQueueState,
  recoverExpiredCodingLeases,
  renewCodingJobLease,
} from "@/lib/coding/codingRepo";
import { executeCodingLangGraphJob } from "@/lib/coding/codingGraph";
import { sanitizeTaskLogReason } from "@/lib/security/guardrails";

interface RawClaimRow {
  id: string | number;
  task_id: string;
  agent_id: string;
  requested_by: string;
  preferred_model_id: string | null;
  attempt_count: number;
  max_attempts: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function upsertAgentWorkerHeartbeat(input: {
  workerId: string;
  status: "idle" | "running" | "stopped";
  currentJobId: number | null;
  currentTaskId: string | null;
  currentCoordinationRunId?: string | null;
  currentBenchmarkJobId?: number | null;
}): Promise<void> {
  await dbQuery(
    `INSERT INTO agent_worker_heartbeats (
       worker_id, status, current_job_id, current_task_id, current_coordination_run_id, current_benchmark_job_id, last_heartbeat_at, metadata
     ) VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7::jsonb)
     ON CONFLICT (worker_id) DO UPDATE SET
       status = EXCLUDED.status,
       current_job_id = EXCLUDED.current_job_id,
       current_task_id = EXCLUDED.current_task_id,
       current_coordination_run_id = EXCLUDED.current_coordination_run_id,
       current_benchmark_job_id = EXCLUDED.current_benchmark_job_id,
       last_heartbeat_at = NOW(),
       metadata = EXCLUDED.metadata`,
    [
      input.workerId,
      input.status,
      input.currentJobId,
      input.currentTaskId,
      input.currentCoordinationRunId ?? null,
      input.currentBenchmarkJobId ?? null,
      JSON.stringify({ hostname: os.hostname(), pid: process.pid }),
    ]
  );
}

async function recoverExpiredLeases(): Promise<number> {
  const res = await dbQuery<{
    id: string | number;
    task_id: string;
    requested_by: string;
    status: string;
    attempt_count: number;
    max_attempts: number;
  }>(
    `UPDATE agent_task_jobs
     SET status = CASE WHEN attempt_count < max_attempts THEN 'queued' ELSE 'failed' END,
         lease_owner = NULL,
         lease_expires_at = NULL,
         available_at = NOW(),
         completed_at = CASE WHEN attempt_count < max_attempts THEN NULL ELSE NOW() END,
         error_message = 'Recovered abandoned job after worker lease expired.',
         updated_at = NOW()
     WHERE status = 'running'
       AND lease_expires_at IS NOT NULL
       AND lease_expires_at < NOW()
       AND NOT EXISTS (
         SELECT 1 FROM coordination_subtasks cs WHERE cs.task_id = agent_task_jobs.task_id
       )
     RETURNING id, task_id, requested_by, status, attempt_count, max_attempts`
  );

  for (const row of res.rows) {
    if (row.status === "queued") {
      await dbQuery(
        `UPDATE tasks SET status = 'queued', updated_at = NOW() WHERE id = $1 AND status = 'running'`,
        [row.task_id]
      );
      await dbQuery(
        `INSERT INTO task_events (task_id, actor_id, event_type, payload)
         VALUES ($1,$2,'lease_recovered',$3::jsonb)`,
        [
          row.task_id,
          row.requested_by,
          JSON.stringify({
            jobId: Number(row.id),
            attemptCount: row.attempt_count,
            maxAttempts: row.max_attempts,
          }),
        ]
      );
    } else {
      await dbQuery(
        `UPDATE tasks
         SET status = 'failed', last_error = 'Job failed after lease expiry and exhausted max retry attempts.',
             completed_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'running'`,
        [row.task_id]
      );
      await dbQuery(
        `INSERT INTO task_events (task_id, actor_id, event_type, payload)
         VALUES ($1,$2,'failed',$3::jsonb)`,
        [
          row.task_id,
          row.requested_by,
          JSON.stringify({ reason: "Abandoned lease retries exhausted" }),
        ]
      );
    }
  }

  const coordRes = await dbQuery<{
    id: string;
    owner_id: string;
    status: string;
    attempt_count: number;
    max_attempts: number;
  }>(
    `UPDATE coordination_runs
     SET status = CASE WHEN attempt_count < max_attempts THEN 'queued' ELSE 'failed' END,
         lease_owner = NULL,
         lease_expires_at = NULL,
         available_at = NOW(),
         completed_at = CASE WHEN attempt_count < max_attempts THEN NULL ELSE NOW() END,
         error_message = 'Recovered abandoned coordination run after worker lease expired.',
         updated_at = NOW()
     WHERE status = 'running'
       AND lease_expires_at IS NOT NULL
       AND lease_expires_at < NOW()
     RETURNING id, owner_id, status, attempt_count, max_attempts`
  );

  for (const c of coordRes.rows) {
    await dbQuery(
      `INSERT INTO coordination_events (run_id, actor_id, event_type, payload)
       VALUES ($1,$2,$3,$4::jsonb)`,
      [
        c.id,
        c.owner_id,
        c.status === "queued" ? "lease_recovered" : "failed",
        JSON.stringify({
          attemptCount: c.attempt_count,
          maxAttempts: c.max_attempts,
        }),
      ]
    );
  }

  const benchRes = await dbQuery<{
    id: string | number;
    profile_id: string;
    model_id: string;
    status: string;
  }>(
    `UPDATE benchmark_jobs
     SET status = CASE WHEN attempt_count < max_attempts THEN 'queued' ELSE 'failed' END,
         lease_owner = NULL,
         lease_expires_at = NULL,
         available_at = NOW(),
         completed_at = CASE WHEN attempt_count < max_attempts THEN NULL ELSE NOW() END,
         error_message = 'Recovered abandoned benchmark job after worker lease expired.',
         progress_message = 'Lease expired; recovering durable benchmark execution.',
         updated_at = NOW()
     WHERE status = 'running'
       AND lease_expires_at IS NOT NULL
       AND lease_expires_at < NOW()
     RETURNING id, profile_id, model_id, status`
  );

  for (const bj of benchRes.rows) {
    if (bj.status === "failed") {
      await dbQuery(
        `UPDATE model_capability_profiles
         SET activation_state = 'disabled', required_capabilities_passed = FALSE, updated_at = NOW()
         WHERE id = $1`,
        [bj.profile_id]
      );
      await dbQuery(
        `UPDATE model_registry SET activation_state = 'disabled', updated_at = NOW()
         WHERE id = $1 AND active_profile_id = $2`,
        [bj.model_id, bj.profile_id]
      );
    }
  }

  const codingRecovered = await recoverExpiredCodingLeases().catch(() => 0);
  const optRecovered = await recoverExpiredOptimizationLeases().catch(() => 0);

  return (
    res.rows.length +
    coordRes.rows.length +
    benchRes.rows.length +
    codingRecovered +
    optRecovered
  );
}

async function claimNextBenchmarkJob(
  workerId: string,
  leaseSeconds: number
): Promise<BenchmarkJobRecord | null> {
  const res = await dbQuery<Parameters<typeof mapBenchmarkJobRow>[0]>(
    `WITH next_bj AS (
       SELECT id
       FROM benchmark_jobs
       WHERE status = 'queued'
         AND available_at <= NOW()
         AND cancel_requested_at IS NULL
       ORDER BY available_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE benchmark_jobs bj
     SET status = 'running',
         attempt_count = attempt_count + 1,
         lease_owner = $1,
         lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
         heartbeat_at = NOW(),
         started_at = COALESCE(started_at, NOW()),
         progress_message = COALESCE(progress_message, 'Benchmark worker claimed job.'),
         updated_at = NOW()
     FROM next_bj
     WHERE bj.id = next_bj.id
     RETURNING bj.*`,
    [workerId, leaseSeconds]
  );
  return res.rows[0] ? mapBenchmarkJobRow(res.rows[0]) : null;
}

async function claimNextCoordinationRun(
  workerId: string,
  leaseSeconds: number
): Promise<CoordinationRunRecord | null> {
  const res = await dbQuery<DbCoordinationRunRow>(
    `WITH next_run AS (
       SELECT id
       FROM coordination_runs
       WHERE status = 'queued'
         AND available_at <= NOW()
         AND cancel_requested_at IS NULL
       ORDER BY available_at ASC, created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE coordination_runs cr
     SET status = 'running',
         attempt_count = attempt_count + 1,
         lease_owner = $1,
         lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
         heartbeat_at = NOW(),
         started_at = COALESCE(started_at, NOW()),
         updated_at = NOW()
     FROM next_run
     WHERE cr.id = next_run.id
     RETURNING cr.*`,
    [workerId, leaseSeconds]
  );

  const row = res.rows[0];
  if (!row) return null;

  await dbQuery(
    `INSERT INTO coordination_events (run_id, actor_id, event_type, payload)
     VALUES ($1,$2,'execution_started',$3::jsonb)`,
    [
      row.id,
      row.owner_id,
      JSON.stringify({
        workerId,
        attempt: row.attempt_count,
        maxAttempts: row.max_attempts,
      }),
    ]
  );

  return mapCoordinationRunRow(row);
}

async function claimNextAgentJob(
  workerId: string,
  leaseSeconds: number
): Promise<ClaimedAgentJob | null> {
  const res = await dbQuery<RawClaimRow>(
    `WITH next_job AS (
       SELECT j.id
       FROM agent_task_jobs j
       JOIN tasks t ON t.id = j.task_id
       WHERE j.status = 'queued'
         AND j.available_at <= NOW()
         AND t.status <> 'cancelled'
         AND t.cancel_requested_at IS NULL
       ORDER BY j.available_at ASC, j.id ASC
       FOR UPDATE OF j SKIP LOCKED
       LIMIT 1
     )
     UPDATE agent_task_jobs j
     SET status = 'running',
         attempt_count = attempt_count + 1,
         lease_owner = $1,
         lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
         heartbeat_at = NOW(),
         started_at = COALESCE(started_at, NOW()),
         updated_at = NOW()
     FROM next_job
     WHERE j.id = next_job.id
     RETURNING j.id, j.task_id, j.agent_id, j.requested_by, j.preferred_model_id,
               j.attempt_count, j.max_attempts`,
    [workerId, leaseSeconds]
  );

  const row = res.rows[0];
  if (!row) return null;

  await dbQuery(
    `UPDATE tasks
     SET status = 'running', last_error = NULL, updated_at = NOW()
     WHERE id = $1 AND status = 'queued'`,
    [row.task_id]
  );

  await dbQuery(
    `INSERT INTO task_events (task_id, actor_id, event_type, payload)
     VALUES ($1,$2,'job_started',$3::jsonb)`,
    [
      row.task_id,
      row.requested_by,
      JSON.stringify({
        jobId: Number(row.id),
        workerId,
        attempt: row.attempt_count,
        maxAttempts: row.max_attempts,
      }),
    ]
  );

  return {
    id: Number(row.id),
    taskId: row.task_id,
    agentId: row.agent_id,
    requestedBy: row.requested_by,
    preferredModelId: row.preferred_model_id,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
  };
}

export async function runAgentWorkerLoop(): Promise<void> {
  validateServerConfig();
  const workerCfg = getAgentWorkerConfig();
  await ensureDatabaseSchema();

  const workerId = `agent-worker-${os.hostname()}-${process.pid}`;
  const shutdownController = new AbortController();
  let stopping = false;

  const handleSignal = (sig: string) => {
    if (!stopping) {
      console.info(`[Sanctiva Agent Worker] Received ${sig}; stopping cleanly...`);
      stopping = true;
      shutdownController.abort(`Worker received ${sig}`);
    }
  };
  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  const initialRecovered = await recoverExpiredLeases();
  if (initialRecovered > 0) {
    console.info(
      `[Sanctiva Agent Worker] Recovered ${initialRecovered} expired lease(s) on startup.`
    );
  }

  console.info(
    `[Sanctiva Agent Worker] Ready (${workerId}). Poll=${workerCfg.pollIntervalMs}ms, Lease=${workerCfg.leaseSeconds}s, MaxAttempts=${workerCfg.maxAttempts}`
  );

  let lastHeartbeatMs = 0;

  while (!stopping) {
    try {
      const now = Date.now();
      if (now - lastHeartbeatMs >= 4000) {
        await upsertAgentWorkerHeartbeat({
          workerId,
          status: "idle",
          currentJobId: null,
          currentTaskId: null,
        });
        await recoverExpiredLeases();
        lastHeartbeatMs = now;
      }

      const job = await claimNextAgentJob(workerId, workerCfg.leaseSeconds);
      if (!job) {
        const coordRun = await claimNextCoordinationRun(workerId, workerCfg.leaseSeconds);
        if (!coordRun) {
          const benchJob = await claimNextBenchmarkJob(workerId, workerCfg.leaseSeconds);
          if (!benchJob) {
            const codingJob = await claimNextCodingJob(workerId, workerCfg.leaseSeconds);
            if (codingJob) {
              await upsertAgentWorkerHeartbeat({
                workerId,
                status: "running",
                currentJobId: null,
                currentTaskId: codingJob.taskId,
              });
              lastHeartbeatMs = Date.now();
              const renewCoding = async () => {
                const status = await renewCodingJobLease(
                  codingJob.id,
                  workerId,
                  workerCfg.leaseSeconds
                );
                if (!status.stillOwned || status.cancelRequested) {
                  throw new TaskCancelledError("Coding job cancelled or lease lost.");
                }
                await upsertAgentWorkerHeartbeat({
                  workerId,
                  status: "running",
                  currentJobId: null,
                  currentTaskId: codingJob.taskId,
                });
              };
              const codingTimer = setInterval(() => {
                void renewCoding().catch(() => undefined);
              }, Math.max(4000, Math.floor((workerCfg.leaseSeconds * 1000) / 3)));
              const codingAbort = new AbortController();
              const onStop = () => codingAbort.abort("worker shutting down");
              shutdownController.signal.addEventListener("abort", onStop, { once: true });
              try {
                await executeCodingLangGraphJob({
                  job: codingJob,
                  workerSignal: codingAbort.signal,
                  renewLease: renewCoding,
                });
              } catch (codingErr) {
                const msg =
                  codingErr instanceof Error ? codingErr.message : String(codingErr);
                await finalizeCodingQueueState({
                  jobId: codingJob.id,
                  queueStatus: "failed",
                  errorMessage: msg.slice(0, 800),
                }).catch(() => undefined);
                console.error(
                  `[Sanctiva Agent Worker] Coding job ${codingJob.id} failed:`,
                  msg
                );
              } finally {
                clearInterval(codingTimer);
                shutdownController.signal.removeEventListener("abort", onStop);
                await upsertAgentWorkerHeartbeat({
                  workerId,
                  status: "idle",
                  currentJobId: null,
                  currentTaskId: null,
                });
                lastHeartbeatMs = Date.now();
              }
              continue;
            }

            const optRun = await claimNextOptimizationRun(workerId, workerCfg.leaseSeconds);
            if (!optRun) {
              await sleep(workerCfg.pollIntervalMs);
              continue;
            }

            await upsertAgentWorkerHeartbeat({
              workerId,
              status: "running",
              currentJobId: null,
              currentTaskId: null,
            });
            lastHeartbeatMs = Date.now();

            const renewOptLease = async () => {
              await dbQuery(
                `UPDATE optimization_runs
                 SET lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
                     heartbeat_at = NOW(),
                     updated_at = NOW()
                 WHERE id = $1 AND lease_owner = $3`,
                [optRun.id, workerCfg.leaseSeconds, workerId]
              );
              await upsertAgentWorkerHeartbeat({
                workerId,
                status: "running",
                currentJobId: null,
                currentTaskId: null,
              });
            };

            const optTimer = setInterval(() => {
              void renewOptLease().catch(() => undefined);
            }, Math.max(4000, Math.floor((workerCfg.leaseSeconds * 1000) / 3)));

            try {
              await executeClaimedOptimizationRun({
                run: optRun,
                workerSignal: shutdownController.signal,
                renewLease: renewOptLease,
              });
              console.info(
                `[Sanctiva Agent Worker] Completed optimization run #${optRun.id} (proposal ${optRun.proposalId}).`
              );
            } catch (optErr) {
              console.error(
                `[Sanctiva Agent Worker] Optimization run #${optRun.id} failed:`,
                optErr instanceof Error ? optErr.message : String(optErr)
              );
            } finally {
              clearInterval(optTimer);
              await upsertAgentWorkerHeartbeat({
                workerId,
                status: "idle",
                currentJobId: null,
                currentTaskId: null,
              });
              lastHeartbeatMs = Date.now();
            }
            continue;
          }

          await upsertAgentWorkerHeartbeat({
            workerId,
            status: "running",
            currentJobId: null,
            currentTaskId: null,
            currentBenchmarkJobId: benchJob.id,
          });
          lastHeartbeatMs = Date.now();

          const renewBenchLease = async () => {
            await dbQuery(
              `UPDATE benchmark_jobs
               SET lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
                   heartbeat_at = NOW(),
                   updated_at = NOW()
               WHERE id = $1 AND lease_owner = $3`,
              [benchJob.id, workerCfg.leaseSeconds, workerId]
            );
            await upsertAgentWorkerHeartbeat({
              workerId,
              status: "running",
              currentJobId: null,
              currentTaskId: null,
              currentBenchmarkJobId: benchJob.id,
            });
          };

          const benchTimer = setInterval(() => {
            void renewBenchLease().catch(() => undefined);
          }, Math.max(4000, Math.floor((workerCfg.leaseSeconds * 1000) / 3)));

          try {
            await executeClaimedBenchmarkJob({
              job: benchJob,
              workerSignal: shutdownController.signal,
              renewLease: renewBenchLease,
            });
          } catch (benchErr) {
            const msg = benchErr instanceof Error ? benchErr.message : String(benchErr);
            const canRetry = benchJob.attemptCount < benchJob.maxAttempts && !stopping;
            if (canRetry) {
              const backoffSec = Math.min(20, 3 * Math.pow(2, benchJob.attemptCount - 1));
              await dbQuery(
                `UPDATE benchmark_jobs
                 SET status = 'queued',
                     lease_owner = NULL,
                     lease_expires_at = NULL,
                     available_at = NOW() + ($2::int * INTERVAL '1 second'),
                     error_message = $3,
                     progress_message = $4,
                     updated_at = NOW()
                 WHERE id = $1`,
                [
                  benchJob.id,
                  backoffSec,
                  msg.slice(0, 800),
                  `Retry scheduled in ${backoffSec}s (${benchJob.attemptCount}/${benchJob.maxAttempts})`,
                ]
              );
            } else {
              await dbQuery(
                `UPDATE benchmark_jobs
                 SET status = 'failed', lease_owner = NULL, lease_expires_at = NULL,
                     completed_at = NOW(), error_message = $2,
                     progress_message = $2, updated_at = NOW()
                 WHERE id = $1`,
                [benchJob.id, msg.slice(0, 800)]
              );
              await dbQuery(
                `UPDATE model_capability_profiles
                 SET activation_state = 'disabled', required_capabilities_passed = FALSE, updated_at = NOW()
                 WHERE id = $1`,
                [benchJob.profileId]
              );
              await dbQuery(
                `UPDATE model_registry SET activation_state = 'disabled', updated_at = NOW()
                 WHERE id = $1 AND active_profile_id = $2`,
                [benchJob.modelId, benchJob.profileId]
              );
            }
          } finally {
            clearInterval(benchTimer);
            await upsertAgentWorkerHeartbeat({
              workerId,
              status: "idle",
              currentJobId: null,
              currentTaskId: null,
              currentBenchmarkJobId: null,
            });
            lastHeartbeatMs = Date.now();
          }
          continue;
        }

        await upsertAgentWorkerHeartbeat({
          workerId,
          status: "running",
          currentJobId: null,
          currentTaskId: null,
          currentCoordinationRunId: coordRun.id,
        });
        lastHeartbeatMs = Date.now();

        let trackedChildTasks: string[] = [];
        const renewCoordLease = async (activeChildTaskIds?: string[]) => {
          if (activeChildTaskIds) {
            trackedChildTasks = activeChildTaskIds;
          }
          await dbQuery(
            `UPDATE coordination_runs
             SET lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
                 heartbeat_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1 AND lease_owner = $3`,
            [coordRun.id, workerCfg.leaseSeconds, workerId]
          );
          if (trackedChildTasks.length > 0) {
            await dbQuery(
              `UPDATE agent_task_jobs
               SET lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
                   heartbeat_at = NOW(),
                   updated_at = NOW()
               WHERE task_id = ANY($1::text[]) AND status = 'running'`,
              [trackedChildTasks, workerCfg.leaseSeconds]
            );
          }
          await upsertAgentWorkerHeartbeat({
            workerId,
            status: "running",
            currentJobId: null,
            currentTaskId: null,
            currentCoordinationRunId: coordRun.id,
          });
        };

        const coordTimer = setInterval(() => {
          void renewCoordLease().catch(() => undefined);
        }, Math.max(4000, Math.floor((workerCfg.leaseSeconds * 1000) / 3)));

        try {
          await executeClaimedCoordinationRun({
            run: coordRun,
            workerId,
            workerSignal: shutdownController.signal,
            renewLease: renewCoordLease,
          });
        } catch (coordErr) {
          if (coordErr instanceof TransientExecutionError) {
            const msg = coordErr.message;
            if (coordRun.attemptCount < coordRun.maxAttempts && !stopping) {
              const backoffSec = Math.min(30, 3 * Math.pow(2, coordRun.attemptCount - 1));
              await dbQuery(
                `UPDATE coordination_runs
                 SET status = 'queued',
                     lease_owner = NULL,
                     lease_expires_at = NULL,
                     available_at = NOW() + ($2::int * INTERVAL '1 second'),
                     error_message = $3,
                     updated_at = NOW()
                 WHERE id = $1`,
                [coordRun.id, backoffSec, msg.slice(0, 1000)]
              );
              await dbQuery(
                `INSERT INTO coordination_events (run_id, actor_id, event_type, payload)
                 VALUES ($1,$2,'retry_scheduled',$3::jsonb)`,
                [
                  coordRun.id,
                  coordRun.ownerId,
                  JSON.stringify({ attempt: coordRun.attemptCount, backoffSeconds: backoffSec, error: msg }),
                ]
              );
            } else {
              await dbQuery(
                `UPDATE coordination_runs
                 SET status = 'failed', lease_owner = NULL, lease_expires_at = NULL,
                     completed_at = NOW(), error_message = $2, updated_at = NOW()
                 WHERE id = $1`,
                [coordRun.id, msg.slice(0, 1000)]
              );
              await dbQuery(
                `INSERT INTO coordination_events (run_id, actor_id, event_type, payload)
                 VALUES ($1,$2,'failed',$3::jsonb)`,
                [coordRun.id, coordRun.ownerId, JSON.stringify({ error: msg, attemptsExhausted: true })]
              );
            }
          } else {
            const msg = coordErr instanceof Error ? coordErr.message : String(coordErr);
            await dbQuery(
              `UPDATE coordination_runs
               SET status = 'failed', lease_owner = NULL, lease_expires_at = NULL,
                   completed_at = NOW(), error_message = $2, updated_at = NOW()
               WHERE id = $1`,
              [coordRun.id, msg.slice(0, 1000)]
            );
            await dbQuery(
              `INSERT INTO coordination_events (run_id, actor_id, event_type, payload)
               VALUES ($1,$2,'failed',$3::jsonb)`,
              [coordRun.id, coordRun.ownerId, JSON.stringify({ error: msg })]
            );
            console.error(`[Sanctiva Agent Worker] Fatal coordination run ${coordRun.id} error:`, msg);
          }
        } finally {
          clearInterval(coordTimer);
          await upsertAgentWorkerHeartbeat({
            workerId,
            status: "idle",
            currentJobId: null,
            currentTaskId: null,
            currentCoordinationRunId: null,
          });
          lastHeartbeatMs = Date.now();
        }
        continue;
      }

      await upsertAgentWorkerHeartbeat({
        workerId,
        status: "running",
        currentJobId: job.id,
        currentTaskId: job.taskId,
      });
      lastHeartbeatMs = Date.now();

      const renewLease = async () => {
        await dbQuery(
          `UPDATE agent_task_jobs
           SET lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
               heartbeat_at = NOW(),
               updated_at = NOW()
           WHERE id = $1 AND lease_owner = $3`,
          [job.id, workerCfg.leaseSeconds, workerId]
        );
        await upsertAgentWorkerHeartbeat({
          workerId,
          status: "running",
          currentJobId: job.id,
          currentTaskId: job.taskId,
        });
      };

      const leaseTimer = setInterval(() => {
        void renewLease().catch(() => undefined);
      }, Math.max(4000, Math.floor((workerCfg.leaseSeconds * 1000) / 3)));

      try {
        const isReportAgent =
          job.agentId === "report-drafter" || job.agentId === "reporting";
        const envKillSwitch =
          (process.env.SANCTIVA_LANGGRAPH_PROJECT_REPORT_ENABLED ?? "")
            .trim()
            .toLowerCase() === "false";
        let useLangGraph = false;
        if (isReportAgent && !envKillSwitch) {
          const rollout = await getPilotWorkflowRollout("project_report_workflow").catch(
            () => null
          );
          if (rollout?.activatedAt) {
            const actor = await getActiveEmployeeById(job.requestedBy).catch(() => null);
            useLangGraph = isActorInPilotScope({
              rollout,
              actorId: job.requestedBy,
              actorDepartment: actor?.department,
            });
          } else {
            useLangGraph = workerCfg.langgraphProjectReportEnabled;
          }
        }
        if (useLangGraph) {
          await executeProjectReportLangGraphJob({
            job,
            workerSignal: shutdownController.signal,
            renewLease,
          });
        } else {
          await executeClaimedAgentJob({
            job,
            workerSignal: shutdownController.signal,
            renewLease,
          });
        }
      } catch (jobErr) {
        if (jobErr instanceof TaskCancelledError) {
          console.info(`[Sanctiva Agent Worker] Job #${job.id} cancelled.`);
        } else if (jobErr instanceof TransientExecutionError) {
          const msg = sanitizeTaskLogReason(jobErr.message, 1000);
          if (job.attemptCount < job.maxAttempts && !stopping) {
            const backoffSec = Math.min(30, 3 * Math.pow(2, job.attemptCount - 1));
            await dbQuery(
              `UPDATE agent_task_jobs
               SET status = 'queued',
                   lease_owner = NULL,
                   lease_expires_at = NULL,
                   available_at = NOW() + ($2::int * INTERVAL '1 second'),
                   error_message = $3,
                   updated_at = NOW()
               WHERE id = $1`,
              [job.id, backoffSec, msg.slice(0, 1000)]
            );
            await dbQuery(
              `UPDATE tasks SET status = 'queued', last_error = $2, updated_at = NOW() WHERE id = $1 AND status <> 'cancelled'`,
              [job.taskId, `Retry scheduled in ${backoffSec}s (${job.attemptCount}/${job.maxAttempts}): ${msg.slice(0, 500)}`]
            );
            await dbQuery(
              `INSERT INTO task_events (task_id, actor_id, event_type, payload)
               VALUES ($1,$2,'retry_scheduled',$3::jsonb)`,
              [
                job.taskId,
                job.requestedBy,
                JSON.stringify({
                  attempt: job.attemptCount,
                  maxAttempts: job.maxAttempts,
                  backoffSeconds: backoffSec,
                  error: msg,
                }),
              ]
            );
            console.warn(
              `[Sanctiva Agent Worker] Transient failure on job #${job.id}; retrying in ${backoffSec}s (${job.attemptCount}/${job.maxAttempts}): ${msg}`
            );
          } else {
            await dbQuery(
              `UPDATE agent_task_jobs
               SET status = 'failed', lease_owner = NULL, lease_expires_at = NULL,
                   completed_at = NOW(), error_message = $2, updated_at = NOW()
               WHERE id = $1`,
              [job.id, msg.slice(0, 1000)]
            );
            await dbQuery(
              `UPDATE tasks
               SET status = 'failed', last_error = $2, completed_at = NOW(), updated_at = NOW()
               WHERE id = $1 AND status <> 'cancelled'`,
              [job.taskId, msg.slice(0, 1000)]
            );
            await dbQuery(
              `INSERT INTO task_events (task_id, actor_id, event_type, payload)
               VALUES ($1,$2,'failed',$3::jsonb)`,
              [job.taskId, job.requestedBy, JSON.stringify({ error: msg, attemptsExhausted: true })]
            );
          }
        } else {
          const msg = sanitizeTaskLogReason(
            jobErr instanceof Error ? jobErr.message : String(jobErr),
            1000
          );
          await dbQuery(
            `UPDATE agent_task_jobs
             SET status = 'failed', lease_owner = NULL, lease_expires_at = NULL,
                 completed_at = NOW(), error_message = $2, updated_at = NOW()
             WHERE id = $1`,
            [job.id, msg.slice(0, 1000)]
          );
          await dbQuery(
            `UPDATE tasks
             SET status = 'failed', last_error = $2, completed_at = NOW(), updated_at = NOW()
             WHERE id = $1 AND status <> 'cancelled'`,
            [job.taskId, msg.slice(0, 1000)]
          );
          await dbQuery(
            `INSERT INTO task_events (task_id, actor_id, event_type, payload)
             VALUES ($1,$2,'failed',$3::jsonb)`,
            [job.taskId, job.requestedBy, JSON.stringify({ error: msg })]
          );
          console.error(`[Sanctiva Agent Worker] Fatal job #${job.id} error:`, msg);
        }
      } finally {
        clearInterval(leaseTimer);
        await upsertAgentWorkerHeartbeat({
          workerId,
          status: "idle",
          currentJobId: null,
          currentTaskId: null,
        });
        lastHeartbeatMs = Date.now();
      }
    } catch (loopErr) {
      console.error("[Sanctiva Agent Worker] Loop error:", loopErr);
      await sleep(Math.min(5000, workerCfg.pollIntervalMs * 2));
    }
  }

  await upsertAgentWorkerHeartbeat({
    workerId,
    status: "stopped",
    currentJobId: null,
    currentTaskId: null,
  }).catch(() => undefined);
  await getPgPool()
    .end()
    .catch(() => undefined);
  console.info(`[Sanctiva Agent Worker] Exited cleanly (${workerId}).`);
}
