import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import * as tar from "tar";
import ts from "typescript";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { listBrowserVerificationsForJob } from "./browserVerifier";
import { getAuthorizedCodingJob } from "./codingRepo";
import { getProjectDevDatabaseState } from "./devDatabase";
import { scanWorkspaceAndDiffForSecrets } from "./gitDelivery";
import { assertSameProjectAndClientBoundary } from "./projectIsolation";
import { getSandboxProvider } from "./sandbox/dockerVmSandbox";
import {
  auditWorkspaceDependenciesAndLicenses,
  DEPENDENCY_AUDIT_DISCLAIMER,
  listProjectDependencyAudits,
} from "./secretsAndDeps";
import { resolveWorkspaceAbsoluteRoot } from "./workspace";

export class DeliveryPackageError extends Error {
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DeliveryPackageError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface DeliveryManifestFileEntry {
  path: string;
  sha256: string;
  bytes: number;
}

export interface DeliveryPackageManifest {
  packageId: string;
  projectId: string;
  projectName: string;
  clientOrgId: string;
  clientOrgName: string;
  jobId: string;
  gitCommitSha: string;
  branchName: string;
  generatedAt: string;
  runtimeRequirements: {
    nodeEngine: string;
    packageManagerLockfiles: string[];
    database: string;
  };
  architectureSummary: string;
  envVarNames: string[];
  migrations: Array<{
    path: string;
    checksumSha256: string;
    reversibility?: string;
    status?: string;
  }>;
  acceptanceCriteria: Array<{
    id: string;
    criterion: string;
    verificationMethod: string;
    status: string;
    evidenceNote?: string;
  }>;
  browserVerificationSummary: Array<{
    id: string;
    journeyName: string;
    testedCommit: string;
    status: string;
    evidenceValid: boolean;
  }>;
  dependencyInventory: Array<{
    packageName: string;
    versionSpec: string;
    license: string;
    classification: string;
  }>;
  dependencyDisclaimer: string;
  knownLimitations: string[];
  setupInstructions: string[];
  operatingAndRecoveryInstructions: string[];
  files: DeliveryManifestFileEntry[];
}

export interface DeliveryPackageRecord {
  id: string;
  jobId: string;
  projectId: string;
  clientOrgId: string;
  ownerId: string;
  gitCommitSha: string;
  branchName: string;
  packageRelPath: string;
  packageSha256: string;
  packageBytes: number;
  lockfilePresent: boolean;
  runtimeRequirements: DeliveryPackageManifest["runtimeRequirements"];
  manifest: DeliveryPackageManifest;
  reproducibleBuildVerified: boolean;
  reproducibleBuildSummary: string;
  status: "ready" | "repro_verified" | "blocked";
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

const EXCLUDED_PACKAGE_PATH_RE =
  /(?:^|\/)(?:\.git|\.sanctiva-no-hooks|node_modules|\.next|dist|coverage|\.env(?:\.(?!example$)[^/]+)?|tests?\/private-data|__fixtures__\/private)\b|\.(?:gguf|bin|safetensors|pem|key|p12|sqlite|db)$/i;

const ENV_NAME_RE = /\bprocess\.env\.([A-Z][A-Z0-9_]{1,60})\b/g;

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapPackageRow(row: {
  id: string;
  job_id: string;
  project_id: string;
  client_org_id: string;
  owner_id: string;
  git_commit_sha: string;
  branch_name: string;
  package_rel_path: string;
  package_sha256: string;
  package_bytes: string | number;
  lockfile_present: boolean;
  runtime_requirements_json: DeliveryPackageManifest["runtimeRequirements"];
  manifest_json: DeliveryPackageManifest;
  reproducible_build_verified: boolean;
  reproducible_build_summary: string;
  status: DeliveryPackageRecord["status"];
  expires_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}): DeliveryPackageRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    projectId: row.project_id,
    clientOrgId: row.client_org_id,
    ownerId: row.owner_id,
    gitCommitSha: row.git_commit_sha,
    branchName: row.branch_name,
    packageRelPath: row.package_rel_path,
    packageSha256: row.package_sha256,
    packageBytes: Number(row.package_bytes),
    lockfilePresent: Boolean(row.lockfile_present),
    runtimeRequirements: row.runtime_requirements_json,
    manifest: row.manifest_json,
    reproducibleBuildVerified: Boolean(row.reproducible_build_verified),
    reproducibleBuildSummary: row.reproducible_build_summary,
    status: row.status,
    expiresAt: toIso(row.expires_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function runGitSafe(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "production" },
    encoding: "utf-8",
    timeout: 10_000,
  }).trim();
}

export function resolveDeliveryPackageAbsPath(
  projectId: string,
  packageRelPath: string
): string {
  const packagesRoot = path.resolve(process.cwd(), "data", "delivery-packages");
  fs.mkdirSync(packagesRoot, { recursive: true });
  const realBase = fs.realpathSync(packagesRoot);
  const abs = path.resolve(process.cwd(), packageRelPath);
  const projPrefix = path.join(realBase, projectId) + path.sep;
  if (!abs.startsWith(projPrefix)) {
    throw new DeliveryPackageError(
      "Delivery package path escapes authorized project package storage.",
      403
    );
  }
  return abs;
}

/**
 * Verifies reproducibility of an existing delivery tarball by extracting into a
 * fresh isolated temp directory, validating checksums, checking TypeScript AST/transpile
 * without executing generated code on the host, and confirming identical source-tree digest.
 */
export async function rebuildAndVerifyDeliveryPackage(input: {
  actor: AuthenticatedEmployee;
  packageId: string;
}): Promise<DeliveryPackageRecord> {
  await ensureDatabaseSchema();
  const res = await dbQuery<Parameters<typeof mapPackageRow>[0]>(
    `SELECT * FROM coding_delivery_packages WHERE id = $1`,
    [input.packageId]
  );
  const row = res.rows[0];
  if (!row) {
    throw new DeliveryPackageError("Delivery package not found.", 404);
  }

  const projAuth = await getAuthorizedProject(input.actor, row.project_id, "write");
  if (!projAuth.ok) {
    throw new DeliveryPackageError(projAuth.error, projAuth.status);
  }
  await assertSameProjectAndClientBoundary({
    actor: input.actor,
    expectedProjectId: projAuth.data.project.id,
    expectedClientOrgId:
      projAuth.data.project.organizationType === "client"
        ? projAuth.data.project.clientOrgId
        : null,
    suppliedProjectId: row.project_id,
    suppliedClientOrgId: row.client_org_id,
    contextLabel: `delivery_package_rebuild:${row.id}`,
  });

  const absTar = resolveDeliveryPackageAbsPath(row.project_id, row.package_rel_path);
  if (!fs.existsSync(absTar)) {
    throw new DeliveryPackageError("Delivery archive file missing on disk.", 404);
  }

  const tarBytes = fs.readFileSync(absTar);
  const actualSha = crypto.createHash("sha256").update(tarBytes).digest("hex");
  if (actualSha !== row.package_sha256) {
    await dbQuery(
      `UPDATE coding_delivery_packages
       SET status = 'blocked',
           reproducible_build_verified = FALSE,
           reproducible_build_summary = 'Archive SHA-256 mismatch detected during verification.',
           updated_at = NOW()
       WHERE id = $1`,
      [row.id]
    );
    throw new DeliveryPackageError(
      "Delivery archive SHA-256 checksum mismatch; artifact tampering suspected.",
      409
    );
  }

  const tempExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), "sanctiva-repro-"));
  let verified = false;
  let summary = "";

  try {
    let badLink = false;
    await tar.t({
      file: absTar,
      onentry: (entry) => {
        if (entry.type === "SymbolicLink" || entry.type === "Link") {
          badLink = true;
        }
      },
    });
    if (badLink) {
      throw new DeliveryPackageError(
        "Delivery archive contains prohibited symlink entry.",
        400
      );
    }
    await tar.x({
      file: absTar,
      cwd: tempExtractDir,
      preserveOwner: false,
      preservePaths: false,
      unlink: true,
    });

    const manifestFiles = row.manifest_json?.files ?? [];
    let tsCheckedCount = 0;
    const syntaxErrors: string[] = [];

    for (const mf of manifestFiles) {
      const targetPath = path.resolve(tempExtractDir, mf.path);
      if (!targetPath.startsWith(tempExtractDir + path.sep) || !fs.existsSync(targetPath)) {
        throw new DeliveryPackageError(
          `Extracted archive missing declared file "${mf.path}".`,
          409
        );
      }
      const buf = fs.readFileSync(targetPath);
      const digest = crypto.createHash("sha256").update(buf).digest("hex");
      if (digest !== mf.sha256) {
        throw new DeliveryPackageError(
          `File hash mismatch in extracted package for "${mf.path}".`,
          409
        );
      }
      if (/\.(?:ts|tsx)$/i.test(mf.path)) {
        const text = buf.toString("utf-8");
        const transpiled = ts.transpileModule(text, {
          fileName: mf.path,
          reportDiagnostics: true,
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX,
          },
        });
        tsCheckedCount += 1;
        for (const diag of transpiled.diagnostics ?? []) {
          if (diag.category === ts.DiagnosticCategory.Error) {
            syntaxErrors.push(
              `${mf.path}: ${ts.flattenDiagnosticMessageText(diag.messageText, " ")}`
            );
          }
        }
      }
    }

    if (syntaxErrors.length > 0) {
      verified = false;
      summary = `Extracted source failed TypeScript syntax transpile check: ${syntaxErrors
        .slice(0, 3)
        .join("; ")}`;
    } else {
      const sbxCaps = await getSandboxProvider().probeCapabilities();
      verified = true;
      summary = sbxCaps.strongIsolation
        ? `Extracted ${manifestFiles.length} files cleanly (SHA-256 verified), transpiled ${tsCheckedCount} TS/TSX modules cleanly; strong container sandbox available.`
        : `Reproducible source & manifest verified: ${manifestFiles.length} tracked files extracted from exact tarball (SHA-256 ${actualSha.slice(
            0,
            12
          )}), ${tsCheckedCount} TS/TSX modules transpiled with 0 syntax errors (host container execution disabled fail-closed).`;
    }
  } finally {
    fs.rmSync(tempExtractDir, { recursive: true, force: true });
  }

  const nextStatus: DeliveryPackageRecord["status"] = verified ? "repro_verified" : "blocked";
  const updated = await dbQuery<Parameters<typeof mapPackageRow>[0]>(
    `UPDATE coding_delivery_packages
     SET reproducible_build_verified = $2,
         reproducible_build_summary = $3,
         status = $4,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [row.id, verified, summary, nextStatus]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coding.delivery_package_rebuild",
    resourceType: "coding_delivery_package",
    resourceId: row.id,
    decision: verified ? "allow" : "deny",
    reason: summary,
    metadata: {
      projectId: row.project_id,
      clientOrgId: row.client_org_id,
      gitCommitSha: row.git_commit_sha,
      packageSha256: row.package_sha256,
    },
  });

  return mapPackageRow(updated.rows[0]);
}

export async function createDeliveryPackage(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  verifyRebuild?: boolean;
}): Promise<DeliveryPackageRecord> {
  await ensureDatabaseSchema();
  const jobRes = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!jobRes.ok) {
    throw new DeliveryPackageError(jobRes.error, jobRes.status);
  }
  if (!jobRes.workspace) {
    throw new DeliveryPackageError(
      "Cannot build delivery package: coding job has no initialized workspace.",
      409
    );
  }

  const projAuth = await getAuthorizedProject(
    input.actor,
    jobRes.job.projectId,
    "write"
  );
  if (!projAuth.ok) {
    throw new DeliveryPackageError(projAuth.error, projAuth.status);
  }
  const project = projAuth.data.project;

  await assertSameProjectAndClientBoundary({
    actor: input.actor,
    expectedProjectId: project.id,
    expectedClientOrgId:
      project.organizationType === "client" ? project.clientOrgId : null,
    suppliedProjectId: jobRes.job.projectId,
    suppliedClientOrgId:
      project.organizationType === "client" ? jobRes.job.clientOrg : null,
    contextLabel: `delivery_package_create:${jobRes.job.id}`,
  });

  if (jobRes.job.testTamperDetected) {
    throw new DeliveryPackageError(
      "Delivery blocked: test-tampering guard flagged modified protected acceptance tests.",
      409
    );
  }
  if (
    jobRes.job.protectedReviewRequired &&
    jobRes.job.protectedReviewStatus !== "approved"
  ) {
    throw new DeliveryPackageError(
      `Delivery blocked: protected changes require human review approval (current=${jobRes.job.protectedReviewStatus}).`,
      409
    );
  }

  const wsAbs = resolveWorkspaceAbsoluteRoot(jobRes.workspace.workspaceRelPath);
  const gitCommitSha = runGitSafe(wsAbs, ["rev-parse", "HEAD"]);
  const branchName = runGitSafe(wsAbs, ["rev-parse", "--abbrev-ref", "HEAD"]);

  // Secret & artifact hygiene check before packaging
  const secretScan = scanWorkspaceAndDiffForSecrets({
    workspaceRoot: wsAbs,
    baseCommit: jobRes.job.gitRevisionStart,
  });
  if (secretScan.status === "blocked") {
    throw new DeliveryPackageError(
      `Delivery package blocked by secret/hygiene scan (${secretScan.secretFindings.length} secret finding(s), ${secretScan.prohibitedArtifactsTracked.length} prohibited artifact(s)).`,
      409,
      {
        secretFindings: secretScan.secretFindings,
        prohibitedArtifactsTracked: secretScan.prohibitedArtifactsTracked,
      }
    );
  }

  // Gather or compute dependency & license audit
  let audits = await listProjectDependencyAudits({
    actor: input.actor,
    projectId: project.id,
    jobId: jobRes.job.id,
  });
  if (audits.length === 0) {
    const freshAudit = await auditWorkspaceDependenciesAndLicenses({
      actor: input.actor,
      projectId: project.id,
      jobId: jobRes.job.id,
      workspaceRoot: wsAbs,
    });
    audits = [freshAudit];
  }
  const latestAudit = audits[0];
  if (latestAudit.status === "blocked") {
    throw new DeliveryPackageError(
      "Delivery package blocked by critical dependency/lifecycle-script finding.",
      409,
      { findings: latestAudit.findings }
    );
  }

  const trackedRaw = runGitSafe(wsAbs, ["ls-files"]);
  const trackedFiles = trackedRaw
    .split(/\r?\n/)
    .map((f) => f.trim().replace(/\\/g, "/"))
    .filter((f) => f.length > 0 && !EXCLUDED_PACKAGE_PATH_RE.test(f));

  const lockfiles = trackedFiles.filter((f) =>
    /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i.test(f)
  );

  // Extract pkg requirements + environment variable NAMES only (zero secret values!)
  let nodeEngine = ">=20.18.0";
  const envVarNamesSet = new Set<string>();
  const stagingTemp = fs.mkdtempSync(path.join(os.tmpdir(), "sanctiva-pkg-"));
  const packageId = `dpkg_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const manifestFiles: DeliveryManifestFileEntry[] = [];
  const migrationsInRepo: DeliveryPackageManifest["migrations"] = [];

  try {
    for (const relPath of trackedFiles) {
      // Materialize exact committed revision bytes cleanly via `git show <sha>:<relPath>`
      const fileBuf = execFileSync("git", ["show", `${gitCommitSha}:${relPath}`], {
        cwd: wsAbs,
        env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "production" },
        maxBuffer: 4 * 1024 * 1024,
      });

      const destAbs = path.resolve(stagingTemp, relPath);
      if (!destAbs.startsWith(stagingTemp + path.sep)) continue;
      fs.mkdirSync(path.dirname(destAbs), { recursive: true });
      fs.writeFileSync(destAbs, fileBuf);

      const digest = crypto.createHash("sha256").update(fileBuf).digest("hex");
      manifestFiles.push({ path: relPath, sha256: digest, bytes: fileBuf.length });

      const text = fileBuf.toString("utf-8");
      if (relPath === "package.json") {
        try {
          const pkgJson = JSON.parse(text) as { engines?: { node?: string } };
          if (pkgJson.engines?.node) nodeEngine = pkgJson.engines.node;
        } catch {
          // ignore
        }
      }
      if (relPath === "env.example" || relPath === ".env.example") {
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim();
          if (!t || t.startsWith("#")) continue;
          const eq = t.indexOf("=");
          if (eq > 0) {
            const k = t.slice(0, eq).trim();
            if (/^[A-Z][A-Z0-9_]+$/.test(k)) envVarNamesSet.add(k);
          }
        }
      } else {
        let m: RegExpExecArray | null;
        ENV_NAME_RE.lastIndex = 0;
        while ((m = ENV_NAME_RE.exec(text)) !== null) {
          envVarNamesSet.add(m[1]);
        }
      }
      if (/^db\/migrations\/.*\.sql$/i.test(relPath)) {
        migrationsInRepo.push({ path: relPath, checksumSha256: digest });
      }
    }

    const dbState = await getProjectDevDatabaseState({
      actor: input.actor,
      projectId: project.id,
    });
    for (const mig of dbState.migrations) {
      migrationsInRepo.push({
        path: `db_migration_v${mig.version}:${mig.title}`,
        checksumSha256: mig.checksumSha256,
        reversibility: mig.reversibilityAssessment,
        status: mig.status,
      });
    }

    const browserVerifications = await listBrowserVerificationsForJob(jobRes.job.id);

    const knownLimitations: string[] = [];
    if (!jobRes.job.executionEvidence.sandboxExecutionEnabled) {
      knownLimitations.push(
        jobRes.job.executionEvidence.sandboxBlockerReason ||
          "Container sandbox execution disabled on host; build/test commands did not run in a container."
      );
    }
    if (lockfiles.length === 0) {
      knownLimitations.push(
        "No package lockfile committed in repository; exact transitive dependency pin requires generating package-lock.json in an isolated builder."
      );
    }
    if (latestAudit.findings.length > 0) {
      knownLimitations.push(
        `Dependency scan recorded ${latestAudit.findings.length} advisory finding(s).`
      );
    }
    if (browserVerifications.length === 0) {
      knownLimitations.push("No isolated browser UI journey verification recorded for this job.");
    }

    const manifest: DeliveryPackageManifest = {
      packageId,
      projectId: project.id,
      projectName: project.name,
      clientOrgId: project.clientOrgId,
      clientOrgName: project.clientOrgName,
      jobId: jobRes.job.id,
      gitCommitSha,
      branchName,
      generatedAt: new Date().toISOString(),
      runtimeRequirements: {
        nodeEngine,
        packageManagerLockfiles: lockfiles,
        database: dbState.devDb
          ? `PostgreSQL isolated project schema (migrated v${dbState.devDb.lastMigratedVersion}, ${dbState.migrations.length} tracked migration(s))`
          : "PostgreSQL (provision isolated schema before startup)",
      },
      architectureSummary:
        jobRes.job.proposedPlan?.summary ||
        project.description ||
        `Sanctiva delivered application for ${project.clientOrgName}.`,
      envVarNames: Array.from(envVarNamesSet).sort(),
      migrations: migrationsInRepo,
      acceptanceCriteria: jobRes.job.acceptanceCriteria.map((ac) => ({
        id: ac.id,
        criterion: ac.criterion,
        verificationMethod: ac.verificationMethod,
        status: ac.status,
        evidenceNote: ac.evidenceNote,
      })),
      browserVerificationSummary: browserVerifications.map((bv) => ({
        id: bv.id,
        journeyName: bv.journeyName,
        testedCommit: bv.testedCommit,
        status: bv.status,
        evidenceValid: bv.evidenceValid,
      })),
      dependencyInventory: latestAudit.licenses.map((l) => ({
        packageName: l.packageName,
        versionSpec: l.versionSpec,
        license: l.license,
        classification: l.classification,
      })),
      dependencyDisclaimer: DEPENDENCY_AUDIT_DISCLAIMER,
      knownLimitations,
      setupInstructions: [
        `1. Checkout exact Git commit ${gitCommitSha} (branch ${branchName}) or extract this verified tarball.`,
        `2. Verify Node ${nodeEngine} and provision an isolated target PostgreSQL database with a restricted non-superuser role.`,
        `3. Configure runtime environment variables (${Array.from(envVarNamesSet).sort().join(", ") || "DATABASE_URL"}) via secret manager — never commit .env files.`,
        `4. Validate and apply SQL migrations in order (${migrationsInRepo.map((m) => m.path).join(", ") || "none"}).`,
      ],
      operatingAndRecoveryInstructions: [
        "1. Capture a verified PostgreSQL backup before applying any destructive or production schema migration.",
        "2. Application rollback switches traffic back to the prior reviewed artifact digest; schema rollback requires explicit database recovery if destructive changes ran.",
        "3. Rotate scoped secrets independently per client project; never share credentials across internal or client environments.",
      ],
      files: manifestFiles,
    };

    const reportMd = [
      `# Delivery Package Report — ${project.name}`,
      `- **Package ID:** \`${packageId}\``,
      `- **Client Boundary:** \`${project.clientOrgName}\` (\`${project.clientOrgId}\`)`,
      `- **Exact Git Commit:** \`${gitCommitSha}\` (branch \`${branchName}\`)`,
      `- **Node Requirement:** \`${nodeEngine}\``,
      `- **Lockfiles Included:** ${lockfiles.join(", ") || "none (flagged in Known Limitations)"}`,
      `- **Required Env Var Names (Values Excluded):** ${manifest.envVarNames.join(", ") || "none"}`,
      `\n## Architecture & Feature Summary\n${manifest.architectureSummary}`,
      `\n## Acceptance Criteria Results\n${
        manifest.acceptanceCriteria
          .map((c) => `- [${c.status}] ${c.criterion} (${c.verificationMethod})`)
          .join("\n") || "- None recorded"
      }`,
      `\n## Known Limitations & Unresolved Findings\n${
        knownLimitations.map((k) => `- ${k}`).join("\n") || "- None reported"
      }`,
      `\n## Dependency & License Disclaimer\n> ${DEPENDENCY_AUDIT_DISCLAIMER}`,
      `\n## Setup, Operating & Recovery Instructions\n${manifest.setupInstructions.join("\n")}\n\n${manifest.operatingAndRecoveryInstructions.join("\n")}`,
    ].join("\n");

    fs.writeFileSync(
      path.join(stagingTemp, "DELIVERY_MANIFEST.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      "utf-8"
    );
    fs.writeFileSync(
      path.join(stagingTemp, "DELIVERY_REPORT.md"),
      reportMd + "\n",
      "utf-8"
    );

    const pkgRelPath = `data/delivery-packages/${project.id}/${packageId}.tar.gz`;
    const absTarOut = resolveDeliveryPackageAbsPath(project.id, pkgRelPath);
    fs.mkdirSync(path.dirname(absTarOut), { recursive: true });

    const archiveEntries = fs.readdirSync(stagingTemp);
    await tar.c(
      {
        file: absTarOut,
        cwd: stagingTemp,
        gzip: true,
      },
      archiveEntries
    );

    const tarBuf = fs.readFileSync(absTarOut);
    const packageSha256 = crypto.createHash("sha256").update(tarBuf).digest("hex");

    const inserted = await dbQuery<Parameters<typeof mapPackageRow>[0]>(
      `INSERT INTO coding_delivery_packages (
        id, job_id, project_id, client_org_id, owner_id, git_commit_sha, branch_name,
        package_rel_path, package_sha256, package_bytes, lockfile_present,
        runtime_requirements_json, manifest_json, reproducible_build_verified,
        reproducible_build_summary, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,FALSE,'Pending rebuild verification','ready')
      RETURNING *`,
      [
        packageId,
        jobRes.job.id,
        project.id,
        project.clientOrgId,
        input.actor.id,
        gitCommitSha,
        branchName,
        pkgRelPath,
        packageSha256,
        tarBuf.length,
        lockfiles.length > 0,
        JSON.stringify(manifest.runtimeRequirements),
        JSON.stringify(manifest),
      ]
    );

    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "coding.delivery_package_create",
      resourceType: "coding_delivery_package",
      resourceId: packageId,
      decision: "allow",
      reason: `Packaged delivery bundle ${packageId} at commit ${gitCommitSha.slice(0, 8)} (${tarBuf.length} bytes, sha256=${packageSha256.slice(0, 12)}).`,
      metadata: {
        projectId: project.id,
        clientOrgId: project.clientOrgId,
        jobId: jobRes.job.id,
        gitCommitSha,
        packageSha256,
      },
    });

    const record = mapPackageRow(inserted.rows[0]);
    if (input.verifyRebuild !== false) {
      return rebuildAndVerifyDeliveryPackage({
        actor: input.actor,
        packageId: record.id,
      });
    }
    return record;
  } finally {
    fs.rmSync(stagingTemp, { recursive: true, force: true });
  }
}

export async function listDeliveryPackagesForJob(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
}): Promise<DeliveryPackageRecord[]> {
  await ensureDatabaseSchema();
  const jobRes = await getAuthorizedCodingJob(input.actor, input.jobId, "read");
  if (!jobRes.ok) {
    throw new DeliveryPackageError(jobRes.error, jobRes.status);
  }
  const res = await dbQuery<Parameters<typeof mapPackageRow>[0]>(
    `SELECT * FROM coding_delivery_packages WHERE job_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [jobRes.job.id]
  );
  return res.rows.map(mapPackageRow);
}
