import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listEmployeesWithGroups } from "@/lib/persistence/employeesRepo";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const all = await listEmployeesWithGroups();
  const directory = all
    .filter((e) => e.isActive)
    .map((e) => ({
      id: e.id,
      displayName: e.displayName,
      department: e.department,
      groups: e.groups,
    }));

  return NextResponse.json(
    { employees: directory },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
