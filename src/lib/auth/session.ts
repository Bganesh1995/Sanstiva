import { NextRequest, NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { recordAuditEvent } from "./audit";
import { generateOpaqueToken, hmacSha256Hex, timingSafeEqualHex } from "./crypto";
import { authorizeAdminOperation, type AdminOperation } from "./policy";
import type {
  AuthenticatedEmployee,
  AuthenticatedSession,
  EmployeeRole,
} from "./types";

export const SESSION_COOKIE_NAME = "sanctiva_session";
export const CSRF_COOKIE_NAME = "sanctiva_csrf";

export function hashAuthTokenWithSecret(rawToken: string): string {
  const { auth } = getServerConfig();
  return hmacSha256Hex(auth.sessionSecret, rawToken);
}

interface DbSessionRow {
  id_hash: string;
  employee_id: string;
  auth_method: "oidc" | "dev";
  csrf_token_hash: string;
  expires_at: Date | string;
  email: string;
  display_name: string;
  role: EmployeeRole;
  department: string;
  is_active: boolean;
}

export async function createServerSession(
  employeeId: string,
  authMethod: "oidc" | "dev",
  req?: NextRequest
): Promise<{ sessionToken: string; csrfToken: string; expiresAt: Date }> {
  await ensureDatabaseSchema();
  const config = getServerConfig();

  const sessionToken = generateOpaqueToken(32);
  const csrfToken = generateOpaqueToken(32);
  const sessionIdHash = hashAuthTokenWithSecret(sessionToken);
  const csrfTokenHash = hashAuthTokenWithSecret(csrfToken);
  const expiresAt = new Date(Date.now() + config.auth.sessionTtlSeconds * 1000);

  const userAgent = req?.headers.get("user-agent")?.slice(0, 255) ?? null;
  const ipAddress =
    req?.headers.get("x-forwarded-for")?.split(",")[0]?.trim().slice(0, 64) ??
    null;

  await dbQuery(
    `INSERT INTO sessions (
      id_hash, employee_id, auth_method, csrf_token_hash, user_agent, ip_address, expires_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      sessionIdHash,
      employeeId,
      authMethod,
      csrfTokenHash,
      userAgent,
      ipAddress,
      expiresAt.toISOString(),
    ]
  );

  await dbQuery(
    `UPDATE employees SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [employeeId]
  );

  return { sessionToken, csrfToken, expiresAt };
}

function shouldSetSecureCookies(req: NextRequest): boolean {
  if (process.env.COOKIE_SECURE?.trim().toLowerCase() === "true") {
    return true;
  }
  const publicUrl = process.env.SANCTIVA_PUBLIC_URL?.trim().toLowerCase() ?? "";
  if (publicUrl.startsWith("https://")) {
    return true;
  }
  return (
    req.nextUrl.protocol === "https:" ||
    req.headers.get("x-forwarded-proto") === "https"
  );
}

export function attachSessionCookies(
  response: NextResponse,
  sessionToken: string,
  csrfToken: string,
  expiresAt: Date,
  req: NextRequest
): void {
  const isHttps = shouldSetSecureCookies(req);

  response.cookies.set(SESSION_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    expires: expiresAt,
  });

  response.cookies.set(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookies(
  response: NextResponse,
  req: NextRequest
): void {
  const isHttps = shouldSetSecureCookies(req);

  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    maxAge: 0,
  });

  response.cookies.set(CSRF_COOKIE_NAME, "", {
    httpOnly: false,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    maxAge: 0,
  });
}

export async function authenticateRequest(
  req: NextRequest
): Promise<AuthenticatedSession | null> {
  const rawToken = req.cookies.get(SESSION_COOKIE_NAME)?.value?.trim();
  if (!rawToken) {
    return null;
  }

  await ensureDatabaseSchema();
  const idHash = hashAuthTokenWithSecret(rawToken);

  const res = await dbQuery<DbSessionRow>(
    `SELECT s.id_hash, s.employee_id, s.auth_method, s.csrf_token_hash, s.expires_at,
            e.email, e.display_name, e.role, e.department, e.is_active
     FROM sessions s
     INNER JOIN employees e ON e.id = s.employee_id
     WHERE s.id_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > NOW()
       AND e.is_active = TRUE
     LIMIT 1`,
    [idHash]
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  const groupsRes = await dbQuery<{ group_name: string }>(
    `SELECT group_name FROM employee_groups WHERE employee_id = $1 ORDER BY group_name ASC`,
    [row.employee_id]
  );

  // Best-effort touch last_seen_at
  void dbQuery(
    `UPDATE sessions SET last_seen_at = NOW() WHERE id_hash = $1`,
    [idHash]
  ).catch(() => {});

  const employee: AuthenticatedEmployee = {
    id: row.employee_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    department: row.department,
    groups: groupsRes.rows.map((g) => g.group_name),
    authMethod: row.auth_method,
  };

  return {
    sessionIdHash: row.id_hash,
    employee,
    csrfTokenHash: row.csrf_token_hash,
    expiresAt:
      row.expires_at instanceof Date
        ? row.expires_at.toISOString()
        : String(row.expires_at),
  };
}

export async function revokeSession(req: NextRequest): Promise<void> {
  const rawToken = req.cookies.get(SESSION_COOKIE_NAME)?.value?.trim();
  if (!rawToken) return;
  await ensureDatabaseSchema();
  await dbQuery(
    `UPDATE sessions SET revoked_at = NOW() WHERE id_hash = $1 AND revoked_at IS NULL`,
    [hashAuthTokenWithSecret(rawToken)]
  );
}

function isSameOriginMutationAllowed(req: NextRequest): boolean {
  const originHeader = req.headers.get("origin");
  if (!originHeader) {
    // Non-browser API clients using cookie+CSRF header may omit Origin; Referer also checked if present
    const referer = req.headers.get("referer");
    if (!referer) return true;
    try {
      const refUrl = new URL(referer);
      return refUrl.host === req.headers.get("host");
    } catch {
      return false;
    }
  }

  try {
    const originUrl = new URL(originHeader);
    const requestHost = req.headers.get("x-forwarded-host") || req.headers.get("host");
    return Boolean(requestHost && originUrl.host === requestHost);
  } catch {
    return false;
  }
}

export type AuthGuardResult =
  | { ok: true; session: AuthenticatedSession }
  | { ok: false; response: NextResponse };

export async function requireAuthenticatedSession(
  req: NextRequest,
  options?: {
    requireCsrf?: boolean;
    adminOperation?: AdminOperation;
  }
): Promise<AuthGuardResult> {
  const session = await authenticateRequest(req);
  if (!session) {
    await recordAuditEvent({
      action: "auth.unauthenticated",
      resourceType: "http_route",
      resourceId: req.nextUrl.pathname,
      decision: "deny",
      reason: "Missing, expired, or revoked session.",
    });

    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Authentication required. Please sign in to Sanctiva.",
          code: "UNAUTHENTICATED",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  const isMutating = ["POST", "PUT", "PATCH", "DELETE"].includes(
    req.method.toUpperCase()
  );
  const enforceCsrf = options?.requireCsrf ?? isMutating;

  if (enforceCsrf) {
    if (!isSameOriginMutationAllowed(req)) {
      await recordAuditEvent({
        actorId: session.employee.id,
        actorRole: session.employee.role,
        action: "auth.origin_denied",
        resourceType: "http_route",
        resourceId: req.nextUrl.pathname,
        decision: "deny",
        reason: "Cross-origin state-changing request rejected.",
      });
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Cross-origin request rejected.", code: "CSRF_FORBIDDEN" },
          { status: 403 }
        ),
      };
    }

    const csrfHeader = req.headers.get("x-sanctiva-csrf")?.trim() ?? "";
    const csrfHash = csrfHeader ? hashAuthTokenWithSecret(csrfHeader) : "";
    if (!csrfHash || !timingSafeEqualHex(csrfHash, session.csrfTokenHash)) {
      await recordAuditEvent({
        actorId: session.employee.id,
        actorRole: session.employee.role,
        action: "auth.csrf_denied",
        resourceType: "http_route",
        resourceId: req.nextUrl.pathname,
        decision: "deny",
        reason: "Missing or invalid X-Sanctiva-CSRF token.",
      });
      return {
        ok: false,
        response: NextResponse.json(
          { error: "CSRF validation failed.", code: "CSRF_FORBIDDEN" },
          { status: 403 }
        ),
      };
    }
  }

  if (options?.adminOperation) {
    const decision = authorizeAdminOperation(
      session.employee,
      options.adminOperation
    );
    if (!decision.allowed) {
      await recordAuditEvent({
        actorId: session.employee.id,
        actorRole: session.employee.role,
        action: "auth.admin_policy_denied",
        resourceType: "policy",
        resourceId: options.adminOperation,
        decision: "deny",
        reason: decision.reason,
      });
      return {
        ok: false,
        response: NextResponse.json(
          { error: decision.reason, code: "FORBIDDEN" },
          { status: 403 }
        ),
      };
    }
  }

  return { ok: true, session };
}
