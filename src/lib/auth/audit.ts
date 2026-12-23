import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { redactSecretsFromText, scrubSensitiveObject } from "@/lib/ops/logging";
import type { AuditRecordEntry } from "./types";

function scrubMetadata(
  input?: Record<string, unknown>
): Record<string, unknown> {
  return scrubSensitiveObject(input);
}

export async function recordAuditEvent(input: {
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  resourceType?: string | null;
  resourceId?: string | null;
  decision: "allow" | "deny" | "error";
  reason?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await ensureDatabaseSchema();
    await dbQuery(
      `INSERT INTO audit_records (
        actor_id, actor_role, action, resource_type, resource_id, decision, reason, metadata
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [
        input.actorId ?? null,
        input.actorRole ?? null,
        input.action,
        input.resourceType ?? null,
        input.resourceId ?? null,
        input.decision,
        input.reason ? redactSecretsFromText(input.reason, 600) : null,
        JSON.stringify(scrubMetadata(input.metadata)),
      ]
    );
  } catch (err) {
    console.error("[Sanctiva Audit] Failed to write audit record:", err);
  }
}

interface DbAuditRow {
  id: string | number;
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  decision: "allow" | "deny" | "error";
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: Date | string;
}

export async function listAuditRecords(limit = 50): Promise<AuditRecordEntry[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbAuditRow>(
    `SELECT * FROM audit_records ORDER BY created_at DESC, id DESC LIMIT $1`,
    [limit]
  );

  return res.rows.map((row) => ({
    id: Number(row.id),
    actorId: row.actor_id,
    actorRole: row.actor_role,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    decision: row.decision,
    reason: row.reason,
    metadata: row.metadata ?? {},
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  }));
}
