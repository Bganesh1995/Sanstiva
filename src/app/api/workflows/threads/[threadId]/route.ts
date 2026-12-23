import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { inspectAuthorizedWorkflowThread } from "@/lib/workflows/projectReportGraph";

export async function GET(
  req: NextRequest,
  context: { params: { threadId: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const threadId = decodeURIComponent(context.params.threadId);
  const res = await inspectAuthorizedWorkflowThread(
    auth.session.employee,
    threadId
  );

  if (!res.ok) {
    return NextResponse.json(
      { error: res.error, code: res.code },
      { status: res.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    {
      thread: res.thread,
      compatible: res.compatible,
      compatibilityError: res.compatibilityError,
      checkpointId: res.checkpointId,
      nextNodes: res.nextNodes,
      interrupts: res.interrupts,
      state: res.state,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
