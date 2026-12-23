import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { authorizeResourceAccess } from "@/lib/auth/policy";
import type { DocumentCitation } from "@/lib/documents/types";
import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceVisibility,
} from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { sanitizeUntrustedPromptText } from "@/lib/security/promptInjection";
import { listResourceGrants } from "./grantsRepo";
import { getAuthorizedProject } from "./projectsRepo";
import type {
  ConversationRecord,
  PersistedMessageRecord,
  RepoAccessResult,
} from "./types";

interface DbConversationRow {
  id: string;
  owner_id: string;
  owner_name?: string;
  title: string;
  visibility: ResourceVisibility;
  department: string | null;
  model_id: string | null;
  rolling_summary: string | null;
  summarized_up_to_message_id: string | null;
  summarized_message_count: number;
  project_id?: string | null;
  client_org_id?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbMessageRow {
  id: string;
  conversation_id: string;
  author_id: string | null;
  role: "system" | "user" | "assistant";
  content: string;
  model_id: string | null;
  inference_run_id: string | number | null;
  is_error: boolean;
  citations?: DocumentCitation[] | null;
  created_at: Date | string;
}

function mapConversationRow(row: DbConversationRow): ConversationRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    title: row.title,
    visibility: row.visibility,
    department: row.department,
    modelId: row.model_id,
    rollingSummary: row.rolling_summary ?? null,
    summarizedUpToMessageId: row.summarized_up_to_message_id ?? null,
    summarizedMessageCount: row.summarized_message_count ?? 0,
    projectId: row.project_id ?? null,
    clientOrgId: row.client_org_id ?? null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

function mapMessageRow(row: DbMessageRow): PersistedMessageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    authorId: row.author_id,
    role: row.role,
    content: row.content,
    modelId: row.model_id,
    inferenceRunId:
      row.inference_run_id !== null ? Number(row.inference_run_id) : null,
    isError: row.is_error,
    citations: Array.isArray(row.citations) ? row.citations : null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export async function listAccessibleConversations(
  actor: AuthenticatedEmployee
): Promise<ConversationRecord[]> {
  await ensureDatabaseSchema();

  const res = await dbQuery<DbConversationRow>(
    `SELECT DISTINCT c.*, e.display_name AS owner_name
     FROM conversations c
     LEFT JOIN employees e ON e.id = c.owner_id
     LEFT JOIN resource_grants rg
       ON rg.resource_type = 'conversation' AND rg.resource_id = c.id
     WHERE c.owner_id = $1
        OR c.visibility = 'shared'
        OR (
          c.visibility = 'department'
          AND (
            LOWER(c.department) = LOWER($2)
            OR LOWER(c.department) = ANY($3::text[])
          )
        )
        OR (rg.grantee_type = 'employee' AND rg.grantee_id = $1)
        OR (rg.grantee_type = 'department' AND LOWER(rg.grantee_id) = LOWER($2))
        OR (rg.grantee_type = 'group' AND LOWER(rg.grantee_id) = ANY($3::text[]))
     ORDER BY c.updated_at DESC`,
    [
      actor.id,
      actor.department,
      actor.groups.map((g) => g.toLowerCase()),
    ]
  );

  return res.rows.map(mapConversationRow);
}

export async function createConversation(
  actor: AuthenticatedEmployee,
  input: {
    title?: string;
    visibility?: ResourceVisibility;
    department?: string | null;
    modelId?: string | null;
    projectId?: string | null;
    clientOrgId?: string | null;
  }
): Promise<ConversationRecord> {
  await ensureDatabaseSchema();
  const id = crypto.randomUUID();
  const visibility: ResourceVisibility = input.visibility ?? "private";
  const department =
    visibility === "department"
      ? (input.department?.trim() || actor.department)
      : null;
  const title = input.title?.trim() || "New Conversation";

  let scopedProjectId: string | null = input.projectId?.trim() || null;
  let scopedClientOrgId: string | null = null;
  if (scopedProjectId) {
    const projAuth = await getAuthorizedProject(actor, scopedProjectId, "read");
    if (!projAuth.ok) {
      throw new Error(
        projAuth.status === 403
          ? `Project access forbidden: ${projAuth.error}`
          : `Project not found: ${projAuth.error}`
      );
    }
    scopedProjectId = projAuth.data.project.id;
    scopedClientOrgId =
      projAuth.data.project.organizationType === "client"
        ? projAuth.data.project.clientOrgId
        : null;
    if (
      projAuth.data.project.organizationType === "client" &&
      visibility === "shared"
    ) {
      throw new Error(
        "Forbidden: client-scoped conversations cannot use shared visibility."
      );
    }
  }

  const res = await dbQuery<DbConversationRow>(
    `INSERT INTO conversations (id, owner_id, title, visibility, department, model_id, project_id, client_org_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING *`,
    [
      id,
      actor.id,
      title.slice(0, 200),
      visibility,
      department,
      input.modelId ?? null,
      scopedProjectId,
      scopedClientOrgId,
    ]
  );

  const created = mapConversationRow(res.rows[0]);
  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "conversation.create",
    resourceType: "conversation",
    resourceId: created.id,
    decision: "allow",
    reason: `Created ${visibility} conversation`,
  });

  return { ...created, ownerName: actor.displayName };
}

export async function getAuthorizedConversation(
  actor: AuthenticatedEmployee,
  conversationId: string,
  requiredPermission: GrantPermission = "read",
  expectedProjectId?: string | null
): Promise<
  RepoAccessResult<{
    conversation: ConversationRecord;
    messages: PersistedMessageRecord[];
  }>
> {
  await ensureDatabaseSchema();
  const convRes = await dbQuery<DbConversationRow>(
    `SELECT c.*, e.display_name AS owner_name
     FROM conversations c
     LEFT JOIN employees e ON e.id = c.owner_id
     WHERE c.id = $1
     LIMIT 1`,
    [conversationId]
  );

  const row = convRes.rows[0];
  if (!row) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "conversation.lookup_missing",
      resourceType: "conversation",
      resourceId: conversationId,
      decision: "deny",
      reason: "Conversation ID does not exist.",
    });
    return { ok: false, status: 404, error: "Conversation not found." };
  }

  const grants = await listResourceGrants("conversation", conversationId);
  const decision = authorizeResourceAccess(
    actor,
    {
      ownerId: row.owner_id,
      visibility: row.visibility,
      department: row.department,
    },
    requiredPermission,
    grants
  );

  if (!decision.allowed) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "conversation.access_denied",
      resourceType: "conversation",
      resourceId: conversationId,
      decision: "deny",
      reason: decision.reason,
      metadata: { requiredPermission, rule: decision.rule },
    });
    return { ok: false, status: 403, error: decision.reason };
  }

  if (
    expectedProjectId &&
    row.project_id &&
    row.project_id !== expectedProjectId
  ) {
    return {
      ok: false,
      status: 403,
      error: `Conversation "${conversationId}" belongs to another project boundary and cannot be reused.`,
    };
  }

  const msgRes = await dbQuery<DbMessageRow>(
    `SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC, id ASC`,
    [conversationId]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action:
      requiredPermission === "read"
        ? "conversation.read"
        : `conversation.${requiredPermission}`,
    resourceType: "conversation",
    resourceId: conversationId,
    decision: "allow",
    reason: decision.reason,
  });

  return {
    ok: true,
    data: {
      conversation: mapConversationRow(row),
      messages: msgRes.rows.map(mapMessageRow),
    },
    grants,
  };
}

export async function updateConversation(
  actor: AuthenticatedEmployee,
  conversationId: string,
  updates: {
    title?: string;
    visibility?: ResourceVisibility;
    department?: string | null;
  }
): Promise<RepoAccessResult<ConversationRecord>> {
  const requiredPerm: GrantPermission =
    updates.visibility !== undefined ? "admin" : "write";
  const auth = await getAuthorizedConversation(
    actor,
    conversationId,
    requiredPerm
  );
  if (!auth.ok) return auth;

  const existing = auth.data.conversation;
  const nextTitle = updates.title?.trim() || existing.title;
  const nextVisibility = updates.visibility ?? existing.visibility;
  const nextDepartment =
    nextVisibility === "department"
      ? updates.department?.trim() || existing.department || actor.department
      : null;

  const res = await dbQuery<DbConversationRow>(
    `UPDATE conversations
     SET title = $2, visibility = $3, department = $4, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [conversationId, nextTitle.slice(0, 200), nextVisibility, nextDepartment]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "conversation.updated",
    resourceType: "conversation",
    resourceId: conversationId,
    decision: "allow",
    reason: "Updated conversation metadata.",
  });

  return {
    ok: true,
    data: { ...mapConversationRow(res.rows[0]), ownerName: existing.ownerName },
    grants: auth.grants,
  };
}

export async function deleteConversation(
  actor: AuthenticatedEmployee,
  conversationId: string
): Promise<{ ok: true } | { ok: false; status: 403 | 404; error: string }> {
  const auth = await getAuthorizedConversation(actor, conversationId, "admin");
  if (!auth.ok) return auth;

  await dbQuery(`DELETE FROM conversations WHERE id = $1`, [conversationId]);
  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "conversation.deleted",
    resourceType: "conversation",
    resourceId: conversationId,
    decision: "allow",
    reason: "Deleted conversation.",
  });

  return { ok: true };
}

export async function appendConversationMessage(input: {
  conversationId: string;
  authorId: string | null;
  role: "system" | "user" | "assistant";
  content: string;
  modelId?: string | null;
  inferenceRunId?: number | null;
  isError?: boolean;
  citations?: DocumentCitation[] | null;
}): Promise<PersistedMessageRecord> {
  await ensureDatabaseSchema();
  const id = crypto.randomUUID();
  const res = await dbQuery<DbMessageRow>(
    `INSERT INTO messages (
       id, conversation_id, author_id, role, content, model_id, inference_run_id, is_error, citations
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
     RETURNING *`,
    [
      id,
      input.conversationId,
      input.authorId,
      input.role,
      input.content,
      input.modelId ?? null,
      input.inferenceRunId ?? null,
      Boolean(input.isError),
      input.citations ? JSON.stringify(input.citations) : null,
    ]
  );

  await dbQuery(
    `UPDATE conversations
     SET updated_at = NOW(), model_id = COALESCE($2, model_id)
     WHERE id = $1`,
    [input.conversationId, input.modelId ?? null]
  );

  return mapMessageRow(res.rows[0]);
}

export async function updateConversationRollingSummary(input: {
  conversationId: string;
  rollingSummary: string;
  summarizedUpToMessageId?: string | null;
  summarizedMessageCount: number;
}): Promise<void> {
  await ensureDatabaseSchema();
  const safeSummary = sanitizeUntrustedPromptText(input.rollingSummary, 4000);
  await dbQuery(
    `UPDATE conversations
     SET rolling_summary = $2,
         summarized_up_to_message_id = COALESCE($3, summarized_up_to_message_id),
         summarized_message_count = $4,
         updated_at = NOW()
     WHERE id = $1`,
    [
      input.conversationId,
      safeSummary,
      input.summarizedUpToMessageId ?? null,
      Math.max(0, Math.round(input.summarizedMessageCount)),
    ]
  );
}
