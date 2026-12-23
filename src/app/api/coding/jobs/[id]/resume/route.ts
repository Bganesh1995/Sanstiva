import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { submitClarificationAndRequeue } from "@/lib/coding/codingRepo";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { answer?: unknown };
  try {
    body = (await req.json()) as { answer?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const res = await submitClarificationAndRequeue({
    actor: auth.session.employee,
    jobId: context.params.id,
    answer: typeof body.answer === "string" ? body.answer : "",
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res, { status: 200 });
}
