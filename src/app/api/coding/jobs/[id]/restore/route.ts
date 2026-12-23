import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { restoreJobToRevision } from "@/lib/coding/codingRepo";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { revisionId?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const revisionId = typeof body.revisionId === "string" ? body.revisionId.trim() : "";
  if (!revisionId) {
    return NextResponse.json({ error: "revisionId is required." }, { status: 400 });
  }

  const res = await restoreJobToRevision({
    actor: auth.session.employee,
    jobId: context.params.id,
    revisionId,
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res, { status: 200 });
}
