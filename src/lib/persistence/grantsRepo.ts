import { recordAuditEvent } from "@/lib/auth/audit";
import { authorizeResourceAccess, type ProtectedResourceMeta } from "@/lib/auth/policy";
import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceGrantRecord,
  ResourceType,
} from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";

interface DbGrantRow {
  id: string | number;
  resource_type: ResourceType;
  resource_id: string;
  grantee_type: "employee" | "group" | "department";
  grantee_id: string;
  permission: GrantPermission;
  granted_by: string;
  created_at: Date | string;
}

function mapGrantRow(row: DbGrantRow): ResourceGrantRecord {
  return {
    id: Number(row.id),
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    granteeType: row.grantee_type,
    granteeId: row.grantee_id,
    permission: row.permission,
    grantedBy: row.granted_by,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export async function listResourceGrants(
  resourceType: ResourceType,
  resourceId: string
): Promise<ResourceGrantRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbGrantRow>(
    `SELECT * FROM resource_grants
     WHERE resource_type = $1 AND resource_id = $2
     ORDER BY created_at ASC, id ASC`,
    [resourceType, resourceId]
  );
  return res.rows.map(mapGrantRow);
}

async function fetchResourceMeta(
  resourceType: ResourceType,
  resourceId: string
): Promise<ProtectedResourceMeta | null> {
  const table =
    resourceType === "conversation"
      ? "conversations"
      : resourceType === "document"
        ? "documents"
        : resourceType === "project"
          ? "projects"
          : "tasks";
  const res = await dbQuery<{
    owner_id: string;
    visibility: ProtectedResourceMeta["visibility"];
    department: string | null;
  }>(`SELECT owner_id, visibility, department FROM ${table} WHERE id = $1 LIMIT 1`, [
    resourceId,
  ]);
  const row = res.rows[0];
  if (!row) return null;
  return {
    ownerId: row.owner_id,
    visibility: row.visibility,
    department: row.department,
  };
}

export async function upsertResourceGrant(input: {
  actor: AuthenticatedEmployee;
  resourceType: ResourceType;
  resourceId: string;
  granteeType: "employee" | "group" | "department";
  granteeId: string;
  permission: GrantPermission;
}): Promise<
  | { ok: true; grant: ResourceGrantRecord }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const meta = await fetchResourceMeta(input.resourceType, input.resourceId);
  if (!meta) {
    return {
      ok: false,
      status: 404,
      error: `${input.resourceType} "${input.resourceId}" not found.`,
    };
  }

  const existingGrants = await listResourceGrants(
    input.resourceType,
    input.resourceId
  );
  const decision = authorizeResourceAccess(
    input.actor,
    meta,
    "admin",
    existingGrants
  );

  if (!decision.allowed) {
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "grant.upsert_denied",
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      decision: "deny",
      reason: decision.reason,
    });
    return { ok: false, status: 403, error: decision.reason };
  }

  if (input.granteeType === "employee") {
    const empCheck = await dbQuery<{ id: string }>(
      `SELECT id FROM employees WHERE id = $1 AND is_active = TRUE`,
      [input.granteeId]
    );
    if (empCheck.rows.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `Target employee "${input.granteeId}" does not exist or is inactive.`,
      };
    }
  }

  const res = await dbQuery<DbGrantRow>(
    `INSERT INTO resource_grants (
       resource_type, resource_id, grantee_type, grantee_id, permission, granted_by
     ) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (resource_type, resource_id, grantee_type, grantee_id) DO UPDATE SET
       permission = EXCLUDED.permission,
       granted_by = EXCLUDED.granted_by
     RETURNING *`,
    [
      input.resourceType,
      input.resourceId,
      input.granteeType,
      input.granteeId.trim(),
      input.permission,
      input.actor.id,
    ]
  );

  const grant = mapGrantRow(res.rows[0]);
  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "grant.upserted",
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    decision: "allow",
    reason: `Granted ${grant.permission} to ${grant.granteeType}:${grant.granteeId}`,
    metadata: { grantId: grant.id },
  });

  return { ok: true, grant };
}

export async function removeResourceGrant(input: {
  actor: AuthenticatedEmployee;
  resourceType: ResourceType;
  resourceId: string;
  grantId: number;
}): Promise<{ ok: true } | { ok: false; status: 403 | 404; error: string }> {
  await ensureDatabaseSchema();
  const meta = await fetchResourceMeta(input.resourceType, input.resourceId);
  if (!meta) {
    return {
      ok: false,
      status: 404,
      error: `${input.resourceType} "${input.resourceId}" not found.`,
    };
  }

  const existingGrants = await listResourceGrants(
    input.resourceType,
    input.resourceId
  );
  const decision = authorizeResourceAccess(
    input.actor,
    meta,
    "admin",
    existingGrants
  );
  if (!decision.allowed) {
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "grant.revoke_denied",
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      decision: "deny",
      reason: decision.reason,
    });
    return { ok: false, status: 403, error: decision.reason };
  }

  const del = await dbQuery(
    `DELETE FROM resource_grants
     WHERE id = $1 AND resource_type = $2 AND resource_id = $3`,
    [input.grantId, input.resourceType, input.resourceId]
  );

  if ((del.rowCount ?? 0) === 0) {
    return { ok: false, status: 404, error: "Grant not found." };
  }

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "grant.revoked",
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    decision: "allow",
    reason: `Revoked grant #${input.grantId}`,
  });

  return { ok: true };
}
