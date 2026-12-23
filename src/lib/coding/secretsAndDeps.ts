import crypto from "crypto";
import fs from "fs";
import path from "path";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import {
  assertNotSanctivaProductionDbUrl,
  getDecryptedDevDbConnectionUrlForRuntime,
} from "./devDatabase";
import { assertSameProjectAndClientBoundary } from "./projectIsolation";

export class ProjectSecretError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ProjectSecretError";
    this.statusCode = statusCode;
  }
}

export type ProjectSecretScope = "dev_runtime" | "dev_db" | "integration_tool";

export interface ProjectSecretMetadata {
  id: string;
  projectId: string;
  ownerId: string;
  clientOrgId: string;
  envKey: string;
  scope: ProjectSecretScope;
  secretFingerprint: string;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyAuditFinding {
  severity: "critical" | "warning" | "info";
  category:
    | "lifecycle_script"
    | "unpinned_source"
    | "advisory_package"
    | "license_policy"
    | "missing_lockfile";
  packageName: string;
  detail: string;
}

export interface LicenseSummaryItem {
  packageName: string;
  versionSpec: string;
  license: string;
  classification: "permissive" | "weak_copyleft" | "strong_copyleft" | "unknown";
  source: "manifest" | "node_modules" | "unknown";
}

export interface DependencyAuditRecord {
  id: string;
  jobId: string | null;
  projectId: string;
  clientOrgId: string;
  status: "evidence_clean" | "warnings_found" | "blocked";
  findings: DependencyAuditFinding[];
  licenses: LicenseSummaryItem[];
  disclaimer: string;
  createdAt: string;
}

export const DEPENDENCY_AUDIT_DISCLAIMER =
  "Advisory evidence only: automated dependency, lifecycle-script, and SPDX license checks are point-in-time static heuristics over workspace manifests/lockfiles and do not guarantee absence of CVEs, transitive supply-chain risks, or legal compliance.";

const RESERVED_PLATFORM_KEYS = new Set([
  "SESSION_SECRET",
  "SANCTIVA_SESSION_SECRET",
  "SANCTIVA_DATABASE_URL",
  "PROD_DATABASE_URL",
  "OIDC_CLIENT_SECRET",
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "AUTH_MODE",
  "ALLOW_DEV_AUTH",
  "DEV_PASSWORD",
  "PGPASSWORD",
  "POSTGRES_PASSWORD",
  "SANCTIVA_GIT_REMOTE_ALLOWLIST",
  "SANCTIVA_SANDBOX_BACKEND",
  "PATH",
  "HOME",
  "USERPROFILE",
  "NODE_OPTIONS",
  "LD_PRELOAD",
]);

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function deriveSecretCipherKey(): Buffer {
  const secret = getServerConfig().auth.sessionSecret;
  return crypto
    .createHash("sha256")
    .update(`sanctiva-control-plane-project-secrets-v1:${secret}`)
    .digest();
}

function encryptSecret(plain: string): {
  encrypted: string;
  iv: string;
  tag: string;
  fingerprint: string;
} {
  const key = deriveSecretCipherKey();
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

function decryptSecret(row: {
  encrypted_value: string;
  key_iv: string;
  key_tag: string;
}): string {
  const key = deriveSecretCipherKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.key_iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(row.key_tag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(row.encrypted_value, "base64")),
    decipher.final(),
  ]);
  return plain.toString("utf-8");
}

function mapSecretRow(row: {
  id: string;
  project_id: string;
  owner_id: string;
  client_org_id: string;
  env_key: string;
  scope: ProjectSecretScope;
  secret_fingerprint: string;
  revoked_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): ProjectSecretMetadata {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerId: row.owner_id,
    clientOrgId: row.client_org_id,
    envKey: row.env_key,
    scope: row.scope,
    secretFingerprint: row.secret_fingerprint,
    revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function validateProjectEnvKey(rawKey: string): string {
  const key = rawKey.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,62}$/.test(key)) {
    throw new ProjectSecretError(
      `Invalid secret envKey "${rawKey}". Use uppercase A-Z, 0-9, and underscores.`,
      400
    );
  }
  if (key.startsWith("NEXT_PUBLIC_")) {
    throw new ProjectSecretError(
      `Secret key "${key}" cannot start with NEXT_PUBLIC_ because client UI bundles must never receive secret values.`,
      400
    );
  }
  if (key.startsWith("SANCTIVA_") || RESERVED_PLATFORM_KEYS.has(key)) {
    throw new ProjectSecretError(
      `Secret key "${key}" is reserved by the Sanctiva control plane and cannot be defined as a project secret.`,
      403
    );
  }
  return key;
}

export async function storeProjectSecretReference(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  envKey: string;
  secretValue: string;
  scope?: ProjectSecretScope;
}): Promise<ProjectSecretMetadata> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new ProjectSecretError(projAuth.error, projAuth.status);
  }

  const normalizedKey = validateProjectEnvKey(input.envKey);
  const cleanValue = input.secretValue.trim();
  if (cleanValue.length < 4 || cleanValue.length > 4096) {
    throw new ProjectSecretError(
      "Secret value must be between 4 and 4096 characters.",
      400
    );
  }

  const scope: ProjectSecretScope = input.scope ?? "dev_runtime";
  if (normalizedKey === "DATABASE_URL") {
    assertNotSanctivaProductionDbUrl(cleanValue);
    if (scope !== "dev_db") {
      throw new ProjectSecretError(
        'DATABASE_URL secret references must use scope="dev_db" and target an isolated sanctiva_dev_* database.',
        400
      );
    }
  }

  const enc = encryptSecret(cleanValue);
  const id = `psec_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

  const res = await dbQuery<{
    id: string;
    project_id: string;
    owner_id: string;
    client_org_id: string;
    env_key: string;
    scope: ProjectSecretScope;
    secret_fingerprint: string;
    revoked_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `INSERT INTO project_secret_references (
      id, project_id, owner_id, client_org_id, env_key, scope,
      encrypted_value, key_iv, key_tag, secret_fingerprint, revoked_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL)
    ON CONFLICT (project_id, env_key) DO UPDATE SET
      owner_id = EXCLUDED.owner_id,
      client_org_id = EXCLUDED.client_org_id,
      scope = EXCLUDED.scope,
      encrypted_value = EXCLUDED.encrypted_value,
      key_iv = EXCLUDED.key_iv,
      key_tag = EXCLUDED.key_tag,
      secret_fingerprint = EXCLUDED.secret_fingerprint,
      revoked_at = NULL,
      updated_at = NOW()
    RETURNING id, project_id, owner_id, client_org_id, env_key, scope,
              secret_fingerprint, revoked_at, created_at, updated_at`,
    [
      id,
      projAuth.data.project.id,
      input.actor.id,
      projAuth.data.project.clientOrgId,
      normalizedKey,
      scope,
      enc.encrypted,
      enc.iv,
      enc.tag,
      enc.fingerprint,
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_secret.store",
    resourceType: "project_secret",
    resourceId: res.rows[0].id,
    decision: "allow",
    reason: `Stored scoped secret reference "${normalizedKey}" (${scope}) for project ${projAuth.data.project.id}.`,
    metadata: {
      projectId: projAuth.data.project.id,
      clientOrgId: projAuth.data.project.clientOrgId,
      envKey: normalizedKey,
      scope,
      fingerprint: enc.fingerprint,
    },
  });

  return mapSecretRow(res.rows[0]);
}

export async function listProjectSecretReferences(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<ProjectSecretMetadata[]> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "read");
  if (!projAuth.ok) {
    throw new ProjectSecretError(projAuth.error, projAuth.status);
  }

  const res = await dbQuery<{
    id: string;
    project_id: string;
    owner_id: string;
    client_org_id: string;
    env_key: string;
    scope: ProjectSecretScope;
    secret_fingerprint: string;
    revoked_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `SELECT id, project_id, owner_id, client_org_id, env_key, scope,
            secret_fingerprint, revoked_at, created_at, updated_at
     FROM project_secret_references
     WHERE project_id = $1 AND client_org_id = $2
     ORDER BY created_at DESC`,
    [projAuth.data.project.id, projAuth.data.project.clientOrgId]
  );

  return res.rows.map(mapSecretRow);
}

export async function revokeProjectSecretReference(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  secretId: string;
}): Promise<boolean> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new ProjectSecretError(projAuth.error, projAuth.status);
  }

  const res = await dbQuery<{ id: string; env_key: string }>(
    `UPDATE project_secret_references
     SET revoked_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND project_id = $2 AND client_org_id = $3 AND revoked_at IS NULL
     RETURNING id, env_key`,
    [input.secretId, projAuth.data.project.id, projAuth.data.project.clientOrgId]
  );
  if (!res.rows[0]) return false;

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_secret.revoke",
    resourceType: "project_secret",
    resourceId: res.rows[0].id,
    decision: "allow",
    reason: `Revoked scoped secret "${res.rows[0].env_key}" for project ${projAuth.data.project.id}.`,
    metadata: { projectId: projAuth.data.project.id, clientOrgId: projAuth.data.project.clientOrgId },
  });

  return true;
}

/**
 * Control-plane ONLY runtime injector: resolves isolated project dev secrets
 * + provisioned dev DB URL for sandboxed generated-app execution.
 * Never call from LLM prompt builders, UI responses, or checkpoints.
 */
export async function resolveProjectRuntimeEnvForSandbox(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<{
  env: Record<string, string>;
  injectedKeys: string[];
}> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new ProjectSecretError(projAuth.error, projAuth.status);
  }

  const project = projAuth.data.project;
  const env: Record<string, string> = {};

  const rows = await dbQuery<{
    project_id: string;
    client_org_id: string;
    env_key: string;
    encrypted_value: string;
    key_iv: string;
    key_tag: string;
  }>(
    `SELECT project_id, client_org_id, env_key, encrypted_value, key_iv, key_tag
     FROM project_secret_references
     WHERE project_id = $1 AND client_org_id = $2 AND revoked_at IS NULL`,
    [project.id, project.clientOrgId]
  );

  for (const row of rows.rows) {
    await assertSameProjectAndClientBoundary({
      actor: input.actor,
      expectedProjectId: project.id,
      expectedClientOrgId:
        project.organizationType === "client" ? project.clientOrgId : null,
      suppliedProjectId: row.project_id,
      suppliedClientOrgId:
        project.organizationType === "client" ? row.client_org_id : null,
      contextLabel: "runtime_secret_injection",
    });
    const plain = decryptSecret(row);
    if (row.env_key === "DATABASE_URL") {
      assertNotSanctivaProductionDbUrl(plain);
    }
    env[row.env_key] = plain;
  }

  // Provisioned isolated PostgreSQL dev database overrides/injects DATABASE_URL
  const devDbRuntime = await getDecryptedDevDbConnectionUrlForRuntime(project.id);
  if (devDbRuntime) {
    if (
      project.organizationType === "client" &&
      devDbRuntime.clientOrgId !== project.clientOrgId
    ) {
      throw new ProjectSecretError(
        "Cross-client dev database ownership mismatch blocked.",
        403
      );
    }
    assertNotSanctivaProductionDbUrl(devDbRuntime.connectionUrl, devDbRuntime.dbName);
    env.DATABASE_URL = devDbRuntime.connectionUrl;
    env.DEV_DB_ISOLATED = "true";
  }

  // Generated app sessions MUST be cryptographically separate from Sanctiva identity
  if (!env.APP_SESSION_SECRET) {
    env.APP_SESSION_SECRET = crypto
      .createHmac("sha256", deriveSecretCipherKey())
      .update(`isolated-generated-app-session:${project.id}:${project.clientOrgId}`)
      .digest("hex");
  }

  return {
    env,
    injectedKeys: Object.keys(env).sort(),
  };
}

export function maskKnownProjectSecrets(
  output: string,
  runtimeEnv: Record<string, string>
): string {
  let masked = output;
  for (const [k, val] of Object.entries(runtimeEnv)) {
    if (k === "DEV_DB_ISOLATED") continue;
    if (typeof val === "string" && val.length >= 6) {
      masked = masked.split(val).join(`[REDACTED_PROJECT_SECRET:${k}]`);
    }
  }
  return masked;
}

function classifyLicense(rawLicense: string | null | undefined): {
  license: string;
  classification: LicenseSummaryItem["classification"];
} {
  const norm = (rawLicense ?? "UNKNOWN").trim();
  if (!norm || norm === "UNKNOWN" || norm === "UNLICENSED") {
    return { license: norm || "UNKNOWN", classification: "unknown" };
  }
  const upper = norm.toUpperCase();
  if (/\b(AGPL|GPL-?[23]?|SSPL)\b/.test(upper) && !/\bLGPL\b/.test(upper)) {
    return { license: norm, classification: "strong_copyleft" };
  }
  if (/\b(LGPL|MPL-?2\.0|EPL|CDDL)\b/.test(upper)) {
    return { license: norm, classification: "weak_copyleft" };
  }
  if (
    /\b(MIT|APACHE-?2\.0|BSD|ISC|0BSD|CC0|UNLICENSE|ARTISTIC|ZLIB)\b/.test(upper)
  ) {
    return { license: norm, classification: "permissive" };
  }
  return { license: norm, classification: "unknown" };
}

const KNOWN_RISKY_OR_DEPRECATED_PATTERNS: Array<{
  name: string;
  detail: string;
  severity: "critical" | "warning";
}> = [
  {
    name: "event-stream",
    detail: "Historical supply-chain compromise target (event-stream).",
    severity: "critical",
  },
  {
    name: "node-ipc",
    detail: "node-ipc versions >=10.1.1 contained destructive protestware.",
    severity: "warning",
  },
  {
    name: "request",
    detail: "Deprecated HTTP client package with unmaintained dependencies.",
    severity: "warning",
  },
];

export async function auditWorkspaceDependenciesAndLicenses(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  jobId?: string | null;
  workspaceRoot: string;
}): Promise<DependencyAuditRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "read");
  if (!projAuth.ok) {
    throw new ProjectSecretError(projAuth.error, projAuth.status);
  }

  const findings: DependencyAuditFinding[] = [];
  const licenses: LicenseSummaryItem[] = [];

  const realRoot = fs.realpathSync(path.resolve(input.workspaceRoot));
  const pkgPath = path.join(realRoot, "package.json");

  if (!fs.existsSync(pkgPath)) {
    findings.push({
      severity: "info",
      category: "advisory_package",
      packageName: "(workspace)",
      detail: "No package.json found at workspace root.",
    });
  } else {
    let pkg: {
      license?: string;
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    } = {};

    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as typeof pkg;
    } catch {
      findings.push({
        severity: "critical",
        category: "advisory_package",
        packageName: "package.json",
        detail: "Malformed package.json cannot be parsed for dependency/license audit.",
      });
    }

    const hasLockfile =
      fs.existsSync(path.join(realRoot, "package-lock.json")) ||
      fs.existsSync(path.join(realRoot, "pnpm-lock.yaml")) ||
      fs.existsSync(path.join(realRoot, "yarn.lock"));
    if (!hasLockfile) {
      findings.push({
        severity: "warning",
        category: "missing_lockfile",
        packageName: "(workspace)",
        detail:
          "No lockfile (package-lock.json / pnpm-lock.yaml / yarn.lock) present; versions are resolved from range specs only.",
      });
    }

    const scripts = pkg.scripts ?? {};
    for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
      const val = scripts[hook];
      if (!val) continue;
      if (/\b(curl|wget|powershell|bash\s+-c|eval|base64|nc\b)\b/i.test(val)) {
        findings.push({
          severity: "critical",
          category: "lifecycle_script",
          packageName: `scripts.${hook}`,
          detail: `Suspicious shell/network download command in "${hook}": ${val.slice(
            0,
            120
          )}`,
        });
      }
    }

    const allDeps: Array<[string, string]> = [
      ...Object.entries(pkg.dependencies ?? {}),
      ...Object.entries(pkg.devDependencies ?? {}),
      ...Object.entries(pkg.optionalDependencies ?? {}),
    ];

    for (const [depName, spec] of allDeps) {
      if (
        /^(\*|latest)$/i.test(spec.trim()) ||
        /^(?:git\+)?http:\/\//i.test(spec.trim()) ||
        /^file:\.\./i.test(spec.trim())
      ) {
        findings.push({
          severity: /^(?:git\+)?http:\/\//i.test(spec.trim()) || /^file:\.\./i.test(spec.trim())
            ? "critical"
            : "warning",
          category: "unpinned_source",
          packageName: depName,
          detail: `Unsafe or unpinned dependency spec "${spec}".`,
        });
      }

      const risky = KNOWN_RISKY_OR_DEPRECATED_PATTERNS.find(
        (r) => r.name === depName.toLowerCase()
      );
      if (risky) {
        findings.push({
          severity: risky.severity,
          category: "advisory_package",
          packageName: depName,
          detail: risky.detail,
        });
      }

      // Check local node_modules metadata if installed
      let rawLicense: string | undefined;
      let licSource: LicenseSummaryItem["source"] = "unknown";
      const nmPkgPath = path.join(realRoot, "node_modules", depName, "package.json");
      if (fs.existsSync(nmPkgPath)) {
        try {
          const nmPkg = JSON.parse(fs.readFileSync(nmPkgPath, "utf-8")) as {
            license?: string | { type?: string };
          };
          rawLicense =
            typeof nmPkg.license === "string"
              ? nmPkg.license
              : nmPkg.license?.type;
          licSource = "node_modules";
        } catch {
          rawLicense = undefined;
        }
      } else {
        // Common baseline package license heuristic when node_modules is not installed inside Sanctiva host
        const knownSpdx: Record<string, string> = {
          next: "MIT",
          react: "MIT",
          "react-dom": "MIT",
          typescript: "Apache-2.0",
          zod: "MIT",
          jose: "MIT",
          pg: "MIT",
          "@types/pg": "MIT",
          "@types/node": "MIT",
          "@types/react": "MIT",
          "@types/react-dom": "MIT",
        };
        if (knownSpdx[depName]) {
          rawLicense = knownSpdx[depName];
          licSource = "manifest";
        }
      }

      const classified = classifyLicense(rawLicense);
      licenses.push({
        packageName: depName,
        versionSpec: spec,
        license: classified.license,
        classification: classified.classification,
        source: licSource,
      });

      if (classified.classification === "strong_copyleft") {
        findings.push({
          severity: "warning",
          category: "license_policy",
          packageName: depName,
          detail: `Strong copyleft license "${classified.license}" requires legal review before client/proprietary delivery.`,
        });
      }
    }
  }

  const hasCritical = findings.some((f) => f.severity === "critical");
  const hasWarning = findings.some((f) => f.severity === "warning");
  const status: DependencyAuditRecord["status"] = hasCritical
    ? "blocked"
    : hasWarning
    ? "warnings_found"
    : "evidence_clean";

  const id = `depaud_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const res = await dbQuery<{
    id: string;
    job_id: string | null;
    project_id: string;
    client_org_id: string;
    status: DependencyAuditRecord["status"];
    findings_json: DependencyAuditFinding[];
    licenses_json: LicenseSummaryItem[];
    disclaimer: string;
    created_at: Date | string;
  }>(
    `INSERT INTO coding_dependency_audits (
      id, job_id, project_id, client_org_id, status,
      findings_json, licenses_json, disclaimer
    ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)
    RETURNING *`,
    [
      id,
      input.jobId ?? null,
      projAuth.data.project.id,
      projAuth.data.project.clientOrgId,
      status,
      JSON.stringify(findings),
      JSON.stringify(licenses),
      DEPENDENCY_AUDIT_DISCLAIMER,
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coding.dependency_audit",
    resourceType: "project",
    resourceId: projAuth.data.project.id,
    decision: status === "blocked" ? "deny" : "allow",
    reason: `Dependency & license scan finished with status=${status} (${findings.length} finding(s)).`,
    metadata: {
      auditId: id,
      jobId: input.jobId ?? null,
      clientOrgId: projAuth.data.project.clientOrgId,
      findingsCount: findings.length,
    },
  });

  const row = res.rows[0];
  return {
    id: row.id,
    jobId: row.job_id,
    projectId: row.project_id,
    clientOrgId: row.client_org_id,
    status: row.status,
    findings: row.findings_json,
    licenses: row.licenses_json,
    disclaimer: row.disclaimer,
    createdAt: toIso(row.created_at),
  };
}

export async function listProjectDependencyAudits(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  jobId?: string | null;
}): Promise<DependencyAuditRecord[]> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "read");
  if (!projAuth.ok) {
    throw new ProjectSecretError(projAuth.error, projAuth.status);
  }

  const res = await dbQuery<{
    id: string;
    job_id: string | null;
    project_id: string;
    client_org_id: string;
    status: DependencyAuditRecord["status"];
    findings_json: DependencyAuditFinding[];
    licenses_json: LicenseSummaryItem[];
    disclaimer: string;
    created_at: Date | string;
  }>(
    `SELECT * FROM coding_dependency_audits
     WHERE project_id = $1 AND client_org_id = $2
       AND ($3::text IS NULL OR job_id = $3)
     ORDER BY created_at DESC
     LIMIT 20`,
    [projAuth.data.project.id, projAuth.data.project.clientOrgId, input.jobId ?? null]
  );

  return res.rows.map((r) => ({
    id: r.id,
    jobId: r.job_id,
    projectId: r.project_id,
    clientOrgId: r.client_org_id,
    status: r.status,
    findings: r.findings_json,
    licenses: r.licenses_json,
    disclaimer: r.disclaimer,
    createdAt: toIso(r.created_at),
  }));
}
