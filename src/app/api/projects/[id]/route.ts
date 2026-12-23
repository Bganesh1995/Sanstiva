import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  deleteProject,
  getAuthorizedProject,
  updateProject,
} from "@/lib/persistence/projectsRepo";
import { parseProjectStatus, parseVisibility } from "@/lib/persistence/validation";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const result = await getAuthorizedProject(
    auth.session.employee,
    context.params.id,
    "read"
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      project: result.data.project,
      tasks: result.data.tasks,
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
    name?: unknown;
    description?: unknown;
    status?: unknown;
    visibility?: unknown;
    department?: unknown;
    targetDate?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const status =
    body.status === undefined ? undefined : parseProjectStatus(body.status);
  if (body.status !== undefined && !status) {
    return NextResponse.json({ error: "Invalid project status." }, { status: 400 });
  }

  const visibility =
    body.visibility === undefined ? undefined : parseVisibility(body.visibility);
  if (body.visibility !== undefined && !visibility) {
    return NextResponse.json(
      { error: "visibility must be private, department, or shared." },
      { status: 400 }
    );
  }

  const result = await updateProject(auth.session.employee, context.params.id, {
    name: typeof body.name === "string" ? body.name : undefined,
    description:
      typeof body.description === "string" ? body.description : undefined,
    status: status ?? undefined,
    visibility: visibility ?? undefined,
    department: typeof body.department === "string" ? body.department : undefined,
    targetDate:
      body.targetDate === null
        ? null
        : typeof body.targetDate === "string"
        ? body.targetDate
        : undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({
    project: result.data.project,
    tasks: result.data.tasks,
    grants: result.grants,
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const result = await deleteProject(auth.session.employee, context.params.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({ deleted: true });
}
