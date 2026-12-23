import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { respondToCoordinationClarification } from "@/lib/coordination/coordinatorEngine";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { answer?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const answer = typeof body.answer === "string" ? body.answer.trim() : "";
  if (answer.length < 2) {
    return NextResponse.json(
      { error: "Clarification answer (min 2 chars) is required." },
      { status: 400 }
    );
  }

  const result = await respondToCoordinationClarification({
    actor: auth.session.employee,
    runId: context.params.id,
    answer,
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
