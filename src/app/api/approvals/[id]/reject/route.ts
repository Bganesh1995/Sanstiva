import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { rejectControlledAction } from "@/lib/approvals/approvalsService";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let reason: string | undefined;
  try {
    const body = (await req.json()) as { reason?: unknown };
    if (typeof body?.reason === "string") {
      reason = body.reason;
    }
  } catch {
    // Optional rejection reason
  }

  const res = await rejectControlledAction(
    auth.session.employee,
    context.params.id,
    reason
  );

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json({ approval: res.approval });
}
