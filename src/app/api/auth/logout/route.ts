import { NextRequest, NextResponse } from "next/server";
import {
  clearSessionCookies,
  recordAuditEvent,
  requireAuthenticatedSession,
  revokeSession,
} from "@/lib/auth";

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  await revokeSession(req);
  await recordAuditEvent({
    actorId: auth.session.employee.id,
    actorRole: auth.session.employee.role,
    action: "auth.logout",
    resourceType: "session",
    decision: "allow",
    reason: "Employee logged out and server session revoked.",
  });

  const response = NextResponse.json(
    { authenticated: false, loggedOut: true },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  clearSessionCookies(response, req);
  return response;
}
