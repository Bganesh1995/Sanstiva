import { NextRequest, NextResponse } from "next/server";
import {
  listAuditRecords,
  recordAuditEvent,
  requireAuthenticatedSession,
} from "@/lib/auth";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    adminOperation: "admin:audit:read",
  });
  if (!auth.ok) return auth.response;

  await recordAuditEvent({
    actorId: auth.session.employee.id,
    actorRole: auth.session.employee.role,
    action: "admin.audit_read",
    resourceType: "audit_records",
    decision: "allow",
    reason: "Authorized administrator inspected audit log.",
  });

  const records = await listAuditRecords(60);
  return NextResponse.json(
    { records },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
