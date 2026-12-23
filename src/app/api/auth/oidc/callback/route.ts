import { NextRequest, NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import {
  attachSessionCookies,
  createServerSession,
  handleOidcCallbackCode,
  recordAuditEvent,
  sanitizeRelativeRedirect,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const errorParam = req.nextUrl.searchParams.get("error");
  if (errorParam) {
    const desc =
      req.nextUrl.searchParams.get("error_description") ?? errorParam;
    await recordAuditEvent({
      action: "auth.oidc_callback",
      resourceType: "auth",
      decision: "deny",
      reason: `IdP returned error: ${desc}`,
    });
    return NextResponse.json(
      { error: `OIDC authentication denied: ${desc}`, code: "OIDC_DENIED" },
      { status: 401 }
    );
  }

  const code = req.nextUrl.searchParams.get("code")?.trim() ?? "";
  const state = req.nextUrl.searchParams.get("state")?.trim() ?? "";

  if (!code || !state) {
    return NextResponse.json(
      { error: "Missing OIDC code or state query parameters.", code: "INVALID_REQUEST" },
      { status: 400 }
    );
  }

  try {
    const { employeeId, role, redirectTo } = await handleOidcCallbackCode({
      code,
      state,
    });

    const { sessionToken, csrfToken, expiresAt } = await createServerSession(
      employeeId,
      "oidc",
      req
    );

    await recordAuditEvent({
      actorId: employeeId,
      actorRole: role,
      action: "auth.login",
      resourceType: "session",
      decision: "allow",
      reason: "Employee authenticated via OIDC Authorization Code + PKCE.",
    });

    const config = getServerConfig();
    const canonicalOrigin = config.auth.oidc
      ? new URL(config.auth.oidc.redirectUri).origin
      : req.nextUrl.origin;
    const safePath = sanitizeRelativeRedirect(redirectTo);
    const targetUrl = new URL(safePath, canonicalOrigin);
    const response = NextResponse.redirect(targetUrl);
    attachSessionCookies(response, sessionToken, csrfToken, expiresAt, req);
    return response;
  } catch (err) {
    const detail =
      err instanceof Error ? err.message : "OIDC callback verification failed.";
    await recordAuditEvent({
      action: "auth.oidc_callback",
      resourceType: "session",
      decision: "deny",
      reason: detail,
    });
    return NextResponse.json(
      { error: detail, code: "OIDC_CALLBACK_FAILED" },
      { status: 401 }
    );
  }
}
