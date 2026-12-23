import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { approveTaskExecution } from "@/lib/agents/tasksQueueRepo";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let expectedPayloadSha256: string | undefined;
  try {
    const body = (await req.json()) as { expectedPayloadSha256?: unknown };
    if (typeof body?.expectedPayloadSha256 === "string") {
      expectedPayloadSha256 = body.expectedPayloadSha256;
    }
  } catch {
    // Optional explicit digest check
  }

  const result = await approveTaskExecution(
    auth.session.employee,
    context.params.id,
    expectedPayloadSha256
  );
  if (!result.ok) {
    const code =
      result.status === 403
        ? "FORBIDDEN"
        : result.status === 409
        ? "CONFLICT"
        : "NOT_FOUND";
    return NextResponse.json(
      { error: result.error, code },
      { status: result.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json({
    task: result.data.task,
    job: result.data.job,
  });
}
