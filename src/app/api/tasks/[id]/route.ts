import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getTaskExecutionDetails } from "@/lib/agents/tasksQueueRepo";
import {
  deleteTask,
  updateTask,
} from "@/lib/persistence/tasksRepo";
import { parseTaskStatus, parseVisibility } from "@/lib/persistence/validation";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const result = await getTaskExecutionDetails(
    auth.session.employee,
    context.params.id
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      task: result.data.task,
      job: result.data.job,
      steps: result.data.steps,
      toolCalls: result.data.toolCalls,
      drafts: result.data.drafts,
      events: result.data.events,
      reservations: result.data.reservations,
      workflowThread: result.data.workflowThread,
      grants: result.grants,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function PATCH(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    title?: unknown;
    description?: unknown;
    status?: unknown;
    visibility?: unknown;
    department?: unknown;
    projectId?: unknown;
    dueDate?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const status =
    body.status === undefined ? undefined : parseTaskStatus(body.status);
  if (body.status !== undefined && !status) {
    return NextResponse.json({ error: "Invalid task status." }, { status: 400 });
  }

  const visibility =
    body.visibility === undefined ? undefined : parseVisibility(body.visibility);
  if (body.visibility !== undefined && !visibility) {
    return NextResponse.json(
      { error: "visibility must be private, department, or shared." },
      { status: 400 }
    );
  }

  const result = await updateTask(auth.session.employee, context.params.id, {
    title: typeof body.title === "string" ? body.title : undefined,
    description:
      typeof body.description === "string" ? body.description : undefined,
    status: status ?? undefined,
    visibility: visibility ?? undefined,
    department: typeof body.department === "string" ? body.department : undefined,
    projectId:
      body.projectId === null
        ? null
        : typeof body.projectId === "string"
        ? body.projectId
        : undefined,
    dueDate:
      body.dueDate === null
        ? null
        : typeof body.dueDate === "string"
        ? body.dueDate
        : undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({
    task: result.data.task,
    events: result.data.events,
    grants: result.grants,
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const result = await deleteTask(auth.session.employee, context.params.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({ deleted: true });
}
