import { NextRequest, NextResponse } from "next/server";
import {
  attachSessionCookies,
  createServerSession,
  ensureDevEmployeesSeeded,
  recordAuditEvent,
  SANCTIVA_AUTHORIZATION_POLICY,
} from "@/lib/auth";
import { ConfigValidationError, getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";

interface DevLoginBody {
  employeeId?: unknown;
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const config = getServerConfig();
    if (
      process.env.NODE_ENV === "production" ||
      config.auth.mode !== "dev" ||
      !config.auth.allowDevAuth
    ) {
      await recordAuditEvent({
        action: "auth.dev_login_blocked",
        resourceType: "session",
        decision: "deny",
        reason: "Dev login endpoint invoked when dev authentication is disabled.",
      });
      return NextResponse.json(
        {
          error: "Development authentication is disabled.",
          code: "DEV_AUTH_DISABLED",
        },
        { status: 403 }
      );
    }

    // Same-origin enforcement
    const originHeader = req.headers.get("origin");
    const hostHeader = req.headers.get("x-forwarded-host") || req.headers.get("host");
    if (originHeader && hostHeader) {
      try {
        if (new URL(originHeader).host !== hostHeader) {
          return NextResponse.json(
            { error: "Cross-origin dev login rejected.", code: "FORBIDDEN" },
            { status: 403 }
          );
        }
      } catch {
        return NextResponse.json(
          { error: "Invalid Origin header.", code: "FORBIDDEN" },
          { status: 403 }
        );
      }
    }

    let body: DevLoginBody;
    try {
      body = (await req.json()) as DevLoginBody;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body.", code: "INVALID_REQUEST" },
        { status: 400 }
      );
    }

    const requestedId =
      typeof body.employeeId === "string" ? body.employeeId.trim() : "";
    if (!requestedId) {
      return NextResponse.json(
        { error: "employeeId is required.", code: "INVALID_REQUEST" },
        { status: 400 }
      );
    }

    await ensureDevEmployeesSeeded();

    const empRes = await dbQuery<{
      id: string;
      email: string;
      display_name: string;
      role: "employee" | "admin";
      department: string;
    }>(
      `SELECT id, email, display_name, role, department
       FROM employees
       WHERE id = $1 AND oidc_subject IS NULL AND is_active = TRUE
       LIMIT 1`,
      [requestedId]
    );

    const emp = empRes.rows[0];
    if (!emp) {
      return NextResponse.json(
        {
          error: `Development employee "${requestedId}" not found.`,
          code: "NOT_FOUND",
        },
        { status: 404 }
      );
    }

    const groupsRes = await dbQuery<{ group_name: string }>(
      `SELECT group_name FROM employee_groups WHERE employee_id = $1 ORDER BY group_name ASC`,
      [emp.id]
    );

    const { sessionToken, csrfToken, expiresAt } = await createServerSession(
      emp.id,
      "dev",
      req
    );

    await recordAuditEvent({
      actorId: emp.id,
      actorRole: emp.role,
      action: "auth.login",
      resourceType: "session",
      decision: "allow",
      reason: "Authenticated via non-production development identity switcher.",
    });

    const response = NextResponse.json(
      {
        authenticated: true,
        authMode: "dev",
        employee: {
          id: emp.id,
          email: emp.email,
          displayName: emp.display_name,
          role: emp.role,
          department: emp.department,
          groups: groupsRes.rows.map((g) => g.group_name),
          authMethod: "dev",
        },
        csrfToken,
        expiresAt: expiresAt.toISOString(),
        policy: SANCTIVA_AUTHORIZATION_POLICY,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );

    attachSessionCookies(response, sessionToken, csrfToken, expiresAt, req);
    return response;
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        { error: err.message, code: "CONFIG_ERROR" },
        { status: 500 }
      );
    }
    const detail = err instanceof Error ? err.message : "Dev login failed.";
    return NextResponse.json({ error: detail, code: "INTERNAL_ERROR" }, { status: 500 });
  }
}
