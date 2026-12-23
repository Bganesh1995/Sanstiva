import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { createProject, listAccessibleProjects } from "@/lib/persistence/projectsRepo";
import { parseProjectStatus, parseVisibility } from "@/lib/persistence/validation";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const projects = await listAccessibleProjects(auth.session.employee);
    return NextResponse.json(
      { projects, source: "postgresql_authorized" },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to list projects.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    name?: unknown;
    description?: unknown;
    status?: unknown;
    visibility?: unknown;
    department?: unknown;
    organizationType?: unknown;
    clientOrgName?: unknown;
    targetDate?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2) {
    return NextResponse.json(
      { error: "Project name (min 2 chars) is required." },
      { status: 400 }
    );
  }

  const status =
    body.status === undefined ? "active" : parseProjectStatus(body.status);
  if (!status) {
    return NextResponse.json(
      { error: "status must be active, at_risk, blocked, completed, or on_hold." },
      { status: 400 }
    );
  }

  const visibility =
    body.visibility === undefined ? "private" : parseVisibility(body.visibility);
  if (!visibility) {
    return NextResponse.json(
      { error: "visibility must be private, department, or shared." },
      { status: 400 }
    );
  }

  const orgType =
    body.organizationType === "client" ? "client" : "internal";

  const created = await createProject(auth.session.employee, {
    name,
    description: typeof body.description === "string" ? body.description : "",
    status,
    visibility,
    department: typeof body.department === "string" ? body.department : null,
    organizationType: orgType,
    clientOrgName: typeof body.clientOrgName === "string" ? body.clientOrgName : null,
    targetDate: typeof body.targetDate === "string" ? body.targetDate : null,
  });

  if (!created.ok) {
    return NextResponse.json({ error: created.error }, { status: created.status });
  }

  return NextResponse.json({ project: created.project }, { status: 201 });
}
