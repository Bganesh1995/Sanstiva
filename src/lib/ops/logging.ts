import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";

export interface LogRetentionPolicy {
  auditRecordsDays: number;
  inferenceRunsDays: number;
  expiredSessionsDays: number;
  completedApprovalsDays: number;
  coordinationEventsDays: number;
}

export function getLogRetentionPolicy(): LogRetentionPolicy {
  const parseDays = (raw: string | undefined, fallback: number, min: number, max: number) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) return fallback;
    return Math.floor(n);
  };
  return {
    auditRecordsDays: parseDays(process.env.LOG_RETENTION_AUDIT_DAYS, 90, 7, 3650),
    inferenceRunsDays: parseDays(process.env.LOG_RETENTION_TELEMETRY_DAYS, 30, 7, 3650),
    expiredSessionsDays: parseDays(process.env.LOG_RETENTION_SESSION_DAYS, 7, 1, 365),
    completedApprovalsDays: parseDays(process.env.LOG_RETENTION_APPROVALS_DAYS, 90, 7, 3650),
    coordinationEventsDays: parseDays(process.env.LOG_RETENTION_EVENTS_DAYS, 60, 7, 3650),
  };
}

const SENSITIVE_KEY_PATTERN =
  /(password|secret|authorization|cookie|csrf(?:_?token)?|code_verifier|api_?key|private_?key|credential|client_?secret|access_?key|session_id|(?:session|access|refresh|id|bearer|oauth)_?token|document_?content|raw_?text|chunk_?text)/i;

const SECRET_STRING_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /Basic\s+[A-Za-z0-9+/=]{8,}/gi,
  /postgresql:\/\/[^:\s]+:[^@\s]+@/gi,
  /postgres:\/\/[^:\s]+:[^@\s]+@/gi,
  /https?:\/\/[^:\s/]+:[^@\s/]+@/gi,
  /sanctiva_(?:session|csrf)=[^;\s]+/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g,
];

export function redactSecretsFromText(raw: string | null | undefined, maxLen = 500): string {
  if (!raw) return "";
  let text = String(raw);
  for (const pat of SECRET_STRING_PATTERNS) {
    text = text.replace(pat, "[REDACTED]");
  }
  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen)}... [truncated]`;
  }
  return text;
}

export function scrubSensitiveObject(
  input?: Record<string, unknown> | null,
  depth = 0
): Record<string, unknown> {
  if (!input || typeof input !== "object" || depth > 4) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      cleaned[k] = "[REDACTED]";
      continue;
    }
    if (typeof v === "string") {
      cleaned[k] = redactSecretsFromText(v, 320);
    } else if (Array.isArray(v)) {
      cleaned[k] = v.slice(0, 20).map((item) =>
        typeof item === "string"
          ? redactSecretsFromText(item, 200)
          : typeof item === "object" && item !== null
          ? scrubSensitiveObject(item as Record<string, unknown>, depth + 1)
          : item
      );
    } else if (typeof v === "object" && v !== null) {
      cleaned[k] = scrubSensitiveObject(v as Record<string, unknown>, depth + 1);
    } else if (v !== undefined) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

export interface RetentionPruneResult {
  policy: LogRetentionPolicy;
  deleted: {
    expiredSessions: number;
    expiredOidcStates: number;
    oldInferenceRuns: number;
    oldAuditRecords: number;
    oldApprovals: number;
  };
  executedAt: string;
}

export async function pruneExpiredOperationalRecords(
  actor: AuthenticatedEmployee | null,
  overridePolicy?: Partial<LogRetentionPolicy>
): Promise<RetentionPruneResult> {
  await ensureDatabaseSchema();
  const base = getLogRetentionPolicy();
  const policy: LogRetentionPolicy = {
    auditRecordsDays: overridePolicy?.auditRecordsDays ?? base.auditRecordsDays,
    inferenceRunsDays: overridePolicy?.inferenceRunsDays ?? base.inferenceRunsDays,
    expiredSessionsDays: overridePolicy?.expiredSessionsDays ?? base.expiredSessionsDays,
    completedApprovalsDays:
      overridePolicy?.completedApprovalsDays ?? base.completedApprovalsDays,
    coordinationEventsDays:
      overridePolicy?.coordinationEventsDays ?? base.coordinationEventsDays,
  };

  const sessRes = await dbQuery(
    `DELETE FROM sessions
     WHERE (expires_at < NOW() - ($1::int * INTERVAL '1 day'))
        OR (revoked_at IS NOT NULL AND revoked_at < NOW() - ($1::int * INTERVAL '1 day'))`,
    [policy.expiredSessionsDays]
  );

  const oidcRes = await dbQuery(
    `DELETE FROM oidc_auth_states
     WHERE expires_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [policy.expiredSessionsDays]
  );

  const infRes = await dbQuery(
    `DELETE FROM inference_runs
     WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [policy.inferenceRunsDays]
  );

  const auditRes = await dbQuery(
    `DELETE FROM audit_records
     WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [policy.auditRecordsDays]
  );

  const apprRes = await dbQuery(
    `DELETE FROM action_approvals
     WHERE status IN ('executed', 'rejected', 'expired', 'failed')
       AND updated_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [policy.completedApprovalsDays]
  );

  const deleted = {
    expiredSessions: sessRes.rowCount ?? 0,
    expiredOidcStates: oidcRes.rowCount ?? 0,
    oldInferenceRuns: infRes.rowCount ?? 0,
    oldAuditRecords: auditRes.rowCount ?? 0,
    oldApprovals: apprRes.rowCount ?? 0,
  };

  await dbQuery(
    `INSERT INTO log_retention_runs (actor_id, policy_json, deleted_counts_json)
     VALUES ($1,$2::jsonb,$3::jsonb)`,
    [actor?.id ?? null, JSON.stringify(policy), JSON.stringify(deleted)]
  );

  await recordAuditEvent({
    actorId: actor?.id ?? null,
    actorRole: actor?.role ?? "system",
    action: "ops.log_retention_pruned",
    resourceType: "audit_records",
    decision: "allow",
    reason: "Applied log and session retention policy.",
    metadata: { policy, deleted },
  });

  return {
    policy,
    deleted,
    executedAt: new Date().toISOString(),
  };
}
