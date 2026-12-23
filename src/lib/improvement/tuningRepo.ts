import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import {
  WORKFLOW_TUNING_BOUNDS,
  type CandidateWorkflowPatch,
  type WorkflowTuningProfileRecord,
} from "./types";

interface DbWorkflowTuningRow {
  version: number;
  status: "draft" | "active" | "archived";
  profile_name: string;
  change_notes: string;
  rag_top_k: number;
  rag_min_score: string | number;
  max_documents_total_tokens: number;
  max_document_item_tokens: number;
  max_history_messages: number;
  max_summary_tokens: number;
  skip_planner_llm_on_scoped_report: boolean;
  compact_retrieval_queries: boolean;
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

function mapTuningRow(row: DbWorkflowTuningRow): WorkflowTuningProfileRecord {
  return {
    version: row.version,
    status: row.status,
    profileName: row.profile_name,
    changeNotes: row.change_notes,
    ragTopK: Number(row.rag_top_k),
    ragMinScore: Number(row.rag_min_score),
    maxDocumentsTotalTokens: Number(row.max_documents_total_tokens),
    maxDocumentItemTokens: Number(row.max_document_item_tokens),
    maxHistoryMessages: Number(row.max_history_messages),
    maxSummaryTokens: Number(row.max_summary_tokens),
    skipPlannerLlmOnScopedReport: Boolean(row.skip_planner_llm_on_scoped_report),
    compactRetrievalQueries: Boolean(row.compact_retrieval_queries),
    createdBy: row.created_by,
    activatedBy: row.activated_by,
    previousActiveVersion: row.previous_active_version,
    createdAt: toIso(row.created_at),
    activatedAt: toOptIso(row.activated_at),
  };
}

export function validateAndApplyWorkflowPatch(
  baseline: WorkflowTuningProfileRecord,
  patch: CandidateWorkflowPatch
):
  | { ok: true; next: Omit<WorkflowTuningProfileRecord, "version" | "status" | "createdBy" | "activatedBy" | "previousActiveVersion" | "createdAt" | "activatedAt"> }
  | { ok: false; error: string } {
  const b = WORKFLOW_TUNING_BOUNDS;
  const ragTopK = patch.ragTopK ?? baseline.ragTopK;
  if (!Number.isInteger(ragTopK) || ragTopK < b.ragTopK.min || ragTopK > b.ragTopK.max) {
    return {
      ok: false,
      error: `ragTopK must be an integer between ${b.ragTopK.min} and ${b.ragTopK.max}.`,
    };
  }

  const ragMinScore =
    patch.ragMinScore !== undefined
      ? Math.round(patch.ragMinScore * 1000) / 1000
      : baseline.ragMinScore;
  if (
    !Number.isFinite(ragMinScore) ||
    ragMinScore < b.ragMinScore.min ||
    ragMinScore > b.ragMinScore.max
  ) {
    return {
      ok: false,
      error: `ragMinScore must be between ${b.ragMinScore.min} and ${b.ragMinScore.max}.`,
    };
  }

  const maxDocumentsTotalTokens =
    patch.maxDocumentsTotalTokens ?? baseline.maxDocumentsTotalTokens;
  if (
    !Number.isInteger(maxDocumentsTotalTokens) ||
    maxDocumentsTotalTokens < b.maxDocumentsTotalTokens.min ||
    maxDocumentsTotalTokens > b.maxDocumentsTotalTokens.max
  ) {
    return {
      ok: false,
      error: `maxDocumentsTotalTokens must be an integer between ${b.maxDocumentsTotalTokens.min} and ${b.maxDocumentsTotalTokens.max}.`,
    };
  }

  const maxDocumentItemTokens =
    patch.maxDocumentItemTokens ?? baseline.maxDocumentItemTokens;
  if (
    !Number.isInteger(maxDocumentItemTokens) ||
    maxDocumentItemTokens < b.maxDocumentItemTokens.min ||
    maxDocumentItemTokens > b.maxDocumentItemTokens.max
  ) {
    return {
      ok: false,
      error: `maxDocumentItemTokens must be an integer between ${b.maxDocumentItemTokens.min} and ${b.maxDocumentItemTokens.max}.`,
    };
  }

  const maxHistoryMessages = patch.maxHistoryMessages ?? baseline.maxHistoryMessages;
  if (
    !Number.isInteger(maxHistoryMessages) ||
    maxHistoryMessages < b.maxHistoryMessages.min ||
    maxHistoryMessages > b.maxHistoryMessages.max
  ) {
    return {
      ok: false,
      error: `maxHistoryMessages must be an integer between ${b.maxHistoryMessages.min} and ${b.maxHistoryMessages.max}.`,
    };
  }

  const maxSummaryTokens = patch.maxSummaryTokens ?? baseline.maxSummaryTokens;
  if (
    !Number.isInteger(maxSummaryTokens) ||
    maxSummaryTokens < b.maxSummaryTokens.min ||
    maxSummaryTokens > b.maxSummaryTokens.max
  ) {
    return {
      ok: false,
      error: `maxSummaryTokens must be an integer between ${b.maxSummaryTokens.min} and ${b.maxSummaryTokens.max}.`,
    };
  }

  return {
    ok: true,
    next: {
      profileName: `Workflow Tuning Candidate`,
      changeNotes: (patch.changeNotes ?? "Bounded workflow/retrieval improvement").trim().slice(0, 300),
      ragTopK,
      ragMinScore,
      maxDocumentsTotalTokens,
      maxDocumentItemTokens,
      maxHistoryMessages,
      maxSummaryTokens,
      skipPlannerLlmOnScopedReport:
        patch.skipPlannerLlmOnScopedReport ?? baseline.skipPlannerLlmOnScopedReport,
      compactRetrievalQueries:
        patch.compactRetrievalQueries ?? baseline.compactRetrievalQueries,
    },
  };
}

export async function getActiveWorkflowTuningProfile(): Promise<WorkflowTuningProfileRecord> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbWorkflowTuningRow>(
    `SELECT * FROM workflow_tuning_profiles WHERE status = 'active' ORDER BY version DESC LIMIT 1`
  );
  if (res.rows[0]) {
    return mapTuningRow(res.rows[0]);
  }
  const fallback = await dbQuery<DbWorkflowTuningRow>(
    `SELECT * FROM workflow_tuning_profiles ORDER BY version DESC LIMIT 1`
  );
  if (!fallback.rows[0]) {
    throw new Error("Missing baseline workflow_tuning_profiles v1 row.");
  }
  return mapTuningRow(fallback.rows[0]);
}

export async function listWorkflowTuningProfiles(
  limit = 15
): Promise<WorkflowTuningProfileRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbWorkflowTuningRow>(
    `SELECT * FROM workflow_tuning_profiles ORDER BY version DESC LIMIT $1`,
    [limit]
  );
  return res.rows.map(mapTuningRow);
}

export async function createAndActivateWorkflowTuningProfile(input: {
  actor: AuthenticatedEmployee;
  profileName: string;
  patch: CandidateWorkflowPatch;
}): Promise<
  | { ok: true; profile: WorkflowTuningProfileRecord }
  | { ok: false; status: 400; error: string }
> {
  await ensureDatabaseSchema();
  const baseline = await getActiveWorkflowTuningProfile();
  const validated = validateAndApplyWorkflowPatch(baseline, input.patch);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  const pool = getPgPool();
  const client = await pool.connect();
  let created: DbWorkflowTuningRow;
  try {
    await client.query("BEGIN");
    const activeRes = await client.query<{ version: number }>(
      `SELECT version FROM workflow_tuning_profiles WHERE status = 'active' ORDER BY version DESC LIMIT 1 FOR UPDATE`
    );
    const prevVersion = activeRes.rows[0]?.version ?? null;
    const maxRes = await client.query<{ next_ver: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_ver FROM workflow_tuning_profiles`
    );
    const nextVersion = maxRes.rows[0].next_ver;

    await client.query(
      `UPDATE workflow_tuning_profiles SET status = 'archived' WHERE status = 'active'`
    );

    const insRes = await client.query<DbWorkflowTuningRow>(
      `INSERT INTO workflow_tuning_profiles (
        version, status, profile_name, change_notes,
        rag_top_k, rag_min_score, max_documents_total_tokens, max_document_item_tokens,
        max_history_messages, max_summary_tokens,
        skip_planner_llm_on_scoped_report, compact_retrieval_queries,
        created_by, activated_by, previous_active_version, activated_at
      ) VALUES ($1,'active',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,NOW())
      RETURNING *`,
      [
        nextVersion,
        input.profileName.trim() || `Workflow Tuning v${nextVersion}`,
        validated.next.changeNotes,
        validated.next.ragTopK,
        validated.next.ragMinScore,
        validated.next.maxDocumentsTotalTokens,
        validated.next.maxDocumentItemTokens,
        validated.next.maxHistoryMessages,
        validated.next.maxSummaryTokens,
        validated.next.skipPlannerLlmOnScopedReport,
        validated.next.compactRetrievalQueries,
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
    action: "workflow_tuning.activated",
    resourceType: "system",
    resourceId: `workflow_tuning:v${created.version}`,
    decision: "allow",
    reason: `Activated bounded workflow tuning v${created.version} (${created.profile_name}).`,
  });

  return { ok: true, profile: mapTuningRow(created) };
}

export async function rollbackWorkflowTuningProfile(input: {
  actor: AuthenticatedEmployee;
  targetVersion?: number;
}): Promise<
  | { ok: true; profile: WorkflowTuningProfileRecord }
  | { ok: false; status: 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const current = await getActiveWorkflowTuningProfile();
  const targetVer = input.targetVersion ?? current.previousActiveVersion;
  if (!targetVer || targetVer === current.version) {
    return {
      ok: false,
      status: 409,
      error: "No prior workflow tuning version is available to roll back to.",
    };
  }

  const targetRes = await dbQuery<DbWorkflowTuningRow>(
    `SELECT * FROM workflow_tuning_profiles WHERE version = $1 LIMIT 1`,
    [targetVer]
  );
  if (!targetRes.rows[0]) {
    return {
      ok: false,
      status: 404,
      error: `Workflow tuning v${targetVer} was not found.`,
    };
  }

  const pool = getPgPool();
  const client = await pool.connect();
  let restored: DbWorkflowTuningRow;
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE workflow_tuning_profiles SET status = 'archived' WHERE status = 'active'`
    );
    const upd = await client.query<DbWorkflowTuningRow>(
      `UPDATE workflow_tuning_profiles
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
    action: "workflow_tuning.rollback",
    resourceType: "system",
    resourceId: `workflow_tuning:v${restored.version}`,
    decision: "allow",
    reason: `Rolled back workflow tuning from v${current.version} to v${restored.version}.`,
  });

  return { ok: true, profile: mapTuningRow(restored) };
}
