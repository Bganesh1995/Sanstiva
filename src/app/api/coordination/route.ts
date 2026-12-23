import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listAgentDefinitions } from "@/lib/agents/registry";
import { getAgentWorkerHeartbeatStatus } from "@/lib/agents/tasksQueueRepo";
import { listCoordinationRunsForEmployee } from "@/lib/coordination/coordinationRepo";
import { submitCoordinationRequest } from "@/lib/coordination/coordinatorEngine";
import type { CoordinationPlan } from "@/lib/coordination/types";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const [runs, worker, agents] = await Promise.all([
      listCoordinationRunsForEmployee(auth.session.employee),
      getAgentWorkerHeartbeatStatus(),
      listAgentDefinitions(),
    ]);
    return NextResponse.json(
      { runs, worker, agents },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to list coordination runs.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    prompt?: unknown;
    preferredModelId?: unknown;
    requestedPlan?: unknown;
    maxTotalTokens?: unknown;
    maxSteps?: unknown;
    maxDurationMs?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 2) {
    return NextResponse.json(
      { error: "Request prompt (min 2 characters) is required." },
      { status: 400 }
    );
  }

  const result = await submitCoordinationRequest({
    actor: auth.session.employee,
    prompt,
    preferredModelId:
      typeof body.preferredModelId === "string" ? body.preferredModelId : null,
    requestedPlan:
      typeof body.requestedPlan === "object" && body.requestedPlan !== null
        ? (body.requestedPlan as CoordinationPlan)
        : undefined,
    maxTotalTokens:
      typeof body.maxTotalTokens === "number" ? body.maxTotalTokens : undefined,
    maxSteps: typeof body.maxSteps === "number" ? body.maxSteps : undefined,
    maxDurationMs:
      typeof body.maxDurationMs === "number" ? body.maxDurationMs : undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        run: result.run ?? null,
        validationReport: result.validationReport ?? null,
      },
      { status: result.status }
    );
  }

  return NextResponse.json(
    { run: result.run, subtasks: result.subtasks },
    { status: 201 }
  );
}
