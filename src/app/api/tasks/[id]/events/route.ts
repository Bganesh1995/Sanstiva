import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { appendTaskEvent } from "@/lib/persistence/tasksRepo";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { eventType?: unknown; payload?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const eventType =
    typeof body.eventType === "string" ? body.eventType.trim() : "";
  if (!eventType) {
    return NextResponse.json(
      { error: "eventType is required." },
      { status: 400 }
    );
  }

  const payload =
    typeof body.payload === "object" && body.payload !== null
      ? (body.payload as Record<string, unknown>)
      : {};

  const result = await appendTaskEvent(auth.session.employee, context.params.id, {
    eventType,
    payload,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({ event: result.data }, { status: 201 });
}
