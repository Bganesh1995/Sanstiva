import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  listPilotWorkflowRollouts,
  recordPilotVerificationOutcome,
  setPilotWorkflowActivation,
} from "@/lib/workflows/pilotRepo";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    adminOperation: "admin:routing:manage",
  });
  if (!auth.ok) return auth.response;

  const rollouts = await listPilotWorkflowRollouts();
  return NextResponse.json(
    {
      rollouts,
      envKillSwitchActive:
        (process.env.SANCTIVA_LANGGRAPH_PROJECT_REPORT_ENABLED ?? "")
          .trim()
          .toLowerCase() === "false",
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:routing:manage",
  });
  if (!auth.ok) return auth.response;

  let body: {
    action?: unknown;
    workflowName?: unknown;
    passed?: unknown;
    summary?: unknown;
    allowedDepartments?: unknown;
    allowedEmployeeIds?: unknown;
    notes?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const workflowName =
    typeof body.workflowName === "string" && body.workflowName.trim()
      ? body.workflowName.trim()
      : "project_report_workflow";

  if (body.action === "record_verification") {
    const passed = body.passed === true;
    const summary =
      typeof body.summary === "object" &&
      body.summary !== null &&
      !Array.isArray(body.summary)
        ? (body.summary as Record<string, unknown>)
        : {};
    const updated = await recordPilotVerificationOutcome({
      actor: auth.session.employee,
      workflowName,
      passed,
      summary,
    });
    if (!updated) {
      return NextResponse.json(
        { error: `Workflow rollout "${workflowName}" not found.` },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { rollout: updated },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (body.action === "activate" || body.action === "rollback") {
    const allowedDepartments = Array.isArray(body.allowedDepartments)
      ? body.allowedDepartments.filter((v): v is string => typeof v === "string")
      : undefined;
    const allowedEmployeeIds = Array.isArray(body.allowedEmployeeIds)
      ? body.allowedEmployeeIds.filter((v): v is string => typeof v === "string")
      : undefined;

    const res = await setPilotWorkflowActivation({
      actor: auth.session.employee,
      workflowName,
      enable: body.action === "activate",
      allowedDepartments,
      allowedEmployeeIds,
      notes: typeof body.notes === "string" ? body.notes : undefined,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: res.status });
    }
    return NextResponse.json(
      { rollout: res.rollout },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { error: "action must be record_verification, activate, or rollback." },
    { status: 400 }
  );
}
