import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import {
  getAdminOperationsTelemetry,
  parseTelemetryWindow,
} from "@/lib/ops/telemetryService";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    adminOperation: "admin:telemetry:read",
  });
  if (!auth.ok) return auth.response;

  const windowKey = parseTelemetryWindow(
    req.nextUrl.searchParams.get("window")
  );
  const telemetry = await getAdminOperationsTelemetry(windowKey, req.signal);

  await recordAuditEvent({
    actorId: auth.session.employee.id,
    actorRole: auth.session.employee.role,
    action: "admin.telemetry_read",
    resourceType: "telemetry",
    decision: "allow",
    reason: `Administrator inspected operational telemetry (window=${windowKey}).`,
  });

  return NextResponse.json(telemetry, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
