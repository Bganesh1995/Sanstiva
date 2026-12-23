import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  createDurableAgentTask,
  getAgentWorkerHeartbeatStatus,
} from "@/lib/agents/tasksQueueRepo";
import { createTask, listAccessibleTasks } from "@/lib/persistence/tasksRepo";
import { parseVisibility } from "@/lib/persistence/validation";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const [tasks, worker] = await Promise.all([
      listAccessibleTasks(auth.session.employee),
      getAgentWorkerHeartbeatStatus(),
    ]);
    return NextResponse.json(
      { tasks, worker },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to list tasks.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    title?: unknown;
    description?: unknown;
    visibility?: unknown;
    department?: unknown;
    assignedAgent?: unknown;
    agentId?: unknown;
    modelId?: unknown;
    executionMode?: unknown;
    approvalRequired?: unknown;
    conversationId?: unknown;
    projectId?: unknown;
    dueDate?: unknown;
    maxTotalTokens?: unknown;
    maxSteps?: unknown;
    maxDurationMs?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title) {
    return NextResponse.json({ error: "Task title is required." }, { status: 400 });
  }

  const visibility =
    body.visibility === undefined ? "private" : parseVisibility(body.visibility);
  if (!visibility) {
    return NextResponse.json(
      { error: "visibility must be private, department, or shared." },
      { status: 400 }
    );
  }

  const parsePositiveIntOpt = (val: unknown): number | undefined | null => {
    if (val === undefined) return undefined;
    return typeof val === "number" && Number.isInteger(val) && val >= 1 ? val : null;
  };

  const maxTotalTokens = parsePositiveIntOpt(body.maxTotalTokens);
  const maxSteps = parsePositiveIntOpt(body.maxSteps);
  const maxDurationMs = parsePositiveIntOpt(body.maxDurationMs);
  if (maxTotalTokens === null || maxSteps === null || maxDurationMs === null) {
    return NextResponse.json(
      { error: "maxTotalTokens, maxSteps, and maxDurationMs must be positive integers." },
      { status: 400 }
    );
  }

  const executionMode =
    body.executionMode === "durable_worker" ? "durable_worker" : "manual";
  const agentId =
    typeof body.agentId === "string" && body.agentId.trim()
      ? body.agentId.trim()
      : typeof body.assignedAgent === "string" && body.assignedAgent.trim()
      ? body.assignedAgent.trim()
      : undefined;

  if (executionMode === "durable_worker") {
    if (!agentId) {
      return NextResponse.json(
        { error: "agentId is required when executionMode is durable_worker." },
        { status: 400 }
      );
    }

    const queued = await createDurableAgentTask(auth.session.employee, {
      title,
      description: typeof body.description === "string" ? body.description : "",
      agentId,
      modelId: typeof body.modelId === "string" ? body.modelId : null,
      visibility,
      department: typeof body.department === "string" ? body.department : null,
      conversationId:
        typeof body.conversationId === "string" && body.conversationId.trim()
          ? body.conversationId.trim()
          : null,
      projectId:
        typeof body.projectId === "string" && body.projectId.trim()
          ? body.projectId.trim()
          : null,
      dueDate:
        typeof body.dueDate === "string" && body.dueDate.trim()
          ? body.dueDate.trim()
          : null,
      approvalRequired: Boolean(body.approvalRequired),
      maxTotalTokens,
      maxSteps,
      maxDurationMs,
    });

    if (!queued.ok) {
      return NextResponse.json({ error: queued.error }, { status: queued.status });
    }

    return NextResponse.json(
      { task: queued.task, job: queued.job, events: queued.events },
      { status: 201 }
    );
  }

  const result = await createTask(auth.session.employee, {
    title,
    description: typeof body.description === "string" ? body.description : "",
    visibility,
    department: typeof body.department === "string" ? body.department : null,
    assignedAgent: agentId ?? null,
    conversationId:
      typeof body.conversationId === "string" && body.conversationId.trim()
        ? body.conversationId.trim()
        : null,
    projectId:
      typeof body.projectId === "string" && body.projectId.trim()
        ? body.projectId.trim()
        : null,
    dueDate:
      typeof body.dueDate === "string" && body.dueDate.trim()
        ? body.dueDate.trim()
        : null,
    maxTotalTokens,
    maxSteps,
    maxDurationMs,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(
    { task: result.task, events: result.events },
    { status: 201 }
  );
}
