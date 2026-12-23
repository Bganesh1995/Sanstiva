import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listPrivateReportDraftsForEmployee } from "@/lib/agents/tools";
import { getAuthorizedCoordinationRun } from "@/lib/coordination/coordinationRepo";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const result = await getAuthorizedCoordinationRun(
    auth.session.employee,
    context.params.id
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  const allDrafts = await listPrivateReportDraftsForEmployee(auth.session.employee);
  const runDrafts = allDrafts.filter(
    (d) =>
      d.coordinationRunId === result.run.id || d.id === result.run.draftId
  );

  return NextResponse.json(
    {
      run: result.run,
      subtasks: result.subtasks,
      events: result.events,
      drafts: runDrafts,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
