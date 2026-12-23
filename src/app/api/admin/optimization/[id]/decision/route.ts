import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { reviewOptimizationProposal } from "@/lib/improvement/improvementEngine";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:prompts:manage",
  });
  if (!auth.ok) return auth.response;

  let body: {
    decision?: unknown;
    reviewNotes?: unknown;
    stagedActivation?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const decision = body.decision;
  if (decision !== "approve" && decision !== "reject" && decision !== "rollback") {
    return NextResponse.json(
      { error: "decision must be one of approve, reject, or rollback." },
      { status: 400 }
    );
  }

  const res = await reviewOptimizationProposal({
    actor: auth.session.employee,
    proposalId: context.params.id,
    decision,
    reviewNotes:
      typeof body.reviewNotes === "string" ? body.reviewNotes : undefined,
    stagedActivation: Boolean(body.stagedActivation),
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json(
    { proposal: res.proposal },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
