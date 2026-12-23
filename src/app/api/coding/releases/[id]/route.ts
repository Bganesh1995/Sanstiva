import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  approveAndExecuteRelease,
  ReleasePipelineError,
  stopOrRollbackRelease,
} from "@/lib/coding/releaseManager";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    action?: unknown;
    approveDestructiveMigrations?: unknown;
    targetPreviousReleaseId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";
  const releaseId = context.params.id;
  const actor = auth.session.employee;

  try {
    if (action === "approve" || action === "reject") {
      const release = await approveAndExecuteRelease({
        actor,
        releaseId,
        decision: action === "approve" ? "approved" : "rejected",
        approveDestructiveMigrations: body.approveDestructiveMigrations === true,
      });
      return NextResponse.json({ release }, { status: 200 });
    }

    if (action === "stop" || action === "rollback") {
      const res = await stopOrRollbackRelease({
        actor,
        releaseId,
        mode: action,
        targetPreviousReleaseId:
          typeof body.targetPreviousReleaseId === "string"
            ? body.targetPreviousReleaseId
            : undefined,
      });
      return NextResponse.json(res, { status: 200 });
    }

    return NextResponse.json(
      { error: `Unsupported release action "${action}".` },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof ReleasePipelineError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Release operation failed." },
      { status: 500 }
    );
  }
}
