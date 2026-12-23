import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { retryOrQueueExistingTask } from "@/lib/agents/tasksQueueRepo";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { agentId?: unknown; modelId?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // Allow empty body retry
  }

  const result = await retryOrQueueExistingTask(
    auth.session.employee,
    context.params.id,
    {
      agentId: typeof body.agentId === "string" ? body.agentId : undefined,
      preferredModelId:
        typeof body.modelId === "string" ? body.modelId : undefined,
    }
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({
    task: result.data.task,
    job: result.data.job,
  });
}
