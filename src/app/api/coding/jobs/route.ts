import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { createCodingJob, listCodingJobsForProject } from "@/lib/coding/codingRepo";
import {
  importArchiveIntoWorkspace,
  RepoImportSecurityError,
  validateImportSourceLocation,
} from "@/lib/coding/repoImport";
import { getSandboxProvider } from "@/lib/coding/sandbox/dockerVmSandbox";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const projectId = req.nextUrl.searchParams.get("projectId");
    const [jobs, sandbox] = await Promise.all([
      listCodingJobsForProject(auth.session.employee, projectId),
      getSandboxProvider().probeCapabilities(),
    ]);
    return NextResponse.json(
      { jobs, sandbox },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load coding jobs." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const contentType = req.headers.get("content-type") ?? "";
  let projectId = "";
  let prompt = "";
  let clientOrg: string | undefined;
  let preferredModelId: string | undefined;
  let sourceType: "scaffold" | "git_import" | "archive_upload" = "scaffold";
  let repoUrl: string | undefined;
  let sourceRef: string | undefined;
  let archiveFile: { name: string; buffer: Buffer } | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    projectId = String(form.get("projectId") ?? "").trim();
    prompt = String(form.get("prompt") ?? "");
    const orgRaw = form.get("clientOrg");
    clientOrg = typeof orgRaw === "string" && orgRaw.trim() ? orgRaw.trim() : undefined;
    const uploaded = form.get("archive");
    if (uploaded && typeof uploaded === "object" && "arrayBuffer" in uploaded) {
      const f = uploaded as File;
      const ab = await f.arrayBuffer();
      archiveFile = { name: f.name || "archive.zip", buffer: Buffer.from(ab) };
      sourceType = "archive_upload";
    }
  } else {
    let body: {
      projectId?: unknown;
      prompt?: unknown;
      clientOrg?: unknown;
      preferredModelId?: unknown;
      sourceType?: unknown;
      repoUrl?: unknown;
      sourceRef?: unknown;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
    prompt = typeof body.prompt === "string" ? body.prompt : "";
    clientOrg = typeof body.clientOrg === "string" ? body.clientOrg : undefined;
    preferredModelId =
      typeof body.preferredModelId === "string" ? body.preferredModelId : undefined;
    if (body.sourceType === "git_import") {
      sourceType = "git_import";
      repoUrl = typeof body.repoUrl === "string" ? body.repoUrl.trim() : "";
      sourceRef = typeof body.sourceRef === "string" ? body.sourceRef.trim() : undefined;
    }
  }

  if (!projectId) {
    return NextResponse.json({ error: "projectId is required." }, { status: 400 });
  }

  if (sourceType === "git_import") {
    if (!repoUrl) {
      return NextResponse.json(
        { error: "repoUrl is required for git_import." },
        { status: 400 }
      );
    }
    try {
      validateImportSourceLocation(repoUrl);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Blocked repository URL." },
        { status: 400 }
      );
    }
  }

  try {
    let preWs: {
      workspaceId: string;
      workspaceRelPath: string;
      baseGitCommit: string;
      workingBranch: string;
      guidanceSummary: {
        authority: "advisory_untrusted";
        filesRead: string[];
        flaggedPromptInjections: boolean;
        excerpt: string;
      };
    } | null = null;

    if (sourceType === "archive_upload" && archiveFile) {
      const wsId = `cws_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const syntheticJobSeed = `cjob_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const extracted = await importArchiveIntoWorkspace({
        jobId: syntheticJobSeed,
        workspaceId: wsId,
        projectId,
        clientOrg: clientOrg || auth.session.employee.department || "internal",
        archiveFilename: archiveFile.name,
        archiveBuffer: archiveFile.buffer,
      });
      preWs = {
        workspaceId: wsId,
        workspaceRelPath: extracted.workspaceRelPath,
        baseGitCommit: extracted.baseGitCommit,
        workingBranch: extracted.workingBranch,
        guidanceSummary: extracted.guidanceSummary,
      };
    }

    const result = await createCodingJob({
      actor: auth.session.employee,
      projectId,
      userPrompt: prompt,
      clientOrg,
      preferredModelId,
      sourceType,
      sourceRepoUrl: repoUrl ?? null,
      sourceRef: sourceRef ?? null,
      preInitializedWorkspace: preWs,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    const sandbox = await getSandboxProvider().probeCapabilities();
    return NextResponse.json({ ok: true, job: result.job, sandbox }, { status: 201 });
  } catch (err) {
    const isSec = err instanceof RepoImportSecurityError;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to queue coding job." },
      { status: isSec ? 400 : 500 }
    );
  }
}
