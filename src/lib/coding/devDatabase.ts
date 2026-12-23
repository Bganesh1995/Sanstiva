import { execFile } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { Pool } from "pg";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { assertSameProjectAndClientBoundary } from "./projectIsolation";

const execFileAsync = promisify(execFile);

export class DevDatabaseError extends Error {
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DevDatabaseError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

export type MigrationReversibility =
  | "safely_reversible"
  | "reversible_with_data_loss_risk"
  | "irreversible";

export interface DestructiveMigrationOp {
  kind:
    | "DROP_TABLE"
    | "DROP_COLUMN"
    | "TRUNCATE"
    | "DELETE_ROWS"
    | "ALTER_COLUMN_TYPE"
    | "DROP_CONSTRAINT_OR_INDEX";
  severity: "high" | "medium" | "low";
  excerpt: string;
}

export interface ProjectDevDatabaseMetadata {
  id: string;
  projectId: string;
  clientOrgId: string;
  ownerId: string;
  dbName: string;
  dbRole: string;
  secretFingerprint: string;
  isDisposable: boolean;
  status: "provisioned" | "migrated" | "error" | "destroyed";
  lastMigratedVersion: number;
  lastSnapshotPath: string | null;
  lastSnapshotAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDevMigrationRecord {
  id: string;
  projectId: string;
  devDbId: string;
  version: number;
  title: string;
  sqlUp: string;
  sqlDown: string | null;
  checksumSha256: string;
  destructiveOps: DestructiveMigrationOp[];
  reversibilityAssessment: MigrationReversibility;
  dryRunPassed: boolean;
  dryRunSummary: string | null;
  status: "draft" | "dry_run_passed" | "applied" | "rolled_back" | "failed";
  appliedBy: string | null;
  appliedAt: string | null;
  rolledBackAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function deriveDevDbCipherKey(): Buffer {
  const secret = getServerConfig().auth.sessionSecret;
  return crypto
    .createHash("sha256")
    .update(`sanctiva-control-plane-dev-db-v1:${secret}`)
    .digest();
}

function encryptDevDbPassword(plain: string): {
  encrypted: string;
  iv: string;
  tag: string;
  fingerprint: string;
} {
  const key = deriveDevDbCipherKey();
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

function decryptDevDbPassword(row: {
  encrypted_password: string;
  key_iv: string;
  key_tag: string;
}): string {
  const key = deriveDevDbCipherKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.key_iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(row.key_tag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(row.encrypted_password, "base64")),
    decipher.final(),
  ]);
  return plain.toString("utf-8");
}

function sanitizePgIdentPart(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function quotePgIdent(ident: string): string {
  if (!/^[a-z][a-z0-9_]{2,60}$/.test(ident)) {
    throw new DevDatabaseError(`Unsafe PostgreSQL identifier "${ident}".`, 400);
  }
  return `"${ident}"`;
}

function escapeSqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function parsePgUrl(urlStr: string): {
  host: string;
  port: string;
  database: string;
  username: string;
} {
  const parsed = new URL(urlStr);
  return {
    host: parsed.hostname.toLowerCase(),
    port: parsed.port || "5432",
    database: parsed.pathname.replace(/^\/+/, ""),
    username: decodeURIComponent(parsed.username),
  };
}

/**
 * Enforces hard separation between generated application development databases
 * and Sanctiva's own production/control-plane PostgreSQL database.
 */
export function assertNotSanctivaProductionDbUrl(
  candidateUrl: string,
  expectedDevDbName?: string
): void {
  const prodUrl = getServerConfig().databaseUrl;
  let prod: ReturnType<typeof parsePgUrl>;
  let cand: ReturnType<typeof parsePgUrl>;
  try {
    prod = parsePgUrl(prodUrl);
    cand = parsePgUrl(candidateUrl);
  } catch {
    throw new DevDatabaseError("Invalid PostgreSQL connection URL.", 400);
  }

  if (
    cand.database === prod.database ||
    cand.database === "postgres" ||
    cand.database === "template0" ||
    cand.database === "template1"
  ) {
    throw new DevDatabaseError(
      `Refusing connection to protected PostgreSQL database "${cand.database}". Generated projects must target an isolated development database.`,
      403
    );
  }

  if (cand.username === prod.username || cand.username === "postgres") {
    throw new DevDatabaseError(
      `Refusing privileged PostgreSQL role "${cand.username}". Generated projects must use a scoped non-superuser role.`,
      403
    );
  }

  if (!cand.database.startsWith("sanctiva_dev_")) {
    throw new DevDatabaseError(
      `Development database "${cand.database}" lacks required "sanctiva_dev_" isolation prefix.`,
      403
    );
  }

  if (expectedDevDbName && cand.database !== expectedDevDbName) {
    throw new DevDatabaseError(
      `Cross-project database access denied: target "${cand.database}" does not match project DB "${expectedDevDbName}".`,
      403
    );
  }
}

export function analyzeMigrationEffects(
  sqlUp: string,
  sqlDown?: string | null
): {
  destructiveOps: DestructiveMigrationOp[];
  reversibilityAssessment: MigrationReversibility;
} {
  const stripped = sqlUp
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ");

  const ops: DestructiveMigrationOp[] = [];
  const patterns: Array<{
    regex: RegExp;
    kind: DestructiveMigrationOp["kind"];
    severity: DestructiveMigrationOp["severity"];
  }> = [
    { regex: /\bDROP\s+TABLE\b[^;]*/gi, kind: "DROP_TABLE", severity: "high" },
    {
      regex: /\bALTER\s+TABLE\b[^;]*\bDROP\s+COLUMN\b[^;]*/gi,
      kind: "DROP_COLUMN",
      severity: "high",
    },
    { regex: /\bTRUNCATE(?:\s+TABLE)?\b[^;]*/gi, kind: "TRUNCATE", severity: "high" },
    { regex: /\bDELETE\s+FROM\b[^;]*/gi, kind: "DELETE_ROWS", severity: "medium" },
    {
      regex: /\bALTER\s+TABLE\b[^;]*\bALTER\s+(?:COLUMN\s+)?\w+\s+(?:SET\s+DATA\s+)?TYPE\b[^;]*/gi,
      kind: "ALTER_COLUMN_TYPE",
      severity: "medium",
    },
    {
      regex: /\b(?:DROP\s+INDEX|ALTER\s+TABLE[^;]*\bDROP\s+CONSTRAINT)\b[^;]*/gi,
      kind: "DROP_CONSTRAINT_OR_INDEX",
      severity: "low",
    },
  ];

  for (const pat of patterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.regex.exec(stripped)) !== null) {
      ops.push({
        kind: pat.kind,
        severity: pat.severity,
        excerpt: m[0].replace(/\s+/g, " ").trim().slice(0, 180),
      });
    }
  }

  const hasDown = Boolean(sqlDown && sqlDown.trim().length > 0);
  const hasHigh = ops.some((o) => o.severity === "high");
  const hasMedium = ops.some((o) => o.severity === "medium");

  let reversibilityAssessment: MigrationReversibility = "safely_reversible";
  if ((hasHigh && !hasDown) || !hasDown) {
    reversibilityAssessment = "irreversible";
  } else if (hasHigh || hasMedium) {
    reversibilityAssessment = "reversible_with_data_loss_risk";
  }

  return { destructiveOps: ops, reversibilityAssessment };
}

function mapDevDbRow(row: {
  id: string;
  project_id: string;
  client_org_id: string;
  owner_id: string;
  db_name: string;
  db_role: string;
  secret_fingerprint: string;
  is_disposable: boolean;
  status: ProjectDevDatabaseMetadata["status"];
  last_migrated_version: number;
  last_snapshot_path: string | null;
  last_snapshot_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): ProjectDevDatabaseMetadata {
  return {
    id: row.id,
    projectId: row.project_id,
    clientOrgId: row.client_org_id,
    ownerId: row.owner_id,
    dbName: row.db_name,
    dbRole: row.db_role,
    secretFingerprint: row.secret_fingerprint,
    isDisposable: row.is_disposable,
    status: row.status,
    lastMigratedVersion: row.last_migrated_version,
    lastSnapshotPath: row.last_snapshot_path,
    lastSnapshotAt: row.last_snapshot_at ? toIso(row.last_snapshot_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapMigrationRow(row: {
  id: string;
  project_id: string;
  dev_db_id: string;
  version: number;
  title: string;
  sql_up: string;
  sql_down: string | null;
  checksum_sha256: string;
  destructive_ops_json: DestructiveMigrationOp[];
  reversibility_assessment: MigrationReversibility;
  dry_run_passed: boolean;
  dry_run_summary: string | null;
  status: ProjectDevMigrationRecord["status"];
  applied_by: string | null;
  applied_at: Date | string | null;
  rolled_back_at: Date | string | null;
  error_message: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): ProjectDevMigrationRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    devDbId: row.dev_db_id,
    version: row.version,
    title: row.title,
    sqlUp: row.sql_up,
    sqlDown: row.sql_down,
    checksumSha256: row.checksum_sha256,
    destructiveOps: Array.isArray(row.destructive_ops_json)
      ? row.destructive_ops_json
      : [],
    reversibilityAssessment: row.reversibility_assessment,
    dryRunPassed: Boolean(row.dry_run_passed),
    dryRunSummary: row.dry_run_summary,
    status: row.status,
    appliedBy: row.applied_by,
    appliedAt: row.applied_at ? toIso(row.applied_at) : null,
    rolledBackAt: row.rolled_back_at ? toIso(row.rolled_back_at) : null,
    errorMessage: row.error_message,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

async function execNonTransactionalAdminSql(sql: string): Promise<void> {
  const adminUrl = getServerConfig().databaseUrl;
  const pool = new Pool({ connectionString: adminUrl, max: 1 });
  try {
    await pool.query(sql);
  } finally {
    await pool.end();
  }
}

function buildRoleConnectionUrl(input: {
  dbName: string;
  dbRole: string;
  password: string;
}): string {
  const adminParsed = new URL(getServerConfig().databaseUrl);
  const url = new URL(adminParsed.toString());
  url.username = input.dbRole;
  url.password = input.password;
  url.pathname = `/${input.dbName}`;
  return url.toString();
}

export async function provisionProjectDevDatabase(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<ProjectDevDatabaseMetadata> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }
  const project = projAuth.data.project;

  const existing = await dbQuery<{
    id: string;
    project_id: string;
    client_org_id: string;
    owner_id: string;
    db_name: string;
    db_role: string;
    secret_fingerprint: string;
    is_disposable: boolean;
    status: ProjectDevDatabaseMetadata["status"];
    last_migrated_version: number;
    last_snapshot_path: string | null;
    last_snapshot_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `SELECT * FROM project_dev_databases WHERE project_id = $1 AND status != 'destroyed'`,
    [project.id]
  );

  if (existing.rows[0]) {
    await assertSameProjectAndClientBoundary({
      actor: input.actor,
      expectedProjectId: project.id,
      expectedClientOrgId:
        project.organizationType === "client" ? project.clientOrgId : null,
      suppliedProjectId: existing.rows[0].project_id,
      suppliedClientOrgId:
        project.organizationType === "client" ? existing.rows[0].client_org_id : null,
      contextLabel: "dev_database:reuse",
    });
    return mapDevDbRow(existing.rows[0]);
  }

  const slug = sanitizePgIdentPart(project.id).slice(0, 28) || "proj";
  const orgSlug = sanitizePgIdentPart(project.clientOrgId).slice(0, 14) || "org";
  const suffix = crypto.randomBytes(3).toString("hex");
  const dbName = `sanctiva_dev_${orgSlug}_${slug}_${suffix}`.slice(0, 58);
  const dbRole = `sdev_role_${orgSlug}_${suffix}`.slice(0, 58);
  const rawPassword = crypto.randomBytes(24).toString("base64url");
  const enc = encryptDevDbPassword(rawPassword);
  const devDbId = `devdb_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

  const prodMeta = parsePgUrl(getServerConfig().databaseUrl);
  const qRole = quotePgIdent(dbRole);
  const qDb = quotePgIdent(dbName);
  const qProdDb = quotePgIdent(sanitizePgIdentPart(prodMeta.database));

  // Provision restricted, non-superuser role
  const roleCheck = await dbQuery<{ oid: number }>(
    `SELECT 1 AS oid FROM pg_roles WHERE rolname = $1`,
    [dbRole]
  );
  if (roleCheck.rows[0]) {
    await execNonTransactionalAdminSql(
      `ALTER ROLE ${qRole} WITH LOGIN PASSWORD ${escapeSqlLiteral(
        rawPassword
      )} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`
    );
  } else {
    await execNonTransactionalAdminSql(
      `CREATE ROLE ${qRole} WITH LOGIN PASSWORD ${escapeSqlLiteral(
        rawPassword
      )} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`
    );
  }

  // Create isolated disposable database owned by restricted role
  const dbCheck = await dbQuery<{ oid: number }>(
    `SELECT 1 AS oid FROM pg_database WHERE datname = $1`,
    [dbName]
  );
  if (!dbCheck.rows[0]) {
    await execNonTransactionalAdminSql(
      `CREATE DATABASE ${qDb} OWNER ${qRole}`
    );
  }

  // Explicitly deny access to Sanctiva control-plane database & schema from this dev role
  await execNonTransactionalAdminSql(
    `REVOKE ALL ON DATABASE ${qProdDb} FROM PUBLIC`
  ).catch(() => undefined);
  await execNonTransactionalAdminSql(
    `REVOKE ALL ON DATABASE ${qProdDb} FROM ${qRole}`
  ).catch(() => undefined);
  await execNonTransactionalAdminSql(
    `REVOKE ALL ON SCHEMA public FROM ${qRole}`
  ).catch(() => undefined);

  // Restrict new dev DB access from PUBLIC, grant exclusively to project role
  await execNonTransactionalAdminSql(
    `REVOKE ALL ON DATABASE ${qDb} FROM PUBLIC`
  );
  await execNonTransactionalAdminSql(
    `GRANT ALL PRIVILEGES ON DATABASE ${qDb} TO ${qRole}`
  );

  // Ensure connection URL passes all production-separation checks before saving
  const roleUrl = buildRoleConnectionUrl({ dbName, dbRole, password: rawPassword });
  assertNotSanctivaProductionDbUrl(roleUrl, dbName);

  const inserted = await dbQuery<{
    id: string;
    project_id: string;
    client_org_id: string;
    owner_id: string;
    db_name: string;
    db_role: string;
    secret_fingerprint: string;
    is_disposable: boolean;
    status: ProjectDevDatabaseMetadata["status"];
    last_migrated_version: number;
    last_snapshot_path: string | null;
    last_snapshot_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `INSERT INTO project_dev_databases (
      id, project_id, client_org_id, owner_id, db_name, db_role,
      encrypted_password, key_iv, key_tag, secret_fingerprint,
      is_disposable, status
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,'provisioned')
    ON CONFLICT (project_id) DO UPDATE SET
      db_name = EXCLUDED.db_name,
      db_role = EXCLUDED.db_role,
      encrypted_password = EXCLUDED.encrypted_password,
      key_iv = EXCLUDED.key_iv,
      key_tag = EXCLUDED.key_tag,
      secret_fingerprint = EXCLUDED.secret_fingerprint,
      status = 'provisioned',
      updated_at = NOW()
    RETURNING id, project_id, client_org_id, owner_id, db_name, db_role,
              secret_fingerprint, is_disposable, status, last_migrated_version,
              last_snapshot_path, last_snapshot_at, created_at, updated_at`,
    [
      devDbId,
      project.id,
      project.clientOrgId,
      input.actor.id,
      dbName,
      dbRole,
      enc.encrypted,
      enc.iv,
      enc.tag,
      enc.fingerprint,
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_dev_db.provision",
    resourceType: "project_dev_database",
    resourceId: inserted.rows[0].id,
    decision: "allow",
    reason: `Provisioned isolated dev DB "${dbName}" with restricted role "${dbRole}" for project ${project.id} (${project.clientOrgId}).`,
    metadata: {
      projectId: project.id,
      clientOrgId: project.clientOrgId,
      dbName,
      dbRole,
      secretFingerprint: enc.fingerprint,
    },
  });

  return mapDevDbRow(inserted.rows[0]);
}

export async function getProjectDevDatabaseState(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<{
  devDb: ProjectDevDatabaseMetadata | null;
  migrations: ProjectDevMigrationRecord[];
}> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "read");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  const dbRes = await dbQuery<{
    id: string;
    project_id: string;
    client_org_id: string;
    owner_id: string;
    db_name: string;
    db_role: string;
    secret_fingerprint: string;
    is_disposable: boolean;
    status: ProjectDevDatabaseMetadata["status"];
    last_migrated_version: number;
    last_snapshot_path: string | null;
    last_snapshot_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `SELECT id, project_id, client_org_id, owner_id, db_name, db_role,
            secret_fingerprint, is_disposable, status, last_migrated_version,
            last_snapshot_path, last_snapshot_at, created_at, updated_at
     FROM project_dev_databases
     WHERE project_id = $1 AND status != 'destroyed'`,
    [projAuth.data.project.id]
  );

  const migRes = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    checksum_sha256: string;
    destructive_ops_json: DestructiveMigrationOp[];
    reversibility_assessment: MigrationReversibility;
    dry_run_passed: boolean;
    dry_run_summary: string | null;
    status: ProjectDevMigrationRecord["status"];
    applied_by: string | null;
    applied_at: Date | string | null;
    rolled_back_at: Date | string | null;
    error_message: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `SELECT * FROM project_dev_migrations WHERE project_id = $1 ORDER BY version ASC`,
    [projAuth.data.project.id]
  );

  return {
    devDb: dbRes.rows[0] ? mapDevDbRow(dbRes.rows[0]) : null,
    migrations: migRes.rows.map(mapMigrationRow),
  };
}

/**
 * Control-plane ONLY runtime helper to resolve the scoped project's isolated
 * dev DB connection URL. Never return this string to API responses, LLM prompts,
 * checkpoints, or artifacts.
 */
export async function getDecryptedDevDbConnectionUrlForRuntime(
  projectId: string
): Promise<{
  connectionUrl: string;
  dbName: string;
  dbRole: string;
  clientOrgId: string;
} | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    project_id: string;
    client_org_id: string;
    db_name: string;
    db_role: string;
    encrypted_password: string;
    key_iv: string;
    key_tag: string;
  }>(
    `SELECT project_id, client_org_id, db_name, db_role,
            encrypted_password, key_iv, key_tag
     FROM project_dev_databases
     WHERE project_id = $1 AND status != 'destroyed'`,
    [projectId]
  );

  const row = res.rows[0];
  if (!row) return null;

  const password = decryptDevDbPassword(row);
  const connectionUrl = buildRoleConnectionUrl({
    dbName: row.db_name,
    dbRole: row.db_role,
    password,
  });
  assertNotSanctivaProductionDbUrl(connectionUrl, row.db_name);

  return {
    connectionUrl,
    dbName: row.db_name,
    dbRole: row.db_role,
    clientOrgId: row.client_org_id,
  };
}

export async function createOrUpdateProjectMigrationDraft(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  version?: number;
  title: string;
  sqlUp: string;
  sqlDown?: string | null;
}): Promise<ProjectDevMigrationRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  let devDbRes = await dbQuery<{ id: string }>(
    `SELECT id FROM project_dev_databases WHERE project_id = $1 AND status != 'destroyed'`,
    [projAuth.data.project.id]
  );
  if (!devDbRes.rows[0]) {
    await provisionProjectDevDatabase({
      actor: input.actor,
      projectId: projAuth.data.project.id,
    });
    devDbRes = await dbQuery<{ id: string }>(
      `SELECT id FROM project_dev_databases WHERE project_id = $1 AND status != 'destroyed'`,
      [projAuth.data.project.id]
    );
  }
  const devDbId = devDbRes.rows[0].id;

  const sqlUpClean = input.sqlUp.trim();
  if (!sqlUpClean) {
    throw new DevDatabaseError("Migration sqlUp cannot be empty.", 400);
  }
  const sqlDownClean = input.sqlDown?.trim() || null;

  let version = input.version;
  if (!version || !Number.isInteger(version) || version <= 0) {
    const maxRes = await dbQuery<{ max_v: number | null }>(
      `SELECT MAX(version) AS max_v FROM project_dev_migrations WHERE dev_db_id = $1`,
      [devDbId]
    );
    version = Number(maxRes.rows[0]?.max_v ?? 0) + 1;
  }

  const analysis = analyzeMigrationEffects(sqlUpClean, sqlDownClean);
  const checksum = crypto.createHash("sha256").update(sqlUpClean).digest("hex");
  const migId = `mig_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

  const res = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    checksum_sha256: string;
    destructive_ops_json: DestructiveMigrationOp[];
    reversibility_assessment: MigrationReversibility;
    dry_run_passed: boolean;
    dry_run_summary: string | null;
    status: ProjectDevMigrationRecord["status"];
    applied_by: string | null;
    applied_at: Date | string | null;
    rolled_back_at: Date | string | null;
    error_message: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `INSERT INTO project_dev_migrations (
      id, project_id, dev_db_id, version, title, sql_up, sql_down,
      checksum_sha256, destructive_ops_json, reversibility_assessment,
      dry_run_passed, status
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,FALSE,'draft')
    ON CONFLICT (dev_db_id, version) DO UPDATE SET
      title = EXCLUDED.title,
      sql_up = EXCLUDED.sql_up,
      sql_down = EXCLUDED.sql_down,
      checksum_sha256 = EXCLUDED.checksum_sha256,
      destructive_ops_json = EXCLUDED.destructive_ops_json,
      reversibility_assessment = EXCLUDED.reversibility_assessment,
      dry_run_passed = FALSE,
      dry_run_summary = NULL,
      status = 'draft',
      error_message = NULL,
      updated_at = NOW()
    RETURNING *`,
    [
      migId,
      projAuth.data.project.id,
      devDbId,
      version,
      input.title.trim().slice(0, 140) || `Migration v${version}`,
      sqlUpClean,
      sqlDownClean,
      checksum,
      JSON.stringify(analysis.destructiveOps),
      analysis.reversibilityAssessment,
    ]
  );

  return mapMigrationRow(res.rows[0]);
}

export async function dryRunProjectMigration(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  migrationId: string;
}): Promise<ProjectDevMigrationRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  const migRes = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    status: ProjectDevMigrationRecord["status"];
  }>(
    `SELECT id, project_id, dev_db_id, version, title, sql_up, sql_down, status
     FROM project_dev_migrations
     WHERE id = $1 AND project_id = $2`,
    [input.migrationId, projAuth.data.project.id]
  );
  const target = migRes.rows[0];
  if (!target) {
    throw new DevDatabaseError("Migration not found.", 404);
  }

  const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(projAuth.data.project.id);
  if (!runtimeDb) {
    throw new DevDatabaseError("Project dev database is not provisioned.", 409);
  }

  // Create a truly disposable scratch DB owned by the same restricted role, replay prior
  // applied migrations, then test target sqlUp (and sqlDown reversibility if provided).
  const scratchDbName = `sanctiva_dev_dryrun_${crypto.randomBytes(4).toString("hex")}`;
  const qScratch = quotePgIdent(scratchDbName);
  const qRole = quotePgIdent(runtimeDb.dbRole);

  await execNonTransactionalAdminSql(`CREATE DATABASE ${qScratch} OWNER ${qRole}`);
  const scratchUrl = buildRoleConnectionUrl({
    dbName: scratchDbName,
    dbRole: runtimeDb.dbRole,
    password: (() => {
      const parsed = new URL(runtimeDb.connectionUrl);
      return decodeURIComponent(parsed.password);
    })(),
  });
  assertNotSanctivaProductionDbUrl(scratchUrl, scratchDbName);

  const scratchPool = new Pool({ connectionString: scratchUrl, max: 1 });
  let dryRunPassed = false;
  let summary = "";
  let errMsg: string | null = null;

  try {
    const priorRes = await dbQuery<{ version: number; sql_up: string }>(
      `SELECT version, sql_up FROM project_dev_migrations
       WHERE dev_db_id = $1 AND version < $2 AND status = 'applied'
       ORDER BY version ASC`,
      [target.dev_db_id, target.version]
    );
    const client = await scratchPool.connect();
    try {
      for (const prior of priorRes.rows) {
        await client.query("BEGIN");
        await client.query(prior.sql_up);
        await client.query("COMMIT");
      }
      await client.query("BEGIN");
      await client.query(target.sql_up);
      await client.query("COMMIT");

      if (target.sql_down && target.sql_down.trim()) {
        await client.query("BEGIN");
        await client.query(target.sql_down);
        await client.query("COMMIT");
        summary = `Disposable dry-run DB "${scratchDbName}" applied v${target.version} up and verified sqlDown rollback cleanly.`;
      } else {
        summary = `Disposable dry-run DB "${scratchDbName}" applied v${target.version} up cleanly (no sqlDown provided).`;
      }
      dryRunPassed = true;
    } catch (sqlErr) {
      await client.query("ROLLBACK").catch(() => undefined);
      errMsg = sqlErr instanceof Error ? sqlErr.message : String(sqlErr);
      summary = `Dry-run failed on disposable DB "${scratchDbName}": ${errMsg}`;
    } finally {
      client.release();
    }
  } finally {
    await scratchPool.end().catch(() => undefined);
    await execNonTransactionalAdminSql(`DROP DATABASE IF EXISTS ${qScratch}`).catch(
      () => undefined
    );
  }

  const nextStatus =
    target.status === "applied"
      ? "applied"
      : dryRunPassed
      ? "dry_run_passed"
      : "failed";

  const updated = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    checksum_sha256: string;
    destructive_ops_json: DestructiveMigrationOp[];
    reversibility_assessment: MigrationReversibility;
    dry_run_passed: boolean;
    dry_run_summary: string | null;
    status: ProjectDevMigrationRecord["status"];
    applied_by: string | null;
    applied_at: Date | string | null;
    rolled_back_at: Date | string | null;
    error_message: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `UPDATE project_dev_migrations
     SET dry_run_passed = $2,
         dry_run_summary = $3,
         status = $4,
         error_message = $5,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [target.id, dryRunPassed, summary, nextStatus, errMsg]
  );

  return mapMigrationRow(updated.rows[0]);
}

export async function applyProjectMigration(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  migrationId: string;
  allowDestructiveOverride?: boolean;
}): Promise<ProjectDevMigrationRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  const migRes = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    destructive_ops_json: DestructiveMigrationOp[];
    reversibility_assessment: MigrationReversibility;
    dry_run_passed: boolean;
    status: ProjectDevMigrationRecord["status"];
  }>(
    `SELECT * FROM project_dev_migrations WHERE id = $1 AND project_id = $2`,
    [input.migrationId, projAuth.data.project.id]
  );
  const mig = migRes.rows[0];
  if (!mig) {
    throw new DevDatabaseError("Migration not found.", 404);
  }
  if (!mig.dry_run_passed) {
    throw new DevDatabaseError(
      "Disposable dry-run must pass before applying migration to the project dev database.",
      409
    );
  }

  const ops = Array.isArray(mig.destructive_ops_json)
    ? mig.destructive_ops_json
    : [];
  const highOrMediumOps = ops.filter(
    (o) => o.severity === "high" || o.severity === "medium"
  );
  if (highOrMediumOps.length > 0 && !input.allowDestructiveOverride) {
    throw new DevDatabaseError(
      `Migration v${mig.version} contains destructive SQL (${highOrMediumOps
        .map((o) => o.kind)
        .join(", ")}; reversibility=${mig.reversibility_assessment}). Explicit destructive review confirmation is required before applying.`,
      409,
      {
        destructiveOps: highOrMediumOps,
        reversibilityAssessment: mig.reversibility_assessment,
        requiresDestructiveConfirmation: true,
      }
    );
  }

  const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(projAuth.data.project.id);
  if (!runtimeDb) {
    throw new DevDatabaseError("Project dev database is not provisioned.", 409);
  }

  const devPool = new Pool({ connectionString: runtimeDb.connectionUrl, max: 1 });
  const client = await devPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(mig.sql_up);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : String(err);
    await dbQuery(
      `UPDATE project_dev_migrations SET status = 'failed', error_message = $2, updated_at = NOW() WHERE id = $1`,
      [mig.id, msg]
    );
    throw new DevDatabaseError(`Migration apply failed: ${msg}`, 400);
  } finally {
    client.release();
    await devPool.end();
  }

  const updated = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    checksum_sha256: string;
    destructive_ops_json: DestructiveMigrationOp[];
    reversibility_assessment: MigrationReversibility;
    dry_run_passed: boolean;
    dry_run_summary: string | null;
    status: ProjectDevMigrationRecord["status"];
    applied_by: string | null;
    applied_at: Date | string | null;
    rolled_back_at: Date | string | null;
    error_message: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `UPDATE project_dev_migrations
     SET status = 'applied', applied_by = $2, applied_at = NOW(), error_message = NULL, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [mig.id, input.actor.id]
  );

  await dbQuery(
    `UPDATE project_dev_databases
     SET status = 'migrated',
         last_migrated_version = GREATEST(last_migrated_version, $2),
         updated_at = NOW()
     WHERE id = $1`,
    [mig.dev_db_id, mig.version]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_dev_db.migration_apply",
    resourceType: "project_dev_migration",
    resourceId: mig.id,
    decision: "allow",
    reason: `Applied migration v${mig.version} ("${mig.title}") to isolated dev DB ${runtimeDb.dbName}.`,
    metadata: {
      projectId: projAuth.data.project.id,
      dbName: runtimeDb.dbName,
      version: mig.version,
      reversibility: mig.reversibility_assessment,
      destructiveOverride: Boolean(input.allowDestructiveOverride),
    },
  });

  return mapMigrationRow(updated.rows[0]);
}

export async function rollbackProjectMigration(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  migrationId: string;
}): Promise<ProjectDevMigrationRecord> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  const migRes = await dbQuery<{
    id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_down: string | null;
    status: ProjectDevMigrationRecord["status"];
  }>(
    `SELECT id, dev_db_id, version, title, sql_down, status
     FROM project_dev_migrations WHERE id = $1 AND project_id = $2`,
    [input.migrationId, projAuth.data.project.id]
  );
  const mig = migRes.rows[0];
  if (!mig) {
    throw new DevDatabaseError("Migration not found.", 404);
  }
  if (!mig.sql_down || !mig.sql_down.trim()) {
    throw new DevDatabaseError(
      `Migration v${mig.version} has no sqlDown script and is marked irreversible.`,
      409
    );
  }
  if (mig.status !== "applied") {
    throw new DevDatabaseError(
      `Only applied migrations can be rolled back (current status=${mig.status}).`,
      409
    );
  }

  const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(projAuth.data.project.id);
  if (!runtimeDb) {
    throw new DevDatabaseError("Project dev database is not provisioned.", 409);
  }

  const devPool = new Pool({ connectionString: runtimeDb.connectionUrl, max: 1 });
  const client = await devPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(mig.sql_down);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw new DevDatabaseError(
      `Rollback failed: ${err instanceof Error ? err.message : String(err)}`,
      400
    );
  } finally {
    client.release();
    await devPool.end();
  }

  const updated = await dbQuery<{
    id: string;
    project_id: string;
    dev_db_id: string;
    version: number;
    title: string;
    sql_up: string;
    sql_down: string | null;
    checksum_sha256: string;
    destructive_ops_json: DestructiveMigrationOp[];
    reversibility_assessment: MigrationReversibility;
    dry_run_passed: boolean;
    dry_run_summary: string | null;
    status: ProjectDevMigrationRecord["status"];
    applied_by: string | null;
    applied_at: Date | string | null;
    rolled_back_at: Date | string | null;
    error_message: string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `UPDATE project_dev_migrations
     SET status = 'rolled_back', rolled_back_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [mig.id]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_dev_db.migration_rollback",
    resourceType: "project_dev_migration",
    resourceId: mig.id,
    decision: "allow",
    reason: `Rolled back migration v${mig.version} on isolated dev DB ${runtimeDb.dbName}.`,
    metadata: { projectId: projAuth.data.project.id, dbName: runtimeDb.dbName },
  });

  return mapMigrationRow(updated.rows[0]);
}

function findPgClientBinary(binaryName: "pg_dump" | "psql"): string | null {
  const exe = process.platform === "win32" ? `${binaryName}.exe` : binaryName;
  const localCandidate = path.resolve(
    process.cwd(),
    ".tools",
    "postgres-bin",
    "pgsql",
    "bin",
    exe
  );
  if (fs.existsSync(localCandidate)) return localCandidate;
  return null;
}

export async function createDevDbSnapshot(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
}): Promise<{ snapshotRelPath: string; snapshotBytes: number; createdAt: string }> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(projAuth.data.project.id);
  if (!runtimeDb) {
    throw new DevDatabaseError("Project dev database is not provisioned.", 409);
  }

  const snapDir = path.resolve(
    process.cwd(),
    "data",
    "dev-db-snapshots",
    projAuth.data.project.id
  );
  fs.mkdirSync(snapDir, { recursive: true });
  const snapName = `snapshot_${new Date().toISOString().replace(/[:.]/g, "-")}.sql`;
  const absSnapPath = path.join(snapDir, snapName);
  const relSnapPath = `data/dev-db-snapshots/${projAuth.data.project.id}/${snapName}`;

  const pgDumpPath = findPgClientBinary("pg_dump");
  if (!pgDumpPath) {
    throw new DevDatabaseError(
      "pg_dump binary not found under .tools/postgres-bin/pgsql/bin.",
      500
    );
  }

  await execFileAsync(
    pgDumpPath,
    [
      runtimeDb.connectionUrl,
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-privileges",
      "--inserts",
      "-f",
      absSnapPath,
    ],
    { windowsHide: true, timeout: 60_000 }
  );

  const bytes = fs.statSync(absSnapPath).size;
  const createdAt = new Date().toISOString();
  await dbQuery(
    `UPDATE project_dev_databases
     SET last_snapshot_path = $2, last_snapshot_at = NOW(), updated_at = NOW()
     WHERE project_id = $1`,
    [projAuth.data.project.id, relSnapPath]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_dev_db.snapshot_create",
    resourceType: "project_dev_database",
    resourceId: projAuth.data.project.id,
    decision: "allow",
    reason: `Captured isolated dev DB snapshot ${relSnapPath} (${bytes} bytes).`,
    metadata: { dbName: runtimeDb.dbName, relSnapPath, bytes },
  });

  return { snapshotRelPath: relSnapPath, snapshotBytes: bytes, createdAt };
}

export async function restoreDevDbSnapshot(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  snapshotRelPath?: string;
}): Promise<{ restoredFrom: string; restoredAt: string }> {
  await ensureDatabaseSchema();
  const projAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projAuth.ok) {
    throw new DevDatabaseError(projAuth.error, projAuth.status);
  }

  const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(projAuth.data.project.id);
  if (!runtimeDb) {
    throw new DevDatabaseError("Project dev database is not provisioned.", 409);
  }

  const dbRow = await dbQuery<{ last_snapshot_path: string | null }>(
    `SELECT last_snapshot_path FROM project_dev_databases WHERE project_id = $1`,
    [projAuth.data.project.id]
  );
  const relPath = input.snapshotRelPath?.trim() || dbRow.rows[0]?.last_snapshot_path;
  if (!relPath) {
    throw new DevDatabaseError("No dev database snapshot exists to restore.", 404);
  }

  const allowedRoot = fs.realpathSync(
    path.resolve(process.cwd(), "data", "dev-db-snapshots", projAuth.data.project.id)
  );
  const absCandidate = path.resolve(process.cwd(), relPath);
  if (!fs.existsSync(absCandidate)) {
    throw new DevDatabaseError(`Snapshot file "${relPath}" does not exist.`, 404);
  }
  const realTarget = fs.realpathSync(absCandidate);
  if (!realTarget.startsWith(allowedRoot + path.sep)) {
    throw new DevDatabaseError(
      "Snapshot path must reside strictly within the authorized project's snapshot directory.",
      403
    );
  }

  const psqlPath = findPgClientBinary("psql");
  if (!psqlPath) {
    throw new DevDatabaseError(
      "psql binary not found under .tools/postgres-bin/pgsql/bin.",
      500
    );
  }

  await execFileAsync(
    psqlPath,
    [runtimeDb.connectionUrl, "-v", "ON_ERROR_STOP=1", "-f", realTarget],
    { windowsHide: true, timeout: 60_000 }
  );

  const restoredAt = new Date().toISOString();
  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "project_dev_db.snapshot_restore",
    resourceType: "project_dev_database",
    resourceId: projAuth.data.project.id,
    decision: "allow",
    reason: `Restored isolated dev DB ${runtimeDb.dbName} from snapshot ${relPath}.`,
    metadata: { dbName: runtimeDb.dbName, relPath },
  });

  return { restoredFrom: relPath, restoredAt };
}
