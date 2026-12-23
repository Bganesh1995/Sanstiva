import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { approveTaskExecution } from "@/lib/agents/tasksQueueRepo";
import {
  authorizeWorkflowThreadAccess,
  checkWorkflowCompatibility,
} from "@/lib/workflows/threadAuth";

export async function POST(
  req: NextRequest,
  context: { params: { threadId: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const threadId = decodeURIComponent(context.params.threadId);
  const threadAuth = await authorizeWorkflowThreadAccess(
    auth.session.employee,
    threadId,
    "write"
  );
  if (!threadAuth.ok) {
    return NextResponse.json(
      { error: threadAuth.error, code: threadAuth.code },
      { status: threadAuth.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const compat = checkWorkflowCompatibility({ thread: threadAuth.thread });
  if (!compat.compatible) {
    await recordAuditEvent({
      actorId: threadAuth.liveActor.id,
      actorRole: threadAuth.liveActor.role,
      action: "workflow.incompatible_checkpoint",
      resourceType: "task",
      resourceId: threadAuth.thread.taskId,
      decision: "deny",
      reason: compat.reason,
      metadata: { threadId },
    });
    return NextResponse.json(
      { error: compat.reason, code: "INCOMPATIBLE_CHECKPOINT" },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  let expectedPayloadSha256: string | undefined;
  try {
    const body = (await req.json()) as { expectedPayloadSha256?: unknown };
    if (typeof body?.expectedPayloadSha256 === "string") {
      expectedPayloadSha256 = body.expectedPayloadSha256;
    }
  } catch {
    // Optional explicit digest check
  }

  const approved = await approveTaskExecution(
    threadAuth.liveActor,
    threadAuth.thread.taskId,
    expectedPayloadSha256
  );
  if (!approved.ok) {
    const code =
      approved.status === 403
        ? "FORBIDDEN"
        : approved.status === 409
        ? "CONFLICT"
        : "NOT_FOUND";
    return NextResponse.json(
      {
        error: approved.error,
        code,
      },
      { status: approved.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    {
      thread: threadAuth.thread,
      task: approved.data.task,
      job: approved.data.job,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
