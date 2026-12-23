import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getAuthorizedCodingJob } from "@/lib/coding/codingRepo";
import {
  auditWorkspaceDependenciesAndLicenses,
  listProjectDependencyAudits,
  ProjectSecretError,
} from "@/lib/coding/secretsAndDeps";
import { resolveWorkspaceAbsoluteRoot } from "@/lib/coding/workspace";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const detail = await getAuthorizedCodingJob(
    auth.session.employee,
    context.params.id,
    "read"
  );
  if (!detail.ok) {
    return NextResponse.json({ error: detail.error }, { status: detail.status });
  }

  try {
    const audits = await listProjectDependencyAudits({
      actor: auth.session.employee,
      projectId: detail.job.projectId,
      jobId: detail.job.id,
    });
    return NextResponse.json(
      { audits },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ProjectSecretError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to fetch dependency audits." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const detail = await getAuthorizedCodingJob(
    auth.session.employee,
    context.params.id,
    "write"
  );
  if (!detail.ok) {
    return NextResponse.json({ error: detail.error }, { status: detail.status });
  }

  if (!detail.workspace) {
    return NextResponse.json(
      { error: "Workspace not initialized yet for this coding job." },
      { status: 409 }
    );
  }

  try {
    const absRoot = resolveWorkspaceAbsoluteRoot(
      detail.workspace.workspaceRelPath
    );
    const audit = await auditWorkspaceDependenciesAndLicenses({
      actor: auth.session.employee,
      projectId: detail.job.projectId,
      jobId: detail.job.id,
      workspaceRoot: absRoot,
    });
    return NextResponse.json({ audit }, { status: 201 });
  } catch (err) {
    if (err instanceof ProjectSecretError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Dependency audit failed." },
      { status: 500 }
    );
  }
}
