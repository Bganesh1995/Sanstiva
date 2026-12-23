import crypto from "crypto";
import fs from "fs";
import path from "path";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { redactSecretsFromText } from "@/lib/ops/logging";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { validateOutboundUrlWithSsrfGuard } from "@/lib/security/ssrf";
import { getAuthorizedCodingJob } from "./codingRepo";
import {
  rebuildAndVerifyDeliveryPackage,
  resolveDeliveryPackageAbsPath,
  type DeliveryPackageRecord,
} from "./deliveryPackage";
import {
  getDeploymentProvider,
  type DeploymentTargetConfig,
  type SmokeTestResult,
} from "./deploymentProvider";
import {
  applyProjectMigration,
  dryRunProjectMigration,
  getProjectDevDatabaseState,
} from "./devDatabase";
import {
  assertSameProjectAndClientBoundary,
  CrossProjectBoundaryError,
} from "./projectIsolation";

export class ReleasePipelineError extends Error {
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ReleasePipelineError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface DeploymentTargetRecord {
  id: string;
  projectId: string;
  clientOrgId: string;
  ownerId: string;
  name: string;
  providerKind: "local_staging" | "configured_webhook";
  environment: "staging" | "production";
  endpointUrl: string;
  hasCredential: boolean;
  secretFingerprint: string | null;
  approvedConfig: DeploymentTargetConfig;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ReleasePipelineStage =
  | "proposed"
  | "checks_passed"
  | "awaiting_approval"
  | "approved"
  | "deploying"
  | "smoke_testing"
  | "deployed"
  | "rolled_back"
  | "stopped"
  | "failed"
  | "rejected"
  | "blocked";

export interface CodingReleaseRecord {
  id: string;
  projectId: string;
  clientOrgId: string;
  jobId: string;
  deliveryPackageId: string;
  targetId: string;
  environment: "staging" | "production";
  gitCommitSha: string;
  artifactSha256: string;
  approvedConfigSha256: string;
  payloadDigestSha256: string;
  requestedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  executedBy: string | null;
  executedAt: string | null;
  stoppedBy: string | null;
  stoppedAt: string | null;
  rolledBackFromReleaseId: string | null;
  previousHealthyReleaseId: string | null;
  pipelineStage: ReleasePipelineStage;
  checks: Record<string, unknown>;
  smokeTest: Partial<SmokeTestResult>;
  migrationPlan: Record<string, unknown>;
  recoveryEvidence: Record<string, unknown>;
  runtimeStatus: Record<string, unknown>;
  boundedLogs: string[];
  alertLevel: "none" | "warning" | "critical";
  alertMessage: string | null;
  elapsedMs: number | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function deriveDeployTargetCipherKey(): Buffer {
  const secret = getServerConfig().auth.sessionSecret;
  return crypto
    .createHash("sha256")
    .update(`sanctiva-control-plane-deploy-targets-v1:${secret}`)
    .digest();
}

function encryptTargetCredential(plain: string): {
  encrypted: string;
  iv: string;
  tag: string;
  fingerprint: string;
} {
  const key = deriveDeployTargetCipherKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf-8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const fingerprint = crypto.createHash("sha256").update(plain).digest("hex").slice(0, 16);
  return {
    encrypted: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    fingerprint,
  };
}

function decryptTargetCredential(row: {
  encrypted_credential: string | null;
  key_iv: string | null;
  key_tag: string | null;
}): string | null {
  if (!row.encrypted_credential || !row.key_iv || !row.key_tag) return null;
  const key = deriveDeployTargetCipherKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.key_iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(row.key_tag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(row.encrypted_credential, "base64")),
    decipher.final(),
  ]);
  return plain.toString("utf-8");
}

function mapTargetRow(row: {
  id: string;
  project_id: string;
  client_org_id: string;
  owner_id: string;
  name: string;
  provider_kind: DeploymentTargetRecord["providerKind"];
  environment: DeploymentTargetRecord["environment"];
  endpoint_url: string;
  secret_fingerprint: string | null;
  approved_config_json: DeploymentTargetConfig;
  enabled: boolean;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): DeploymentTargetRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    clientOrgId: row.client_org_id,
    ownerId: row.owner_id,
    name: row.name,
    providerKind: row.provider_kind,
    environment: row.environment,
    endpointUrl: row.endpoint_url,
    hasCredential: Boolean(row.secret_fingerprint),
    secretFingerprint: row.secret_fingerprint,
    approvedConfig: row.approved_config_json,
    enabled: Boolean(row.enabled),
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapReleaseRow(row: {
  id: string;
  project_id: string;
  client_org_id: string;
  job_id: string;
  delivery_package_id: string;
  target_id: string;
  environment: "staging" | "production";
  git_commit_sha: string;
  artifact_sha256: string;
  approved_config_sha256: string;
  payload_digest_sha256: string;
  requested_by: string;
  approved_by: string | null;
  approved_at: Date | string | null;
  executed_by: string | null;
  executed_at: Date | string | null;
  stopped_by: string | null;
  stopped_at: Date | string | null;
  rolled_back_from_release_id: string | null;
  previous_healthy_release_id: string | null;
  pipeline_stage: ReleasePipelineStage;
  checks_json: Record<string, unknown>;
  smoke_test_json: Partial<SmokeTestResult>;
  migration_plan_json: Record<string, unknown>;
  recovery_evidence_json: Record<string, unknown>;
  runtime_status_json: Record<string, unknown>;
  bounded_logs_json: string[];
  alert_level: CodingReleaseRecord["alertLevel"];
  alert_message: string | null;
  elapsed_ms: number | null;
  created_at: Date | string;
  updated_at: Date | string;
}): CodingReleaseRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    clientOrgId: row.client_org_id,
    jobId: row.job_id,
    deliveryPackageId: row.delivery_package_id,
    targetId: row.target_id,
    environment: row.environment,
    gitCommitSha: row.git_commit_sha,
    artifactSha256: row.artifact_sha256,
    approvedConfigSha256: row.approved_config_sha256,
    payloadDigestSha256: row.payload_digest_sha256,
    requestedBy: row.requested_by,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at ? toIso(row.approved_at) : null,
    executedBy: row.executed_by,
    executedAt: row.executed_at ? toIso(row.executed_at) : null,
    stoppedBy: row.stopped_by,
    stoppedAt: row.stopped_at ? toIso(row.stopped_at) : null,
    rolledBackFromReleaseId: row.rolled_back_from_release_id,
    previousHealthyReleaseId: row.previous_healthy_release_id,
    pipelineStage: row.pipeline_stage,
    checks: row.checks_json ?? {},
    smokeTest: row.smoke_test_json ?? {},
    migrationPlan: row.migration_plan_json ?? {},
    recoveryEvidence: row.recovery_evidence_json ?? {},
    runtimeStatus: row.runtime_status_json ?? {},
    boundedLogs: Array.isArray(row.bounded_logs_json) ? row.bounded_logs_json : [],
    alertLevel: row.alert_level,
    alertMessage: row.alert_message,
    elapsedMs: row.elapsed_ms,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function stableSha256(obj: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(obj))
    .digest("hex");
}

function deterministicStagingPort(projectId: string, targetName: string): number {
  const hash = crypto.createHash("sha256").update(`${projectId}:${targetName}`).digest();
  return 4400 + (hash.readUInt16BE(0) % 400);
}

function boundLogs(lines: string[]): string[] {
  return lines.slice(-100).map((l) => redactSecretsFromText(l, 280));
}

export async function ensureDefaultStagingTarget(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<DeploymentTargetRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new ReleasePipelineError(projAuth.error, projAuth.status);
  }
  const project = projAuth.data.project;

  const existing = await dbQuery<Parameters<typeof mapTargetRow>[0]>(
    `SELECT * FROM deployment_targets
     WHERE project_id = $1 AND environment = 'staging'
     ORDER BY created_at ASC LIMIT 1`,
    [project.id]
  );
  if (existing.rows[0]) {
    return mapTargetRow(existing.rows[0]);
  }

  const targetId = `dtrg_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const port = deterministicStagingPort(project.id, "local-staging");
  const config: DeploymentTargetConfig = {
    listenHost: "127.0.0.1",
    listenPort: port,
    healthPath: "/api/health",
    deploymentMode: "local_controlled_staging_adapter",
  };
  const endpointUrl = `http://127.0.0.1:${port}`;

  const res = await dbQuery<Parameters<typeof mapTargetRow>[0]>(
    `INSERT INTO deployment_targets (
      id, project_id, client_org_id, owner_id, name, provider_kind,
      environment, endpoint_url, approved_config_json, enabled, created_by
    ) VALUES ($1,$2,$3,$4,'Local Staging Adapter','local_staging','staging',$5,$6::jsonb,TRUE,$7)
    RETURNING *`,
    [
      targetId,
      project.id,
      project.clientOrgId,
      input.actor.id,
      endpointUrl,
      JSON.stringify(config),
      input.actor.id,
    ]
  );

  return mapTargetRow(res.rows[0]);
}

export async function createOrConfigureDeploymentTarget(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  name: string;
  environment: "staging" | "production";
  providerKind: "local_staging" | "configured_webhook";
  endpointUrl?: string;
  credentialValue?: string;
  enabled?: boolean;
}): Promise<DeploymentTargetRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new ReleasePipelineError(projAuth.error, projAuth.status);
  }
  const project = projAuth.data.project;

  if (input.environment === "production" && input.actor.role !== "admin") {
    throw new ReleasePipelineError(
      "Only an administrator may register or enable a production deployment target.",
      403
    );
  }

  if (input.environment === "production" && input.providerKind === "local_staging") {
    throw new ReleasePipelineError(
      "Local staging adapter cannot be registered as a production target.",
      400
    );
  }

  const cleanName = input.name.trim().slice(0, 80);
  if (cleanName.length < 2) {
    throw new ReleasePipelineError("Target name must be at least 2 characters.", 400);
  }

  let endpointUrl = "";
  let approvedConfig: DeploymentTargetConfig;

  if (input.providerKind === "local_staging") {
    const port = deterministicStagingPort(project.id, cleanName);
    endpointUrl = `http://127.0.0.1:${port}`;
    approvedConfig = {
      listenHost: "127.0.0.1",
      listenPort: port,
      healthPath: "/api/health",
      deploymentMode: "local_controlled_staging_adapter",
    };
  } else {
    if (!input.endpointUrl?.trim()) {
      throw new ReleasePipelineError(
        "endpointUrl is required for configured_webhook targets.",
        400
      );
    }
    const ssrf = await validateOutboundUrlWithSsrfGuard(input.endpointUrl.trim(), {
      resolveDns: false,
    });
    if (!ssrf.ok) {
      throw new ReleasePipelineError(`Rejected unsafe deployment target URL: ${ssrf.error}`, 400);
    }
    endpointUrl = ssrf.normalizedUrl;
    approvedConfig = {
      listenHost: ssrf.parsedUrl.hostname,
      listenPort: Number(ssrf.parsedUrl.port || (ssrf.parsedUrl.protocol === "https:" ? 443 : 80)),
      healthPath: "/api/health",
      deploymentMode: "configured_webhook",
    };
  }

  let enc: ReturnType<typeof encryptTargetCredential> | null = null;
  if (input.credentialValue && input.credentialValue.trim()) {
    const val = input.credentialValue.trim();
    if (val.length < 8) {
      throw new ReleasePipelineError("Target credential must be at least 8 characters.", 400);
    }
    enc = encryptTargetCredential(val);
  }

  // Production targets stay disabled unless explicitly enabled by admin
  const enabled =
    input.environment === "production"
      ? input.actor.role === "admin" && input.enabled === true
      : input.enabled !== false;

  const targetId = `dtrg_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const res = await dbQuery<Parameters<typeof mapTargetRow>[0]>(
    `INSERT INTO deployment_targets (
      id, project_id, client_org_id, owner_id, name, provider_kind, environment,
      endpoint_url, encrypted_credential, key_iv, key_tag, secret_fingerprint,
      approved_config_json, enabled, created_by
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15)
    ON CONFLICT (project_id, environment, name) DO UPDATE SET
      provider_kind = EXCLUDED.provider_kind,
      endpoint_url = EXCLUDED.endpoint_url,
      encrypted_credential = COALESCE(EXCLUDED.encrypted_credential, deployment_targets.encrypted_credential),
      key_iv = COALESCE(EXCLUDED.key_iv, deployment_targets.key_iv),
      key_tag = COALESCE(EXCLUDED.key_tag, deployment_targets.key_tag),
      secret_fingerprint = COALESCE(EXCLUDED.secret_fingerprint, deployment_targets.secret_fingerprint),
      approved_config_json = EXCLUDED.approved_config_json,
      enabled = EXCLUDED.enabled,
      updated_at = NOW()
    RETURNING *`,
    [
      targetId,
      project.id,
      project.clientOrgId,
      input.actor.id,
      cleanName,
      input.providerKind,
      input.environment,
      endpointUrl,
      enc?.encrypted ?? null,
      enc?.iv ?? null,
      enc?.tag ?? null,
      enc?.fingerprint ?? null,
      JSON.stringify(approvedConfig),
      enabled,
      input.actor.id,
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "deployment.target_configure",
    resourceType: "deployment_target",
    resourceId: res.rows[0].id,
    decision: "allow",
    reason: `Configured ${input.environment} target "${cleanName}" (${input.providerKind}, enabled=${enabled}) for project ${project.id} (${project.clientOrgId}).`,
    metadata: {
      projectId: project.id,
      clientOrgId: project.clientOrgId,
      environment: input.environment,
      enabled,
    },
  });

  return mapTargetRow(res.rows[0]);
}

export async function listProjectDeploymentState(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<{
  targets: DeploymentTargetRecord[];
  releases: CodingReleaseRecord[];
}> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "read");
  if (!projAuth.ok) {
    throw new ReleasePipelineError(projAuth.error, projAuth.status);
  }

  const [tRes, rRes] = await Promise.all([
    dbQuery<Parameters<typeof mapTargetRow>[0]>(
      `SELECT * FROM deployment_targets WHERE project_id = $1 AND client_org_id = $2 ORDER BY environment ASC, created_at ASC`,
      [projAuth.data.project.id, projAuth.data.project.clientOrgId]
    ),
    dbQuery<Parameters<typeof mapReleaseRow>[0]>(
      `SELECT * FROM coding_releases WHERE project_id = $1 AND client_org_id = $2 ORDER BY created_at DESC LIMIT 30`,
      [projAuth.data.project.id, projAuth.data.project.clientOrgId]
    ),
  ]);

  return {
    targets: tRes.rows.map(mapTargetRow),
    releases: rRes.rows.map(mapReleaseRow),
  };
}

function verifyDevSnapshotIntegrity(snapshotRelPath: string | null): {
  verified: boolean;
  snapshotSha256: string | null;
  detail: string;
} {
  if (!snapshotRelPath) {
    return {
      verified: false,
      snapshotSha256: null,
      detail: "No database snapshot/backup captured yet.",
    };
  }
  const abs = path.resolve(process.cwd(), snapshotRelPath);
  if (!fs.existsSync(abs)) {
    return {
      verified: false,
      snapshotSha256: null,
      detail: `Snapshot file "${snapshotRelPath}" missing on disk.`,
    };
  }
  const buf = fs.readFileSync(abs);
  if (buf.length < 32) {
    return {
      verified: false,
      snapshotSha256: null,
      detail: `Snapshot file "${snapshotRelPath}" is empty or truncated.`,
    };
  }
  return {
    verified: true,
    snapshotSha256: crypto.createHash("sha256").update(buf).digest("hex"),
    detail: `Verified snapshot "${snapshotRelPath}" (${buf.length} bytes).`,
  };
}

export async function proposeRelease(input: {
  actor: AuthenticatedEmployee;
  expectedProjectId?: string;
  jobId: string;
  deliveryPackageId: string;
  targetId?: string;
}): Promise<CodingReleaseRecord> {
  await ensureDatabaseSchema();
  const jobRes = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!jobRes.ok) {
    throw new ReleasePipelineError(jobRes.error, jobRes.status);
  }
  const routeProjectId = input.expectedProjectId?.trim() || jobRes.job.projectId;
  const projAuth = await getAuthorizedProject(input.actor, routeProjectId, "write");
  if (!projAuth.ok) {
    throw new ReleasePipelineError(projAuth.error, projAuth.status);
  }
  const project = projAuth.data.project;

  try {
    await assertSameProjectAndClientBoundary({
      actor: input.actor,
      expectedProjectId: project.id,
      expectedClientOrgId:
        project.organizationType === "client" ? project.clientOrgId : null,
      suppliedProjectId: jobRes.job.projectId,
      suppliedClientOrgId:
        project.organizationType === "client" ? jobRes.job.clientOrg : null,
      contextLabel: `release_propose_job:${jobRes.job.id}`,
    });
  } catch (err) {
    if (err instanceof CrossProjectBoundaryError) {
      throw new ReleasePipelineError(err.message, 403);
    }
    throw err;
  }

  const pkgRes = await dbQuery<{
    id: string;
    job_id: string;
    project_id: string;
    client_org_id: string;
    git_commit_sha: string;
    package_rel_path: string;
    package_sha256: string;
    reproducible_build_verified: boolean;
    status: DeliveryPackageRecord["status"];
  }>(`SELECT * FROM coding_delivery_packages WHERE id = $1`, [input.deliveryPackageId]);
  const pkgRow = pkgRes.rows[0];
  if (!pkgRow) {
    throw new ReleasePipelineError("Delivery package not found.", 404);
  }

  await assertSameProjectAndClientBoundary({
    actor: input.actor,
    expectedProjectId: project.id,
    expectedClientOrgId:
      project.organizationType === "client" ? project.clientOrgId : null,
    suppliedProjectId: pkgRow.project_id,
    suppliedClientOrgId: pkgRow.client_org_id,
    contextLabel: `release_propose_pkg:${pkgRow.id}`,
  });

  if (pkgRow.job_id !== jobRes.job.id) {
    throw new ReleasePipelineError(
      "Delivery package belongs to a different coding job.",
      403
    );
  }
  if (pkgRow.status === "blocked") {
    throw new ReleasePipelineError(
      "Cannot propose release: delivery package status is blocked.",
      409
    );
  }

  let pkgReproVerified = Boolean(pkgRow.reproducible_build_verified);
  if (!pkgReproVerified) {
    const rebuilt = await rebuildAndVerifyDeliveryPackage({
      actor: input.actor,
      packageId: pkgRow.id,
    });
    pkgReproVerified = rebuilt.reproducibleBuildVerified;
  }

  let target: DeploymentTargetRecord;
  if (input.targetId?.trim()) {
    const tRes = await dbQuery<Parameters<typeof mapTargetRow>[0]>(
      `SELECT * FROM deployment_targets WHERE id = $1`,
      [input.targetId.trim()]
    );
    if (!tRes.rows[0]) {
      throw new ReleasePipelineError("Deployment target not found.", 404);
    }
    target = mapTargetRow(tRes.rows[0]);
    await assertSameProjectAndClientBoundary({
      actor: input.actor,
      expectedProjectId: project.id,
      expectedClientOrgId:
        project.organizationType === "client" ? project.clientOrgId : null,
      suppliedProjectId: target.projectId,
      suppliedClientOrgId: target.clientOrgId,
      contextLabel: `release_propose_target:${target.id}`,
    });
  } else {
    target = await ensureDefaultStagingTarget({
      actor: input.actor,
      projectId: project.id,
    });
  }

  if (target.environment === "production" && !target.enabled) {
    throw new ReleasePipelineError(
      "Production deployment is disabled until an authorized production target is enabled by an administrator.",
      403
    );
  }

  // Deterministic check summary & DB migration assessment before approval
  const dbState = await getProjectDevDatabaseState({
    actor: input.actor,
    projectId: project.id,
  });
  const pendingMigs = dbState.migrations.filter(
    (m) => m.status !== "applied" && m.status !== "rolled_back"
  );
  const destructivePending = pendingMigs.filter((m) =>
    m.destructiveOps.some((o) => o.severity === "high" || o.severity === "medium")
  );
  const snapshotCheck = verifyDevSnapshotIntegrity(
    dbState.devDb?.lastSnapshotPath ?? null
  );

  const prevHealthyRes = await dbQuery<{ id: string }>(
    `SELECT id FROM coding_releases
     WHERE project_id = $1 AND target_id = $2 AND environment = $3 AND pipeline_stage = 'deployed'
     ORDER BY created_at DESC LIMIT 1`,
    [project.id, target.id, target.environment]
  );

  const approvedConfigSha256 = stableSha256(target.approvedConfig);
  const payloadDigestSha256 = stableSha256({
    projectId: project.id,
    clientOrgId: project.clientOrgId,
    deliveryPackageId: pkgRow.id,
    gitCommitSha: pkgRow.git_commit_sha,
    artifactSha256: pkgRow.package_sha256,
    targetId: target.id,
    environment: target.environment,
    approvedConfigSha256,
  });

  const checks = {
    secretScanStatus: jobRes.job.secretScanStatus,
    evidenceValid: jobRes.job.evidenceValid,
    testTamperDetected: jobRes.job.testTamperDetected,
    reproducibleBuildVerified: pkgReproVerified,
    sandboxBuildRan: jobRes.job.executionEvidence.sandboxExecutionEnabled,
    pendingMigrationsCount: pendingMigs.length,
    checkedAt: new Date().toISOString(),
  };

  const migrationPlan = {
    devDbName: dbState.devDb?.dbName ?? null,
    pendingMigrations: pendingMigs.map((m) => ({
      id: m.id,
      version: m.version,
      title: m.title,
      dryRunPassed: m.dryRunPassed,
      reversibility: m.reversibilityAssessment,
      destructiveOps: m.destructiveOps,
    })),
    hasDestructivePending: destructivePending.length > 0,
    requiresBackupVerification:
      destructivePending.length > 0 ||
      (target.environment === "production" && pendingMigs.length > 0),
    backupVerified: snapshotCheck.verified,
    backupSnapshotPath: dbState.devDb?.lastSnapshotPath ?? null,
    backupSnapshotSha256: snapshotCheck.snapshotSha256,
    backupDetail: snapshotCheck.detail,
  };

  const releaseId = `crel_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const initialLogs = boundLogs([
    `Proposed release ${releaseId} for project ${project.id} (${project.clientOrgId})`,
    `Pinned Git commit ${pkgRow.git_commit_sha} | Archive SHA-256 ${pkgRow.package_sha256.slice(0, 16)}`,
    `Target: ${target.name} (${target.environment}, ${target.providerKind})`,
    `Migration gate: ${pendingMigs.length} pending, destructive=${destructivePending.length}, backupVerified=${snapshotCheck.verified}`,
  ]);

  const inserted = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `INSERT INTO coding_releases (
      id, project_id, client_org_id, job_id, delivery_package_id, target_id,
      environment, git_commit_sha, artifact_sha256, approved_config_sha256,
      payload_digest_sha256, requested_by, previous_healthy_release_id,
      pipeline_stage, checks_json, migration_plan_json, bounded_logs_json
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'awaiting_approval',$14::jsonb,$15::jsonb,$16::jsonb)
    RETURNING *`,
    [
      releaseId,
      project.id,
      project.clientOrgId,
      jobRes.job.id,
      pkgRow.id,
      target.id,
      target.environment,
      pkgRow.git_commit_sha,
      pkgRow.package_sha256,
      approvedConfigSha256,
      payloadDigestSha256,
      input.actor.id,
      prevHealthyRes.rows[0]?.id ?? null,
      JSON.stringify(checks),
      JSON.stringify(migrationPlan),
      JSON.stringify(initialLogs),
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "deployment.release_propose",
    resourceType: "coding_release",
    resourceId: releaseId,
    decision: "allow",
    reason: `Proposed ${target.environment} release ${releaseId} at commit ${pkgRow.git_commit_sha.slice(0, 8)} awaiting explicit approval.`,
    metadata: {
      projectId: project.id,
      clientOrgId: project.clientOrgId,
      environment: target.environment,
      payloadDigestSha256,
    },
  });

  return mapReleaseRow(inserted.rows[0]);
}

export async function approveAndExecuteRelease(input: {
  actor: AuthenticatedEmployee;
  releaseId: string;
  decision: "approved" | "rejected";
  approveDestructiveMigrations?: boolean;
}): Promise<CodingReleaseRecord> {
  await ensureDatabaseSchema();
  const startedAt = Date.now();

  // Immediately recheck authenticated employee state from server database
  const freshActor = await getActiveEmployeeById(input.actor.id);
  if (!freshActor) {
    throw new ReleasePipelineError(
      "Execution blocked: authenticated employee is missing or deactivated.",
      403
    );
  }

  const relRes = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `SELECT * FROM coding_releases WHERE id = $1`,
    [input.releaseId]
  );
  const relRow = relRes.rows[0];
  if (!relRow) {
    throw new ReleasePipelineError("Release record not found.", 404);
  }

  const projAuth = await getAuthorizedProject(freshActor, relRow.project_id, "write");
  if (!projAuth.ok) {
    throw new ReleasePipelineError(projAuth.error, projAuth.status);
  }
  const project = projAuth.data.project;

  await assertSameProjectAndClientBoundary({
    actor: freshActor,
    expectedProjectId: project.id,
    expectedClientOrgId:
      project.organizationType === "client" ? project.clientOrgId : null,
    suppliedProjectId: relRow.project_id,
    suppliedClientOrgId: relRow.client_org_id,
    contextLabel: `release_execute:${relRow.id}`,
  });

  if (relRow.pipeline_stage !== "awaiting_approval" && relRow.pipeline_stage !== "approved") {
    throw new ReleasePipelineError(
      `Release cannot be executed from stage "${relRow.pipeline_stage}".`,
      409
    );
  }

  const logs = [...(Array.isArray(relRow.bounded_logs_json) ? relRow.bounded_logs_json : [])];

  if (input.decision === "rejected") {
    logs.push(`Release rejected by ${freshActor.id} (${freshActor.role}).`);
    const rej = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
      `UPDATE coding_releases
       SET pipeline_stage = 'rejected',
           approved_by = $2,
           approved_at = NOW(),
           bounded_logs_json = $3::jsonb,
           updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [relRow.id, freshActor.id, JSON.stringify(boundLogs(logs))]
    );
    await recordAuditEvent({
      actorId: freshActor.id,
      actorRole: freshActor.role,
      action: "deployment.release_reject",
      resourceType: "coding_release",
      resourceId: relRow.id,
      decision: "deny",
      reason: `Release ${relRow.id} rejected before deployment.`,
    });
    return mapReleaseRow(rej.rows[0]);
  }

  // Production requires admin + enabled authorized production target
  const targetRes = await dbQuery<
    Parameters<typeof mapTargetRow>[0] & {
      encrypted_credential: string | null;
      key_iv: string | null;
      key_tag: string | null;
    }
  >(`SELECT * FROM deployment_targets WHERE id = $1`, [relRow.target_id]);
  const targetRow = targetRes.rows[0];
  if (!targetRow) {
    throw new ReleasePipelineError("Bound deployment target no longer exists.", 404);
  }
  const target = mapTargetRow(targetRow);

  if (relRow.environment === "production") {
    if (freshActor.role !== "admin") {
      throw new ReleasePipelineError(
        "Production release requires administrator approval and execution privilege.",
        403
      );
    }
    if (!target.enabled) {
      throw new ReleasePipelineError(
        "Production deployment is disabled because target is not enabled/authorized.",
        403
      );
    }
  } else if (!target.enabled) {
    throw new ReleasePipelineError("Target deployment environment is currently disabled.", 409);
  }

  // Deterministic pipeline check: verify artifact commit, tarball SHA-256, and config digest unchanged!
  const pkgRes = await dbQuery<{
    id: string;
    git_commit_sha: string;
    package_rel_path: string;
    package_sha256: string;
    status: string;
  }>(`SELECT * FROM coding_delivery_packages WHERE id = $1`, [
    relRow.delivery_package_id,
  ]);
  const pkgRow = pkgRes.rows[0];
  if (!pkgRow) {
    throw new ReleasePipelineError("Reviewed delivery package not found.", 404);
  }
  const absTar = resolveDeliveryPackageAbsPath(project.id, pkgRow.package_rel_path);
  if (!fs.existsSync(absTar)) {
    throw new ReleasePipelineError("Reviewed delivery tarball missing on disk.", 404);
  }
  const diskSha = crypto.createHash("sha256").update(fs.readFileSync(absTar)).digest("hex");
  const expectedConfigSha = stableSha256(target.approvedConfig);
  const expectedPayloadDigest = stableSha256({
    projectId: project.id,
    clientOrgId: project.clientOrgId,
    deliveryPackageId: pkgRow.id,
    gitCommitSha: pkgRow.git_commit_sha,
    artifactSha256: diskSha,
    targetId: target.id,
    environment: target.environment,
    approvedConfigSha256: expectedConfigSha,
  });

  if (
    pkgRow.git_commit_sha !== relRow.git_commit_sha ||
    diskSha !== relRow.artifact_sha256 ||
    expectedPayloadDigest !== relRow.payload_digest_sha256
  ) {
    logs.push(
      `BLOCKED: Artifact or commit changed after review (expected=${relRow.git_commit_sha.slice(
        0,
        8
      )}/${relRow.artifact_sha256.slice(0, 8)}, actual=${pkgRow.git_commit_sha.slice(
        0,
        8
      )}/${diskSha.slice(0, 8)}).`
    );
    await dbQuery(
      `UPDATE coding_releases
       SET pipeline_stage = 'blocked',
           alert_level = 'critical',
           alert_message = 'Artifact/revision mismatch against reviewed approval digest.',
           bounded_logs_json = $2::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [relRow.id, JSON.stringify(boundLogs(logs))]
    );
    throw new ReleasePipelineError(
      "Refusing deployment: reviewed revision or artifact SHA-256 no longer matches approved payload digest.",
      409
    );
  }

  // Step: Approve -> Validate & Apply DB Migrations (14D)
  const dbState = await getProjectDevDatabaseState({
    actor: freshActor,
    projectId: project.id,
  });
  const pendingMigs = dbState.migrations.filter(
    (m) => m.status !== "applied" && m.status !== "rolled_back"
  );
  const destructivePending = pendingMigs.filter((m) =>
    m.destructiveOps.some((o) => o.severity === "high" || o.severity === "medium")
  );
  const needsBackupVerification =
    destructivePending.length > 0 ||
    (relRow.environment === "production" && pendingMigs.length > 0);
  const snapCheck = verifyDevSnapshotIntegrity(dbState.devDb?.lastSnapshotPath ?? null);

  if (needsBackupVerification && !snapCheck.verified) {
    throw new ReleasePipelineError(
      `Verified database backup required before risky or production migration (${snapCheck.detail}).`,
      409,
      { requiresVerifiedBackup: true }
    );
  }
  if (destructivePending.length > 0 && input.approveDestructiveMigrations !== true) {
    throw new ReleasePipelineError(
      `Explicit destructive migration approval is required for: ${destructivePending
        .map((m) => `v${m.version} (${m.reversibilityAssessment})`)
        .join(", ")}.`,
      409,
      { requiresDestructiveMigrationApproval: true, destructivePending }
    );
  }

  for (const mig of pendingMigs) {
    if (!mig.dryRunPassed) {
      logs.push(`Validating migration v${mig.version} on disposable staging scratch DB...`);
      const dry = await dryRunProjectMigration({
        actor: freshActor,
        projectId: project.id,
        migrationId: mig.id,
      });
      if (!dry.dryRunPassed) {
        logs.push(`FAILED staging migration dry-run v${mig.version}: ${dry.errorMessage}`);
        await dbQuery(
          `UPDATE coding_releases
           SET pipeline_stage = 'failed',
               alert_level = 'critical',
               alert_message = $2,
               bounded_logs_json = $3::jsonb,
               updated_at = NOW()
           WHERE id = $1`,
          [relRow.id, `Staging dry-run failed on v${mig.version}`, JSON.stringify(boundLogs(logs))]
        );
        throw new ReleasePipelineError(
          `Migration v${mig.version} failed staging validation: ${dry.errorMessage}`,
          409
        );
      }
    }
    const applied = await applyProjectMigration({
      actor: freshActor,
      projectId: project.id,
      migrationId: mig.id,
      allowDestructiveOverride: input.approveDestructiveMigrations === true,
    });
    logs.push(
      `Applied migration v${applied.version} ("${applied.title}", ${applied.reversibilityAssessment}).`
    );
  }

  await dbQuery(
    `UPDATE coding_releases
     SET pipeline_stage = 'deploying',
         approved_by = $2,
         approved_at = NOW(),
         executed_by = $2,
         executed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [relRow.id, freshActor.id]
  );

  const provider = getDeploymentProvider(target.providerKind);
  const credentialToken = decryptTargetCredential(targetRow);
  const deployRes = await provider.deployArtifact({
    releaseId: relRow.id,
    projectId: project.id,
    clientOrgId: project.clientOrgId,
    targetId: target.id,
    environment: relRow.environment,
    packageAbsPath: absTar,
    expectedCommitSha: relRow.git_commit_sha,
    expectedArtifactSha256: relRow.artifact_sha256,
    approvedConfig: target.approvedConfig,
    endpointUrl: target.endpointUrl,
    credentialToken,
  });
  logs.push(...deployRes.logs);

  if (!deployRes.ok) {
    await dbQuery(
      `UPDATE coding_releases
       SET pipeline_stage = 'failed',
           alert_level = 'critical',
           alert_message = $2,
           bounded_logs_json = $3::jsonb,
           elapsed_ms = $4,
           updated_at = NOW()
       WHERE id = $1`,
      [
        relRow.id,
        deployRes.error ?? "Deployment execution failed.",
        JSON.stringify(boundLogs(logs)),
        Date.now() - startedAt,
      ]
    );
    throw new ReleasePipelineError(deployRes.error || "Deployment failed.", 502);
  }

  // Stop any older running staging release on this target before smoke check confirms replacement
  if (relRow.previous_healthy_release_id && relRow.previous_healthy_release_id !== relRow.id) {
    logs.push(
      `Previous healthy release on target: ${relRow.previous_healthy_release_id}`
    );
  }

  const smoke = await provider.smokeTest(deployRes.handle);
  logs.push(smoke.detail);
  const runtimeStatus = await provider.getStatus(deployRes.handle);
  const elapsedMs = Date.now() - startedAt;

  if (!smoke.passed) {
    await provider.stop(deployRes.handle).catch(() => undefined);
    const recoveryNote = {
      applicationRollbackRecommended: Boolean(relRow.previous_healthy_release_id),
      databaseRecoveryRequired: pendingMigs.length > 0 && destructivePending.length > 0,
      detail:
        pendingMigs.length > 0
          ? "Smoke test failed after migrations ran; inspect recovery instructions before re-applying or restoring snapshot."
          : "Smoke test failed prior to live traffic cutover; safe to re-activate previous release.",
    };
    const failUpd = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
      `UPDATE coding_releases
       SET pipeline_stage = 'failed',
           smoke_test_json = $2::jsonb,
           runtime_status_json = $3::jsonb,
           recovery_evidence_json = $4::jsonb,
           bounded_logs_json = $5::jsonb,
           alert_level = 'critical',
           alert_message = $6,
           elapsed_ms = $7,
           updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        relRow.id,
        JSON.stringify(smoke),
        JSON.stringify(runtimeStatus),
        JSON.stringify(recoveryNote),
        JSON.stringify(boundLogs(logs)),
        smoke.detail,
        elapsedMs,
      ]
    );
    await recordAuditEvent({
      actorId: freshActor.id,
      actorRole: freshActor.role,
      action: "deployment.release_failed_smoke",
      resourceType: "coding_release",
      resourceId: relRow.id,
      decision: "deny",
      reason: smoke.detail,
    });
    return mapReleaseRow(failUpd.rows[0]);
  }

  const finalUpd = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `UPDATE coding_releases
     SET pipeline_stage = 'deployed',
         smoke_test_json = $2::jsonb,
         runtime_status_json = $3::jsonb,
         bounded_logs_json = $4::jsonb,
         alert_level = 'none',
         alert_message = NULL,
         elapsed_ms = $5,
         updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [
      relRow.id,
      JSON.stringify(smoke),
      JSON.stringify(runtimeStatus),
      JSON.stringify(boundLogs(logs)),
      elapsedMs,
    ]
  );

  await recordAuditEvent({
    actorId: freshActor.id,
    actorRole: freshActor.role,
    action: "deployment.release_deployed",
    resourceType: "coding_release",
    resourceId: relRow.id,
    decision: "allow",
    reason: `Deployed ${relRow.environment} release ${relRow.id} at commit ${relRow.git_commit_sha.slice(
      0,
      8
    )} with smoke test passed (${elapsedMs}ms).`,
    metadata: {
      projectId: project.id,
      clientOrgId: project.clientOrgId,
      targetId: target.id,
      requestedBy: relRow.requested_by,
      approvedBy: freshActor.id,
      executedBy: freshActor.id,
      elapsedMs,
    },
  });

  return mapReleaseRow(finalUpd.rows[0]);
}

export async function stopOrRollbackRelease(input: {
  actor: AuthenticatedEmployee;
  releaseId: string;
  mode: "stop" | "rollback";
  targetPreviousReleaseId?: string;
}): Promise<{
  release: CodingReleaseRecord;
  restoredRelease?: CodingReleaseRecord;
}> {
  await ensureDatabaseSchema();
  const freshActor = await getActiveEmployeeById(input.actor.id);
  if (!freshActor) {
    throw new ReleasePipelineError("Actor is missing or inactive.", 403);
  }

  const relRes = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `SELECT * FROM coding_releases WHERE id = $1`,
    [input.releaseId]
  );
  const relRow = relRes.rows[0];
  if (!relRow) {
    throw new ReleasePipelineError("Release record not found.", 404);
  }

  const projAuth = await getAuthorizedProject(freshActor, relRow.project_id, "write");
  if (!projAuth.ok) {
    throw new ReleasePipelineError(projAuth.error, projAuth.status);
  }
  if (relRow.environment === "production" && freshActor.role !== "admin") {
    throw new ReleasePipelineError(
      "Only administrators may stop or roll back a production release.",
      403
    );
  }

  const targetRes = await dbQuery<Parameters<typeof mapTargetRow>[0]>(
    `SELECT * FROM deployment_targets WHERE id = $1`,
    [relRow.target_id]
  );
  const target = mapTargetRow(targetRes.rows[0]);
  const provider = getDeploymentProvider(target.providerKind);
  const stopRes = await provider.stop({
    releaseId: relRow.id,
    projectId: relRow.project_id,
    clientOrgId: relRow.client_org_id,
    targetId: relRow.target_id,
    environment: relRow.environment,
    providerKind: target.providerKind,
    deployDir: null,
    listenUrl: target.endpointUrl,
    healthPath: target.approvedConfig.healthPath,
    expectedCommitSha: relRow.git_commit_sha,
    expectedArtifactSha256: relRow.artifact_sha256,
  });

  const logs = [...(Array.isArray(relRow.bounded_logs_json) ? relRow.bounded_logs_json : [])];
  logs.push(`${input.mode.toUpperCase()} requested by ${freshActor.id}: ${stopRes.detail}`);

  if (input.mode === "stop") {
    const stopped = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
      `UPDATE coding_releases
       SET pipeline_stage = 'stopped',
           stopped_by = $2,
           stopped_at = NOW(),
           runtime_status_json = jsonb_build_object('alive', false, 'detail', $3::text),
           bounded_logs_json = $4::jsonb,
           updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [relRow.id, freshActor.id, stopRes.detail, JSON.stringify(boundLogs(logs))]
    );
    await recordAuditEvent({
      actorId: freshActor.id,
      actorRole: freshActor.role,
      action: "deployment.release_stop",
      resourceType: "coding_release",
      resourceId: relRow.id,
      decision: "allow",
      reason: `Stopped release ${relRow.id}.`,
    });
    return { release: mapReleaseRow(stopped.rows[0]) };
  }

  // Application rollback -> find prior healthy release strictly in same project/client/environment
  const prevId = input.targetPreviousReleaseId?.trim() || relRow.previous_healthy_release_id;
  if (!prevId) {
    throw new ReleasePipelineError(
      "No previous healthy release exists to roll back to.",
      409
    );
  }
  const prevRes = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `SELECT * FROM coding_releases WHERE id = $1 AND project_id = $2 AND client_org_id = $3 AND environment = $4`,
    [prevId, relRow.project_id, relRow.client_org_id, relRow.environment]
  );
  const prevRow = prevRes.rows[0];
  if (!prevRow) {
    throw new ReleasePipelineError("Previous release target not found in project scope.", 404);
  }

  const prevPkgRes = await dbQuery<{ package_rel_path: string; package_sha256: string }>(
    `SELECT package_rel_path, package_sha256 FROM coding_delivery_packages WHERE id = $1`,
    [prevRow.delivery_package_id]
  );
  if (!prevPkgRes.rows[0]) {
    throw new ReleasePipelineError("Previous release delivery archive missing.", 404);
  }
  const prevTarAbs = resolveDeliveryPackageAbsPath(
    relRow.project_id,
    prevPkgRes.rows[0].package_rel_path
  );

  // Distinguish application rollback from database recovery (14D)
  const dbState = await getProjectDevDatabaseState({
    actor: freshActor,
    projectId: relRow.project_id,
  });
  const baselineTime = prevRow.executed_at
    ? new Date(prevRow.executed_at).getTime()
    : 0;
  const forwardMigs = dbState.migrations.filter(
    (m) =>
      m.status === "applied" &&
      m.appliedAt &&
      new Date(m.appliedAt).getTime() >= baselineTime
  );
  const unsafeMigs = forwardMigs.filter(
    (m) => m.reversibilityAssessment !== "safely_reversible" || !m.sqlDown
  );

  const recoveryEvidence = {
    applicationRollbackAttempted: true,
    applicationRollbackSucceeded: false,
    databaseRecoveryRequired: forwardMigs.length > 0,
    databaseRollbackUnsafeOrIncomplete: unsafeMigs.length > 0,
    forwardMigrationsSincePreviousRelease: forwardMigs.map((m) => ({
      id: m.id,
      version: m.version,
      title: m.title,
      reversibilityAssessment: m.reversibilityAssessment,
      hasSqlDown: Boolean(m.sqlDown),
    })),
    preservedSnapshotPath: dbState.devDb?.lastSnapshotPath ?? null,
    note:
      unsafeMigs.length > 0
        ? `Application binary/code rolled back to release ${prevRow.id}, BUT database has irreversible/risky schema changes (${unsafeMigs
            .map((m) => `v${m.version}`)
            .join(", ")}). Restore DB snapshot separately via Dev DB Snapshot & Recovery rather than blind SQL rollback.`
        : forwardMigs.length > 0
        ? `Application rolled back to ${prevRow.id}; reversible schema migrations (${forwardMigs
            .map((m) => `v${m.version}`)
            .join(", ")}) remain applied until operator triggers explicit DB rollback/restore.`
        : `Clean application rollback to release ${prevRow.id} with zero schema drift.`,
    recordedAt: new Date().toISOString(),
  };

  const redeploy = await provider.deployArtifact({
    releaseId: prevRow.id,
    projectId: prevRow.project_id,
    clientOrgId: prevRow.client_org_id,
    targetId: target.id,
    environment: prevRow.environment,
    packageAbsPath: prevTarAbs,
    expectedCommitSha: prevRow.git_commit_sha,
    expectedArtifactSha256: prevRow.artifact_sha256,
    approvedConfig: target.approvedConfig,
    endpointUrl: target.endpointUrl,
  });

  if (!redeploy.ok) {
    throw new ReleasePipelineError(
      `Rollback artifact redeploy failed: ${redeploy.error}`,
      502
    );
  }
  const prevSmoke = await provider.smokeTest(redeploy.handle);
  recoveryEvidence.applicationRollbackSucceeded = prevSmoke.passed;
  logs.push(recoveryEvidence.note, prevSmoke.detail);

  const rolledOut = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `UPDATE coding_releases
     SET pipeline_stage = 'rolled_back',
         stopped_by = $2,
         stopped_at = NOW(),
         recovery_evidence_json = $3::jsonb,
         bounded_logs_json = $4::jsonb,
         alert_level = $5,
         alert_message = $6,
         updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [
      relRow.id,
      freshActor.id,
      JSON.stringify(recoveryEvidence),
      JSON.stringify(boundLogs(logs)),
      unsafeMigs.length > 0 ? "warning" : "none",
      unsafeMigs.length > 0 ? recoveryEvidence.note : null,
    ]
  );

  const restoredUpdated = await dbQuery<Parameters<typeof mapReleaseRow>[0]>(
    `UPDATE coding_releases
     SET pipeline_stage = 'deployed',
         rolled_back_from_release_id = $2,
         smoke_test_json = $3::jsonb,
         recovery_evidence_json = $4::jsonb,
         updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [
      prevRow.id,
      relRow.id,
      JSON.stringify(prevSmoke),
      JSON.stringify(recoveryEvidence),
    ]
  );

  await recordAuditEvent({
    actorId: freshActor.id,
    actorRole: freshActor.role,
    action: "deployment.release_rollback",
    resourceType: "coding_release",
    resourceId: relRow.id,
    decision: "allow",
    reason: recoveryEvidence.note,
    metadata: {
      rolledBackFrom: relRow.id,
      restoredReleaseId: prevRow.id,
      databaseRecoveryRequired: recoveryEvidence.databaseRecoveryRequired,
      databaseRollbackUnsafeOrIncomplete: recoveryEvidence.databaseRollbackUnsafeOrIncomplete,
    },
  });

  return {
    release: mapReleaseRow(rolledOut.rows[0]),
    restoredRelease: mapReleaseRow(restoredUpdated.rows[0]),
  };
}
