import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { getCodingRuntimeConfig } from "@/lib/config";
import { buildNextjsStarterFiles, type TemplateFileEntry } from "./scaffoldTemplate";

export class WorkspacePathSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspacePathSecurityError";
  }
}

const IGNORED_DIRS = new Set(["node_modules", ".next", ".git", "dist", "coverage"]);

function sanitizeSlug(input: string, fallback: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function getCanonicalWorkspacesRoot(): string {
  const root = path.resolve(getCodingRuntimeConfig().workspacesRoot);
  fs.mkdirSync(root, { recursive: true });
  return fs.realpathSync(root);
}

export function resolveWorkspaceAbsoluteRoot(workspaceRelPath: string): string {
  const canonicalBase = getCanonicalWorkspacesRoot();
  const normalizedRel = workspaceRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalizedRel || normalizedRel.includes("..") || path.isAbsolute(normalizedRel)) {
    throw new WorkspacePathSecurityError(`Invalid workspace relative path "${workspaceRelPath}".`);
  }
  const candidate = path.resolve(canonicalBase, normalizedRel);
  if (candidate !== canonicalBase && !candidate.startsWith(canonicalBase + path.sep)) {
    throw new WorkspacePathSecurityError("Workspace root escaped configured workspacesRoot.");
  }
  if (fs.existsSync(candidate)) {
    const real = fs.realpathSync(candidate);
    if (real !== canonicalBase && !real.startsWith(canonicalBase + path.sep)) {
      throw new WorkspacePathSecurityError("Workspace directory symlink escaped workspacesRoot.");
    }
    return real;
  }
  return candidate;
}

/**
 * Strictly resolves a workspace-relative file or directory path.
 * Blocks absolute paths, Windows drive letters, NUL bytes, `..` traversal,
 * `.git` internal mutations, and symlink escapes (existing targets OR parent symlinks).
 */
export function resolveWorkspacePath(
  workspaceRoot: string,
  relPath: string,
  options?: { allowRoot?: boolean; allowReadGit?: boolean }
): {
  absPath: string;
  relPath: string;
  realRoot: string;
} {
  if (typeof relPath !== "string" || relPath.includes("\0")) {
    throw new WorkspacePathSecurityError("Path contains invalid characters.");
  }
  const trimmed = relPath.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed === ".") {
    if (!options?.allowRoot) {
      throw new WorkspacePathSecurityError("Relative file path is required.");
    }
    const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
    return { absPath: realRoot, relPath: ".", realRoot };
  }

  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[a-zA-Z]:/.test(trimmed) ||
    trimmed.startsWith("~")
  ) {
    throw new WorkspacePathSecurityError(`Absolute or home paths are forbidden ("${relPath}").`);
  }

  const segments = trimmed.split("/").filter(Boolean);
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    throw new WorkspacePathSecurityError(`Path traversal segment is forbidden ("${relPath}").`);
  }
  if (!options?.allowReadGit && segments[0] === ".git") {
    throw new WorkspacePathSecurityError("Direct .git directory access is forbidden.");
  }

  const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
  const candidate = path.resolve(realRoot, ...segments);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    throw new WorkspacePathSecurityError(`Path "${relPath}" resolved outside workspace root.`);
  }

  // Verify no symlink exists along any existing ancestor or target that escapes realRoot
  let probe = candidate;
  const checkQueue: string[] = [];
  while (probe !== realRoot && probe.startsWith(realRoot + path.sep)) {
    checkQueue.push(probe);
    probe = path.dirname(probe);
  }
  checkQueue.reverse();

  for (const nodePath of checkQueue) {
    if (fs.existsSync(nodePath)) {
      const lstat = fs.lstatSync(nodePath);
      const realNode = fs.realpathSync(nodePath);
      if (realNode !== realRoot && !realNode.startsWith(realRoot + path.sep)) {
        throw new WorkspacePathSecurityError(
          `Blocked symlink escape at "${path.relative(realRoot, nodePath)}": resolves outside workspace boundary.`
        );
      }
      if (lstat.isSymbolicLink()) {
        // Also disallow dangling or internal symlinks targeting outside root
        if (realNode !== realRoot && !realNode.startsWith(realRoot + path.sep)) {
          throw new WorkspacePathSecurityError("Blocked outbound symlink inside workspace.");
        }
      }
    }
  }

  return {
    absPath: candidate,
    relPath: segments.join("/"),
    realRoot,
  };
}

function runGit(workspaceRoot: string, args: string[]): string {
  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    NODE_ENV: process.env.NODE_ENV ?? "production",
    GIT_AUTHOR_NAME: "Sanctiva Developer Agent",
    GIT_AUTHOR_EMAIL: "developer-agent@sanctiva.local",
    GIT_COMMITTER_NAME: "Sanctiva Developer Agent",
    GIT_COMMITTER_EMAIL: "developer-agent@sanctiva.local",
    GIT_TERMINAL_PROMPT: "0",
  };
  return execFileSync("git", args, {
    cwd: workspaceRoot,
    env: safeEnv,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function initializeProjectGitWorkspace(input: {
  workspaceId: string;
  projectId: string;
  projectName: string;
  clientOrg: string;
  description: string;
  initialFiles?: TemplateFileEntry[];
}): {
  workspaceRelPath: string;
  workspaceAbsRoot: string;
  baseGitCommit: string;
} {
  const orgSlug = sanitizeSlug(input.clientOrg, "internal");
  const projSlug = sanitizeSlug(input.projectId, "project");
  const wsSlug = sanitizeSlug(input.workspaceId, "ws");
  const workspaceRelPath = `${orgSlug}/${projSlug}/${wsSlug}`;
  const canonicalRoot = getCanonicalWorkspacesRoot();
  const absRoot = path.resolve(canonicalRoot, orgSlug, projSlug, wsSlug);

  if (!absRoot.startsWith(canonicalRoot + path.sep)) {
    throw new WorkspacePathSecurityError("Workspace location outside canonical workspacesRoot.");
  }

  fs.mkdirSync(absRoot, { recursive: true });
  const realWorkspace = fs.realpathSync(absRoot);

  if (!fs.existsSync(path.join(realWorkspace, ".git"))) {
    runGit(realWorkspace, ["init", "-b", "main"]);
    runGit(realWorkspace, ["config", "user.name", "Sanctiva Developer Agent"]);
    runGit(realWorkspace, ["config", "user.email", "developer-agent@sanctiva.local"]);
    // Disable Git hooks completely inside untrusted workspaces
    runGit(realWorkspace, ["config", "core.hooksPath", ".sanctiva-no-hooks"]);

    const starterFiles =
      input.initialFiles && input.initialFiles.length > 0
        ? input.initialFiles
        : buildNextjsStarterFiles({
            projectName: input.projectName,
            clientOrg: input.clientOrg,
            description: input.description,
          });
    for (const file of starterFiles) {
      const target = resolveWorkspacePath(realWorkspace, file.path);
      fs.mkdirSync(path.dirname(target.absPath), { recursive: true });
      fs.writeFileSync(target.absPath, file.content, "utf-8");
    }

    runGit(realWorkspace, ["add", "-A"]);
    runGit(realWorkspace, ["commit", "-m", "chore: initial Next.js 15 + TypeScript scaffold"]);
  }

  const baseGitCommit = runGit(realWorkspace, ["rev-parse", "HEAD"]);
  return {
    workspaceRelPath,
    workspaceAbsRoot: realWorkspace,
    baseGitCommit,
  };
}

export function checkoutIsolatedWorkingBranch(
  workspaceRoot: string,
  branchName: string
): string {
  const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
  const safeBranch = branchName.replace(/[^a-zA-Z0-9/_-]/g, "");
  try {
    runGit(realRoot, ["checkout", "-B", safeBranch]);
  } catch {
    runGit(realRoot, ["checkout", safeBranch]);
  }
  return runGit(realRoot, ["rev-parse", "HEAD"]);
}

export function restoreWorkspaceToRevisionCommit(input: {
  workspaceRoot: string;
  targetCommitSha: string;
  targetRevisionId: string;
}): { commitSha: string; changedFiles: string[]; diffStat: string } {
  const realRoot = fs.realpathSync(path.resolve(input.workspaceRoot));
  if (!/^[a-f0-9]{7,64}$/i.test(input.targetCommitSha.trim())) {
    throw new WorkspacePathSecurityError("Invalid Git commit SHA for restoration.");
  }
  const sha = input.targetCommitSha.trim();
  // Clean untracked files (excluding ignored node_modules/.next) and restore tracked snapshot cleanly
  runGit(realRoot, ["clean", "-fd"]);
  runGit(realRoot, ["checkout", sha, "--", "."]);
  const statusOut = runGit(realRoot, ["status", "--porcelain"]);
  if (statusOut.length > 0) {
    runGit(realRoot, ["add", "-A"]);
    runGit(realRoot, [
      "commit",
      "-m",
      `chore: restore workspace to revision ${input.targetRevisionId} (${sha.slice(0, 8)})`,
    ]);
  }
  return commitWorkspaceRevision(realRoot, `chore: verify restored revision ${sha.slice(0, 8)}`);
}

export function commitWorkspaceRevision(
  workspaceRoot: string,
  message: string
): { commitSha: string; changedFiles: string[]; diffStat: string } {
  const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
  const statusOut = runGit(realRoot, ["status", "--porcelain"]);
  if (statusOut.length > 0) {
    runGit(realRoot, ["add", "-A"]);
    runGit(realRoot, ["commit", "-m", message.slice(0, 140) || "feat: coding agent iteration"]);
  }
  const commitSha = runGit(realRoot, ["rev-parse", "HEAD"]);
  let changedFiles: string[] = [];
  let diffStat = "";
  try {
    const base = runGit(realRoot, ["rev-list", "--max-parents=0", "HEAD"]).split(/\r?\n/)[0];
    if (base && base !== commitSha) {
      const namesOut = runGit(realRoot, ["diff", "--name-only", base, commitSha]);
      changedFiles = namesOut.split(/\r?\n/).filter(Boolean);
      diffStat = runGit(realRoot, ["diff", "--stat", base, commitSha]);
    }
  } catch {
    changedFiles = [];
  }
  return { commitSha, changedFiles, diffStat };
}

export function getWorkspaceDiffSummary(
  workspaceRoot: string,
  fromCommit?: string | null
): { headCommit: string; changedFiles: string[]; diffStat: string; diffPreview: string } {
  const realRoot = fs.realpathSync(path.resolve(workspaceRoot));
  const headCommit = runGit(realRoot, ["rev-parse", "HEAD"]);
  const baseRef =
    fromCommit ||
    runGit(realRoot, ["rev-list", "--max-parents=0", "HEAD"]).split(/\r?\n/)[0] ||
    headCommit;
  let changedFiles: string[] = [];
  let diffStat = "";
  let diffPreview = "";
  if (baseRef !== headCommit) {
    changedFiles = runGit(realRoot, ["diff", "--name-only", baseRef, headCommit])
      .split(/\r?\n/)
      .filter(Boolean);
    diffStat = runGit(realRoot, ["diff", "--stat", baseRef, headCommit]);
    diffPreview = runGit(realRoot, ["diff", baseRef, headCommit]).slice(0, 16_000);
  }
  return { headCommit, changedFiles, diffStat, diffPreview };
}

export function listWorkspaceFilesSafe(
  workspaceRoot: string,
  relDir = ".",
  maxEntries = 200
): string[] {
  const { absPath, realRoot } = resolveWorkspacePath(workspaceRoot, relDir, { allowRoot: true });
  if (!fs.existsSync(absPath)) return [];
  const results: string[] = [];

  const walk = (dir: string) => {
    if (results.length >= maxEntries) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= maxEntries) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue; // never follow symlinks during tree walk
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(realRoot, full).replace(/\\/g, "/"));
      }
    }
  };

  walk(absPath);
  return results.sort();
}
