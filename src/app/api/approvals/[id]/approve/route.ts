import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { approveControlledAction } from "@/lib/approvals/approvalsService";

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
    // Optional confirmation digest body
  }

  const res = await approveControlledAction(
    auth.session.employee,
    context.params.id,
    expectedPayloadSha256
  );

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json({ approval: res.approval });
}
