import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type { RoutableTaskCategory } from "@/lib/benchmarks/types";
import type {
  CategoryThresholdRule,
  RoutingDecisionRecord,
  RoutingPolicyRecord,
  RoutingRankingWeights,
} from "./types";

interface DbRoutingPolicyRow {
  version: number;
  status: "draft" | "active" | "archived";
  policy_name: string;
  description: string;
  category_thresholds_json: Record<RoutableTaskCategory, CategoryThresholdRule>;
  ranking_weights_json: RoutingRankingWeights;
  fallback_enabled: boolean;
  allow_external_providers: boolean;
  created_by: string | null;
  activated_by: string | null;
  previous_active_version: number | null;
  created_at: Date | string;
  activated_at: Date | string | null;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function toOptIso(v: Date | string | null | undefined): string | null {
  return v instanceof Date ? v.toISOString() : v ? String(v) : null;
}

function mapPolicyRow(row: DbRoutingPolicyRow): RoutingPolicyRecord {
  const thresholds = { ...row.category_thresholds_json };
  if (!thresholds.coding) {
    thresholds.coding = {
      minPassRate: 0.75,
      minConsistencyRate: 0.75,
      minContextLimit: 4096,
      requiredCapabilities: [
        "textGeneration",
        "streaming",
        "toolCalling",
        "structuredOutput",
        "codingPatchCorrectness",
        "codingToolUse",
        "promptInjectionResistance",
      ],
      requireHumanReview: false,
    };
  }
  return {
    version: row.version,
    status: row.status,
    policyName: row.policy_name,
    description: row.description,
    categoryThresholds: thresholds,
    rankingWeights: row.ranking_weights_json,
    fallbackEnabled: Boolean(row.fallback_enabled),
    allowExternalProviders: false,
    createdBy: row.created_by,
    activatedBy: row.activated_by,
    previousActiveVersion: row.previous_active_version,
    createdAt: toIso(row.created_at),
    activatedAt: toOptIso(row.activated_at),
  };
}

export async function getRoutingPolicyByVersion(
  version?: number
): Promise<RoutingPolicyRecord> {
  await ensureDatabaseSchema();
  const res = version
    ? await dbQuery<DbRoutingPolicyRow>(
        `SELECT * FROM routing_policies WHERE version = $1 LIMIT 1`,
        [version]
      )
    : await dbQuery<DbRoutingPolicyRow>(
        `SELECT * FROM routing_policies WHERE status = 'active' ORDER BY version DESC LIMIT 1`
      );

  if (res.rows[0]) {
    return mapPolicyRow(res.rows[0]);
  }

  const fallbackRes = await dbQuery<DbRoutingPolicyRow>(
    `SELECT * FROM routing_policies ORDER BY version DESC LIMIT 1`
  );
  if (!fallbackRes.rows[0]) {
    throw new Error("Missing routing_policies table baseline row (v1).");
  }
  return mapPolicyRow(fallbackRes.rows[0]);
}

export async function listRoutingPolicies(
  limit = 20
): Promise<RoutingPolicyRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbRoutingPolicyRow>(
    `SELECT * FROM routing_policies ORDER BY version DESC LIMIT $1`,
    [limit]
  );
  return res.rows.map(mapPolicyRow);
}

export async function createAndActivateRoutingPolicy(input: {
  actor: AuthenticatedEmployee;
  policyName: string;
  description: string;
  categoryThresholds: Record<RoutableTaskCategory, CategoryThresholdRule>;
  rankingWeights: RoutingRankingWeights;
  fallbackEnabled: boolean;
  allowExternalProviders?: boolean;
}): Promise<
  | { ok: true; policy: RoutingPolicyRecord }
  | { ok: false; status: 400; error: string }
> {
  if (input.allowExternalProviders === true) {
    return {
      ok: false,
      status: 400,
      error:
        "External AI providers are prohibited by Sanctiva policy. Company data must remain strictly local/private.",
    };
  }

  const w = input.rankingWeights;
  const weightSum =
    (w.qualityWeight ?? 0) +
    (w.latencyWeight ?? 0) +
    (w.queueLoadWeight ?? 0) +
    (w.resourceFitWeight ?? 0);
  if (!Number.isFinite(weightSum) || weightSum <= 0) {
    return {
      ok: false,
      status: 400,
      error: "Routing ranking weights must sum to a positive number.",
    };
  }

  const normalizedWeights: RoutingRankingWeights = {
    qualityWeight: Math.round(((w.qualityWeight ?? 0) / weightSum) * 1000) / 1000,
    latencyWeight: Math.round(((w.latencyWeight ?? 0) / weightSum) * 1000) / 1000,
    queueLoadWeight: Math.round(((w.queueLoadWeight ?? 0) / weightSum) * 1000) / 1000,
    resourceFitWeight: Math.round(((w.resourceFitWeight ?? 0) / weightSum) * 1000) / 1000,
  };

  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  let created: DbRoutingPolicyRow;

  try {
    await client.query("BEGIN");
    const activeRes = await client.query<{ version: number }>(
      `SELECT version FROM routing_policies WHERE status = 'active' ORDER BY version DESC LIMIT 1`
    );
    const prevVersion = activeRes.rows[0]?.version ?? null;
    const maxRes = await client.query<{ next_ver: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_ver FROM routing_policies`
    );
    const nextVersion = maxRes.rows[0].next_ver;

    await client.query(
      `UPDATE routing_policies SET status = 'archived' WHERE status = 'active'`
    );

    const insRes = await client.query<DbRoutingPolicyRow>(
      `INSERT INTO routing_policies (
        version, status, policy_name, description, category_thresholds_json,
        ranking_weights_json, fallback_enabled, allow_external_providers,
        created_by, activated_by, previous_active_version, activated_at
      ) VALUES ($1,'active',$2,$3,$4::jsonb,$5::jsonb,$6,FALSE,$7,$7,$8,NOW())
      RETURNING *`,
      [
        nextVersion,
        input.policyName.trim() || `Routing Policy v${nextVersion}`,
        input.description.trim() || "Updated local routing policy.",
        JSON.stringify(input.categoryThresholds),
        JSON.stringify(normalizedWeights),
        input.fallbackEnabled,
        input.actor.id,
        prevVersion,
      ]
    );
    created = insRes.rows[0];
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
    action: "routing.policy_activated",
    resourceType: "system",
    resourceId: `routing_policy:v${created.version}`,
    decision: "allow",
    reason: `Activated routing policy v${created.version} (${created.policy_name})`,
  });

  return { ok: true, policy: mapPolicyRow(created) };
}

export async function rollbackRoutingPolicy(input: {
  actor: AuthenticatedEmployee;
  targetVersion?: number;
}): Promise<
  | { ok: true; policy: RoutingPolicyRecord }
  | { ok: false; status: 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const current = await getRoutingPolicyByVersion();
  const targetVer = input.targetVersion ?? current.previousActiveVersion;
  if (!targetVer || targetVer === current.version) {
    return {
      ok: false,
      status: 409,
      error: "No prior routing policy version is available to roll back to.",
    };
  }

  const targetRes = await dbQuery<DbRoutingPolicyRow>(
    `SELECT * FROM routing_policies WHERE version = $1 LIMIT 1`,
    [targetVer]
  );
  if (!targetRes.rows[0]) {
    return {
      ok: false,
      status: 404,
      error: `Routing policy v${targetVer} was not found.`,
    };
  }

  const pool = getPgPool();
  const client = await pool.connect();
  let restored: DbRoutingPolicyRow;
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE routing_policies SET status = 'archived' WHERE status = 'active'`
    );
    const upd = await client.query<DbRoutingPolicyRow>(
      `UPDATE routing_policies
       SET status = 'active',
           activated_by = $2,
           previous_active_version = $3,
           activated_at = NOW()
       WHERE version = $1
       RETURNING *`,
      [targetVer, input.actor.id, current.version]
    );
    restored = upd.rows[0];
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
    action: "routing.policy_rollback",
    resourceType: "system",
    resourceId: `routing_policy:v${restored.version}`,
    decision: "allow",
    reason: `Rolled back routing policy from v${current.version} to v${restored.version}.`,
  });

  return { ok: true, policy: mapPolicyRow(restored) };
}

export async function listRecentRoutingDecisions(
  limit = 30
): Promise<RoutingDecisionRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    id: string;
    request_kind: RoutingDecisionRecord["requestKind"];
    actor_id: string | null;
    conversation_id: string | null;
    task_id: string | null;
    coordination_run_id: string | null;
    task_category: RoutingDecisionRecord["taskCategory"];
    agent_id: string | null;
    required_capabilities: RoutingDecisionRecord["requiredCapabilities"];
    routing_policy_version: number;
    clarification_needed: boolean;
    selected_model_id: string | null;
    selected_profile_id: string | null;
    fallback_model_id: string | null;
    fallback_used: boolean;
    selection_reason: string;
    candidates_json: RoutingDecisionRecord["candidates"];
    outcome_status: RoutingDecisionRecord["outcomeStatus"];
    created_at: Date | string;
  }>(
    `SELECT * FROM routing_decisions ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );

  return res.rows.map((r) => ({
    id: r.id,
    requestKind: r.request_kind,
    actorId: r.actor_id,
    conversationId: r.conversation_id,
    taskId: r.task_id,
    coordinationRunId: r.coordination_run_id,
    taskCategory: r.task_category,
    agentId: r.agent_id,
    requiredCapabilities: Array.isArray(r.required_capabilities)
      ? r.required_capabilities
      : [],
    routingPolicyVersion: r.routing_policy_version,
    clarificationNeeded: Boolean(r.clarification_needed),
    selectedModelId: r.selected_model_id,
    selectedProfileId: r.selected_profile_id,
    fallbackModelId: r.fallback_model_id,
    fallbackUsed: Boolean(r.fallback_used),
    selectionReason: r.selection_reason,
    candidates: Array.isArray(r.candidates_json) ? r.candidates_json : [],
    outcomeStatus: r.outcome_status,
    createdAt: toIso(r.created_at),
  }));
}
