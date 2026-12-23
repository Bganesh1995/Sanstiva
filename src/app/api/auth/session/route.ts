import { NextRequest, NextResponse } from "next/server";
import { ConfigValidationError, getServerConfig } from "@/lib/config";
import {
  authenticateRequest,
  CSRF_COOKIE_NAME,
  DEV_EMPLOYEE_PERSONAS,
  ensureDevEmployeesSeeded,
  hashAuthTokenWithSecret,
  SANCTIVA_AUTHORIZATION_POLICY,
  timingSafeEqualHex,
} from "@/lib/auth";
import { DatabaseError } from "@/lib/db/pool";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const config = getServerConfig();
    const session = await authenticateRequest(req);

    if (!session) {
      const devEmployees =
        process.env.NODE_ENV !== "production" &&
        config.auth.mode === "dev" &&
        config.auth.allowDevAuth
          ? await ensureDevEmployeesSeeded().catch(() => DEV_EMPLOYEE_PERSONAS)
          : undefined;

      return NextResponse.json(
        {
          authenticated: false,
          authMode: config.auth.mode,
          devAuthEnabled:
            process.env.NODE_ENV !== "production" &&
            config.auth.mode === "dev" &&
            config.auth.allowDevAuth,
          devEmployees,
          policy: SANCTIVA_AUTHORIZATION_POLICY,
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    const csrfCookie = req.cookies.get(CSRF_COOKIE_NAME)?.value?.trim() ?? "";
    const csrfToken =
      csrfCookie &&
      timingSafeEqualHex(hashAuthTokenWithSecret(csrfCookie), session.csrfTokenHash)
        ? csrfCookie
        : null;

    return NextResponse.json(
      {
        authenticated: true,
        authMode: config.auth.mode,
        employee: session.employee,
        csrfToken,
        expiresAt: session.expiresAt,
        policy: SANCTIVA_AUTHORIZATION_POLICY,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        { error: err.message, code: "CONFIG_ERROR" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof DatabaseError) {
      return NextResponse.json(
        { error: err.message, code: "DATABASE_UNAVAILABLE" },
        { status: err.statusCode, headers: { "Cache-Control": "no-store" } }
      );
    }
    const detail = err instanceof Error ? err.message : "Failed to inspect session.";
    return NextResponse.json(
      { error: detail, code: "INTERNAL_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
