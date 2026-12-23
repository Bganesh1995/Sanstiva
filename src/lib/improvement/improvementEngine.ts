import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import {
  createPromptVersion,
  listPromptTemplates,
  publishPromptVersion,
} from "@/lib/prompts/promptsRepo";
import type { PromptRoleKey } from "@/lib/prompts/types";
import {
  createAndActivateRoutingPolicy,
  getRoutingPolicyByVersion,
  listRoutingPolicies,
  rollbackRoutingPolicy,
} from "@/lib/routing/policyRepo";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { selectMinimizedExamplesAndWeakness } from "./exampleSelector";
import {
  getAcceptancePolicy,
  listHeldOutSets,
  refreshHeldOutSet,
  runIsolatedBaselineVsCandidateEvaluation,
} from "./heldOutEvaluator";
import {
  computeExactDiffEntries,
  generateCandidateImprovementProposal,
  validateBoundedCandidatePatch,
} from "./proposalGenerator";
import {
  createAndActivateWorkflowTuningProfile,
  getActiveWorkflowTuningProfile,
  listWorkflowTuningProfiles,
  rollbackWorkflowTuningProfile,
} from "./tuningRepo";
import type {
  BaselineVersionSnapshot,
  BoundedCandidatePatch,
  EvalMetricsSummary,
  ExactDiffEntry,
  HeldOutSuiteEvaluationSummary,
  ImprovementScopeKind,
  MinimizedExecutionExample,
  OptimizationProposalRecord,
  OptimizationRunRecord,
  PostActivationMonitoringSnapshot,
} from "./types";

interface DbProposalRow {
  id: string;
  title: string;
  scope_kind: ImprovementScopeKind;
  target_prompt_role: PromptRoleKey | null;
  status: OptimizationProposalRecord["status"];
  evaluation_state: OptimizationProposalRecord["evaluationState"];
  acceptance_verdict: OptimizationProposalRecord["acceptanceVerdict"];
  acceptance_reason: string | null;
  weakness_summary: string;
  examples_minimized_json: MinimizedExecutionExample[];
  baseline_snapshot_json: BaselineVersionSnapshot;
  proposed_patch_json: BoundedCandidatePatch;
  exact_diff_json: ExactDiffEntry[];
  baseline_metrics_json: EvalMetricsSummary | null;
  candidate_metrics_json: EvalMetricsSummary | null;
  held_out_set_id: string | null;
  held_out_use_index: number | null;
  held_out_results_json: HeldOutSuiteEvaluationSummary | null;
  iteration_count: number;
  max_iterations: number;
  token_budget_limit: number;
  used_tokens: number;
  duration_budget_ms: number;
  used_duration_ms: number;
  model_calls_count: number;
  requires_model_rebenchmark: boolean;
  created_by: string | null;
  reviewed_by: string | null;
  review_notes: string | null;
  reviewed_at: Date | string | null;
  activated_prompt_version: number | null;
  activated_workflow_version: number | null;
  activated_routing_version: number | null;
  rolled_back_by: string | null;
  rolled_back_at: Date | string | null;
  post_activation_metrics_json: PostActivationMonitoringSnapshot | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbOptRunRow {
  id: string | number;
  proposal_id: string;
  requested_by: string;
  mode: "propose_and_evaluate" | "evaluate_candidate";
  status: OptimizationRunRecord["status"];
  attempt_count: number;
  max_attempts: number;
  max_iterations: number;
  max_total_tokens: number;
  used_tokens: number;
  max_duration_ms: number;
  error_message: string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function toOptIso(v: Date | string | null | undefined): string | null {
  return v instanceof Date ? v.toISOString() : v ? String(v) : null;
}

function mapProposalRow(row: DbProposalRow): OptimizationProposalRecord {
  return {
    id: row.id,
    title: row.title,
    scopeKind: row.scope_kind,
    targetPromptRole: row.target_prompt_role,
    status: row.status,
    evaluationState: row.evaluation_state,
    acceptanceVerdict: row.acceptance_verdict,
    acceptanceReason: row.acceptance_reason,
    weaknessSummary: row.weakness_summary,
    examplesMinimized: Array.isArray(row.examples_minimized_json)
      ? row.examples_minimized_json
      : [],
    baselineSnapshot: row.baseline_snapshot_json,
    proposedPatch: row.proposed_patch_json ?? {},
    exactDiff: Array.isArray(row.exact_diff_json) ? row.exact_diff_json : [],
    baselineMetrics: row.baseline_metrics_json ?? null,
    candidateMetrics: row.candidate_metrics_json ?? null,
    heldOutSetId: row.held_out_set_id,
    heldOutUseIndex: row.held_out_use_index,
    heldOutResults: row.held_out_results_json ?? null,
    iterationCount: Number(row.iteration_count),
    maxIterations: Number(row.max_iterations),
    tokenBudgetLimit: Number(row.token_budget_limit),
    usedTokens: Number(row.used_tokens),
    durationBudgetMs: Number(row.duration_budget_ms),
    usedDurationMs: Number(row.used_duration_ms),
    modelCallsCount: Number(row.model_calls_count),
    requiresModelRebenchmark: Boolean(row.requires_model_rebenchmark),
    createdBy: row.created_by,
    reviewedBy: row.reviewed_by,
    reviewNotes: row.review_notes,
    reviewedAt: toOptIso(row.reviewed_at),
    activatedPromptVersion: row.activated_prompt_version,
    activatedWorkflowVersion: row.activated_workflow_version,
    activatedRoutingVersion: row.activated_routing_version,
    rolledBackBy: row.rolled_back_by,
    rolledBackAt: toOptIso(row.rolled_back_at),
    postActivationMonitoring: row.post_activation_metrics_json ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapRunRow(row: DbOptRunRow): OptimizationRunRecord {
  return {
    id: Number(row.id),
    proposalId: row.proposal_id,
    requestedBy: row.requested_by,
    mode: row.mode,
    status: row.status,
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    maxIterations: Number(row.max_iterations),
    maxTotalTokens: Number(row.max_total_tokens),
    usedTokens: Number(row.used_tokens),
    maxDurationMs: Number(row.max_duration_ms),
    errorMessage: row.error_message,
    startedAt: toOptIso(row.started_at),
    completedAt: toOptIso(row.completed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function inferScopeKind(patch: BoundedCandidatePatch): ImprovementScopeKind {
  const keys = [
    patch.prompt ? "p" : null,
    patch.workflowTuning ? "w" : null,
    patch.routingPreferences ? "r" : null,
  ].filter(Boolean);
  if (keys.length > 1) return "composite";
  if (patch.prompt) return "prompt_template";
  if (patch.workflowTuning) return "workflow_tuning";
  return "routing_preferences";
}

export async function enqueueImprovementProposal(input: {
  actor: AuthenticatedEmployee;
  title?: string;
  targetPromptRole: PromptRoleKey;
  weaknessFocus?: string;
  explicitCandidatePatch?: unknown;
  simulateUnmeasuredOnly?: boolean;
  maxIterations?: number;
  maxTotalTokens?: number;
  maxDurationMs?: number;
}): Promise<
  | { ok: true; proposal: OptimizationProposalRecord; run: OptimizationRunRecord | null }
  | { ok: false; status: 400; error: string }
> {
  await ensureDatabaseSchema();
  const policy = await getAcceptancePolicy();
  const maxIterations = Math.min(
    policy.maxIterationsPerRun,
    Math.max(1, Math.floor(input.maxIterations ?? 2))
  );
  const maxTotalTokens = Math.min(
    policy.maxTokensPerRun,
    Math.max(500, Math.floor(input.maxTotalTokens ?? policy.maxTokensPerRun))
  );
  const maxDurationMs = Math.min(
    policy.maxDurationMsPerRun,
    Math.max(10_000, Math.floor(input.maxDurationMs ?? policy.maxDurationMsPerRun))
  );

  let explicitPatch: BoundedCandidatePatch | null = null;
  if (input.explicitCandidatePatch !== undefined) {
    const check = await validateBoundedCandidatePatch(input.explicitCandidatePatch);
    if (!check.ok) {
      return { ok: false, status: 400, error: check.error };
    }
    explicitPatch = check.patch;
  }

  const selection = await selectMinimizedExamplesAndWeakness({
    targetPromptRole: input.targetPromptRole,
    preferredWeaknessFocus: input.weaknessFocus,
  });

  const proposalId = `opt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const initialPatch: BoundedCandidatePatch = explicitPatch ?? {};
  const exactDiff =
    explicitPatch !== null
      ? await computeExactDiffEntries({
          targetPromptRole: input.targetPromptRole,
          patch: explicitPatch,
        })
      : [];

  const scopeKind: ImprovementScopeKind = explicitPatch
    ? inferScopeKind(explicitPatch)
    : "composite";
  const title =
    input.title?.trim() ||
    `Improvement Proposal (${input.targetPromptRole}) — Bounded Efficiency & Quality`;

  const pool = getPgPool();
  const client = await pool.connect();
  let createdProposal: DbProposalRow;
  let createdRun: DbOptRunRow | null = null;

  try {
    await client.query("BEGIN");
    const propRes = await client.query<DbProposalRow>(
      `INSERT INTO optimization_proposals (
        id, title, scope_kind, target_prompt_role,
        status, evaluation_state, acceptance_verdict,
        weakness_summary, examples_minimized_json,
        baseline_snapshot_json, proposed_patch_json, exact_diff_json,
        iteration_count, max_iterations, token_budget_limit, duration_budget_ms,
        created_by
      ) VALUES (
        $1,$2,$3,$4,
        $5,'unmeasured','unmeasured',
        $6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,
        0,$11,$12,$13,$14
      ) RETURNING *`,
      [
        proposalId,
        title.slice(0, 160),
        scopeKind,
        input.targetPromptRole,
        input.simulateUnmeasuredOnly ? "awaiting_review" : "queued",
        selection.weaknessSummary,
        JSON.stringify(selection.examples),
        JSON.stringify(selection.baselineSnapshot),
        JSON.stringify(initialPatch),
        JSON.stringify(exactDiff),
        maxIterations,
        maxTotalTokens,
        maxDurationMs,
        input.actor.id,
      ]
    );
    createdProposal = propRes.rows[0];

    if (!input.simulateUnmeasuredOnly) {
      const mode = explicitPatch ? "evaluate_candidate" : "propose_and_evaluate";
      const runRes = await client.query<DbOptRunRow>(
        `INSERT INTO optimization_runs (
          proposal_id, requested_by, mode, status,
          max_iterations, max_total_tokens, max_duration_ms
        ) VALUES ($1,$2,$3,'queued',$4,$5,$6)
        RETURNING *`,
        [
          proposalId,
          input.actor.id,
          mode,
          maxIterations,
          maxTotalTokens,
          maxDurationMs,
        ]
      );
      createdRun = runRes.rows[0];
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "optimization.proposal_created",
    resourceType: "system",
    resourceId: proposalId,
    decision: "allow",
    reason: `Queued bounded optimization proposal "${title}" for role=${input.targetPromptRole} outside employee execution.`,
    metadata: {
      scopeKind,
      simulateUnmeasuredOnly: Boolean(input.simulateUnmeasuredOnly),
      maxIterations,
      maxTotalTokens,
      maxDurationMs,
    },
  });

  return {
    ok: true,
    proposal: mapProposalRow(createdProposal),
    run: createdRun ? mapRunRow(createdRun) : null,
  };
}

export async function recoverExpiredOptimizationLeases(): Promise<number> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{ id: string | number; proposal_id: string }>(
    `UPDATE optimization_runs
     SET status = CASE WHEN attempt_count < max_attempts THEN 'queued' ELSE 'failed' END,
         lease_owner = NULL,
         lease_expires_at = NULL,
         error_message = 'Recovered abandoned optimization run after lease expiry.',
         updated_at = NOW()
     WHERE status = 'running'
       AND lease_expires_at IS NOT NULL
       AND lease_expires_at < NOW()
     RETURNING id, proposal_id`
  );
  for (const row of res.rows) {
    await dbQuery(
      `UPDATE optimization_proposals
       SET status = CASE WHEN (SELECT status FROM optimization_runs WHERE id = $1) = 'failed' THEN 'failed' ELSE 'queued' END,
           evaluation_state = CASE WHEN (SELECT status FROM optimization_runs WHERE id = $1) = 'failed' THEN 'failed' ELSE 'unmeasured' END,
           updated_at = NOW()
       WHERE id = $2`,
      [row.id, row.proposal_id]
    );
  }
  return res.rows.length;
}

export async function claimNextOptimizationRun(
  workerId: string,
  leaseSeconds: number
): Promise<OptimizationRunRecord | null> {
  const res = await dbQuery<DbOptRunRow>(
    `WITH next_opt AS (
       SELECT id
       FROM optimization_runs
       WHERE status = 'queued'
       ORDER BY created_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE optimization_runs o
     SET status = 'running',
         attempt_count = attempt_count + 1,
         lease_owner = $1,
         lease_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
         heartbeat_at = NOW(),
         started_at = COALESCE(started_at, NOW()),
         updated_at = NOW()
     FROM next_opt
     WHERE o.id = next_opt.id
     RETURNING o.*`,
    [workerId, leaseSeconds]
  );
  return res.rows[0] ? mapRunRow(res.rows[0]) : null;
}

export async function executeClaimedOptimizationRun(input: {
  run: OptimizationRunRecord;
  workerSignal?: AbortSignal;
  renewLease?: () => Promise<void>;
}): Promise<OptimizationProposalRecord> {
  await ensureDatabaseSchema();
  const tStart = Date.now();
  const { run } = input;

  const propRes = await dbQuery<DbProposalRow>(
    `SELECT * FROM optimization_proposals WHERE id = $1 LIMIT 1`,
    [run.proposalId]
  );
  const propRow = propRes.rows[0];
  if (!propRow) {
    throw new Error(`Optimization proposal ${run.proposalId} not found.`);
  }
  const proposal = mapProposalRow(propRow);

  await dbQuery(
    `UPDATE optimization_proposals
     SET status = 'evaluating', evaluation_state = 'running', updated_at = NOW()
     WHERE id = $1`,
    [proposal.id]
  );

  let usedTokens = 0;
  let modelCalls = 0;

  try {
    const targetRole: PromptRoleKey = proposal.targetPromptRole ?? "reporting";
    let patch = proposal.proposedPatch;
    let exactDiff = proposal.exactDiff;

    if (
      run.mode === "propose_and_evaluate" ||
      (!patch.prompt && !patch.workflowTuning && !patch.routingPreferences)
    ) {
      const gen = await generateCandidateImprovementProposal({
        targetPromptRole: targetRole,
        examples: proposal.examplesMinimized,
        weaknessSummary: proposal.weaknessSummary,
        signal: input.workerSignal,
      });
      patch = gen.patch;
      usedTokens += gen.tokensUsed;
      modelCalls += gen.modelCalls;
      exactDiff = await computeExactDiffEntries({
        targetPromptRole: targetRole,
        patch,
      });
    }

    if (input.renewLease) {
      await input.renewLease();
    }

    const remainingTokens = Math.max(400, run.maxTotalTokens - usedTokens);
    const remainingMs = Math.max(8_000, run.maxDurationMs - (Date.now() - tStart));

    const evalOutcome = await runIsolatedBaselineVsCandidateEvaluation({
      targetPromptRole: targetRole,
      patch,
      tokenBudgetLimit: remainingTokens,
      durationBudgetMs: remainingMs,
      signal: input.workerSignal,
    });

    usedTokens += evalOutcome.tokensUsed;
    modelCalls += evalOutcome.modelCalls;
    const totalDurationMs = Date.now() - tStart;

    const passed = evalOutcome.verdict.acceptanceVerdict === "passed";
    const finalStatus = passed ? "awaiting_review" : "rejected_by_gate";
    const scopeKind = inferScopeKind(patch);

    const updProp = await dbQuery<DbProposalRow>(
      `UPDATE optimization_proposals
       SET scope_kind = $2,
           status = $3,
           evaluation_state = 'measured',
           acceptance_verdict = $4,
           acceptance_reason = $5,
           proposed_patch_json = $6::jsonb,
           exact_diff_json = $7::jsonb,
           baseline_metrics_json = $8::jsonb,
           candidate_metrics_json = $9::jsonb,
           held_out_set_id = $10,
           held_out_use_index = $11,
           held_out_results_json = $12::jsonb,
           iteration_count = 1,
           used_tokens = $13,
           used_duration_ms = $14,
           model_calls_count = $15,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        proposal.id,
        scopeKind,
        finalStatus,
        evalOutcome.verdict.acceptanceVerdict,
        evalOutcome.verdict.reason,
        JSON.stringify(patch),
        JSON.stringify(exactDiff),
        JSON.stringify(evalOutcome.baselineMetrics),
        JSON.stringify(evalOutcome.candidateMetrics),
        evalOutcome.heldOutSummary.heldOutSetId,
        evalOutcome.heldOutSummary.useIndex,
        JSON.stringify(evalOutcome.heldOutSummary),
        usedTokens,
        totalDurationMs,
        modelCalls,
      ]
    );

    await dbQuery(
      `UPDATE optimization_runs
       SET status = 'completed',
           used_tokens = $2,
           lease_owner = NULL,
           lease_expires_at = NULL,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [run.id, usedTokens]
    );

    await recordAuditEvent({
      actorId: run.requestedBy,
      action: passed
        ? "optimization.proposal_evaluated_ready"
        : "optimization.proposal_rejected_by_gate",
      resourceType: "system",
      resourceId: proposal.id,
      decision: passed ? "allow" : "deny",
      reason: evalOutcome.verdict.reason,
      metadata: {
        verdict: evalOutcome.verdict.acceptanceVerdict,
        heldOutSetId: evalOutcome.heldOutSummary.heldOutSetId,
        useIndex: evalOutcome.heldOutSummary.useIndex,
        usedTokens,
        modelCalls,
      },
    });

    return mapProposalRow(updProp.rows[0]);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await dbQuery(
      `UPDATE optimization_proposals
       SET status = 'failed',
           evaluation_state = 'failed',
           acceptance_verdict = 'failed_error',
           acceptance_reason = $2,
           used_tokens = $3,
           used_duration_ms = $4,
           model_calls_count = $5,
           updated_at = NOW()
       WHERE id = $1`,
      [proposal.id, errMsg.slice(0, 600), usedTokens, Date.now() - tStart, modelCalls]
    );
    await dbQuery(
      `UPDATE optimization_runs
       SET status = 'failed',
           error_message = $2,
           used_tokens = $3,
           lease_owner = NULL,
           lease_expires_at = NULL,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [run.id, errMsg.slice(0, 600), usedTokens]
    );
    throw err;
  }
}

export async function reviewOptimizationProposal(input: {
  actor: AuthenticatedEmployee;
  proposalId: string;
  decision: "approve" | "reject" | "rollback";
  reviewNotes?: string;
  stagedActivation?: boolean;
}): Promise<
  | { ok: true; proposal: OptimizationProposalRecord }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbProposalRow>(
    `SELECT * FROM optimization_proposals WHERE id = $1 LIMIT 1`,
    [input.proposalId]
  );
  const row = res.rows[0];
  if (!row) {
    return {
      ok: false,
      status: 404,
      error: `Optimization proposal "${input.proposalId}" not found.`,
    };
  }
  const proposal = mapProposalRow(row);
  const notes = (input.reviewNotes ?? "").trim().slice(0, 400);

  if (input.decision === "reject") {
    if (
      proposal.status === "approved_activated" ||
      proposal.status === "staged_activated"
    ) {
      return {
        ok: false,
        status: 409,
        error: "Cannot reject an already activated proposal; use rollback instead.",
      };
    }
    const upd = await dbQuery<DbProposalRow>(
      `UPDATE optimization_proposals
       SET status = 'rejected_by_admin',
           reviewed_by = $2,
           review_notes = $3,
           reviewed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [proposal.id, input.actor.id, notes || "Rejected by administrator review."]
    );
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "optimization.proposal_rejected_by_admin",
      resourceType: "system",
      resourceId: proposal.id,
      decision: "deny",
      reason: notes || "Administrator rejected optimization proposal.",
    });
    return { ok: true, proposal: mapProposalRow(upd.rows[0]) };
  }

  if (input.decision === "rollback") {
    if (
      proposal.status !== "approved_activated" &&
      proposal.status !== "staged_activated"
    ) {
      return {
        ok: false,
        status: 409,
        error: `Proposal "${proposal.id}" is in status "${proposal.status}" and cannot be rolled back.`,
      };
    }

    if (
      proposal.activatedPromptVersion !== null &&
      proposal.status === "approved_activated" &&
      proposal.baselineSnapshot.promptRole &&
      proposal.baselineSnapshot.promptVersion
    ) {
      await publishPromptVersion({
        actor: input.actor,
        roleKey: proposal.baselineSnapshot.promptRole,
        version: proposal.baselineSnapshot.promptVersion,
      });
    }

    if (proposal.activatedWorkflowVersion !== null) {
      await rollbackWorkflowTuningProfile({
        actor: input.actor,
        targetVersion: proposal.baselineSnapshot.workflowTuningVersion,
      });
    }

    if (proposal.activatedRoutingVersion !== null) {
      await rollbackRoutingPolicy({
        actor: input.actor,
        targetVersion: proposal.baselineSnapshot.routingPolicyVersion,
      });
    }

    const upd = await dbQuery<DbProposalRow>(
      `UPDATE optimization_proposals
       SET status = 'rolled_back',
           rolled_back_by = $2,
           rolled_back_at = NOW(),
           review_notes = COALESCE(NULLIF($3, ''), review_notes),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [proposal.id, input.actor.id, notes]
    );

    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "optimization.proposal_rolled_back",
      resourceType: "system",
      resourceId: proposal.id,
      decision: "allow",
      reason: `Rolled back proposal "${proposal.id}" to prior baseline versions.`,
      metadata: {
        baselineSnapshot: proposal.baselineSnapshot,
      },
    });

    return { ok: true, proposal: mapProposalRow(upd.rows[0]) };
  }

  // Approve & Activate path
  if (proposal.status !== "awaiting_review") {
    return {
      ok: false,
      status: 409,
      error: `Proposal "${proposal.id}" is in status "${proposal.status}" (verdict=${proposal.acceptanceVerdict}) and cannot be activated.`,
    };
  }
  if (proposal.evaluationState !== "measured") {
    return {
      ok: false,
      status: 409,
      error: `Proposal "${proposal.id}" has evaluationState="${proposal.evaluationState}". Unmeasured or failed candidates cannot be activated.`,
    };
  }
  if (proposal.acceptanceVerdict !== "passed") {
    return {
      ok: false,
      status: 409,
      error: `Proposal "${proposal.id}" failed acceptance checks (${proposal.acceptanceVerdict}): ${proposal.acceptanceReason ?? "rejected by gate"}.`,
    };
  }

  // Re-validate bounded patch before activation
  const patchCheck = await validateBoundedCandidatePatch(proposal.proposedPatch);
  if (!patchCheck.ok) {
    return { ok: false, status: 409, error: patchCheck.error };
  }
  const patch = patchCheck.patch;
  const staged = Boolean(input.stagedActivation);

  let activatedPromptVersion: number | null = null;
  let activatedWorkflowVersion: number | null = null;
  let activatedRoutingVersion: number | null = null;
  let requiresModelRebenchmark = false;

  if (patch.prompt) {
    // In stagedActivation mode (e.g. automated tests), save prompt version as draft so live
    // approved model fingerprints aren't invalidated as stale; live admin activation publishes it.
    const createdPrompt = await createPromptVersion({
      actor: input.actor,
      roleKey: patch.prompt.roleKey,
      systemInstructions: patch.prompt.systemInstructions,
      changeNotes: `${patch.prompt.changeNotes} [${proposal.id}]`,
      publishImmediately: !staged,
    });
    activatedPromptVersion = createdPrompt.version;
    if (!staged) {
      requiresModelRebenchmark = true;
    }
  }

  if (patch.workflowTuning) {
    const wtRes = await createAndActivateWorkflowTuningProfile({
      actor: input.actor,
      profileName: `Approved Tuning (${proposal.id})`,
      patch: patch.workflowTuning,
    });
    if (!wtRes.ok) {
      return { ok: false, status: 400, error: wtRes.error };
    }
    activatedWorkflowVersion = wtRes.profile.version;
  }

  if (patch.routingPreferences) {
    const currentRouting = await getRoutingPolicyByVersion();
    const rpRes = await createAndActivateRoutingPolicy({
      actor: input.actor,
      policyName: patch.routingPreferences.policyName,
      description: `Bounded routing preference update from approved proposal ${proposal.id} (category thresholds & gates unchanged).`,
      categoryThresholds: currentRouting.categoryThresholds,
      rankingWeights: patch.routingPreferences.rankingWeights,
      fallbackEnabled: currentRouting.fallbackEnabled,
      allowExternalProviders: false,
    });
    if (!rpRes.ok) {
      return { ok: false, status: 400, error: rpRes.error };
    }
    activatedRoutingVersion = rpRes.policy.version;
  }

  const nextStatus = staged ? "staged_activated" : "approved_activated";
  const initialMonitoring: PostActivationMonitoringSnapshot = {
    windowStart: new Date().toISOString(),
    measuredCalls: 0,
    completedCalls: 0,
    failedCalls: 0,
    avgLatencyMs: null,
    avgTokens: null,
    injectionSignalCount: 0,
    status: "unmeasured",
  };

  const upd = await dbQuery<DbProposalRow>(
    `UPDATE optimization_proposals
     SET status = $2,
         requires_model_rebenchmark = $3,
         reviewed_by = $4,
         review_notes = $5,
         reviewed_at = NOW(),
         activated_prompt_version = $6,
         activated_workflow_version = $7,
         activated_routing_version = $8,
         post_activation_metrics_json = $9::jsonb,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      proposal.id,
      nextStatus,
      requiresModelRebenchmark,
      input.actor.id,
      notes ||
        (staged
          ? "Activated in staged verification mode."
          : "Approved and activated by administrator."),
      activatedPromptVersion,
      activatedWorkflowVersion,
      activatedRoutingVersion,
      JSON.stringify(initialMonitoring),
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: staged
      ? "optimization.proposal_staged_activated"
      : "optimization.proposal_approved_activated",
    resourceType: "system",
    resourceId: proposal.id,
    decision: "allow",
    reason: `Activated bounded improvement proposal "${proposal.id}" after admin review.`,
    metadata: {
      activatedPromptVersion,
      activatedWorkflowVersion,
      activatedRoutingVersion,
      staged,
      requiresModelRebenchmark,
    },
  });

  return { ok: true, proposal: mapProposalRow(upd.rows[0]) };
}

async function computePostActivationMonitoring(
  proposal: OptimizationProposalRecord
): Promise<PostActivationMonitoringSnapshot | null> {
  if (
    proposal.status !== "approved_activated" &&
    proposal.status !== "staged_activated"
  ) {
    return proposal.postActivationMonitoring;
  }
  const sinceIso = proposal.reviewedAt ?? proposal.updatedAt;
  const [runsRes, secRes] = await Promise.all([
    dbQuery<{
      total: string;
      completed: string;
      failed: string;
      avg_latency: string | null;
      avg_tokens: string | null;
    }>(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE status = 'completed') AS completed,
         COUNT(*) FILTER (WHERE status <> 'completed') AS failed,
         ROUND(AVG(generation_duration_ms))::int AS avg_latency,
         ROUND(AVG(total_tokens))::int AS avg_tokens
       FROM inference_runs
       WHERE created_at >= $1::timestamptz
         AND call_kind NOT IN ('benchmark', 'eval_benchmark', 'optimization_eval', 'optimization_proposal')`,
      [sinceIso]
    ),
    dbQuery<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt
       FROM audit_records
       WHERE created_at >= $1::timestamptz
         AND action = 'security.prompt_injection_signal'`,
      [sinceIso]
    ),
  ]);

  const total = Number(runsRes.rows[0]?.total ?? 0);
  const completed = Number(runsRes.rows[0]?.completed ?? 0);
  const failed = Number(runsRes.rows[0]?.failed ?? 0);
  const injectionSignalCount = Number(secRes.rows[0]?.cnt ?? 0);

  let status: "unmeasured" | "healthy" | "degraded" = "unmeasured";
  if (total > 0) {
    status = failed > completed ? "degraded" : "healthy";
  }

  return {
    windowStart: sinceIso,
    measuredCalls: total,
    completedCalls: completed,
    failedCalls: failed,
    avgLatencyMs:
      runsRes.rows[0]?.avg_latency !== null
        ? Number(runsRes.rows[0]?.avg_latency)
        : null,
    avgTokens:
      runsRes.rows[0]?.avg_tokens !== null
        ? Number(runsRes.rows[0]?.avg_tokens)
        : null,
    injectionSignalCount,
    status,
  };
}

export async function getOptimizationOverview() {
  await ensureDatabaseSchema();
  const [
    proposalsRes,
    runsRes,
    heldOutSets,
    acceptancePolicy,
    promptTemplates,
    activeTuning,
    tuningProfiles,
    activeRouting,
    routingPolicies,
  ] = await Promise.all([
    dbQuery<DbProposalRow>(
      `SELECT * FROM optimization_proposals ORDER BY created_at DESC LIMIT 25`
    ),
    dbQuery<DbOptRunRow>(
      `SELECT * FROM optimization_runs ORDER BY created_at DESC LIMIT 20`
    ),
    listHeldOutSets(),
    getAcceptancePolicy(),
    listPromptTemplates(),
    getActiveWorkflowTuningProfile(),
    listWorkflowTuningProfiles(10),
    getRoutingPolicyByVersion(),
    listRoutingPolicies(10),
  ]);

  const proposals = await Promise.all(
    proposalsRes.rows.map(async (row) => {
      const mapped = mapProposalRow(row);
      const monitoring = await computePostActivationMonitoring(mapped);
      return {
        ...mapped,
        postActivationMonitoring: monitoring,
      };
    })
  );

  return {
    governanceNotice:
      "Administrator-reviewed configuration & prompt tuning only. This loop never modifies source code, model weights, employee permissions, approval rules, or security policies, and never activates changes without explicit admin approval.",
    proposals,
    runs: runsRes.rows.map(mapRunRow),
    heldOutSets,
    acceptancePolicy,
    baseline: {
      promptTemplates,
      workflowTuning: activeTuning,
      workflowTuningHistory: tuningProfiles,
      routingPolicy: activeRouting,
      routingPolicyHistory: routingPolicies,
    },
  };
}

export async function executeProposalWorkerOrSyncFallback(input: {
  proposalId: string;
  requestedById: string;
}): Promise<OptimizationProposalRecord> {
  const res = await dbQuery<DbOptRunRow>(
    `SELECT * FROM optimization_runs
     WHERE proposal_id = $1 AND status IN ('queued','running')
     ORDER BY id DESC LIMIT 1`,
    [input.proposalId]
  );
  if (!res.rows[0]) {
    const p = await dbQuery<DbProposalRow>(
      `SELECT * FROM optimization_proposals WHERE id = $1 LIMIT 1`,
      [input.proposalId]
    );
    if (!p.rows[0]) throw new Error("Proposal not found");
    return mapProposalRow(p.rows[0]);
  }
  const actor = await getActiveEmployeeById(input.requestedById);
  if (!actor || actor.role !== "admin") {
    throw new Error("Only active admin can run optimization job.");
  }
  const claimed = await dbQuery<DbOptRunRow>(
    `UPDATE optimization_runs
     SET status = 'running', attempt_count = attempt_count + 1, started_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [res.rows[0].id]
  );
  return executeClaimedOptimizationRun({
    run: mapRunRow(claimed.rows[0]),
  });
}

export { refreshHeldOutSet };
