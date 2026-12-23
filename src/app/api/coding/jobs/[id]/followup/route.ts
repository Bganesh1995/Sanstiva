import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { submitFollowupIteration } from "@/lib/coding/codingRepo";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { prompt?: unknown; previewId?: unknown };
  try {
    body = (await req.json()) as { prompt?: unknown; previewId?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const res = await submitFollowupIteration({
    actor: auth.session.employee,
    jobId: context.params.id,
    followupPrompt: typeof body.prompt === "string" ? body.prompt : "",
    linkedPreviewId:
      typeof body.previewId === "string" ? body.previewId : undefined,
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res, { status: 200 });
}
