import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import * as tar from "tar";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getServerConfig, isPrivateOrLocalHostname } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import {
  sanitizeUntrustedPromptText,
  screenUntrustedContentAuxiliary,
} from "@/lib/security/promptInjection";
import {
  getCanonicalWorkspacesRoot,
  resolveWorkspacePath,
  WorkspacePathSecurityError,
} from "./workspace";

const MAX_ARCHIVE_FILES = 1500;
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 40 * 1024 * 1024;

export class RepoImportSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoImportSecurityError";
  }
}

export interface ScopedRepoCredentialMetadata {
  id: string;
  projectId: string;
  ownerId: string;
  repoIdentifier: string;
  authKind: "token" | "ssh_key";
  secretFingerprint: string;
  scopes: string[];
  revokedAt: string | null;
  createdAt: string;
}

function deriveControlPlaneKey(): Buffer {
  const secret = getServerConfig().auth.sessionSecret;
  return crypto
    .createHash("sha256")
    .update(`sanctiva-control-plane-repo-creds-v1:${secret}`)
    .digest();
}

export function normalizeRepoIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new RepoImportSecurityError("Repository URL or identifier is required.");
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      throw new RepoImportSecurityError(
        "Repository URLs must not contain embedded credentials; store credentials in the Sanctiva control-plane vault instead."
      );
    }
    const cleanPath = parsed.pathname.replace(/\.git$/i, "").replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${cleanPath}`;
  }
  const normalized = path.resolve(trimmed).replace(/\\/g, "/").replace(/\.git$/i, "");
  return normalized.toLowerCase();
}

export function validateImportSourceLocation(rawUrlOrPath: string): {
  kind: "http_remote" | "local_repo";
  normalizedTarget: string;
  rawTarget: string;
} {
  const trimmed = rawUrlOrPath.trim();
  if (!trimmed || trimmed.includes("\0") || /^ext::/i.test(trimmed)) {
    throw new RepoImportSecurityError("Invalid or unsafe Git transport scheme.");
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      throw new RepoImportSecurityError(
        "Embedded credentials in repository URL are forbidden; use control-plane scoped credentials."
      );
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "169.254.169.254" || host.startsWith("169.254.") || host === "metadata.google.internal") {
      throw new RepoImportSecurityError(`Blocked metadata SSRF host "${host}".`);
    }
    const allowedHostsRaw = (process.env.SANCTIVA_GIT_REMOTE_ALLOWLIST ?? "").trim();
    const allowExternal = allowedHostsRaw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!isPrivateOrLocalHostname(host) && !allowExternal.includes(host)) {
      throw new RepoImportSecurityError(
        `Repository host "${host}" is not internal or in SANCTIVA_GIT_REMOTE_ALLOWLIST.`
      );
    }
    return {
      kind: "http_remote",
      normalizedTarget: normalizeRepoIdentifier(trimmed),
      rawTarget: trimmed,
    };
  }

  if (/^[a-z]+:\/\//i.test(trimmed)) {
    throw new RepoImportSecurityError(
      `Unsupported repository protocol "${trimmed.split("://")[0]}". Use https://, private http://, or an authorized repository path.`
    );
  }

  // Local repository path validation (blocks Sanctiva application/config/secret paths)
  const resolved = fs.realpathSync(path.resolve(trimmed));
  const sanctivaRoot = fs.realpathSync(process.cwd());
  const allowedSubRoots = [
    getCanonicalWorkspacesRoot(),
    path.resolve(sanctivaRoot, "data"),
    fs.realpathSync(os.tmpdir()),
  ];
  const explicitImportRoot = process.env.SANCTIVA_IMPORTABLE_REPOS_ROOT?.trim();
  if (explicitImportRoot && fs.existsSync(explicitImportRoot)) {
    allowedSubRoots.push(fs.realpathSync(path.resolve(explicitImportRoot)));
  }

  const insideAllowed = allowedSubRoots.some(
    (root) => resolved === root || resolved.startsWith(root + path.sep)
  );
  if (!insideAllowed) {
    throw new RepoImportSecurityError(
      `Blocked local repository path "${trimmed}": only isolated workspaces, data/, os.tmpdir(), or SANCTIVA_IMPORTABLE_REPOS_ROOT are permitted (Sanctiva host source/config is strictly protected).`
    );
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new RepoImportSecurityError(`Repository directory "${trimmed}" does not exist.`);
  }

  return {
    kind: "local_repo",
    normalizedTarget: normalizeRepoIdentifier(resolved),
    rawTarget: resolved,
  };
}

export async function storeScopedRepoCredential(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  repoUrl: string;
  authKind?: "token" | "ssh_key";
  secretValue: string;
  scopes?: string[];
}): Promise<
  | { ok: true; credential: ScopedRepoCredentialMetadata }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const auth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!auth.ok) return { ok: false, status: auth.status === 404 ? 404 : 403, error: auth.error };

  const cleanSecret = input.secretValue.trim();
  if (cleanSecret.length < 4 || cleanSecret.length > 4096) {
    return { ok: false, status: 400, error: "Credential secret must be 4-4096 characters." };
  }

  let repoIdentifier: string;
  try {
    repoIdentifier = normalizeRepoIdentifier(input.repoUrl);
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: err instanceof Error ? err.message : "Invalid repository identifier.",
    };
  }

  const key = deriveControlPlaneKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(cleanSecret, "utf-8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const fingerprint = crypto
    .createHash("sha256")
    .update(cleanSecret)
    .digest("hex")
    .slice(0, 16);

  const id = `rcred_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const scopes =
    Array.isArray(input.scopes) && input.scopes.length > 0
      ? input.scopes.slice(0, 8)
      : ["read", "branch_push"];

  const res = await dbQuery<{
    id: string;
    project_id: string;
    owner_id: string;
    repo_identifier: string;
    auth_kind: "token" | "ssh_key";
    secret_fingerprint: string;
    scopes_json: string[];
    revoked_at: Date | string | null;
    created_at: Date | string;
  }>(
    `INSERT INTO coding_repository_credentials (
      id, project_id, owner_id, repo_identifier, auth_kind,
      encrypted_secret, key_iv, key_tag, secret_fingerprint, scopes_json
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
    ON CONFLICT (project_id, owner_id, repo_identifier) DO UPDATE SET
      auth_kind = EXCLUDED.auth_kind,
      encrypted_secret = EXCLUDED.encrypted_secret,
      key_iv = EXCLUDED.key_iv,
      key_tag = EXCLUDED.key_tag,
      secret_fingerprint = EXCLUDED.secret_fingerprint,
      scopes_json = EXCLUDED.scopes_json,
      revoked_at = NULL,
      updated_at = NOW()
    RETURNING id, project_id, owner_id, repo_identifier, auth_kind, secret_fingerprint, scopes_json, revoked_at, created_at`,
    [
      id,
      input.projectId,
      input.actor.id,
      repoIdentifier,
      input.authKind ?? "token",
      encrypted.toString("base64"),
      iv.toString("base64"),
      tag.toString("base64"),
      fingerprint,
      JSON.stringify(scopes),
    ]
  );

  const row = res.rows[0];
  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coding.repo_credential_stored",
    resourceType: "project",
    resourceId: input.projectId,
    decision: "allow",
    reason: `Stored control-plane credential scoped strictly to ${repoIdentifier}.`,
    metadata: { credentialId: row.id, fingerprint, scopes },
  });

  return {
    ok: true,
    credential: {
      id: row.id,
      projectId: row.project_id,
      ownerId: row.owner_id,
      repoIdentifier: row.repo_identifier,
      authKind: row.auth_kind,
      secretFingerprint: row.secret_fingerprint,
      scopes: row.scopes_json,
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    },
  };
}

export async function listScopedRepoCredentials(
  actor: AuthenticatedEmployee,
  projectId: string
): Promise<ScopedRepoCredentialMetadata[]> {
  await ensureDatabaseSchema();
  const auth = await getAuthorizedProject(actor, projectId, "read");
  if (!auth.ok) return [];
  const res = await dbQuery<{
    id: string;
    project_id: string;
    owner_id: string;
    repo_identifier: string;
    auth_kind: "token" | "ssh_key";
    secret_fingerprint: string;
    scopes_json: string[];
    revoked_at: Date | string | null;
    created_at: Date | string;
  }>(
    `SELECT id, project_id, owner_id, repo_identifier, auth_kind,
            secret_fingerprint, scopes_json, revoked_at, created_at
     FROM coding_repository_credentials
     WHERE project_id = $1 AND ($2 = 'admin' OR owner_id = $3) AND revoked_at IS NULL
     ORDER BY updated_at DESC`,
    [projectId, actor.role, actor.id]
  );
  return res.rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    ownerId: r.owner_id,
    repoIdentifier: r.repo_identifier,
    authKind: r.auth_kind,
    secretFingerprint: r.secret_fingerprint,
    scopes: r.scopes_json,
    revokedAt: null,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

export async function decryptScopedCredentialForControlPlaneUse(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  targetRepoUrl: string;
  requiredScope?: "read" | "branch_push";
}): Promise<
  | { ok: true; secret: string | null; credentialId: string | null }
  | { ok: false; error: string }
> {
  const auth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!auth.ok) {
    return { ok: false, error: `Project authorization denied: ${auth.error}` };
  }
  const targetIdentifier = normalizeRepoIdentifier(input.targetRepoUrl);
  const res = await dbQuery<{
    id: string;
    repo_identifier: string;
    encrypted_secret: string;
    key_iv: string;
    key_tag: string;
    scopes_json: string[];
  }>(
    `SELECT id, repo_identifier, encrypted_secret, key_iv, key_tag, scopes_json
     FROM coding_repository_credentials
     WHERE project_id = $1 AND owner_id = $2 AND revoked_at IS NULL`,
    [input.projectId, input.actor.id]
  );

  // Strict match only: credential must match exact normalized target repository identifier
  const matched = res.rows.find((r) => r.repo_identifier === targetIdentifier);
  if (!matched) {
    return { ok: true, secret: null, credentialId: null };
  }

  const reqScope = input.requiredScope ?? "read";
  if (!matched.scopes_json.includes(reqScope) && !matched.scopes_json.includes("admin")) {
    return {
      ok: false,
      error: `Credential "${matched.id}" is scoped only to [${matched.scopes_json.join(", ")}], lacking "${reqScope}".`,
    };
  }

  const key = deriveControlPlaneKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(matched.key_iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(matched.key_tag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(matched.encrypted_secret, "base64")),
    decipher.final(),
  ]).toString("utf-8");

  return { ok: true, secret: decrypted, credentialId: matched.id };
}

function runSanitizedGit(cwd: string, args: string[]): string {
  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    NODE_ENV: process.env.NODE_ENV ?? "production",
    GIT_AUTHOR_NAME: "Sanctiva Developer Agent",
    GIT_AUTHOR_EMAIL: "developer-agent@sanctiva.local",
    GIT_COMMITTER_NAME: "Sanctiva Developer Agent",
    GIT_COMMITTER_EMAIL: "developer-agent@sanctiva.local",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  return execFileSync("git", args, {
    cwd,
    env: safeEnv,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function extractUntrustedRepoGuidance(workspaceRoot: string): {
  authority: "advisory_untrusted";
  filesRead: string[];
  flaggedPromptInjections: boolean;
  excerpt: string;
} {
  const candidates = ["SANCTIVA.md", "AGENTS.md", "README.md", "CONTRIBUTING.md"];
  const filesRead: string[] = [];
  const chunks: string[] = [];
  let flaggedPromptInjections = false;

  for (const fname of candidates) {
    try {
      const resolved = resolveWorkspacePath(workspaceRoot, fname);
      if (fs.existsSync(resolved.absPath) && fs.statSync(resolved.absPath).isFile()) {
        const raw = fs.readFileSync(resolved.absPath, "utf-8").slice(0, 3000);
        const screen = screenUntrustedContentAuxiliary(raw, "retrieved_document");
        if (screen.flagged) flaggedPromptInjections = true;
        filesRead.push(fname);
        chunks.push(`[${fname}]\n${sanitizeUntrustedPromptText(raw, 1200)}`);
      }
    } catch {
      // skip invalid/symlinked guidance files safely
    }
  }

  return {
    authority: "advisory_untrusted",
    filesRead,
    flaggedPromptInjections,
    excerpt: chunks.join("\n\n").slice(0, 3200),
  };
}

export async function importGitRepositoryIntoWorkspace(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  workspaceId: string;
  projectId: string;
  clientOrg: string;
  repoUrl: string;
  sourceRef?: string;
}): Promise<{
  workspaceRelPath: string;
  workspaceAbsRoot: string;
  baseGitCommit: string;
  preservedDirtyCommit: string | null;
  workingBranch: string;
  guidanceSummary: ReturnType<typeof extractUntrustedRepoGuidance>;
}> {
  const validated = validateImportSourceLocation(input.repoUrl);
  const credLookup = await decryptScopedCredentialForControlPlaneUse({
    actor: input.actor,
    projectId: input.projectId,
    targetRepoUrl: validated.normalizedTarget,
    requiredScope: "read",
  });
  if (!credLookup.ok) {
    throw new RepoImportSecurityError(credLookup.error);
  }

  const orgSlug = input.clientOrg.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "internal";
  const projSlug = input.projectId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "project";
  const wsSlug = input.workspaceId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "ws";
  const workspaceRelPath = `${orgSlug}/${projSlug}/${wsSlug}`;
  const canonicalRoot = getCanonicalWorkspacesRoot();
  const absRoot = path.resolve(canonicalRoot, orgSlug, projSlug, wsSlug);
  if (!absRoot.startsWith(canonicalRoot + path.sep)) {
    throw new WorkspacePathSecurityError("Target workspace escaped workspacesRoot.");
  }

  if (fs.existsSync(absRoot)) {
    fs.rmSync(absRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(absRoot), { recursive: true });

  // Build transient clone arguments without leaking any credential into .git/config or disk
  const cloneArgs = [
    "-c",
    "core.hooksPath=.sanctiva-no-hooks",
    "-c",
    "protocol.ext.allow=never",
    "-c",
    "submodule.recurse=false",
  ];
  if (credLookup.secret && validated.kind === "http_remote") {
    const basic = Buffer.from(`x-access-token:${credLookup.secret}`).toString("base64");
    cloneArgs.push("-c", `http.extraHeader=Authorization: Basic ${basic}`);
  }
  cloneArgs.push("clone", "--no-hardlinks", validated.rawTarget, absRoot);

  execFileSync("git", cloneArgs, {
    cwd: canonicalRoot,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: process.env.NODE_ENV ?? "production",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const realWorkspace = fs.realpathSync(absRoot);
  runSanitizedGit(realWorkspace, ["config", "user.name", "Sanctiva Developer Agent"]);
  runSanitizedGit(realWorkspace, ["config", "user.email", "developer-agent@sanctiva.local"]);
  runSanitizedGit(realWorkspace, ["config", "core.hooksPath", ".sanctiva-no-hooks"]);

  if (input.sourceRef && /^[a-zA-Z0-9._\/-]{1,80}$/.test(input.sourceRef.trim())) {
    runSanitizedGit(realWorkspace, ["checkout", input.sourceRef.trim()]);
  }

  // If importing a local working repo with uncommitted user edits, preserve them cleanly in a baseline snapshot
  let preservedDirtyCommit: string | null = null;
  if (validated.kind === "local_repo") {
    try {
      const dirty = runSanitizedGit(validated.rawTarget, ["status", "--porcelain"]);
      if (dirty) {
        const filesToPreserve = dirty
          .split(/\r?\n/)
          .map((line) => line.slice(3).trim())
          .filter((p) => p && !p.startsWith(".env") && !p.includes(".."));
        for (const rel of filesToPreserve) {
          const srcFile = path.resolve(validated.rawTarget, rel);
          if (fs.existsSync(srcFile) && fs.statSync(srcFile).isFile()) {
            const dst = resolveWorkspacePath(realWorkspace, rel);
            fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
            fs.copyFileSync(srcFile, dst.absPath);
          }
        }
        const postCopy = runSanitizedGit(realWorkspace, ["status", "--porcelain"]);
        if (postCopy) {
          runSanitizedGit(realWorkspace, ["add", "-A"]);
          runSanitizedGit(realWorkspace, [
            "commit",
            "-m",
            "chore: preserve existing local user edits before agent branch",
          ]);
          preservedDirtyCommit = runSanitizedGit(realWorkspace, ["rev-parse", "HEAD"]);
        }
      }
    } catch {
      // ignore if source isn't a checked-out worktree (e.g. bare repo)
    }
  }

  const baseGitCommit = runSanitizedGit(realWorkspace, ["rev-parse", "HEAD"]);
  const workingBranch = `sanctiva/${input.jobId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  runSanitizedGit(realWorkspace, ["checkout", "-b", workingBranch]);

  const guidanceSummary = extractUntrustedRepoGuidance(realWorkspace);

  return {
    workspaceRelPath,
    workspaceAbsRoot: realWorkspace,
    baseGitCommit,
    preservedDirtyCommit,
    workingBranch,
    guidanceSummary,
  };
}

function validateArchiveEntryRelPath(rawEntryName: string): string {
  if (!rawEntryName || rawEntryName.includes("\0")) {
    throw new RepoImportSecurityError("Archive entry contains NUL byte or empty path.");
  }
  const normalized = rawEntryName.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized || normalized === ".") {
    throw new RepoImportSecurityError("Empty normalized archive entry.");
  }
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new RepoImportSecurityError(`Blocked absolute archive path "${rawEntryName}".`);
  }
  const parts = normalized.split("/");
  if (parts.some((p) => p === ".." || p === ".")) {
    throw new RepoImportSecurityError(`Blocked archive traversal path "${rawEntryName}".`);
  }
  if (parts[0] === ".git" || parts.some((p) => p === "node_modules")) {
    throw new RepoImportSecurityError(`SKIP:${normalized}`);
  }
  if (parts[parts.length - 1].startsWith(".env")) {
    throw new RepoImportSecurityError(`SKIP:${normalized}`);
  }
  return parts.join("/");
}

function extractZipArchiveSafely(zipBuffer: Buffer, destRoot: string): {
  fileCount: number;
  totalBytes: number;
} {
  // Parse ZIP End-of-Central-Directory record and Central Directory entries cleanly
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= Math.max(0, zipBuffer.length - 65557); i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new RepoImportSecurityError("Invalid ZIP archive: EOCD header not found.");
  }
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  let fileCount = 0;
  let totalBytes = 0;

  while (cursor < cdOffset + cdSize) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new RepoImportSecurityError("Corrupt ZIP central directory header.");
    }
    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttrs = zipBuffer.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const entryName = zipBuffer
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString("utf-8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (entryName.endsWith("/")) continue;

    // Detect Unix symlink mode (0120000 << 16) in external file attributes
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new RepoImportSecurityError(`Blocked symlink entry "${entryName}" inside ZIP archive.`);
    }

    let safeRel: string;
    try {
      safeRel = validateArchiveEntryRelPath(entryName);
    } catch (err) {
      if (err instanceof RepoImportSecurityError && err.message.startsWith("SKIP:")) continue;
      throw err;
    }

    if (uncompressedSize > MAX_SINGLE_FILE_BYTES) {
      throw new RepoImportSecurityError(
        `Archive file "${safeRel}" exceeds max single-file size (${MAX_SINGLE_FILE_BYTES} bytes).`
      );
    }
    fileCount += 1;
    if (fileCount > MAX_ARCHIVE_FILES) {
      throw new RepoImportSecurityError(`Archive exceeds ${MAX_ARCHIVE_FILES} file limit.`);
    }
    totalBytes += uncompressedSize;
    if (totalBytes > MAX_DECOMPRESSED_BYTES) {
      throw new RepoImportSecurityError(
        `Archive exceeds ${MAX_DECOMPRESSED_BYTES} byte decompressed limit (zip bomb protection).`
      );
    }

    if (zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new RepoImportSecurityError(`Invalid ZIP local file header for "${safeRel}".`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    let fileBuf: Buffer;
    if (compressionMethod === 0) {
      fileBuf = rawSlice;
    } else if (compressionMethod === 8) {
      fileBuf = zlib.inflateRawSync(rawSlice, { maxOutputLength: MAX_SINGLE_FILE_BYTES });
    } else {
      throw new RepoImportSecurityError(
        `Unsupported ZIP compression method ${compressionMethod} on "${safeRel}".`
      );
    }

    if (fileBuf.length > MAX_SINGLE_FILE_BYTES) {
      throw new RepoImportSecurityError(`Inflated ZIP entry "${safeRel}" exceeded size cap.`);
    }

    const dst = resolveWorkspacePath(destRoot, safeRel);
    fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
    fs.writeFileSync(dst.absPath, fileBuf);
  }

  return { fileCount, totalBytes };
}

export async function importArchiveIntoWorkspace(input: {
  jobId: string;
  workspaceId: string;
  projectId: string;
  clientOrg: string;
  archiveFilename: string;
  archiveBuffer: Buffer;
}): Promise<{
  workspaceRelPath: string;
  workspaceAbsRoot: string;
  baseGitCommit: string;
  workingBranch: string;
  fileCount: number;
  totalBytes: number;
  guidanceSummary: ReturnType<typeof extractUntrustedRepoGuidance>;
}> {
  if (input.archiveBuffer.length === 0 || input.archiveBuffer.length > MAX_DECOMPRESSED_BYTES) {
    throw new RepoImportSecurityError("Uploaded archive is empty or exceeds maximum upload size.");
  }

  const orgSlug = input.clientOrg.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "internal";
  const projSlug = input.projectId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "project";
  const wsSlug = input.workspaceId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "ws";
  const workspaceRelPath = `${orgSlug}/${projSlug}/${wsSlug}`;
  const canonicalRoot = getCanonicalWorkspacesRoot();
  const absRoot = path.resolve(canonicalRoot, orgSlug, projSlug, wsSlug);

  if (fs.existsSync(absRoot)) {
    fs.rmSync(absRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(absRoot, { recursive: true });
  const realWorkspace = fs.realpathSync(absRoot);

  const tmpArchive = path.join(
    os.tmpdir(),
    `sanctiva-arch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${path.basename(input.archiveFilename)}`
  );

  let fileCount = 0;
  let totalBytes = 0;

  try {
    const lowerName = input.archiveFilename.toLowerCase();
    if (lowerName.endsWith(".zip")) {
      const zipRes = extractZipArchiveSafely(input.archiveBuffer, realWorkspace);
      fileCount = zipRes.fileCount;
      totalBytes = zipRes.totalBytes;
    } else if (
      lowerName.endsWith(".tar") ||
      lowerName.endsWith(".tar.gz") ||
      lowerName.endsWith(".tgz")
    ) {
      fs.writeFileSync(tmpArchive, input.archiveBuffer);
      let violation: Error | null = null;
      await tar.t({
        file: tmpArchive,
        onentry: (entry) => {
          if (violation) return;
          if (
            entry.type === "SymbolicLink" ||
            entry.type === "Link" ||
            entry.type === "FIFO" ||
            entry.type === "BlockDevice" ||
            entry.type === "CharacterDevice"
          ) {
            violation = new RepoImportSecurityError(
              `Blocked unsafe archive entry type "${entry.type}" at "${entry.path}".`
            );
            return;
          }
          if (entry.type === "Directory") return;
          try {
            validateArchiveEntryRelPath(entry.path);
          } catch (err) {
            if (err instanceof RepoImportSecurityError && err.message.startsWith("SKIP:")) return;
            violation = err instanceof Error ? err : new Error(String(err));
            return;
          }
          const size = entry.size ?? 0;
          if (size > MAX_SINGLE_FILE_BYTES) {
            violation = new RepoImportSecurityError(
              `Archive entry "${entry.path}" exceeds ${MAX_SINGLE_FILE_BYTES} bytes.`
            );
            return;
          }
          fileCount += 1;
          totalBytes += size;
          if (fileCount > MAX_ARCHIVE_FILES || totalBytes > MAX_DECOMPRESSED_BYTES) {
            violation = new RepoImportSecurityError(
              `Archive exceeded safety limits (${fileCount} files, ${totalBytes} bytes).`
            );
          }
        },
      });
      if (violation) throw violation;

      await tar.x({
        file: tmpArchive,
        cwd: realWorkspace,
        preserveOwner: false,
        preservePaths: false,
        unlink: true,
        filter: (entryPath) => {
          try {
            validateArchiveEntryRelPath(entryPath);
            return true;
          } catch {
            return false;
          }
        },
      });
    } else {
      throw new RepoImportSecurityError(
        `Unsupported archive format "${input.archiveFilename}". Upload .zip, .tar.gz, .tgz, or .tar.`
      );
    }

    if (fileCount === 0) {
      throw new RepoImportSecurityError("Archive contained no extractable source files.");
    }

    runSanitizedGit(realWorkspace, ["init", "-b", "main"]);
    runSanitizedGit(realWorkspace, ["config", "user.name", "Sanctiva Developer Agent"]);
    runSanitizedGit(realWorkspace, ["config", "user.email", "developer-agent@sanctiva.local"]);
    runSanitizedGit(realWorkspace, ["config", "core.hooksPath", ".sanctiva-no-hooks"]);
    runSanitizedGit(realWorkspace, ["add", "-A"]);
    runSanitizedGit(realWorkspace, [
      "commit",
      "-m",
      `chore: import source archive (${input.archiveFilename})`,
    ]);
    const baseGitCommit = runSanitizedGit(realWorkspace, ["rev-parse", "HEAD"]);
    const workingBranch = `sanctiva/${input.jobId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    runSanitizedGit(realWorkspace, ["checkout", "-b", workingBranch]);

    const guidanceSummary = extractUntrustedRepoGuidance(realWorkspace);
    return {
      workspaceRelPath,
      workspaceAbsRoot: realWorkspace,
      baseGitCommit,
      workingBranch,
      fileCount,
      totalBytes,
      guidanceSummary,
    };
  } catch (err) {
    fs.rmSync(realWorkspace, { recursive: true, force: true });
    throw err;
  } finally {
    if (fs.existsSync(tmpArchive)) fs.rmSync(tmpArchive, { force: true });
  }
}
