import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { timingSafeEqualHex } from "@/lib/auth/crypto";
import type { AuthenticatedEmployee, GrantPermission, ResourceVisibility } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { redactSecretsFromText, scrubSensitiveObject } from "@/lib/ops/logging";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { getAuthorizedTask } from "@/lib/persistence/tasksRepo";
import type { AgentDefinitionRecord, RegisteredToolName } from "@/lib/agents/types";

export const HARD_POLICY_LIMITS = {
  maxTaskTokens: 48_000,
  minTaskTokens: 64,
  maxTaskSteps: 20,
  minTaskSteps: 1,
  maxTaskDurationMs: 300_000,
  minTaskDurationMs: 5_000,
  maxToolCallsPerTask: 14,
  maxWorkerAttempts: 5,
} as const;

export const TASK_TOOL_APPROVAL_ACTION = "task_tool_approval" as const;

const RECURSIVE_FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "command",
  "cmd",
  "shell",
  "bash",
  "powershell",
  "exec",
  "spawn",
  "script",
  "filepath",
  "file_path",
  "sql",
  "query_sql",
  "dsn",
  "database_url",
]);

const UNSAFE_ARG_VALUE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /file:\/\/|\\\\[a-z0-9._-]+\\|\b[a-zA-Z]:\\(?:Users|Windows|Program|etc)\b/i,
    reason: "Arbitrary local/UNC file paths are prohibited.",
  },
  {
    pattern: /(?:^|[\\/])\.\.(?:[\\/]|$)/,
    reason: "Path traversal segments ('..') are prohibited.",
  },
  {
    pattern: /\x00/,
    reason: "Null bytes are prohibited in tool arguments.",
  },
  {
    pattern: /<\/?\s*UNTRUSTED_(?:DOCUMENT|TOOL_OUTPUT|TOOL_RESULT)\b[^>]*>|<\|[^|>]+\|>/i,
    reason: "Prompt framing delimiter tags are prohibited inside structured arguments.",
  },
  {
    pattern: /Bearer\s+[A-Za-z0-9\-._~+/]+=*|postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/i,
    reason: "Embedded credentials or tokens are prohibited in tool arguments.",
  },
];

const SAFE_RECORD_ID_RE = /^[a-zA-Z0-9._:-]{2,100}$/;

function stableCanonicalJson(value: unknown): string {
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

/**
 * Clamps client-supplied task budgets strictly inside server-side policy bounds.
 */
export function clampTaskBudgetLimits(
  requested: {
    maxTotalTokens?: number;
    maxSteps?: number;
    maxDurationMs?: number;
  },
  defaults: {
    maxTotalTokens: number;
    maxSteps: number;
    maxDurationMs: number;
  }
): {
  maxTotalTokens: number;
  maxSteps: number;
  maxDurationMs: number;
} {
  const maxTotalTokens = Math.min(
    HARD_POLICY_LIMITS.maxTaskTokens,
    Math.max(
      HARD_POLICY_LIMITS.minTaskTokens,
      requested.maxTotalTokens && requested.maxTotalTokens > 0
        ? Math.floor(requested.maxTotalTokens)
        : defaults.maxTotalTokens
    )
  );
  const maxSteps = Math.min(
    HARD_POLICY_LIMITS.maxTaskSteps,
    Math.max(
      HARD_POLICY_LIMITS.minTaskSteps,
      requested.maxSteps && requested.maxSteps > 0
        ? Math.floor(requested.maxSteps)
        : defaults.maxSteps
    )
  );
  const maxDurationMs = Math.min(
    HARD_POLICY_LIMITS.maxTaskDurationMs,
    Math.max(
      HARD_POLICY_LIMITS.minTaskDurationMs,
      requested.maxDurationMs && requested.maxDurationMs > 0
        ? Math.floor(requested.maxDurationMs)
        : defaults.maxDurationMs
    )
  );

  return { maxTotalTokens, maxSteps, maxDurationMs };
}

/**
 * Binds task department visibility to server-authenticated employee state.
 * Only active admins may assign an explicit different department.
 */
export function resolveTrustedDepartmentScope(
  actor: AuthenticatedEmployee,
  visibility: ResourceVisibility,
  requestedDepartment?: string | null
): string | null {
  if (visibility !== "department") return null;
  if (actor.role === "admin" && requestedDepartment?.trim()) {
    return requestedDepartment.trim().slice(0, 80);
  }
  return actor.department;
}

/**
 * Validates recursive key safety and business-rule content safety on
 * validated tool arguments across both the legacy executor and LangGraph.
 */
export function validateToolArgumentBusinessRules(
  toolName: RegisteredToolName,
  args: Record<string, unknown>,
  depth = 0
): { ok: true } | { ok: false; error: string } {
  if (depth > 4) {
    return { ok: false, error: "Tool arguments exceed maximum nesting depth." };
  }

  for (const [key, val] of Object.entries(args)) {
    if (RECURSIVE_FORBIDDEN_KEYS.has(key.toLowerCase())) {
      return {
        ok: false,
        error: `Prohibited argument key "${key}" rejected by backend policy.`,
      };
    }

    if (typeof val === "string") {
      for (const rule of UNSAFE_ARG_VALUE_PATTERNS) {
        if (rule.pattern.test(val)) {
          return {
            ok: false,
            error: `Argument "${key}" rejected: ${rule.reason}`,
          };
        }
      }
      if (toolName === "read_projects" && (key === "projectId" || key === "taskId")) {
        if (!SAFE_RECORD_ID_RE.test(val)) {
          return {
            ok: false,
            error: `Argument "${key}" must be a valid Sanctiva record identifier.`,
          };
        }
      }
      if (toolName === "read_projects" && key === "query") {
        if (/https?:\/\//i.test(val)) {
          return {
            ok: false,
            error: 'Outbound URLs are not permitted inside "read_projects.query".',
          };
        }
      }
      if (toolName === "search_documents" && key === "query") {
        if (/https?:\/\/(?:169\.254\.|127\.0\.0\.1|localhost|0\.0\.0\.0)/i.test(val)) {
          return {
            ok: false,
            error: "Disallowed internal network target in document query.",
          };
        }
      }
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string") {
          for (const rule of UNSAFE_ARG_VALUE_PATTERNS) {
            if (rule.pattern.test(item)) {
              return {
                ok: false,
                error: `Item in "${key}" rejected: ${rule.reason}`,
              };
            }
          }
          if (toolName === "search_documents" && key === "documentIds") {
            if (!SAFE_RECORD_ID_RE.test(item)) {
              return {
                ok: false,
                error: `Invalid document identifier in "${key}".`,
              };
            }
          }
          if (toolName === "create_report_draft" && key === "citations") {
            if (/^\s*(?:javascript|vbscript|data|file):/i.test(item)) {
              return {
                ok: false,
                error: "Unsafe URI scheme in report citations rejected.",
              };
            }
          }
        }
      }
    } else if (typeof val === "object" && val !== null) {
      const nested = validateToolArgumentBusinessRules(
        toolName,
        val as Record<string, unknown>,
        depth + 1
      );
      if (!nested.ok) return nested;
    }
  }

  return { ok: true };
}

/**
 * Revalidates live employee active status, task permission, and (when linked)
 * project authorization from server-side PostgreSQL state.
 */
export async function revalidateExecutionAuthorization(input: {
  actorId: string;
  taskId: string;
  projectId?: string | null;
  requiredTaskAction?: GrantPermission;
  contextLabel: string;
}): Promise<
  | { ok: true; actor: AuthenticatedEmployee }
  | { ok: false; code: "EMPLOYEE_INACTIVE" | "TASK_DENIED" | "PROJECT_DENIED"; error: string }
> {
  await ensureDatabaseSchema();
  const liveActor = await getActiveEmployeeById(input.actorId);
  if (!liveActor) {
    await recordAuditEvent({
      actorId: input.actorId,
      action: "guardrail.employee_inactive",
      resourceType: "task",
      resourceId: input.taskId,
      decision: "deny",
      reason: `Employee "${input.actorId}" is inactive or missing during ${input.contextLabel}.`,
    });
    return {
      ok: false,
      code: "EMPLOYEE_INACTIVE",
      error: `Employee "${input.actorId}" is inactive or missing at ${input.contextLabel}.`,
    };
  }

  const taskAuth = await getAuthorizedTask(
    liveActor,
    input.taskId,
    input.requiredTaskAction ?? "read"
  );
  if (!taskAuth.ok) {
    await recordAuditEvent({
      actorId: liveActor.id,
      actorRole: liveActor.role,
      action: "guardrail.task_auth_denied",
      resourceType: "task",
      resourceId: input.taskId,
      decision: "deny",
      reason: `Task authorization denied during ${input.contextLabel}: ${taskAuth.error}`,
    });
    return {
      ok: false,
      code: "TASK_DENIED",
      error: `Task authorization denied at ${input.contextLabel}: ${taskAuth.error}`,
    };
  }

  const linkedProjectId = input.projectId ?? taskAuth.data.task.projectId;
  if (linkedProjectId) {
    const projAuth = await getAuthorizedProject(liveActor, linkedProjectId, "read");
    if (!projAuth.ok) {
      await recordAuditEvent({
        actorId: liveActor.id,
        actorRole: liveActor.role,
        action: "guardrail.project_auth_denied",
        resourceType: "project",
        resourceId: linkedProjectId,
        decision: "deny",
        reason: `Linked project access denied during ${input.contextLabel}: ${projAuth.error}`,
        metadata: { taskId: input.taskId },
      });
      return {
        ok: false,
        code: "PROJECT_DENIED",
        error: `Linked project authorization denied at ${input.contextLabel}: ${projAuth.error}`,
      };
    }
  }

  return { ok: true, actor: liveActor };
}

/**
 * Enforces task-wide tool-call count, step limit, duration limit, and token
 * ceiling before dispatching any registered tool call.
 */
export async function assertToolExecutionWithinBudgets(input: {
  actor: AuthenticatedEmployee;
  taskId: string;
  agent: AgentDefinitionRecord;
  toolName: string;
}): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
  await ensureDatabaseSchema();
  const [taskRes, callCountRes] = await Promise.all([
    dbQuery<{
      max_total_tokens: number;
      used_tokens: number;
      reserved_tokens: number;
      max_steps: number;
      step_count: number;
      reserved_steps: number;
      max_duration_ms: number;
      used_duration_ms: number;
      reserved_duration_ms: number;
    }>(
      `SELECT max_total_tokens, used_tokens, reserved_tokens,
              max_steps, step_count, reserved_steps,
              max_duration_ms, used_duration_ms, reserved_duration_ms
       FROM tasks WHERE id = $1 LIMIT 1`,
      [input.taskId]
    ),
    dbQuery<{ cnt: string | number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM agent_tool_calls
       WHERE task_id = $1 AND status IN ('running','completed','pending')`,
      [input.taskId]
    ),
  ]);

  const t = taskRes.rows[0];
  if (!t) {
    return {
      ok: false,
      code: "TASK_NOT_FOUND",
      error: `Task "${input.taskId}" not found for tool budget verification.`,
    };
  }

  const maxToolCalls = Math.min(
    HARD_POLICY_LIMITS.maxToolCallsPerTask,
    Math.max(3, t.max_steps + 2)
  );
  const currentToolCalls = Number(callCountRes.rows[0]?.cnt ?? 0);
  if (currentToolCalls >= maxToolCalls) {
    const msg = `Tool-call limit reached (${currentToolCalls}/${maxToolCalls}) before invoking "${input.toolName}".`;
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "task.tool_limit_exceeded",
      resourceType: "task",
      resourceId: input.taskId,
      decision: "deny",
      reason: msg,
    });
    return { ok: false, code: "TOOL_LIMIT_EXCEEDED", error: msg };
  }

  const committedTokens = t.used_tokens + t.reserved_tokens;
  if (committedTokens > t.max_total_tokens) {
    const msg = `Task token limit exceeded (${committedTokens}/${t.max_total_tokens}) before tool "${input.toolName}".`;
    return { ok: false, code: "BUDGET_EXHAUSTED", error: msg };
  }

  const committedDuration = t.used_duration_ms + t.reserved_duration_ms;
  if (committedDuration >= t.max_duration_ms) {
    const msg = `Task duration budget exceeded (${committedDuration}ms/${t.max_duration_ms}ms) before tool "${input.toolName}".`;
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "task.duration_limit_exceeded",
      resourceType: "task",
      resourceId: input.taskId,
      decision: "deny",
      reason: msg,
    });
    return { ok: false, code: "DURATION_LIMIT_EXCEEDED", error: msg };
  }

  return { ok: true };
}

/**
 * Computes canonical SHA-256 binding hash for a paused task/workflow tool approval.
 */
export function buildTaskToolApprovalBinding(input: {
  ownerId: string;
  taskId: string;
  toolName: string;
  argumentsJson: Record<string, unknown>;
}): string {
  const canonical = stableCanonicalJson({
    ownerId: input.ownerId,
    actionType: TASK_TOOL_APPROVAL_ACTION,
    taskId: input.taskId,
    toolName: input.toolName,
    argumentsJson: input.argumentsJson,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Verifies exact employee, action, payload, status, and expiration immediately
 * before executing an approval-gated tool step.
 */
export function verifyPendingToolApprovalForExecution(input: {
  taskOwnerId: string;
  approvedBy: string | null;
  approvedAt: Date | string | null;
  taskId: string;
  toolName: string;
  exactArguments: Record<string, unknown>;
  pendingToolStatus: string;
  approvedPayloadSha256: string | null;
  approvalExpiresAt: Date | string | null;
}): { ok: true; bindingSha256: string } | { ok: false; code: string; error: string } {
  if (!input.approvedAt || !input.approvedBy) {
    return {
      ok: false,
      code: "APPROVAL_MISSING",
      error: "Approval required before executing protected tool.",
    };
  }
  if (input.approvedBy !== input.taskOwnerId) {
    return {
      ok: false,
      code: "APPROVAL_ACTOR_MISMATCH",
      error: `Approval denied: approvedBy="${input.approvedBy}" does not match task owner "${input.taskOwnerId}".`,
    };
  }
  if (input.pendingToolStatus !== "pending") {
    return {
      ok: false,
      code: "APPROVAL_REPLAY_REJECTED",
      error: `Approval replay rejected: pending tool status is "${input.pendingToolStatus}".`,
    };
  }
  if (!input.approvalExpiresAt) {
    return {
      ok: false,
      code: "APPROVAL_EXPIRY_MISSING",
      error: "Approval expiry timestamp is missing.",
    };
  }
  const expMs = new Date(input.approvalExpiresAt).getTime();
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    return {
      ok: false,
      code: "APPROVAL_EXPIRED",
      error: "Approved tool action expired before execution.",
    };
  }
  if (!input.approvedPayloadSha256) {
    return {
      ok: false,
      code: "APPROVAL_DIGEST_MISSING",
      error: "Approved payload binding digest is missing.",
    };
  }

  const expected = buildTaskToolApprovalBinding({
    ownerId: input.taskOwnerId,
    taskId: input.taskId,
    toolName: input.toolName,
    argumentsJson: input.exactArguments,
  });

  if (!timingSafeEqualHex(expected, input.approvedPayloadSha256)) {
    return {
      ok: false,
      code: "STALE_APPROVAL_MISMATCH",
      error: "Stale approval rejected: action, tool name, or payload changed after approval.",
    };
  }

  return { ok: true, bindingSha256: expected };
}

/**
 * Sanitizes model-generated prose/markdown before storage or presentation so
 * secret patterns and framing delimiter escape tokens never leak.
 */
export function sanitizeModelOutputText(raw: string, maxLen = 12_000): string {
  const withoutDelimiters = raw
    .replace(/<\/?\s*UNTRUSTED_(?:DOCUMENT|TOOL_OUTPUT|TOOL_RESULT)\b[^>]*>/gi, "[redacted-tag]")
    .replace(/<\|[^|>]+\|>/g, "[redacted-special-token]")
    .replace(/\x00/g, "");
  return redactSecretsFromText(withoutDelimiters, maxLen).trim();
}

export function sanitizeTaskLogReason(raw: string, maxLen = 800): string {
  return redactSecretsFromText(raw, maxLen);
}

export function scrubTaskEventPayload(
  payload?: Record<string, unknown> | null
): Record<string, unknown> {
  return scrubSensitiveObject(payload);
}

export function validateStructuredJsonObject(
  rawObj: Record<string, unknown> | null,
  spec: {
    allowedKeys: string[];
    requiredKeys?: string[];
  }
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    return { ok: false, error: "Structured output must be a JSON object." };
  }
  const allowed = new Set(spec.allowedKeys);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawObj)) {
    if (RECURSIVE_FORBIDDEN_KEYS.has(k.toLowerCase())) {
      return { ok: false, error: `Forbidden key "${k}" in structured output.` };
    }
    if (!allowed.has(k)) {
      continue;
    }
    if (typeof v === "string") {
      out[k] = sanitizeModelOutputText(v, 8000);
    } else {
      out[k] = v;
    }
  }
  for (const reqKey of spec.requiredKeys ?? []) {
    if (out[reqKey] === undefined || out[reqKey] === null) {
      return { ok: false, error: `Missing required structured field "${reqKey}".` };
    }
  }
  return { ok: true, data: out };
}
