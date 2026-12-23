import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedCodingJob, recordCodingJobEvent } from "./codingRepo";
import {
  decryptScopedCredentialForControlPlaneUse,
  validateImportSourceLocation,
} from "./repoImport";
import {
  listWorkspaceFilesSafe,
  resolveWorkspaceAbsoluteRoot,
} from "./workspace";

export type ScopedGitActionType =
  | "local_commit"
  | "push"
  | "pull_request"
  | "merge"
  | "publish";

export interface SecretFinding {
  file: string;
  rule: string;
  line: number;
  previewRedacted: string;
}

export interface SecretAndHygieneScanResult {
  status: "clean" | "blocked";
  secretFindings: SecretFinding[];
  prohibitedArtifactsTracked: string[];
  scannedFilesCount: number;
  scannedAt: string;
}

export interface ScopedGitActionRecord {
  id: string;
  jobId: string;
  workspaceId: string;
  projectId: string;
  requesterId: string;
  actionType: ScopedGitActionType;
  sourceBranch: string;
  targetBranch: string;
  commitSha: string;
  payloadSha256: string;
  status: "pending_approval" | "approved" | "executed" | "rejected" | "blocked";
  approvedBy: string | null;
  approvedAt: string | null;
  executedBy: string | null;
  executedAt: string | null;
  blockerReason: string | null;
  result: Record<string, unknown>;
  createdAt: string;
}

const PROTECTED_BRANCH_RE = /^(?:main|master|production|prod|release(?:\/.*)?)$/i;

const PROHIBITED_TRACKED_ARTIFACT_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|node_modules|dist|build|coverage|\.next)\b|\.(?:gguf|bin|safetensors|pem|key|p12)$/i;

const SECRET_RULES: Array<{ name: string; regex: RegExp }> = [
  {
    name: "private_key_pem",
    regex: /-----BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE\s+KEY-----/,
  },
  {
    name: "openai_or_anthropic_key",
    regex: /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{18,})\b/,
  },
  {
    name: "github_token",
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    name: "aws_access_key",
    regex: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    name: "google_api_key",
    regex: /\bAIza[0-9A-Za-z_-]{20,}\b/,
  },
  {
    name: "slack_token",
    regex: /\bxox[baprs]-[0-9A-Za-z-]{12,}\b/,
  },
  {
    name: "db_dsn_with_credentials",
    regex: /\bpostgres(?:ql)?:\/\/[^:\s/]+:[^@\s/]+@/i,
  },
  {
    name: "bearer_or_jwt_token",
    regex: /\bBearer\s+[A-Za-z0-9\-._~+/]{16,}=*|\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/,
  },
  {
    name: "hardcoded_secret_assignment",
    regex:
      /\b(?:SANCTIVA_SESSION_SECRET|OIDC_CLIENT_SECRET|API_SECRET|PRIVATE_TOKEN|DB_PASSWORD)\s*[:=]\s*["'](?![\s*$\[{]|replace-with|example|placeholder)[A-Za-z0-9!@#$%^&*._-]{10,}["']/i,
  },
];

export function isProtectedBranchName(branch: string): boolean {
  return PROTECTED_BRANCH_RE.test(branch.trim());
}

export function scanWorkspaceAndDiffForSecrets(input: {
  workspaceRoot: string;
  baseCommit?: string | null;
}): SecretAndHygieneScanResult {
  const realRoot = fs.realpathSync(path.resolve(input.workspaceRoot));
  const files = listWorkspaceFilesSafe(realRoot, ".", 500);
  const findings: SecretFinding[] = [];
  const prohibitedArtifactsTracked: string[] = [];

  // 1. Check tracked files via git ls-files for dependency caches / secrets / build artifacts
  try {
    const trackedRaw = execFileSync("git", ["ls-files"], {
      cwd: realRoot,
      env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "production" },
      encoding: "utf-8",
    });
    for (const rel of trackedRaw.split(/\r?\n/).filter(Boolean)) {
      const norm = rel.replace(/\\/g, "/");
      if (PROHIBITED_TRACKED_ARTIFACT_RE.test(norm) && !norm.endsWith(".env.example")) {
        prohibitedArtifactsTracked.push(norm);
      }
    }
  } catch {
    // ignore if git ls-files unavailable
  }

  for (const rel of files) {
    if (PROHIBITED_TRACKED_ARTIFACT_RE.test(rel) && !prohibitedArtifactsTracked.includes(rel)) {
      // `.env*` present inside workspace is flagged even if untracked unless excluded
      if (/\.env(?:\.[^/]+)?$/i.test(rel) && !rel.endsWith(".env.example")) {
        prohibitedArtifactsTracked.push(rel);
      }
    }
    const full = path.join(realRoot, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const stat = fs.statSync(full);
    if (stat.size > 512_000) continue;
    const content = fs.readFileSync(full, "utf-8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      for (const rule of SECRET_RULES) {
        if (rule.regex.test(lineText)) {
          findings.push({
            file: rel,
            rule: rule.name,
            line: i + 1,
            previewRedacted: lineText.replace(rule.regex, "[REDACTED_SECRET]").slice(0, 120),
          });
        }
      }
    }
  }

  // Also scan git diff if baseCommit exists
  if (input.baseCommit) {
    try {
      const diffText = execFileSync("git", ["diff", input.baseCommit, "HEAD"], {
        cwd: realRoot,
        env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "production" },
        encoding: "utf-8",
      });
      const diffLines = diffText.split(/\r?\n/);
      for (let i = 0; i < diffLines.length; i += 1) {
        const line = diffLines[i];
        if (!line.startsWith("+")) continue;
        for (const rule of SECRET_RULES) {
          if (rule.regex.test(line) && !findings.some((f) => f.rule === rule.name)) {
            findings.push({
              file: "(git diff)",
              rule: rule.name,
              line: i + 1,
              previewRedacted: line.replace(rule.regex, "[REDACTED_SECRET]").slice(0, 120),
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    status:
      findings.length === 0 && prohibitedArtifactsTracked.length === 0
        ? "clean"
        : "blocked",
    secretFindings: findings.slice(0, 25),
    prohibitedArtifactsTracked: prohibitedArtifactsTracked.slice(0, 25),
    scannedFilesCount: files.length,
    scannedAt: new Date().toISOString(),
  };
}

function computeGitActionPayloadSha(input: {
  jobId: string;
  actionType: ScopedGitActionType;
  sourceBranch: string;
  targetBranch: string;
  commitSha: string;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        jobId: input.jobId,
        actionType: input.actionType,
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        commitSha: input.commitSha,
      })
    )
    .digest("hex");
}

function mapGitActionRow(row: {
  id: string;
  job_id: string;
  workspace_id: string;
  project_id: string;
  requester_id: string;
  action_type: ScopedGitActionType;
  source_branch: string;
  target_branch: string;
  commit_sha: string;
  payload_sha256: string;
  status: ScopedGitActionRecord["status"];
  approved_by: string | null;
  approved_at: Date | string | null;
  executed_by: string | null;
  executed_at: Date | string | null;
  blocker_reason: string | null;
  result_json: Record<string, unknown>;
  created_at: Date | string;
}): ScopedGitActionRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    requesterId: row.requester_id,
    actionType: row.action_type,
    sourceBranch: row.source_branch,
    targetBranch: row.target_branch,
    commitSha: row.commit_sha,
    payloadSha256: row.payload_sha256,
    status: row.status,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    executedBy: row.executed_by,
    executedAt: row.executed_at ? String(row.executed_at) : null,
    blockerReason: row.blocker_reason,
    result: row.result_json ?? {},
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export async function listScopedGitActions(
  jobId: string
): Promise<ScopedGitActionRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<Parameters<typeof mapGitActionRow>[0]>(
    `SELECT * FROM coding_git_actions WHERE job_id = $1 ORDER BY created_at DESC LIMIT 30`,
    [jobId]
  );
  return res.rows.map(mapGitActionRow);
}

export async function requestScopedGitAction(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  actionType: ScopedGitActionType;
  targetBranch?: string;
}): Promise<
  | { ok: true; action: ScopedGitActionRecord }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (!auth.workspace) {
    return { ok: false, status: 409, error: "Workspace has not been initialized yet." };
  }

  const wsAbsRoot = resolveWorkspaceAbsoluteRoot(auth.workspace.workspaceRelPath);
  const headCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: wsAbsRoot,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "production" },
    encoding: "utf-8",
  }).trim();

  const sourceBranch = auth.workspace.workingBranch || `sanctiva/${input.jobId}`;
  const targetBranch = (input.targetBranch?.trim() || sourceBranch).slice(0, 100);

  // Rule 12D: NEVER auto-merge or push to protected branches automatically
  if (
    (input.actionType === "push" ||
      input.actionType === "merge" ||
      input.actionType === "publish") &&
    isProtectedBranchName(targetBranch)
  ) {
    const id = `gact_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const reason = `Blocked "${input.actionType}" targeting protected branch "${targetBranch}". Automatic pushes/merges to protected branches are forbidden; open a scoped pull_request instead.`;
    const payloadSha = computeGitActionPayloadSha({
      jobId: input.jobId,
      actionType: input.actionType,
      sourceBranch,
      targetBranch,
      commitSha: headCommit,
    });
    await dbQuery(
      `INSERT INTO coding_git_actions (
        id, job_id, workspace_id, project_id, requester_id, action_type,
        source_branch, target_branch, commit_sha, payload_sha256, status, blocker_reason
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'blocked',$11)`,
      [
        id,
        input.jobId,
        auth.workspace.id,
        auth.job.projectId,
        input.actor.id,
        input.actionType,
        sourceBranch,
        targetBranch,
        headCommit,
        payloadSha,
        reason,
      ]
    );
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: `coding.git_${input.actionType}`,
      resourceType: "coding_job",
      resourceId: input.jobId,
      decision: "deny",
      reason,
    });
    return { ok: false, status: 403, error: reason };
  }

  // Always scan delivery contents for secrets & prohibited artifacts before delivery action
  const scan = scanWorkspaceAndDiffForSecrets({
    workspaceRoot: wsAbsRoot,
    baseCommit: auth.job.gitRevisionStart,
  });
  await dbQuery(`UPDATE coding_jobs SET secret_scan_status = $2, updated_at = NOW() WHERE id = $1`, [
    input.jobId,
    scan.status,
  ]);
  if (scan.status === "blocked") {
    return {
      ok: false,
      status: 409,
      error: `Delivery blocked by secret/artifact scan: ${
        scan.secretFindings[0]
          ? `${scan.secretFindings[0].rule} in ${scan.secretFindings[0].file}`
          : `tracked cache/secret artifact ${scan.prohibitedArtifactsTracked[0]}`
      }.`,
    };
  }

  // Enforce protected-review & test-tamper checks before external actions
  const jobMetaRes = await dbQuery<{
    protected_review_required: boolean;
    protected_review_status: string;
    test_tamper_detected: boolean;
  }>(
    `SELECT protected_review_required, protected_review_status, test_tamper_detected
     FROM coding_jobs WHERE id = $1`,
    [input.jobId]
  );
  const jm = jobMetaRes.rows[0];
  if (jm?.test_tamper_detected) {
    return {
      ok: false,
      status: 409,
      error: "Cannot create delivery action while unresolved test tampering is flagged.",
    };
  }
  if (jm?.protected_review_required && jm.protected_review_status !== "approved") {
    return {
      ok: false,
      status: 409,
      error: "Protected files (tests/CI/auth/policies) were modified and require review approval first.",
    };
  }

  const id = `gact_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const payloadSha = computeGitActionPayloadSha({
    jobId: input.jobId,
    actionType: input.actionType,
    sourceBranch,
    targetBranch,
    commitSha: headCommit,
  });

  // local_commit executes locally inside workspace without external network side effects;
  // push / pull_request / merge / publish require explicit approval & execution step!
  const initialStatus = input.actionType === "local_commit" ? "executed" : "pending_approval";
  const res = await dbQuery<Parameters<typeof mapGitActionRow>[0]>(
    `INSERT INTO coding_git_actions (
      id, job_id, workspace_id, project_id, requester_id, action_type,
      source_branch, target_branch, commit_sha, payload_sha256, status,
      executed_by, executed_at, result_json
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
      CASE WHEN $11 = 'executed' THEN $5 ELSE NULL END,
      CASE WHEN $11 = 'executed' THEN NOW() ELSE NULL END,
      $12::jsonb
    ) RETURNING *`,
    [
      id,
      input.jobId,
      auth.workspace.id,
      auth.job.projectId,
      input.actor.id,
      input.actionType,
      sourceBranch,
      targetBranch,
      headCommit,
      payloadSha,
      initialStatus,
      JSON.stringify({ scanStatus: scan.status, scannedFiles: scan.scannedFilesCount }),
    ]
  );

  await recordCodingJobEvent({
    jobId: input.jobId,
    actorId: input.actor.id,
    eventType: `git_action_${input.actionType}`,
    state: auth.job.state,
    stepName: "delivery",
    message:
      initialStatus === "executed"
        ? `Authorized local commit recorded on ${sourceBranch} (${headCommit.slice(0, 8)}).`
        : `Created scoped ${input.actionType} request (${sourceBranch} -> ${targetBranch}) awaiting explicit approval.`,
  });

  return { ok: true, action: mapGitActionRow(res.rows[0]) };
}

export async function approveAndExecuteScopedGitAction(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  actionId: string;
}): Promise<
  | { ok: true; action: ScopedGitActionRecord }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (!auth.workspace) return { ok: false, status: 409, error: "Workspace missing." };

  const rowRes = await dbQuery<Parameters<typeof mapGitActionRow>[0]>(
    `SELECT * FROM coding_git_actions WHERE id = $1 AND job_id = $2 LIMIT 1`,
    [input.actionId, input.jobId]
  );
  const act = rowRes.rows[0];
  if (!act) return { ok: false, status: 404, error: "Git delivery action not found." };
  if (act.status === "blocked" || act.status === "rejected") {
    return {
      ok: false,
      status: 403,
      error: act.blocker_reason ?? `Action status is "${act.status}".`,
    };
  }
  if (act.status === "executed") {
    return { ok: true, action: mapGitActionRow(act) };
  }

  // Re-verify protected branch guard & payload binding before execution
  if (
    (act.action_type === "push" ||
      act.action_type === "merge" ||
      act.action_type === "publish") &&
    isProtectedBranchName(act.target_branch)
  ) {
    return {
      ok: false,
      status: 403,
      error: `Protected branch "${act.target_branch}" cannot be auto-pushed or merged.`,
    };
  }

  const wsAbsRoot = resolveWorkspaceAbsoluteRoot(auth.workspace.workspaceRelPath);
  const currentHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: wsAbsRoot,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "production" },
    encoding: "utf-8",
  }).trim();

  const expectedSha = computeGitActionPayloadSha({
    jobId: act.job_id,
    actionType: act.action_type,
    sourceBranch: act.source_branch,
    targetBranch: act.target_branch,
    commitSha: currentHead,
  });
  if (expectedSha !== act.payload_sha256) {
    return {
      ok: false,
      status: 409,
      error: "Workspace HEAD changed since delivery action was approved; create a new delivery request.",
    };
  }

  const scan = scanWorkspaceAndDiffForSecrets({
    workspaceRoot: wsAbsRoot,
    baseCommit: auth.job.gitRevisionStart,
  });
  if (scan.status === "blocked") {
    return {
      ok: false,
      status: 409,
      error: "Secret/artifact scan failed at execution time.",
    };
  }

  let execResult: Record<string, unknown> = {
    actionType: act.action_type,
    sourceBranch: act.source_branch,
    targetBranch: act.target_branch,
    commitSha: currentHead,
  };

  if (act.action_type === "push" && auth.workspace.sourceRepoUrl) {
    const validated = validateImportSourceLocation(auth.workspace.sourceRepoUrl);
    const cred = await decryptScopedCredentialForControlPlaneUse({
      actor: input.actor,
      projectId: auth.job.projectId,
      targetRepoUrl: validated.normalizedTarget,
      requiredScope: "branch_push",
    });
    if (!cred.ok) {
      return { ok: false, status: 403, error: cred.error };
    }

    const pushArgs: string[] = [];
    if (cred.secret && validated.kind === "http_remote") {
      const basic = Buffer.from(`x-access-token:${cred.secret}`).toString("base64");
      pushArgs.push("-c", `http.extraHeader=Authorization: Basic ${basic}`);
    }
    pushArgs.push("push", validated.rawTarget, `HEAD:refs/heads/${act.target_branch}`);
    execFileSync("git", pushArgs, {
      cwd: wsAbsRoot,
      env: {
        PATH: process.env.PATH ?? "",
        NODE_ENV: process.env.NODE_ENV ?? "production",
        GIT_TERMINAL_PROMPT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    execResult = { ...execResult, pushedTo: validated.normalizedTarget };
  } else if (act.action_type === "pull_request") {
    execResult = {
      ...execResult,
      pullRequestBundleReady: true,
      title: `[Sanctiva] ${auth.job.userPrompt.slice(0, 72)}`,
      headBranch: act.source_branch,
      baseBranch: act.target_branch,
    };
  }

  const upd = await dbQuery<Parameters<typeof mapGitActionRow>[0]>(
    `UPDATE coding_git_actions
     SET status = 'executed',
         approved_by = $2,
         approved_at = NOW(),
         executed_by = $2,
         executed_at = NOW(),
         result_json = $3::jsonb,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [act.id, input.actor.id, JSON.stringify(execResult)]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: `coding.git_${act.action_type}_executed`,
    resourceType: "coding_job",
    resourceId: input.jobId,
    decision: "allow",
    reason: `Executed scoped ${act.action_type} on branch ${act.target_branch}.`,
    metadata: execResult,
  });

  return { ok: true, action: mapGitActionRow(upd.rows[0]) };
}
