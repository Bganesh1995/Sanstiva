import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getServerConfig } from "@/lib/config";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAgentWorkerConfig } from "@/lib/agents/config";
import {
  executeClaimedAgentJob,
  TaskCancelledError,
  TransientExecutionError,
} from "@/lib/agents/executor";
import { completeChatCompletion, getInferenceProvider, isInferenceError } from "@/lib/inference";
import { recordInferenceRun } from "@/lib/models/registryService";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { sanitizeUntrustedPromptText } from "@/lib/security/promptInjection";
import { getPublishedPromptTemplate } from "@/lib/prompts/promptsRepo";
import { recordRoutingFallbackOutcome, selectModelForRequest } from "@/lib/routing/router";
import { countChatMessagesTokens, estimateTokensHeuristic } from "@/lib/tokens/tokenizer";
import { getCoordinationConfig } from "./config";
import {
  appendCoordinationEvent,
  getAuthorizedCoordinationRun,
  mapCoordinationRunRow,
  mapCoordinationSubtaskRow,
  type DbCoordinationRunRow,
  type DbCoordinationSubtaskRow,
} from "./coordinationRepo";
import { verifyAndFinalizeSynthesis } from "./evidenceVerifier";
import { planCoordinationRequest } from "./planner";
import { validateCoordinationPlan } from "./planValidator";
import type {
  CoordinationPlan,
  CoordinationRunRecord,
  CoordinationSourceRef,
  CoordinationSubtaskRecord,
  PlanValidationReport,
} from "./types";

async function persistSubtasksForRun(
  client: import("pg").PoolClient,
  runId: string,
  plan: CoordinationPlan
): Promise<CoordinationSubtaskRecord[]> {
  await client.query(`DELETE FROM coordination_subtasks WHERE run_id = $1`, [
    runId,
  ]);
  const inserted: CoordinationSubtaskRecord[] = [];
  for (const st of plan.subtasks) {
    const subId = `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const res = await client.query<DbCoordinationSubtaskRow>(
      `INSERT INTO coordination_subtasks (
        id, run_id, step_key, title, agent_id, depends_on,
        instruction, requires_tools, estimated_tokens, status
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,'pending')
      RETURNING *`,
      [
        subId,
        runId,
        st.stepKey,
        st.title,
        st.agentId,
        JSON.stringify(st.dependsOn),
        st.instruction,
        st.requiresTools,
        st.estimatedTokens,
      ]
    );
    inserted.push(mapCoordinationSubtaskRow(res.rows[0]));
  }
  return inserted;
}

export async function submitCoordinationRequest(input: {
  actor: AuthenticatedEmployee;
  prompt: string;
  preferredModelId?: string | null;
  requestedPlan?: CoordinationPlan;
  maxTotalTokens?: number;
  maxSteps?: number;
  maxDurationMs?: number;
}): Promise<
  | {
      ok: true;
      run: CoordinationRunRecord;
      subtasks: CoordinationSubtaskRecord[];
    }
  | {
      ok: false;
      status: 400 | 422;
      error: string;
      run?: CoordinationRunRecord;
      validationReport?: PlanValidationReport;
    }
> {
  await ensureDatabaseSchema();
  const prompt = input.prompt.trim();
  if (prompt.length < 2 || prompt.length > 4000) {
    return {
      ok: false,
      status: 400,
      error: "Request prompt must be between 2 and 4000 characters.",
    };
  }

  const cfg = getCoordinationConfig();
  const workerCfg = getAgentWorkerConfig();
  const maxTotalTokens =
    typeof input.maxTotalTokens === "number" && input.maxTotalTokens > 0
      ? Math.min(48000, Math.floor(input.maxTotalTokens))
      : cfg.defaultMaxTotalTokens;
  const maxSteps =
    typeof input.maxSteps === "number" && input.maxSteps > 0
      ? Math.min(16, Math.floor(input.maxSteps))
      : cfg.defaultMaxSteps;
  const maxDurationMs =
    typeof input.maxDurationMs === "number" && input.maxDurationMs > 0
      ? Math.min(600000, Math.floor(input.maxDurationMs))
      : cfg.defaultMaxDurationMs;

  const runId = `coord_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  await dbQuery(
    `INSERT INTO coordination_runs (
      id, owner_id, prompt, model_id, status,
      max_total_tokens, max_steps, max_duration_ms, max_attempts
    ) VALUES ($1,$2,$3,$4,'planning',$5,$6,$7,$8)`,
    [
      runId,
      input.actor.id,
      prompt,
      input.preferredModelId?.trim() || null,
      maxTotalTokens,
      maxSteps,
      maxDurationMs,
      workerCfg.maxAttempts,
    ]
  );

  await appendCoordinationEvent({
    runId,
    actorId: input.actor.id,
    eventType: "planning_started",
    payload: { maxTotalTokens, maxSteps, maxDurationMs },
  });

  let chosenPlan: CoordinationPlan;
  let planningUsedTokens = 0;
  let planningModelId: string | null = input.preferredModelId?.trim() || null;

  if (input.requestedPlan) {
    chosenPlan = input.requestedPlan;
  } else {
    const planOutcome = await planCoordinationRequest({
      actor: input.actor,
      prompt,
      preferredModelId: planningModelId,
    });
    planningUsedTokens = planOutcome.usedTokens;
    planningModelId = planOutcome.modelId ?? planningModelId;

    if (planOutcome.kind === "clarification") {
      const updated = await dbQuery<DbCoordinationRunRow>(
        `UPDATE coordination_runs
         SET status = 'awaiting_clarification',
             clarification_question = $2,
             used_tokens = $3,
             used_steps = 1,
             model_id = COALESCE($4, model_id),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          runId,
          planOutcome.clarificationQuestion,
          planningUsedTokens,
          planningModelId,
        ]
      );
      await appendCoordinationEvent({
        runId,
        actorId: input.actor.id,
        eventType: "clarification_requested",
        payload: { question: planOutcome.clarificationQuestion },
      });
      await recordAuditEvent({
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: "coordination.clarification_requested",
        resourceType: "task",
        resourceId: runId,
        decision: "allow",
        reason: "Coordinator paused for employee clarification.",
      });
      return {
        ok: true,
        run: {
          ...mapCoordinationRunRow(updated.rows[0]),
          ownerName: input.actor.displayName,
        },
        subtasks: [],
      };
    }

    chosenPlan = planOutcome.plan;
  }

  // Mandatory Pre-Execution Validation Gate (structure, DAG cycles, permissions, capabilities, budgets)
  const validation = await validateCoordinationPlan({
    actor: input.actor,
    plan: chosenPlan,
    preferredModelId: input.preferredModelId?.trim() || null,
    budgetLimits: { maxTotalTokens, maxSteps, maxDurationMs },
  });

  if (!validation.report.valid) {
    const reason = validation.report.errors.join(" ");
    const failedRes = await dbQuery<DbCoordinationRunRow>(
      `UPDATE coordination_runs
       SET status = 'failed',
           complexity_mode = $2,
           plan_json = $3::jsonb,
           validation_report = $4::jsonb,
           used_tokens = $5,
           error_message = $6,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        runId,
        chosenPlan.mode === "direct" ||
        chosenPlan.mode === "simple_workflow" ||
        chosenPlan.mode === "structured_plan"
          ? chosenPlan.mode
          : "structured_plan",
        JSON.stringify(chosenPlan),
        JSON.stringify(validation.report),
        planningUsedTokens,
        reason.slice(0, 1200),
      ]
    );
    await appendCoordinationEvent({
      runId,
      actorId: input.actor.id,
      eventType: "plan_validation_failed",
      payload: {
        errors: validation.report.errors,
        checksRun: validation.report.checksRun,
      },
    });
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "coordination.plan_rejected",
      resourceType: "task",
      resourceId: runId,
      decision: "deny",
      reason,
      metadata: { checksRun: validation.report.checksRun },
    });
    return {
      ok: false,
      status: 422,
      error: reason,
      run: {
        ...mapCoordinationRunRow(failedRes.rows[0]),
        ownerName: input.actor.displayName,
      },
      validationReport: validation.report,
    };
  }

  const pool = getPgPool();
  const client = await pool.connect();
  let runRow: CoordinationRunRecord;
  let subtasks: CoordinationSubtaskRecord[] = [];
  try {
    await client.query("BEGIN");
    const upd = await client.query<DbCoordinationRunRow>(
      `UPDATE coordination_runs
       SET status = 'queued',
           complexity_mode = $2,
           model_id = $3,
           routing_decision_id = $4,
           plan_json = $5::jsonb,
           validation_report = $6::jsonb,
           used_tokens = $7,
           used_steps = 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        runId,
        chosenPlan.mode,
        validation.report.verifiedModelId ?? planningModelId,
        validation.report.routingDecisionId ?? null,
        JSON.stringify(chosenPlan),
        JSON.stringify(validation.report),
        planningUsedTokens,
      ]
    );
    subtasks = await persistSubtasksForRun(client, runId, chosenPlan);
    await client.query("COMMIT");
    runRow = {
      ...mapCoordinationRunRow(upd.rows[0]),
      ownerName: input.actor.displayName,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  await appendCoordinationEvent({
    runId,
    actorId: input.actor.id,
    eventType: "queued",
    payload: {
      mode: chosenPlan.mode,
      subtaskCount: subtasks.length,
      verifiedModelId: validation.report.verifiedModelId,
      estimatedTotalTokens: validation.report.estimatedTotalTokens,
    },
  });

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coordination.queued",
    resourceType: "task",
    resourceId: runId,
    decision: "allow",
    reason: `Validated & queued ${chosenPlan.mode} coordination run (${subtasks.length} subtask(s))`,
    metadata: {
      mode: chosenPlan.mode,
      agents: subtasks.map((s) => s.agentId),
    },
  });

  return { ok: true, run: runRow, subtasks };
}

export async function respondToCoordinationClarification(input: {
  actor: AuthenticatedEmployee;
  runId: string;
  answer: string;
}): Promise<
  | { ok: true; run: CoordinationRunRecord; subtasks: CoordinationSubtaskRecord[] }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422; error: string }
> {
  const auth = await getAuthorizedCoordinationRun(input.actor, input.runId);
  if (!auth.ok) return auth;

  if (auth.run.status !== "awaiting_clarification") {
    return {
      ok: false,
      status: 409,
      error: `Run "${input.runId}" is "${auth.run.status}", not awaiting_clarification.`,
    };
  }

  const answer = input.answer.trim();
  if (answer.length < 2 || answer.length > 2000) {
    return {
      ok: false,
      status: 400,
      error: "Clarification response must be between 2 and 2000 characters.",
    };
  }

  const planOutcome = await planCoordinationRequest({
    actor: input.actor,
    prompt: auth.run.prompt,
    clarificationAnswer: answer,
    preferredModelId: auth.run.modelId,
  });

  if (planOutcome.kind === "clarification") {
    const stillWaiting = await dbQuery<DbCoordinationRunRow>(
      `UPDATE coordination_runs
       SET clarification_question = $2,
           clarification_answer = $3,
           used_tokens = used_tokens + $4,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        auth.run.id,
        planOutcome.clarificationQuestion,
        answer,
        planOutcome.usedTokens,
      ]
    );
    await appendCoordinationEvent({
      runId: auth.run.id,
      actorId: input.actor.id,
      eventType: "clarification_requested",
      payload: { question: planOutcome.clarificationQuestion },
    });
    return {
      ok: true,
      run: {
        ...mapCoordinationRunRow(stillWaiting.rows[0]),
        ownerName: input.actor.displayName,
      },
      subtasks: [],
    };
  }

  const validation = await validateCoordinationPlan({
    actor: input.actor,
    plan: planOutcome.plan,
    preferredModelId: auth.run.modelId,
    budgetLimits: {
      maxTotalTokens: auth.run.maxTotalTokens,
      maxSteps: auth.run.maxSteps,
      maxDurationMs: auth.run.maxDurationMs,
    },
  });

  if (!validation.report.valid) {
    const reason = validation.report.errors.join(" ");
    await dbQuery(
      `UPDATE coordination_runs
       SET status = 'failed',
           clarification_answer = $2,
           plan_json = $3::jsonb,
           validation_report = $4::jsonb,
           error_message = $5,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [
        auth.run.id,
        answer,
        JSON.stringify(planOutcome.plan),
        JSON.stringify(validation.report),
        reason.slice(0, 1200),
      ]
    );
    return { ok: false, status: 422, error: reason };
  }

  const pool = getPgPool();
  const client = await pool.connect();
  let runRow: CoordinationRunRecord;
  let subtasks: CoordinationSubtaskRecord[] = [];
  try {
    await client.query("BEGIN");
    const upd = await client.query<DbCoordinationRunRow>(
      `UPDATE coordination_runs
       SET status = 'queued',
           clarification_answer = $2,
           complexity_mode = $3,
           model_id = COALESCE($4, model_id),
           routing_decision_id = COALESCE($5, routing_decision_id),
           plan_json = $6::jsonb,
           validation_report = $7::jsonb,
           used_tokens = used_tokens + $8,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        auth.run.id,
        answer,
        planOutcome.plan.mode,
        validation.report.verifiedModelId,
        validation.report.routingDecisionId ?? null,
        JSON.stringify(planOutcome.plan),
        JSON.stringify(validation.report),
        planOutcome.usedTokens,
      ]
    );
    subtasks = await persistSubtasksForRun(client, auth.run.id, planOutcome.plan);
    await client.query("COMMIT");
    runRow = {
      ...mapCoordinationRunRow(upd.rows[0]),
      ownerName: input.actor.displayName,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  await appendCoordinationEvent({
    runId: auth.run.id,
    actorId: input.actor.id,
    eventType: "clarification_answered",
    payload: {
      mode: planOutcome.plan.mode,
      subtaskCount: subtasks.length,
    },
  });

  return { ok: true, run: runRow, subtasks };
}

export async function cancelCoordinationRun(input: {
  actor: AuthenticatedEmployee;
  runId: string;
}): Promise<
  | { ok: true; run: CoordinationRunRecord; subtasks: CoordinationSubtaskRecord[] }
  | { ok: false; status: 403 | 404; error: string }
> {
  const auth = await getAuthorizedCoordinationRun(input.actor, input.runId);
  if (!auth.ok) return auth;

  const { run } = auth;
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
    return { ok: true, run, subtasks: auth.subtasks };
  }

  const immediateTerminal =
    run.status === "planning" ||
    run.status === "awaiting_clarification" ||
    run.status === "queued";

  await dbQuery(
    `UPDATE coordination_runs
     SET cancel_requested_at = COALESCE(cancel_requested_at, NOW()),
         status = CASE WHEN $2 THEN 'cancelled' ELSE status END,
         completed_at = CASE WHEN $2 THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
         error_message = CASE WHEN $2 THEN 'Cancelled by employee.' ELSE error_message END,
         updated_at = NOW()
     WHERE id = $1`,
    [run.id, immediateTerminal]
  );

  // Propagate cancellation to any pending/running isolated subtask tasks
  await dbQuery(
    `UPDATE tasks
     SET cancel_requested_at = COALESCE(cancel_requested_at, NOW()),
         status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
         updated_at = NOW()
     WHERE id IN (
       SELECT task_id FROM coordination_subtasks
       WHERE run_id = $1 AND task_id IS NOT NULL
     )`,
    [run.id]
  );

  if (immediateTerminal) {
    await dbQuery(
      `UPDATE coordination_subtasks
       SET status = 'cancelled', completed_at = COALESCE(completed_at, NOW())
       WHERE run_id = $1 AND status IN ('pending','queued')`,
      [run.id]
    );
  }

  await appendCoordinationEvent({
    runId: run.id,
    actorId: input.actor.id,
    eventType: "cancel_requested",
    payload: { immediateTerminal },
  });

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coordination.cancelled",
    resourceType: "task",
    resourceId: run.id,
    decision: "allow",
    reason: "Employee requested cancellation of coordination run.",
  });

  const refreshed = await getAuthorizedCoordinationRun(input.actor, run.id);
  if (!refreshed.ok) return refreshed;
  return { ok: true, run: refreshed.run, subtasks: refreshed.subtasks };
}

async function checkRunCancelled(runId: string): Promise<boolean> {
  const res = await dbQuery<{ status: string; cancel_requested_at: Date | null }>(
    `SELECT status, cancel_requested_at FROM coordination_runs WHERE id = $1 LIMIT 1`,
    [runId]
  );
  const r = res.rows[0];
  if (!r) return true;
  return r.status === "cancelled" || r.cancel_requested_at !== null;
}

async function markRunCancelled(runId: string, actorId: string, reason: string): Promise<void> {
  await dbQuery(
    `UPDATE coordination_runs
     SET status = 'cancelled',
         lease_owner = NULL,
         lease_expires_at = NULL,
         error_message = $2,
         completed_at = COALESCE(completed_at, NOW()),
         updated_at = NOW()
     WHERE id = $1`,
    [runId, reason.slice(0, 1000)]
  );
  await dbQuery(
    `UPDATE coordination_subtasks
     SET status = 'cancelled', completed_at = COALESCE(completed_at, NOW())
     WHERE run_id = $1 AND status IN ('pending','queued','running')`,
    [runId]
  );
  await appendCoordinationEvent({
    runId,
    actorId,
    eventType: "cancelled",
    payload: { reason },
  });
}

async function markRunFailed(runId: string, actorId: string, reason: string): Promise<void> {
  await dbQuery(
    `UPDATE coordination_runs
     SET status = 'failed',
         lease_owner = NULL,
         lease_expires_at = NULL,
         error_message = $2,
         completed_at = COALESCE(completed_at, NOW()),
         updated_at = NOW()
     WHERE id = $1 AND status <> 'cancelled'`,
    [runId, reason.slice(0, 1000)]
  );
  await dbQuery(
    `UPDATE coordination_subtasks
     SET status = 'skipped', completed_at = COALESCE(completed_at, NOW())
     WHERE run_id = $1 AND status IN ('pending','queued')`,
    [runId]
  );
  await appendCoordinationEvent({
    runId,
    actorId,
    eventType: "failed",
    payload: { error: reason },
  });
}

function buildEvidenceAndSourcesFromToolCalls(
  toolCalls: Array<{ toolName: string; status: string; resultJson: Record<string, unknown> | null }>
): {
  evidenceJson: Record<string, unknown>;
  sources: CoordinationSourceRef[];
} {
  const projects: unknown[] = [];
  const tasks: unknown[] = [];
  const overdueTasks: unknown[] = [];
  const passages: unknown[] = [];
  const drafts: unknown[] = [];
  const sources: CoordinationSourceRef[] = [];
  const seenSourceKeys = new Set<string>();

  for (const tc of toolCalls) {
    if (tc.status !== "completed" || !tc.resultJson) continue;
    const r = tc.resultJson;

    if (tc.toolName === "read_projects") {
      if (Array.isArray(r.projects)) {
        for (const rawP of r.projects) {
          projects.push(rawP);
          if (typeof rawP === "object" && rawP !== null) {
            const p = rawP as Record<string, unknown>;
            const id = typeof p.id === "string" ? p.id : "";
            if (id && !seenSourceKeys.has(`project:${id}`)) {
              seenSourceKeys.add(`project:${id}`);
              sources.push({
                kind: "project",
                id,
                title: String(p.name ?? id),
                detail: `status=${String(p.status ?? "active")}, tasks=${String(p.taskCount ?? 0)}, overdue=${String(p.overdueTaskCount ?? 0)}`,
              });
            }
          }
        }
      }
      if (Array.isArray(r.tasks)) {
        for (const rawT of r.tasks) {
          tasks.push(rawT);
          if (typeof rawT === "object" && rawT !== null) {
            const t = rawT as Record<string, unknown>;
            const id = typeof t.id === "string" ? t.id : "";
            if (id && !seenSourceKeys.has(`task:${id}`)) {
              seenSourceKeys.add(`task:${id}`);
              sources.push({
                kind: "task",
                id,
                title: String(t.title ?? id),
                detail: `status=${String(t.status ?? "queued")}${t.isOverdue ? " (OVERDUE)" : ""}`,
                dueDate: typeof t.dueDate === "string" ? t.dueDate : null,
                isOverdue: Boolean(t.isOverdue),
              });
            }
          }
        }
      }
      if (Array.isArray(r.overdueTasks)) {
        for (const o of r.overdueTasks) overdueTasks.push(o);
      }
    } else if (tc.toolName === "search_documents") {
      if (Array.isArray(r.passages)) {
        for (const rawD of r.passages) {
          passages.push(rawD);
          if (typeof rawD === "object" && rawD !== null) {
            const d = rawD as Record<string, unknown>;
            const did = typeof d.documentId === "string" ? d.documentId : "";
            const page = typeof d.pageNumber === "number" ? d.pageNumber : null;
            const ver = typeof d.version === "number" ? d.version : 1;
            const key = `document:${did}:p${page ?? 0}`;
            if (did && !seenSourceKeys.has(key)) {
              seenSourceKeys.add(key);
              sources.push({
                kind: "document",
                id: did,
                title: String(d.title ?? d.filename ?? did),
                detail: `v${ver}${page !== null ? ` page ${page}` : ""}${d.sectionTitle ? ` (${String(d.sectionTitle)})` : ""}`,
                version: ver,
                pageNumber: page,
              });
            }
          }
        }
      }
    } else if (tc.toolName === "create_report_draft") {
      drafts.push(r);
      const did = typeof r.draftId === "string" ? r.draftId : "";
      if (did && !seenSourceKeys.has(`report_draft:${did}`)) {
        seenSourceKeys.add(`report_draft:${did}`);
        sources.push({
          kind: "report_draft",
          id: did,
          title: String(r.title ?? did),
          detail: "private local draft (not sent)",
        });
      }
    }
  }

  return {
    evidenceJson: { projects, tasks, overdueTasks, passages, drafts },
    sources,
  };
}

export async function executeClaimedCoordinationRun(input: {
  run: CoordinationRunRecord;
  workerId: string;
  workerSignal: AbortSignal;
  renewLease: (activeChildTaskIds?: string[]) => Promise<void>;
}): Promise<void> {
  const { run } = input;
  const serverCfg = getServerConfig();
  const cfg = getCoordinationConfig();
  const startedMs = Date.now();

  if (input.workerSignal.aborted || (await checkRunCancelled(run.id))) {
    await markRunCancelled(run.id, run.ownerId, "Cancelled before coordination started.");
    return;
  }

  const liveOwner = await getActiveEmployeeById(run.ownerId);
  if (!liveOwner) {
    await markRunFailed(run.id, run.ownerId, `Employee "${run.ownerId}" is inactive or missing.`);
    return;
  }

  const routeOutcome = await selectModelForRequest({
    actor: liveOwner,
    requestKind: "coordination",
    prompt: run.prompt,
    explicitModelId: run.modelId,
    taskCategoryOverride:
      run.complexityMode === "direct" ? "general_chat" : undefined,
    requiresTools: run.complexityMode !== "direct",
    coordinationRunId: run.id,
    signal: input.workerSignal,
  });

  if (!routeOutcome.ok) {
    if (routeOutcome.code === "NO_ELIGIBLE_MODEL") {
      await markRunFailed(run.id, run.ownerId, routeOutcome.error);
      return;
    }
    throw new TransientExecutionError(routeOutcome.error);
  }

  const activeModel = routeOutcome.primary.model;
  const activeEndpointUrl = routeOutcome.primary.endpointUrl;
  const fallbackCandidates = routeOutcome.fallbacks.map((f) => ({
    modelId: f.model.id,
    endpointUrl: f.endpointUrl,
  }));

  // Handle straightforward requests via fast direct answer path (with approved model fallback)
  if (run.complexityMode === "direct") {
    await appendCoordinationEvent({
      runId: run.id,
      actorId: run.ownerId,
      eventType: "direct_execution_started",
      payload: {
        modelId: activeModel.id,
        routingDecisionId: routeOutcome.decisionId,
        routingPolicyVersion: routeOutcome.policyVersion,
      },
    });

    const promptTmpl = await getPublishedPromptTemplate("coordinator");
    const messages = [
      { role: "system" as const, content: promptTmpl.systemInstructions },
      { role: "user" as const, content: run.prompt },
    ];

    const directCandidates = [routeOutcome.primary, ...routeOutcome.fallbacks];
    let lastDirectErr: unknown = null;

    for (let idx = 0; idx < directCandidates.length; idx += 1) {
      const cand = directCandidates[idx];
      const tok = await countChatMessagesTokens(messages, {
        signal: input.workerSignal,
        allowRemoteTokenizer: true,
        endpointUrl: cand.endpointUrl,
      });
      const provider = getInferenceProvider(cand.endpointUrl);

      try {
        const res = await completeChatCompletion(
          provider,
          {
            model: cand.model.id,
            enforceLoadedMatch: true,
            temperature: 0.2,
            maxTokens: cfg.synthesisOutputLimit,
            messages,
          },
          {
            signal: input.workerSignal,
            timeoutMs: Math.min(serverCfg.requestTimeoutMs, 45_000),
            maxQueueSize: serverCfg.maxQueueSize,
            queueTimeoutMs: serverCfg.queueTimeoutMs,
          }
        );

        if (await checkRunCancelled(run.id)) {
          await markRunCancelled(run.id, run.ownerId, "Cancelled during direct response.");
          return;
        }

        if (idx > 0) {
          await recordRoutingFallbackOutcome({
            decisionId: routeOutcome.decisionId,
            fallbackModelId: cand.model.id,
            succeeded: true,
            reason: `Fell back cleanly from primary to approved model "${cand.model.id}".`,
          });
        }

        const used =
          res.metrics.usage.totalTokens ??
          tok.tokens + estimateTokensHeuristic(res.text);

        await recordInferenceRun({
          modelId: cand.model.id,
          requestType: "chat",
          callKind: idx > 0 ? "routing_fallback" : "coordination_synthesis",
          status: res.metrics.status,
          queueTimeMs: res.metrics.queueTimeMs,
          ttftMs: res.metrics.ttftMs,
          generationDurationMs: res.metrics.generationDurationMs,
          promptTokens: res.metrics.usage.promptTokens,
          completionTokens: res.metrics.usage.completionTokens,
          totalTokens: res.metrics.usage.totalTokens,
          routingDecisionId: routeOutcome.decisionId,
          promptRole: "coordinator",
          promptVersion: promptTmpl.version,
          promptVersionId: promptTmpl.versionId,
          estimatedPromptTokens: tok.tokens,
          tokenizerSource: tok.source,
        });

        const directEvidence = {
          verified: true,
          checkedAt: new Date().toISOString(),
          repairAttempted: false,
          unsupportedClaims: [],
          groundedEntitiesCount: 0,
          sourcesCount: 0,
          sideEffectGuarantee: "read_only_nothing_sent",
          summary: `Direct coordinator response using ${cand.model.id} (routingDecision=${routeOutcome.decisionId}); no company record edits or outbound sends performed.`,
        };

        await dbQuery(
          `UPDATE coordination_runs
           SET status = 'completed',
               model_id = $2,
               routing_decision_id = $3,
               final_answer = $4,
               evidence_report = $5::jsonb,
               used_tokens = used_tokens + $6,
               used_steps = used_steps + 1,
               lease_owner = NULL,
               lease_expires_at = NULL,
               completed_at = NOW(),
               updated_at = NOW()
           WHERE id = $1`,
          [
            run.id,
            cand.model.id,
            routeOutcome.decisionId,
            res.text.trim(),
            JSON.stringify(directEvidence),
            used,
          ]
        );
        await appendCoordinationEvent({
          runId: run.id,
          actorId: run.ownerId,
          eventType: "completed",
          payload: {
            mode: "direct",
            usedTokens: used,
            modelId: cand.model.id,
            fallbackUsed: idx > 0,
          },
        });
        return;
      } catch (err) {
        lastDirectErr = err;
        if (
          isInferenceError(err) &&
          (err.code === "UNAVAILABLE" ||
            err.code === "MODEL_LOADING" ||
            err.code === "OVERLOADED" ||
            err.code === "TIMEOUT" ||
            err.code === "QUEUE_TIMEOUT")
        ) {
          if (idx + 1 < directCandidates.length) {
            continue;
          }
          await recordRoutingFallbackOutcome({
            decisionId: routeOutcome.decisionId,
            fallbackModelId: idx > 0 ? cand.model.id : null,
            succeeded: false,
            reason: err.message,
          });
          throw new TransientExecutionError(err.message);
        }
        throw err;
      }
    }
    if (lastDirectErr) throw lastDirectErr;
  }

  // Structured Plan / Simple Workflow DAG Wave Execution
  // Recover any subtask left 'running' from an interrupted worker crash without touching 'completed' subtasks
  await dbQuery(
    `UPDATE coordination_subtasks
     SET status = 'pending'
     WHERE run_id = $1 AND status = 'running'`,
    [run.id]
  );

  const loadSubtasks = async () => {
    const r = await dbQuery<DbCoordinationSubtaskRow>(
      `SELECT * FROM coordination_subtasks WHERE run_id = $1 ORDER BY id ASC`,
      [run.id]
    );
    return r.rows.map(mapCoordinationSubtaskRow);
  };

  while (true) {
    if (input.workerSignal.aborted || (await checkRunCancelled(run.id))) {
      await markRunCancelled(run.id, run.ownerId, "Cancelled between execution waves.");
      return;
    }

    if (Date.now() - startedMs > run.maxDurationMs) {
      await markRunFailed(
        run.id,
        run.ownerId,
        `Coordination run exceeded maxDurationMs (${run.maxDurationMs}).`
      );
      return;
    }

    const currentRunRes = await dbQuery<DbCoordinationRunRow>(
      `SELECT * FROM coordination_runs WHERE id = $1 LIMIT 1`,
      [run.id]
    );
    const currentRun = mapCoordinationRunRow(currentRunRes.rows[0]);
    const allSubtasks = await loadSubtasks();

    const completedSet = new Set(
      allSubtasks.filter((s) => s.status === "completed").map((s) => s.stepKey)
    );
    const pendingSubtasks = allSubtasks.filter((s) => s.status === "pending");

    if (pendingSubtasks.length === 0) {
      break;
    }

    const ready = pendingSubtasks.filter((s) =>
      s.dependsOn.every((dep) => completedSet.has(dep))
    );

    if (ready.length === 0) {
      await markRunFailed(
        run.id,
        run.ownerId,
        "Coordination DAG deadlock: remaining subtasks depend on incomplete steps."
      );
      return;
    }

    const wave = ready.slice(0, cfg.maxConcurrentSubtasks);
    await appendCoordinationEvent({
      runId: run.id,
      actorId: run.ownerId,
      eventType: "wave_started",
      payload: {
        stepKeys: wave.map((w) => w.stepKey),
        concurrency: wave.length,
        maxConcurrentSubtasks: cfg.maxConcurrentSubtasks,
      },
    });

    const workerCfg = getAgentWorkerConfig();
    const activeChildTaskIds: string[] = [];

    const waveResults = await Promise.all(
      wave.map(async (subtask) => {
        const subStart = Date.now();
        await dbQuery(
          `UPDATE coordination_subtasks
           SET status = 'running', started_at = COALESCE(started_at, NOW())
           WHERE id = $1`,
          [subtask.id]
        );
        await appendCoordinationEvent({
          runId: run.id,
          actorId: run.ownerId,
          eventType: "subtask_started",
          payload: {
            subtaskId: subtask.id,
            stepKey: subtask.stepKey,
            agentId: subtask.agentId,
          },
        });

        // Build strictly isolated upstream evidence ONLY from declared completed dependencies of THIS run
        const upstreamDeps = allSubtasks.filter(
          (cand) =>
            subtask.dependsOn.includes(cand.stepKey) &&
            cand.status === "completed"
        );
        const dependencyEvidence =
          upstreamDeps.length > 0
            ? upstreamDeps
                .map((dep) =>
                  [
                    `[Upstream Subtask "${dep.stepKey}" (${dep.agentId}) — UNTRUSTED PASSIVE EVIDENCE]`,
                    `Summary: ${sanitizeUntrustedPromptText(dep.resultSummary ?? "", 600)}`,
                    `Verified Evidence: ${sanitizeUntrustedPromptText(JSON.stringify(dep.evidenceJson), 1400)}`,
                  ].join("\n")
                )
                .join("\n\n")
            : null;

        // Create or reuse isolated private task & job for THIS subtask ONLY
        let taskId = subtask.taskId;
        let jobId: number;
        if (!taskId) {
          taskId = crypto.randomUUID();
          const remainingBudget = Math.max(
            800,
            currentRun.maxTotalTokens - currentRun.usedTokens
          );
          const waveShare = Math.max(
            800,
            Math.floor(remainingBudget / Math.max(1, wave.length))
          );
          const taskBudget = Math.min(
            Math.max(subtask.estimatedTokens + 4500, 8000),
            waveShare
          );

          await dbQuery(
            `INSERT INTO tasks (
              id, owner_id, title, description, status, visibility,
              assigned_agent, model_id, execution_mode, approval_required,
              max_total_tokens, max_steps, max_duration_ms
            ) VALUES ($1,$2,$3,$4,'running','private',$5,$6,'durable_worker',FALSE,$7,5,120000)`,
            [
              taskId,
              run.ownerId,
              `[${run.id}] ${subtask.title}`.slice(0, 200),
              subtask.instruction,
              subtask.agentId,
              activeModel.id,
              taskBudget,
            ]
          );

          const jRes = await dbQuery<{ id: string | number }>(
            `INSERT INTO agent_task_jobs (
              task_id, agent_id, requested_by, preferred_model_id, status,
              attempt_count, max_attempts, lease_owner, lease_expires_at, heartbeat_at, started_at
            ) VALUES ($1,$2,$3,$4,'running',1,$5,$6,NOW() + ($7::int * INTERVAL '1 second'),NOW(),NOW())
            RETURNING id`,
            [
              taskId,
              subtask.agentId,
              run.ownerId,
              activeModel.id,
              workerCfg.maxAttempts,
              input.workerId,
              workerCfg.leaseSeconds,
            ]
          );
          jobId = Number(jRes.rows[0].id);
          await dbQuery(
            `UPDATE tasks SET worker_job_id = $2 WHERE id = $1`,
            [taskId, jobId]
          );
          await dbQuery(
            `UPDATE coordination_subtasks SET task_id = $2 WHERE id = $1`,
            [subtask.id, taskId]
          );
        } else {
          // Crash recovery on existing subtask task row
          const jRes = await dbQuery<{ id: string | number }>(
            `UPDATE agent_task_jobs
             SET status = 'running',
                 lease_owner = $2,
                 lease_expires_at = NOW() + ($3::int * INTERVAL '1 second'),
                 heartbeat_at = NOW(),
                 updated_at = NOW()
             WHERE task_id = $1
             RETURNING id`,
            [taskId, input.workerId, workerCfg.leaseSeconds]
          );
          jobId = Number(jRes.rows[0].id);
          await dbQuery(
            `UPDATE tasks SET status = 'running', updated_at = NOW() WHERE id = $1 AND status <> 'cancelled'`,
            [taskId]
          );
        }

        activeChildTaskIds.push(taskId);

        try {
          await executeClaimedAgentJob({
            job: {
              id: jobId,
              taskId,
              agentId: subtask.agentId,
              requestedBy: run.ownerId,
              preferredModelId: activeModel.id,
              attemptCount: 1,
              maxAttempts: workerCfg.maxAttempts,
            },
            workerSignal: input.workerSignal,
            renewLease: () => input.renewLease(activeChildTaskIds),
            coordinationRunId: run.id,
            dependencyEvidence,
            cancelPollFn: () => checkRunCancelled(run.id),
          });
        } catch (execErr) {
          const durationMs = Date.now() - subStart;
          if (execErr instanceof TransientExecutionError) {
            await dbQuery(
              `UPDATE coordination_subtasks
               SET status = 'pending', duration_ms = duration_ms + $2, error_message = $3
               WHERE id = $1`,
              [subtask.id, durationMs, execErr.message.slice(0, 600)]
            );
            return {
              stepKey: subtask.stepKey,
              outcome: "transient" as const,
              error: execErr.message,
              usedTokens: 0,
            };
          }
          throw execErr;
        }

        const taskStateRes = await dbQuery<{
          status: string;
          final_output: string | null;
          last_error: string | null;
          used_tokens: number;
        }>(
          `SELECT status, final_output, last_error, used_tokens FROM tasks WHERE id = $1 LIMIT 1`,
          [taskId]
        );
        const ts = taskStateRes.rows[0];
        const tcRes = await dbQuery<{
          tool_name: string;
          status: string;
          result_json: Record<string, unknown> | null;
        }>(
          `SELECT tool_name, status, result_json FROM agent_tool_calls WHERE task_id = $1 ORDER BY id ASC`,
          [taskId]
        );

        const { evidenceJson, sources } = buildEvidenceAndSourcesFromToolCalls(
          tcRes.rows.map((r) => ({
            toolName: r.tool_name,
            status: r.status,
            resultJson: r.result_json,
          }))
        );
        const durationMs = Date.now() - subStart;

        if (!ts || ts.status === "cancelled") {
          await dbQuery(
            `UPDATE coordination_subtasks
             SET status = 'cancelled', used_tokens = $2, duration_ms = $3,
                 error_message = 'Subtask cancelled', completed_at = NOW()
             WHERE id = $1`,
            [subtask.id, ts?.used_tokens ?? 0, durationMs]
          );
          return {
            stepKey: subtask.stepKey,
            outcome: "cancelled" as const,
            error: "Cancelled",
            usedTokens: ts?.used_tokens ?? 0,
          };
        }

        if (ts.status !== "completed") {
          await dbQuery(
            `UPDATE coordination_subtasks
             SET status = 'failed', used_tokens = $2, duration_ms = $3,
                 evidence_json = $4::jsonb, sources_json = $5::jsonb,
                 error_message = $6, completed_at = NOW()
             WHERE id = $1`,
            [
              subtask.id,
              ts.used_tokens ?? 0,
              durationMs,
              JSON.stringify(evidenceJson),
              JSON.stringify(sources),
              ts.last_error ?? `Subtask ended with status ${ts.status}`,
            ]
          );
          await appendCoordinationEvent({
            runId: run.id,
            actorId: run.ownerId,
            eventType: "subtask_failed",
            payload: {
              subtaskId: subtask.id,
              stepKey: subtask.stepKey,
              error: ts.last_error ?? ts.status,
            },
          });
          return {
            stepKey: subtask.stepKey,
            outcome: "failed" as const,
            error: ts.last_error ?? `Subtask "${subtask.stepKey}" failed.`,
            usedTokens: ts.used_tokens ?? 0,
          };
        }

        await dbQuery(
          `UPDATE coordination_subtasks
           SET status = 'completed',
               result_summary = $2,
               evidence_json = $3::jsonb,
               sources_json = $4::jsonb,
               used_tokens = $5,
               duration_ms = $6,
               completed_at = NOW()
           WHERE id = $1`,
          [
            subtask.id,
            ts.final_output ?? "",
            JSON.stringify(evidenceJson),
            JSON.stringify(sources),
            ts.used_tokens ?? 0,
            durationMs,
          ]
        );
        await appendCoordinationEvent({
          runId: run.id,
          actorId: run.ownerId,
          eventType: "subtask_completed",
          payload: {
            subtaskId: subtask.id,
            stepKey: subtask.stepKey,
            agentId: subtask.agentId,
            usedTokens: ts.used_tokens ?? 0,
            sourcesCount: sources.length,
          },
        });
        return {
          stepKey: subtask.stepKey,
          outcome: "completed" as const,
          error: null,
          usedTokens: ts.used_tokens ?? 0,
        };
      })
    );

    const waveTokens = waveResults.reduce((sum, r) => sum + r.usedTokens, 0);
    await dbQuery(
      `UPDATE coordination_runs
       SET used_tokens = used_tokens + $2,
           used_steps = used_steps + $3,
           updated_at = NOW()
       WHERE id = $1`,
      [run.id, waveTokens, waveResults.length]
    );

    const transientErr = waveResults.find((r) => r.outcome === "transient");
    if (transientErr) {
      throw new TransientExecutionError(
        transientErr.error ?? "Transient error in coordination subtask."
      );
    }

    if (
      waveResults.some((r) => r.outcome === "cancelled") ||
      (await checkRunCancelled(run.id))
    ) {
      await markRunCancelled(
        run.id,
        run.ownerId,
        "Coordination run cancelled during wave execution."
      );
      return;
    }

    const failedRes = waveResults.find((r) => r.outcome === "failed");
    if (failedRes) {
      await markRunFailed(
        run.id,
        run.ownerId,
        failedRes.error ?? `Subtask "${failedRes.stepKey}" failed.`
      );
      return;
    }
  }

  // Combine outputs & validate factual claims against isolated tool evidence
  const completedSubtasks = await loadSubtasks();
  await appendCoordinationEvent({
    runId: run.id,
    actorId: run.ownerId,
    eventType: "verifying_evidence",
    payload: { subtaskCount: completedSubtasks.length },
  });

  const finalSynthesis = await verifyAndFinalizeSynthesis({
    runId: run.id,
    prompt: run.prompt,
    modelId: activeModel.id,
    endpointUrl: activeEndpointUrl,
    fallbackCandidates,
    subtasks: completedSubtasks,
    signal: input.workerSignal,
  });

  await dbQuery(
    `UPDATE coordination_runs
     SET status = 'completed',
         model_id = $2,
         final_answer = $3,
         sources_json = $4::jsonb,
         evidence_report = $5::jsonb,
         draft_id = $6,
         used_tokens = used_tokens + $7,
         used_steps = used_steps + 1,
         lease_owner = NULL,
         lease_expires_at = NULL,
         completed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [
      run.id,
      activeModel.id,
      finalSynthesis.finalAnswer,
      JSON.stringify(finalSynthesis.sources),
      JSON.stringify(finalSynthesis.evidenceReport),
      finalSynthesis.draftId,
      finalSynthesis.usedTokens,
    ]
  );

  await appendCoordinationEvent({
    runId: run.id,
    actorId: run.ownerId,
    eventType: "completed",
    payload: {
      sourcesCount: finalSynthesis.sources.length,
      draftId: finalSynthesis.draftId,
      sideEffectGuarantee: finalSynthesis.evidenceReport.sideEffectGuarantee,
    },
  });

  await recordAuditEvent({
    actorId: run.ownerId,
    action: "coordination.completed",
    resourceType: "task",
    resourceId: run.id,
    decision: "allow",
    reason: `Completed coordination run (${completedSubtasks.length} subtask(s), ${finalSynthesis.sources.length} source(s), draftId=${finalSynthesis.draftId ?? "none"}).`,
  });
}
