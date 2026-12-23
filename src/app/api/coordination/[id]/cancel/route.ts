import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { cancelCoordinationRun } from "@/lib/coordination/coordinatorEngine";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const result = await cancelCoordinationRun({
    actor: auth.session.employee,
    runId: context.params.id,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status }
    );
  }

  return NextResponse.json({
    run: result.run,
    subtasks: result.subtasks,
  });
}
