import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listPrivateReportDraftsForEmployee } from "@/lib/agents/tools";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const taskId = req.nextUrl.searchParams.get("taskId")?.trim() || undefined;
  const drafts = await listPrivateReportDraftsForEmployee(
    auth.session.employee,
    taskId
  );

  return NextResponse.json(
    { drafts },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
