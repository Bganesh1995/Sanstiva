import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { timingSafeEqualHex } from "@/lib/auth/crypto";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import {
  deleteAuthorizedDocument,
  getAuthorizedDocument,
} from "@/lib/documents/documentsRepo";
import { listPrivateReportDraftsForEmployee } from "@/lib/agents/tools";
import { redactSecretsFromText } from "@/lib/ops/logging";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import {
  deleteProject,
  getAuthorizedProject,
} from "@/lib/persistence/projectsRepo";
import { listAccessibleTasks, updateTask } from "@/lib/persistence/tasksRepo";
import {
  safeOutboundFetch,
  validateOutboundUrlWithSsrfGuard,
} from "@/lib/security/ssrf";
import type {
  ActionApprovalRecord,
  ActionApprovalStatus,
  ControlledActionType,
} from "./types";

interface DbActionApprovalRow {
  id: string;
  requester_id: string;
  requester_name?: string;
  action_type: ControlledActionType;
  resource_type: string;
  resource_id: string;
  payload_json: Record<string, unknown>;
  payload_sha256: string;
  status: ActionApprovalStatus;
  expires_at: Date | string;
  approved_by: string | null;
  approved_at: Date | string | null;
  approved_binding_sha256: string | null;
  rejected_by: string | null;
  rejected_at: Date | string | null;
  executed_by: string | null;
  executed_at: Date | string | null;
  execution_result_json: Record<string, unknown> | null;
  error_message: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function toOptIso(v: Date | string | null | undefined): string | null {
  return v instanceof Date ? v.toISOString() : v ? String(v) : null;
}

export function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableCanonicalJson(obj[k])}`)
    .join(",")}}`;
}

export function computeApprovalBindingHash(input: {
  requesterId: string;
  actionType: ControlledActionType | string;
  resourceType: string;
  resourceId: string;
  payload: Record<string, unknown>;
}): string {
  const canonical = stableCanonicalJson({
    requesterId: input.requesterId,
    actionType: input.actionType,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    payload: input.payload,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function mapApprovalRow(row: DbActionApprovalRow): ActionApprovalRecord {
  return {
    id: row.id,
    requesterId: row.requester_id,
    requesterName: row.requester_name,
    actionType: row.action_type,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    payloadJson: row.payload_json ?? {},
    payloadSha256: row.payload_sha256,
    status: row.status,
    expiresAt: toIso(row.expires_at),
    approvedBy: row.approved_by,
    approvedAt: toOptIso(row.approved_at),
    approvedBindingSha256: row.approved_binding_sha256,
    rejectedBy: row.rejected_by,
    rejectedAt: toOptIso(row.rejected_at),
    executedBy: row.executed_by,
    executedAt: toOptIso(row.executed_at),
    executionResultJson: row.execution_result_json ?? null,
    errorMessage: row.error_message,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function getAllowedWebhookHosts(): Set<string> {
  const raw = (process.env.CONTROLLED_WEBHOOK_ALLOWLIST ?? "").trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function validateAllowedWebhookUrl(rawUrl: string): Promise<
  | { ok: true; normalizedUrl: string }
  | { ok: false; error: string }
> {
  const allowlist = getAllowedWebhookHosts();
  if (allowlist.size === 0) {
    return {
      ok: false,
      error:
        "No internal webhook hosts are configured (CONTROLLED_WEBHOOK_ALLOWLIST is empty).",
    };
  }

  const ssrfRes = await validateOutboundUrlWithSsrfGuard(rawUrl, {
    allowlist,
    requireHttpsNonLoopback: true,
    allowPrivateNetwork: true,
    resolveDns: true,
  });
  if (!ssrfRes.ok) {
    return { ok: false, error: ssrfRes.error };
  }
  return { ok: true, normalizedUrl: ssrfRes.normalizedUrl };
}

export async function listControlledActionsForEmployee(
  actor: AuthenticatedEmployee
): Promise<ActionApprovalRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbActionApprovalRow>(
    `SELECT a.*, e.display_name AS requester_name
     FROM action_approvals a
     LEFT JOIN employees e ON e.id = a.requester_id
     WHERE a.requester_id = $1
     ORDER BY a.created_at DESC
     LIMIT 40`,
    [actor.id]
  );
  return res.rows.map(mapApprovalRow);
}

export async function getAuthorizedControlledAction(
  actor: AuthenticatedEmployee,
  approvalId: string
): Promise<
  | { ok: true; approval: ActionApprovalRecord }
  | { ok: false; status: 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbActionApprovalRow>(
    `SELECT a.*, e.display_name AS requester_name
     FROM action_approvals a
     LEFT JOIN employees e ON e.id = a.requester_id
     WHERE a.id = $1
     LIMIT 1`,
    [approvalId]
  );
  const row = res.rows[0];
  if (!row) {
    return { ok: false, status: 404, error: "Approval request not found." };
  }
  if (row.requester_id !== actor.id) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "approval.access_denied",
      resourceType: "action_approval",
      resourceId: approvalId,
      decision: "deny",
      reason: `Employee "${actor.id}" is not the requester of approval "${approvalId}".`,
    });
    return {
      ok: false,
      status: 403,
      error: "Access denied: approvals are bound strictly to the owning employee.",
    };
  }
  return { ok: true, approval: mapApprovalRow(row) };
}

export async function createControlledActionRequest(
  actor: AuthenticatedEmployee,
  input: {
    actionType: ControlledActionType;
    resourceId: string;
    reason?: string;
    webhookUrl?: string;
    deliveryNote?: string;
    ttlSeconds?: number;
  }
): Promise<
  | { ok: true; approval: ActionApprovalRecord }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const liveActor = await getActiveEmployeeById(actor.id);
  if (!liveActor) {
    return { ok: false, status: 403, error: "Employee account inactive or missing." };
  }

  const cleanResourceId = input.resourceId.trim();
  if (!cleanResourceId) {
    return { ok: false, status: 400, error: "resourceId is required." };
  }

  const ttlSeconds =
    typeof input.ttlSeconds === "number" && Number.isFinite(input.ttlSeconds)
      ? Math.min(3600, Math.max(5, Math.floor(input.ttlSeconds)))
      : 600;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const reason = (input.reason ?? "").trim().slice(0, 300);

  let resourceType = "";
  let canonicalPayload: Record<string, unknown> = {};

  if (input.actionType === "delete_project") {
    const auth = await getAuthorizedProject(liveActor, cleanResourceId, "admin");
    if (!auth.ok) return auth;
    resourceType = "project";
    canonicalPayload = {
      projectId: auth.data.project.id,
      projectName: auth.data.project.name,
      taskCount: auth.data.project.taskCount,
      reason: reason || "Employee requested permanent project deletion.",
    };
  } else if (input.actionType === "delete_document") {
    const auth = await getAuthorizedDocument(liveActor, cleanResourceId, "admin");
    if (!auth.ok) return auth;
    resourceType = "document";
    canonicalPayload = {
      documentId: auth.data.document.id,
      filename: auth.data.document.filename,
      title: auth.data.document.title,
      reason: reason || "Employee requested document index & file deletion.",
    };
  } else if (input.actionType === "archive_completed_tasks") {
    const auth = await getAuthorizedProject(liveActor, cleanResourceId, "write");
    if (!auth.ok) return auth;
    const completedIds = auth.data.tasks
      .filter((t) => t.status === "completed")
      .map((t) => t.id)
      .sort();
    resourceType = "project";
    canonicalPayload = {
      projectId: auth.data.project.id,
      projectName: auth.data.project.name,
      completedTaskIds: completedIds,
      reason: reason || "Archive/cancel completed project tasks.",
    };
  } else if (input.actionType === "dispatch_internal_webhook") {
    const urlCheck = await validateAllowedWebhookUrl(input.webhookUrl ?? "");
    if (!urlCheck.ok) {
      return { ok: false, status: 400, error: urlCheck.error };
    }
    const drafts = await listPrivateReportDraftsForEmployee(liveActor);
    const draft = drafts.find((d) => d.id === cleanResourceId);
    if (!draft) {
      return {
        ok: false,
        status: 404,
        error: `Private report draft "${cleanResourceId}" not found for employee.`,
      };
    }
    resourceType = "report_draft";
    canonicalPayload = {
      draftId: draft.id,
      draftTitle: draft.title,
      webhookUrl: urlCheck.normalizedUrl,
      deliveryNote: (input.deliveryNote ?? "").trim().slice(0, 300),
      contentSha256: crypto
        .createHash("sha256")
        .update(draft.contentMarkdown)
        .digest("hex"),
    };
  } else {
    return { ok: false, status: 400, error: "Unsupported controlled action type." };
  }

  const payloadSha256 = computeApprovalBindingHash({
    requesterId: liveActor.id,
    actionType: input.actionType,
    resourceType,
    resourceId: cleanResourceId,
    payload: canonicalPayload,
  });

  const approvalId = `appr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const res = await dbQuery<DbActionApprovalRow>(
    `INSERT INTO action_approvals (
      id, requester_id, action_type, resource_type, resource_id,
      payload_json, payload_sha256, status, expires_at
    ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'pending_approval',$8::timestamptz)
    RETURNING *`,
    [
      approvalId,
      liveActor.id,
      input.actionType,
      resourceType,
      cleanResourceId,
      JSON.stringify(canonicalPayload),
      payloadSha256,
      expiresAt,
    ]
  );

  await recordAuditEvent({
    actorId: liveActor.id,
    actorRole: liveActor.role,
    action: "approval.requested",
    resourceType: "action_approval",
    resourceId: approvalId,
    decision: "allow",
    reason: `Proposed controlled action "${input.actionType}" on ${resourceType}:${cleanResourceId}`,
    metadata: {
      actionType: input.actionType,
      payloadSha256,
      expiresAt,
    },
  });

  return {
    ok: true,
    approval: {
      ...mapApprovalRow(res.rows[0]),
      requesterName: liveActor.displayName,
    },
  };
}

export async function approveControlledAction(
  actor: AuthenticatedEmployee,
  approvalId: string,
  expectedPayloadSha256?: string
): Promise<
  | { ok: true; approval: ActionApprovalRecord }
  | { ok: false; status: 403 | 404 | 409 | 410; error: string }
> {
  const auth = await getAuthorizedControlledAction(actor, approvalId);
  if (!auth.ok) return auth;

  const liveActor = await getActiveEmployeeById(actor.id);
  if (!liveActor) {
    return { ok: false, status: 403, error: "Employee account inactive." };
  }

  const appr = auth.approval;
  if (appr.status !== "pending_approval") {
    return {
      ok: false,
      status: 409,
      error: `Approval "${approvalId}" is "${appr.status}" and cannot be approved.`,
    };
  }

  if (new Date(appr.expiresAt).getTime() <= Date.now()) {
    await dbQuery(
      `UPDATE action_approvals SET status = 'expired', error_message = 'Approval expired before confirmation.', updated_at = NOW() WHERE id = $1`,
      [approvalId]
    );
    return {
      ok: false,
      status: 410,
      error: `Approval "${approvalId}" expired at ${appr.expiresAt}.`,
    };
  }

  const recomputedHash = computeApprovalBindingHash({
    requesterId: appr.requesterId,
    actionType: appr.actionType,
    resourceType: appr.resourceType,
    resourceId: appr.resourceId,
    payload: appr.payloadJson,
  });
  if (
    !timingSafeEqualHex(recomputedHash, appr.payloadSha256) ||
    (expectedPayloadSha256 &&
      !timingSafeEqualHex(expectedPayloadSha256.trim(), appr.payloadSha256))
  ) {
    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "approval.stale_payload_rejected",
      resourceType: "action_approval",
      resourceId: approvalId,
      decision: "deny",
      reason: "Payload hash mismatch during approval confirmation.",
    });
    return {
      ok: false,
      status: 409,
      error: "Stale approval rejected: action payload no longer matches confirmation digest.",
    };
  }

  const updated = await dbQuery<DbActionApprovalRow>(
    `UPDATE action_approvals
     SET status = 'approved',
         approved_by = $2,
         approved_at = NOW(),
         approved_binding_sha256 = $3,
         updated_at = NOW()
     WHERE id = $1 AND status = 'pending_approval'
     RETURNING *`,
    [approvalId, liveActor.id, recomputedHash]
  );

  if (!updated.rows[0]) {
    return { ok: false, status: 409, error: "Approval state changed concurrently." };
  }

  await recordAuditEvent({
    actorId: liveActor.id,
    actorRole: liveActor.role,
    action: "approval.granted",
    resourceType: "action_approval",
    resourceId: approvalId,
    decision: "allow",
    reason: `Confirmed action "${appr.actionType}" with payload digest ${recomputedHash.slice(0, 12)}...`,
  });

  return {
    ok: true,
    approval: {
      ...mapApprovalRow(updated.rows[0]),
      requesterName: liveActor.displayName,
    },
  };
}

export async function rejectControlledAction(
  actor: AuthenticatedEmployee,
  approvalId: string,
  reason?: string
): Promise<
  | { ok: true; approval: ActionApprovalRecord }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  const auth = await getAuthorizedControlledAction(actor, approvalId);
  if (!auth.ok) return auth;

  if (auth.approval.status !== "pending_approval" && auth.approval.status !== "approved") {
    return {
      ok: false,
      status: 409,
      error: `Approval "${approvalId}" is "${auth.approval.status}".`,
    };
  }

  const res = await dbQuery<DbActionApprovalRow>(
    `UPDATE action_approvals
     SET status = 'rejected',
         rejected_by = $2,
         rejected_at = NOW(),
         error_message = $3,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [approvalId, actor.id, (reason ?? "Rejected by employee.").slice(0, 300)]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "approval.rejected",
    resourceType: "action_approval",
    resourceId: approvalId,
    decision: "allow",
    reason: "Employee rejected controlled action.",
  });

  return { ok: true, approval: mapApprovalRow(res.rows[0]) };
}

export async function executeControlledAction(
  actor: AuthenticatedEmployee,
  approvalId: string,
  verification?: {
    actionType?: string;
    resourceId?: string;
    payload?: Record<string, unknown>;
  }
): Promise<
  | { ok: true; approval: ActionApprovalRecord }
  | { ok: false; status: 400 | 403 | 404 | 409 | 410; error: string; code: string }
> {
  await ensureDatabaseSchema();
  const liveActor = await getActiveEmployeeById(actor.id);
  if (!liveActor) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "Employee inactive or missing at execution time.",
    };
  }

  const pool = getPgPool();
  const client = await pool.connect();
  let lockedRow: DbActionApprovalRow | null = null;

  try {
    await client.query("BEGIN");
    const sel = await client.query<DbActionApprovalRow>(
      `SELECT * FROM action_approvals WHERE id = $1 FOR UPDATE`,
      [approvalId]
    );
    const row = sel.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        error: "Approval request not found.",
      };
    }

    if (row.requester_id !== liveActor.id || row.approved_by !== liveActor.id) {
      await client.query("ROLLBACK");
      await recordAuditEvent({
        actorId: liveActor.id,
        actorRole: liveActor.role,
        action: "approval.execute_denied_actor_mismatch",
        resourceType: "action_approval",
        resourceId: approvalId,
        decision: "deny",
        reason: "Employee does not match bound requester/approver.",
      });
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "Access denied: approval execution must match the bound employee.",
      };
    }

    if (row.status !== "approved") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: row.status === "executed" ? "APPROVAL_ALREADY_USED" : "INVALID_APPROVAL_STATE",
        error: `Approval "${approvalId}" has status "${row.status}" and cannot be executed or reused.`,
      };
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await client.query(
        `UPDATE action_approvals SET status = 'expired', error_message = 'Approval expired before execution.', updated_at = NOW() WHERE id = $1`,
        [approvalId]
      );
      await client.query("COMMIT");
      await recordAuditEvent({
        actorId: liveActor.id,
        actorRole: liveActor.role,
        action: "approval.expired",
        resourceType: "action_approval",
        resourceId: approvalId,
        decision: "deny",
        reason: "Approval expired prior to execution.",
      });
      return {
        ok: false,
        status: 410,
        code: "APPROVAL_EXPIRED",
        error: `Approval "${approvalId}" has expired.`,
      };
    }

    // Recompute stored row hash AND optional caller-submitted binding hash to reject any stale/reused approval!
    const storedHash = computeApprovalBindingHash({
      requesterId: row.requester_id,
      actionType: row.action_type,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      payload: row.payload_json ?? {},
    });

    let callerMismatch = false;
    if (verification?.actionType && verification.actionType !== row.action_type) {
      callerMismatch = true;
    }
    if (verification?.resourceId && verification.resourceId !== row.resource_id) {
      callerMismatch = true;
    }
    if (verification?.payload) {
      const callerHash = computeApprovalBindingHash({
        requesterId: row.requester_id,
        actionType: row.action_type,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        payload: verification.payload,
      });
      if (!row.approved_binding_sha256 || !timingSafeEqualHex(callerHash, row.approved_binding_sha256)) {
        callerMismatch = true;
      }
    }

    if (
      callerMismatch ||
      !row.approved_binding_sha256 ||
      !timingSafeEqualHex(storedHash, row.payload_sha256) ||
      !timingSafeEqualHex(storedHash, row.approved_binding_sha256)
    ) {
      await client.query(
        `UPDATE action_approvals
         SET status = 'failed',
             error_message = 'Rejected stale approval: bound action/payload changed after approval.',
             updated_at = NOW()
         WHERE id = $1`,
        [approvalId]
      );
      await client.query("COMMIT");
      await recordAuditEvent({
        actorId: liveActor.id,
        actorRole: liveActor.role,
        action: "approval.stale_rejected",
        resourceType: "action_approval",
        resourceId: approvalId,
        decision: "deny",
        reason: "Action type, target resource, or payload digest diverged from bound approval.",
      });
      return {
        ok: false,
        status: 409,
        code: "STALE_APPROVAL_MISMATCH",
        error: "Rejected stale approval: action, resource ID, or payload changed since approval.",
      };
    }

    // Claim single-use execution lock
    const claimed = await client.query<DbActionApprovalRow>(
      `UPDATE action_approvals
       SET status = 'executing', updated_at = NOW()
       WHERE id = $1 AND status = 'approved'
       RETURNING *`,
      [approvalId]
    );
    lockedRow = claimed.rows[0] ?? null;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  if (!lockedRow) {
    return {
      ok: false,
      status: 409,
      code: "INVALID_APPROVAL_STATE",
      error: "Failed acquiring single-use execution lock.",
    };
  }

  // Execution-time live authorization recheck & controlled side-effect execution
  try {
    let resultPayload: Record<string, unknown> = {};
    const p = lockedRow.payload_json ?? {};

    if (lockedRow.action_type === "delete_project") {
      const del = await deleteProject(liveActor, String(p.projectId ?? lockedRow.resource_id));
      if (!del.ok) {
        throw new Error(`AUTH:${del.status}:${del.error}`);
      }
      resultPayload = { deletedProjectId: lockedRow.resource_id };
    } else if (lockedRow.action_type === "delete_document") {
      const del = await deleteAuthorizedDocument(
        liveActor,
        String(p.documentId ?? lockedRow.resource_id)
      );
      if (!del.ok) {
        throw new Error(`AUTH:${del.status}:${del.error}`);
      }
      resultPayload = { deletedDocumentId: lockedRow.resource_id };
    } else if (lockedRow.action_type === "archive_completed_tasks") {
      const projAuth = await getAuthorizedProject(liveActor, lockedRow.resource_id, "write");
      if (!projAuth.ok) {
        throw new Error(`AUTH:${projAuth.status}:${projAuth.error}`);
      }
      const allTasks = await listAccessibleTasks(liveActor);
      const targets = allTasks.filter(
        (t) => t.projectId === lockedRow.resource_id && t.status === "completed"
      );
      const archivedIds: string[] = [];
      for (const t of targets) {
        const u = await updateTask(liveActor, t.id, { status: "cancelled" });
        if (u.ok) archivedIds.push(t.id);
      }
      resultPayload = {
        projectId: lockedRow.resource_id,
        archivedCount: archivedIds.length,
        archivedTaskIds: archivedIds,
      };
    } else if (lockedRow.action_type === "dispatch_internal_webhook") {
      const drafts = await listPrivateReportDraftsForEmployee(liveActor);
      const draft = drafts.find((d) => d.id === lockedRow.resource_id);
      if (!draft) {
        throw new Error("AUTH:404:Draft no longer exists or is no longer accessible.");
      }
      // Re-verify content hash at execution time so modified drafts reject stale approval!
      const liveContentHash = crypto
        .createHash("sha256")
        .update(draft.contentMarkdown)
        .digest("hex");
      if (p.contentSha256 && liveContentHash !== String(p.contentSha256)) {
        throw new Error("STALE:Draft content changed after approval.");
      }
      const urlCheck = await validateAllowedWebhookUrl(String(p.webhookUrl ?? ""));
      if (!urlCheck.ok) {
        throw new Error(`AUTH:400:${urlCheck.error}`);
      }

      const webhookResp = await safeOutboundFetch(
        urlCheck.normalizedUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Sanctiva-Approval-Id": lockedRow.id,
            "X-Sanctiva-Payload-SHA256": lockedRow.approved_binding_sha256 ?? "",
          },
          body: JSON.stringify({
            approvalId: lockedRow.id,
            requesterId: liveActor.id,
            draftId: draft.id,
            title: draft.title,
            contentMarkdown: draft.contentMarkdown,
            citations: draft.citations,
            deliveryNote: p.deliveryNote ?? "",
          }),
          signal: AbortSignal.timeout(8000),
        },
        {
          allowlist: getAllowedWebhookHosts(),
          requireHttpsNonLoopback: true,
          allowPrivateNetwork: true,
          resolveDns: true,
        }
      );

      if (!webhookResp.ok) {
        throw new Error(`Internal webhook rejected with HTTP ${webhookResp.status}.`);
      }

      resultPayload = {
        deliveredToHost: new URL(urlCheck.normalizedUrl).host,
        httpStatus: webhookResp.status,
        draftId: draft.id,
      };
    }

    const doneRes = await dbQuery<DbActionApprovalRow>(
      `UPDATE action_approvals
       SET status = 'executed',
           executed_by = $2,
           executed_at = NOW(),
           execution_result_json = $3::jsonb,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [approvalId, liveActor.id, JSON.stringify(resultPayload)]
    );

    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "approval.executed",
      resourceType: "action_approval",
      resourceId: approvalId,
      decision: "allow",
      reason: `Executed controlled action "${lockedRow.action_type}" cleanly.`,
      metadata: {
        actionType: lockedRow.action_type,
        resourceId: lockedRow.resource_id,
      },
    });

    return {
      ok: true,
      approval: {
        ...mapApprovalRow(doneRes.rows[0]),
        requesterName: liveActor.displayName,
      },
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isStale = rawMsg.startsWith("STALE:");
    const isAuth = rawMsg.startsWith("AUTH:");
    const cleanMsg = redactSecretsFromText(
      rawMsg.replace(/^(STALE:|AUTH:\d+:)/, ""),
      400
    );

    await dbQuery(
      `UPDATE action_approvals
       SET status = 'failed',
           error_message = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [approvalId, cleanMsg]
    );

    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: isStale ? "approval.stale_rejected" : "approval.execution_failed",
      resourceType: "action_approval",
      resourceId: approvalId,
      decision: isStale || isAuth ? "deny" : "error",
      reason: cleanMsg,
    });

    const status = isStale
      ? 409
      : rawMsg.startsWith("AUTH:404:")
      ? 404
      : rawMsg.startsWith("AUTH:400:")
      ? 400
      : 403;

    return {
      ok: false,
      status,
      code: isStale ? "STALE_APPROVAL_MISMATCH" : isAuth ? "FORBIDDEN" : "EXECUTION_FAILED",
      error: cleanMsg,
    };
  }
}
