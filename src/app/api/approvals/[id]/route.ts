import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getAuthorizedControlledAction } from "@/lib/approvals/approvalsService";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const res = await getAuthorizedControlledAction(
    auth.session.employee,
    context.params.id
  );
  if (!res.ok) {
    return NextResponse.json(
      { error: res.error, code: res.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: res.status }
    );
  }

  return NextResponse.json(
    { approval: res.approval },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
