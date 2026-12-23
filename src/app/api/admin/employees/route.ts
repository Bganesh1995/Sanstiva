import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { listEmployeesWithGroups } from "@/lib/persistence/employeesRepo";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    adminOperation: "admin:employees:read",
  });
  if (!auth.ok) return auth.response;

  const employees = await listEmployeesWithGroups();
  await recordAuditEvent({
    actorId: auth.session.employee.id,
    actorRole: auth.session.employee.role,
    action: "admin.employees_read",
    resourceType: "employee_directory",
    decision: "allow",
    reason: "Authorized administrator accessed full employee governance list.",
  });

  return NextResponse.json(
    { employees },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
