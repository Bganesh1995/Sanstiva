import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getAuthorizedCodingJob } from "@/lib/coding/codingRepo";
import {
  approveAndExecuteScopedGitAction,
  listScopedGitActions,
  requestScopedGitAction,
  scanWorkspaceAndDiffForSecrets,
  type ScopedGitActionType,
} from "@/lib/coding/gitDelivery";
import {
  getWorkspaceDiffSummary,
  resolveWorkspaceAbsoluteRoot,
} from "@/lib/coding/workspace";

export const dynamic = "force-dynamic";

const VALID_ACTIONS = new Set<ScopedGitActionType>([
  "local_commit",
  "push",
  "pull_request",
  "merge",
  "publish",
]);

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const jobRes = await getAuthorizedCodingJob(
    auth.session.employee,
    context.params.id,
    "read"
  );
  if (!jobRes.ok) {
    return NextResponse.json({ error: jobRes.error }, { status: jobRes.status });
  }

  const actions = await listScopedGitActions(jobRes.job.id);
  if (!jobRes.workspace) {
    return NextResponse.json({ actions, diff: null, scan: null }, { status: 200 });
  }

  const absRoot = resolveWorkspaceAbsoluteRoot(jobRes.workspace.workspaceRelPath);
  const diff = getWorkspaceDiffSummary(absRoot, jobRes.job.gitRevisionStart);
  const scan = scanWorkspaceAndDiffForSecrets({
    workspaceRoot: absRoot,
    baseCommit: jobRes.job.gitRevisionStart,
  });

  return NextResponse.json(
    { actions, diff, scan },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    mode?: unknown;
    actionType?: unknown;
    targetBranch?: unknown;
    actionId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.mode === "execute") {
    const actionId = typeof body.actionId === "string" ? body.actionId.trim() : "";
    if (!actionId) {
      return NextResponse.json({ error: "actionId is required." }, { status: 400 });
    }
    const execRes = await approveAndExecuteScopedGitAction({
      actor: auth.session.employee,
      jobId: context.params.id,
      actionId,
    });
    if (!execRes.ok) {
      return NextResponse.json({ error: execRes.error }, { status: execRes.status });
    }
    return NextResponse.json(execRes, { status: 200 });
  }

  if (
    typeof body.actionType !== "string" ||
    !VALID_ACTIONS.has(body.actionType as ScopedGitActionType)
  ) {
    return NextResponse.json(
      {
        error:
          "actionType must be local_commit, push, pull_request, merge, or publish.",
      },
      { status: 400 }
    );
  }

  const reqRes = await requestScopedGitAction({
    actor: auth.session.employee,
    jobId: context.params.id,
    actionType: body.actionType as ScopedGitActionType,
    targetBranch:
      typeof body.targetBranch === "string" ? body.targetBranch : undefined,
  });
  if (!reqRes.ok) {
    return NextResponse.json({ error: reqRes.error }, { status: reqRes.status });
  }
  return NextResponse.json(reqRes, { status: 201 });
}
