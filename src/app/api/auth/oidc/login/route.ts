import { NextRequest, NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { createOidcAuthorizationRedirect, recordAuditEvent } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const config = getServerConfig();
    if (config.auth.mode !== "oidc") {
      return NextResponse.json(
        { error: "OIDC login is disabled when AUTH_MODE is not oidc." },
        { status: 400 }
      );
    }

    const redirectTo = req.nextUrl.searchParams.get("redirectTo") ?? "/";
    const authUrl = await createOidcAuthorizationRedirect(redirectTo);

    await recordAuditEvent({
      action: "auth.oidc_initiated",
      resourceType: "auth",
      decision: "allow",
      reason: "Redirected browser to configured OIDC identity provider.",
    });

    return NextResponse.redirect(authUrl);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "OIDC login failed.";
    await recordAuditEvent({
      action: "auth.oidc_initiated",
      resourceType: "auth",
      decision: "error",
      reason: detail,
    });
    return NextResponse.json({ error: detail, code: "OIDC_ERROR" }, { status: 500 });
  }
}
