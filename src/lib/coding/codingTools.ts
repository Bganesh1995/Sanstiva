import fs from "fs";
import path from "path";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { invalidateOutdatedEvidence } from "./codingRepo";
import { getSandboxProvider } from "./sandbox/dockerVmSandbox";
import type { SandboxProvider } from "./sandbox/provider";
import {
  maskKnownProjectSecrets,
  resolveProjectRuntimeEnvForSandbox,
} from "./secretsAndDeps";
import type { CodingCommandEvidence, CodingToolCallEvidence, CodingToolName } from "./types";
import {
  listWorkspaceFilesSafe,
  resolveWorkspacePath,
  WorkspacePathSecurityError,
} from "./workspace";

const MAX_READ_BYTES = 32_768;
const MAX_WRITE_BYTES = 200_000;

export interface CodingToolContext {
  actor: AuthenticatedEmployee;
  projectId: string;
  jobId: string;
  workspaceRoot: string;
  sandboxProvider?: SandboxProvider;
  signal?: AbortSignal;
}

async function assertProjectPermission(
  actor: AuthenticatedEmployee,
  projectId: string,
  permission: "read" | "write"
): Promise<void> {
  const auth = await getAuthorizedProject(actor, projectId, permission);
  if (!auth.ok) {
    throw new WorkspacePathSecurityError(`Forbidden project access (${auth.status}): ${auth.error}`);
  }
}

export async function runCodingTool(
  ctx: CodingToolContext,
  toolName: CodingToolName,
  args: Record<string, unknown>
): Promise<{
  ok: boolean;
  data: Record<string, unknown>;
  evidence: CodingToolCallEvidence;
  commandEvidence?: CodingCommandEvidence;
}> {
  const now = new Date().toISOString();
  const isMutation =
    toolName === "ws_apply_patch" ||
    toolName === "ws_run_command" ||
    toolName === "ws_manage_preview";
  await assertProjectPermission(ctx.actor, ctx.projectId, isMutation ? "write" : "read");

  try {
    if (toolName === "ws_list_files") {
      const directory = typeof args.directory === "string" ? args.directory : ".";
      const maxEntries =
        typeof args.maxEntries === "number" && Number.isInteger(args.maxEntries)
          ? Math.max(1, Math.min(300, args.maxEntries))
          : 150;
      const files = listWorkspaceFilesSafe(ctx.workspaceRoot, directory, maxEntries);
      return {
        ok: true,
        data: { files, count: files.length },
        evidence: {
          toolName,
          argsSummary: `directory="${directory}"`,
          status: "completed",
          detail: `Listed ${files.length} workspace file(s).`,
          at: now,
        },
      };
    }

    if (toolName === "ws_read_file") {
      const targetPath = typeof args.path === "string" ? args.path : "";
      const resolved = resolveWorkspacePath(ctx.workspaceRoot, targetPath);
      if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
        return {
          ok: false,
          data: { error: `File "${resolved.relPath}" does not exist.` },
          evidence: {
            toolName,
            argsSummary: `path="${targetPath}"`,
            status: "failed",
            detail: `File not found: ${resolved.relPath}`,
            at: now,
          },
        };
      }
      const raw = fs.readFileSync(resolved.absPath, "utf-8");
      const content = raw.slice(0, MAX_READ_BYTES);
      return {
        ok: true,
        data: {
          path: resolved.relPath,
          content,
          truncated: raw.length > MAX_READ_BYTES,
        },
        evidence: {
          toolName,
          argsSummary: `path="${resolved.relPath}"`,
          status: "completed",
          detail: `Read ${content.length} chars from ${resolved.relPath}.`,
          at: now,
        },
      };
    }

    if (toolName === "ws_apply_patch") {
      const targetPath = typeof args.path === "string" ? args.path : "";
      const content = typeof args.content === "string" ? args.content : null;
      if (content === null) {
        return {
          ok: false,
          data: { error: "ws_apply_patch requires string 'content'." },
          evidence: {
            toolName,
            argsSummary: `path="${targetPath}"`,
            status: "failed",
            detail: "Missing content argument.",
            at: now,
          },
        };
      }
      if (Buffer.byteLength(content, "utf-8") > MAX_WRITE_BYTES) {
        return {
          ok: false,
          data: { error: `Patch content exceeds ${MAX_WRITE_BYTES} byte safety cap.` },
          evidence: {
            toolName,
            argsSummary: `path="${targetPath}"`,
            status: "blocked",
            detail: "Patch exceeded maximum allowed file write size.",
            at: now,
          },
        };
      }
      const resolved = resolveWorkspacePath(ctx.workspaceRoot, targetPath);
      const basename = path.basename(resolved.relPath);
      if (basename.startsWith(".env") && basename !== ".env.example") {
        return {
          ok: false,
          data: { error: `Blocked writing secret/environment file "${resolved.relPath}".` },
          evidence: {
            toolName,
            argsSummary: `path="${resolved.relPath}"`,
            status: "blocked",
            detail: "Blocked writing .env secret file inside workspace.",
            at: now,
          },
        };
      }
      fs.mkdirSync(path.dirname(resolved.absPath), { recursive: true });
      fs.writeFileSync(resolved.absPath, content, "utf-8");
      await invalidateOutdatedEvidence(
        ctx.jobId,
        `File modified (${resolved.relPath}); prior build/test/browser evidence invalidated.`
      ).catch(() => undefined);
      return {
        ok: true,
        data: { path: resolved.relPath, bytesWritten: Buffer.byteLength(content, "utf-8") },
        evidence: {
          toolName,
          argsSummary: `path="${resolved.relPath}" (${content.length} chars)`,
          status: "completed",
          detail: `Patched ${resolved.relPath} cleanly inside workspace.`,
          at: now,
        },
      };
    }

    if (toolName === "ws_search_source") {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const directory = typeof args.directory === "string" ? args.directory : ".";
      if (query.length < 2 || query.length > 120) {
        return {
          ok: false,
          data: { error: "Search query must be 2-120 characters." },
          evidence: {
            toolName,
            argsSummary: `query="${query}"`,
            status: "failed",
            detail: "Invalid search query length.",
            at: now,
          },
        };
      }
      const files = listWorkspaceFilesSafe(ctx.workspaceRoot, directory, 200);
      const matches: Array<{ path: string; line: number; text: string }> = [];
      const lowerQ = query.toLowerCase();
      for (const rel of files) {
        if (matches.length >= 40) break;
        const resolved = resolveWorkspacePath(ctx.workspaceRoot, rel);
        const stat = fs.statSync(resolved.absPath);
        if (stat.size > 256_000) continue;
        const lines = fs.readFileSync(resolved.absPath, "utf-8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (lines[i].toLowerCase().includes(lowerQ)) {
            matches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 180) });
            if (matches.length >= 40) break;
          }
        }
      }
      return {
        ok: true,
        data: { query, matches },
        evidence: {
          toolName,
          argsSummary: `query="${query}"`,
          status: "completed",
          detail: `Found ${matches.length} source match(es).`,
          at: now,
        },
      };
    }

    if (toolName === "ws_run_command") {
      const command = typeof args.command === "string" ? args.command : "";
      const purposeRaw = typeof args.purpose === "string" ? args.purpose : "test";
      const purpose =
        purposeRaw === "install" ||
        purposeRaw === "build" ||
        purposeRaw === "test" ||
        purposeRaw === "lint" ||
        purposeRaw === "typecheck"
          ? purposeRaw
          : "test";

      const runtimeSecrets = await resolveProjectRuntimeEnvForSandbox({
        actor: ctx.actor,
        projectId: ctx.projectId,
      });

      const sandbox = ctx.sandboxProvider ?? getSandboxProvider();
      const res = await sandbox.runCommand({
        jobId: ctx.jobId,
        workspaceRoot: ctx.workspaceRoot,
        command,
        purpose,
        signal: ctx.signal,
        runtimeEnv: runtimeSecrets.env,
      });

      const maskedStdout = maskKnownProjectSecrets(res.stdout, runtimeSecrets.env);
      const maskedStderr = maskKnownProjectSecrets(res.stderr, runtimeSecrets.env);

      const cmdEv: CodingCommandEvidence = {
        id: `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        purpose,
        command,
        status: res.status,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        stdoutExcerpt: maskedStdout.slice(0, 4000),
        stderrExcerpt: maskedStderr.slice(0, 4000),
        outputTruncated: res.outputTruncated,
        blockerReason: res.blockerReason,
        executedInSandbox: res.executedInSandbox,
        ranAt: now,
      };

      return {
        ok: res.status === "passed",
        data: {
          status: res.status,
          exitCode: res.exitCode,
          stdout: maskedStdout.slice(0, 4000),
          stderr: maskedStderr.slice(0, 4000),
          outputTruncated: res.outputTruncated,
          blockerReason: res.blockerReason,
          executedInSandbox: res.executedInSandbox,
          sandboxMechanism: res.sandboxMechanism,
          injectedEnvKeyCount: runtimeSecrets.injectedKeys.length,
        },
        evidence: {
          toolName,
          argsSummary: `${purpose}: ${command}`,
          status:
            res.status === "passed"
              ? "completed"
              : res.status === "blocked"
              ? "blocked"
              : "failed",
          detail:
            res.blockerReason ??
            `${command} finished with status=${res.status} (exit=${res.exitCode ?? "null"}).`,
          at: now,
        },
        commandEvidence: cmdEv,
      };
    }

    if (toolName === "ws_inspect_process") {
      const containerId = typeof args.containerId === "string" ? args.containerId : null;
      const sandbox = ctx.sandboxProvider ?? getSandboxProvider();
      const info = await sandbox.inspectProcess({ jobId: ctx.jobId, containerId });
      return {
        ok: true,
        data: info,
        evidence: {
          toolName,
          argsSummary: `containerId="${containerId ?? "auto"}"`,
          status: "completed",
          detail: info.detail,
          at: now,
        },
      };
    }

    // ws_manage_preview
    const action = typeof args.action === "string" ? args.action : "status";
    const sandbox = ctx.sandboxProvider ?? getSandboxProvider();
    if (action === "stop") {
      const previewId = typeof args.previewId === "string" ? args.previewId : "";
      const containerId = typeof args.containerId === "string" ? args.containerId : null;
      await sandbox.stopPreview({ previewId, containerId });
      return {
        ok: true,
        data: { status: "stopped", previewId },
        evidence: {
          toolName,
          argsSummary: `action="stop" previewId="${previewId}"`,
          status: "completed",
          detail: `Stopped isolated preview ${previewId}.`,
          at: now,
        },
      };
    }

    const previewId =
      typeof args.previewId === "string" && args.previewId
        ? args.previewId
        : `prv_${ctx.jobId.replace(/^cjob_/, "")}`;
    const port =
      typeof args.port === "number" && Number.isInteger(args.port) && args.port >= 3100
        ? args.port
        : 3105;
    const runtimeSecrets = await resolveProjectRuntimeEnvForSandbox({
      actor: ctx.actor,
      projectId: ctx.projectId,
    });
    const started = await sandbox.startPreview({
      previewId,
      jobId: ctx.jobId,
      workspaceRoot: ctx.workspaceRoot,
      internalPort: port,
      runtimeEnv: runtimeSecrets.env,
    });
    return {
      ok: started.ok,
      data: { ...started, previewId },
      evidence: {
        toolName,
        argsSummary: `action="${action}" port=${port}`,
        status: started.ok ? "completed" : started.status === "blocked" ? "blocked" : "failed",
        detail:
          started.blockerReason ??
          `Preview container status=${started.status} at ${started.targetHost}:${started.targetPort}`,
        at: now,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isSecurity = err instanceof WorkspacePathSecurityError;
    return {
      ok: false,
      data: { error: msg },
      evidence: {
        toolName,
        argsSummary: JSON.stringify(args).slice(0, 120),
        status: isSecurity ? "blocked" : "failed",
        detail: msg,
        at: now,
      },
    };
  }
}
