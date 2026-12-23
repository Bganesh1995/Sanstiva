import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getAuthorizedCodingJob } from "@/lib/coding/codingRepo";
import { runCodingTool } from "@/lib/coding/codingTools";
import {
  getWorkspaceDiffSummary,
  resolveWorkspaceAbsoluteRoot,
} from "@/lib/coding/workspace";

export const dynamic = "force-dynamic";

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
  if (!jobRes.workspace) {
    return NextResponse.json(
      { files: [], selectedFile: null, content: null, diffStat: "", diffPreview: "" },
      { status: 200 }
    );
  }

  const absRoot = resolveWorkspaceAbsoluteRoot(jobRes.workspace.workspaceRelPath);
  const requestedPath = req.nextUrl.searchParams.get("path");
  const listRes = await runCodingTool(
    {
      actor: auth.session.employee,
      projectId: jobRes.job.projectId,
      jobId: jobRes.job.id,
      workspaceRoot: absRoot,
    },
    "ws_list_files",
    { directory: "." }
  );

  let fileContent: string | null = null;
  let readError: string | null = null;
  if (requestedPath) {
    const readRes = await runCodingTool(
      {
        actor: auth.session.employee,
        projectId: jobRes.job.projectId,
        jobId: jobRes.job.id,
        workspaceRoot: absRoot,
      },
      "ws_read_file",
      { path: requestedPath }
    );
    if (readRes.ok && typeof readRes.data.content === "string") {
      fileContent = readRes.data.content;
    } else {
      readError =
        typeof readRes.data.error === "string" ? readRes.data.error : "Blocked path.";
    }
  }

  const diff = getWorkspaceDiffSummary(absRoot, jobRes.job.gitRevisionStart);

  return NextResponse.json(
    {
      files: (listRes.data.files as string[]) ?? [],
      selectedPath: requestedPath,
      content: fileContent,
      readError,
      diffStat: diff.diffStat,
      diffPreview: diff.diffPreview,
      headCommit: diff.headCommit,
      changedFiles: diff.changedFiles,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
