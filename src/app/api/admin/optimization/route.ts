import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { parsePromptRoleKey } from "@/lib/prompts/promptsRepo";
import {
  enqueueImprovementProposal,
  getOptimizationOverview,
  refreshHeldOutSet,
} from "@/lib/improvement/improvementEngine";
import { rollbackWorkflowTuningProfile } from "@/lib/improvement/tuningRepo";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    adminOperation: "admin:prompts:manage",
  });
  if (!auth.ok) return auth.response;

  const overview = await getOptimizationOverview();
  return NextResponse.json(overview, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:prompts:manage",
  });
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // Explicitly block any attempt to override acceptance policy thresholds from API caller
  if (
    body.acceptancePolicy !== undefined ||
    body.minQualityDelta !== undefined ||
    body.minSecurityPassRate !== undefined ||
    body.thresholds !== undefined
  ) {
    await recordAuditEvent({
      actorId: auth.session.employee.id,
      actorRole: auth.session.employee.role,
      action: "optimization.threshold_tamper_blocked",
      resourceType: "system",
      resourceId: "optimization_acceptance_policies:default",
      decision: "deny",
      reason: "Blocked attempt to mutate optimization acceptance thresholds through proposal API.",
    });
    return NextResponse.json(
      {
        error:
          "Acceptance thresholds are immutable server-governed policy and cannot be modified by optimization requests.",
      },
      { status: 400 }
    );
  }

  const action = typeof body.action === "string" ? body.action : "propose";

  if (action === "refresh_heldout") {
    const refreshed = await refreshHeldOutSet();
    await recordAuditEvent({
      actorId: auth.session.employee.id,
      actorRole: auth.session.employee.role,
      action: "optimization.heldout_refreshed",
      resourceType: "system",
      resourceId: refreshed.id,
      decision: "allow",
      reason: `Refreshed active held-out evaluation suite to ${refreshed.datasetVersion}.`,
    });
    return NextResponse.json(
      { heldOutSet: refreshed },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (action === "rollback_tuning") {
    const targetVersion =
      typeof body.targetVersion === "number" ? body.targetVersion : undefined;
    const rb = await rollbackWorkflowTuningProfile({
      actor: auth.session.employee,
      targetVersion,
    });
    if (!rb.ok) {
      return NextResponse.json({ error: rb.error }, { status: rb.status });
    }
    return NextResponse.json(
      { workflowTuning: rb.profile },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const targetPromptRole = parsePromptRoleKey(body.targetPromptRole ?? "reporting");
  if (!targetPromptRole) {
    return NextResponse.json(
      {
        error:
          "targetPromptRole must be one of coordinator, knowledge, project, or reporting.",
      },
      { status: 400 }
    );
  }

  const queued = await enqueueImprovementProposal({
    actor: auth.session.employee,
    title: typeof body.title === "string" ? body.title : undefined,
    targetPromptRole,
    weaknessFocus:
      typeof body.weaknessFocus === "string" ? body.weaknessFocus : undefined,
    explicitCandidatePatch: body.candidatePatch,
    simulateUnmeasuredOnly: Boolean(body.simulateUnmeasuredOnly),
    maxIterations:
      typeof body.maxIterations === "number" ? body.maxIterations : undefined,
    maxTotalTokens:
      typeof body.maxTotalTokens === "number" ? body.maxTotalTokens : undefined,
    maxDurationMs:
      typeof body.maxDurationMs === "number" ? body.maxDurationMs : undefined,
  });

  if (!queued.ok) {
    return NextResponse.json({ error: queued.error }, { status: queued.status });
  }

  return NextResponse.json(
    {
      proposal: queued.proposal,
      run: queued.run,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}
