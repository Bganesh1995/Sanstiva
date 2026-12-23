import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { detectAndMarkConfigDrift } from "@/lib/benchmarks/benchmarksRepo";
import { getPgPool, dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type {
  PromptRoleKey,
  PromptTemplateSummary,
  PromptTemplateVersionRecord,
} from "./types";

const VALID_ROLES = new Set<PromptRoleKey>([
  "coordinator",
  "knowledge",
  "project",
  "reporting",
  "developer",
]);

interface DbPromptTemplateRow {
  role_key: PromptRoleKey;
  display_name: string;
  description: string;
  published_version: number | null;
  latest_version?: number | string | null;
  active_instructions?: string | null;
  updated_at: Date | string;
}

interface DbPromptVersionRow {
  id: string | number;
  role_key: PromptRoleKey;
  version: number;
  system_instructions: string;
  change_notes: string;
  status: "draft" | "published" | "archived";
  created_by: string | null;
  published_by: string | null;
  created_at: Date | string;
  published_at: Date | string | null;
}

export function parsePromptRoleKey(raw: unknown): PromptRoleKey | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase() as PromptRoleKey;
  return VALID_ROLES.has(trimmed) ? trimmed : null;
}

export function mapAgentNameToPromptRole(agentName?: string | null): PromptRoleKey {
  if (!agentName) return "coordinator";
  const lower = agentName.toLowerCase();
  if (lower.includes("developer") || lower.includes("coding")) {
    return "developer";
  }
  if (lower.includes("document") || lower.includes("research") || lower.includes("knowledge")) {
    return "knowledge";
  }
  if (lower.includes("project")) {
    return "project";
  }
  if (lower.includes("creative") || lower.includes("report")) {
    return "reporting";
  }
  return "coordinator";
}

function mapVersionRow(row: DbPromptVersionRow): PromptTemplateVersionRecord {
  return {
    id: Number(row.id),
    roleKey: row.role_key,
    version: row.version,
    systemInstructions: row.system_instructions,
    changeNotes: row.change_notes,
    status: row.status,
    createdBy: row.created_by,
    publishedBy: row.published_by,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    publishedAt:
      row.published_at instanceof Date
        ? row.published_at.toISOString()
        : row.published_at
        ? String(row.published_at)
        : null,
  };
}

export async function listPromptTemplates(): Promise<PromptTemplateSummary[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbPromptTemplateRow>(
    `SELECT
       pt.role_key,
       pt.display_name,
       pt.description,
       pt.published_version,
       pt.updated_at,
       COALESCE((SELECT MAX(ptv2.version) FROM prompt_template_versions ptv2 WHERE ptv2.role_key = pt.role_key), 0) AS latest_version,
       ptv.system_instructions AS active_instructions
     FROM prompt_templates pt
     LEFT JOIN prompt_template_versions ptv
       ON ptv.role_key = pt.role_key AND ptv.version = pt.published_version
     ORDER BY CASE pt.role_key
       WHEN 'coordinator' THEN 1
       WHEN 'knowledge' THEN 2
       WHEN 'project' THEN 3
       WHEN 'reporting' THEN 4
       ELSE 5
     END`
  );

  return res.rows.map((row) => ({
    roleKey: row.role_key,
    displayName: row.display_name,
    description: row.description,
    publishedVersion: row.published_version,
    latestVersion: Number(row.latest_version ?? 0),
    activeInstructions: row.active_instructions ?? "",
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  }));
}

export async function listPromptVersions(
  roleKey: PromptRoleKey
): Promise<PromptTemplateVersionRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbPromptVersionRow>(
    `SELECT *
     FROM prompt_template_versions
     WHERE role_key = $1
     ORDER BY version DESC`,
    [roleKey]
  );
  return res.rows.map(mapVersionRow);
}

export async function getPublishedPromptTemplate(roleKey: PromptRoleKey): Promise<{
  roleKey: PromptRoleKey;
  displayName: string;
  version: number;
  versionId: number;
  systemInstructions: string;
}> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    role_key: PromptRoleKey;
    display_name: string;
    version: number;
    version_id: string | number;
    system_instructions: string;
  }>(
    `SELECT
       pt.role_key,
       pt.display_name,
       ptv.version,
       ptv.id AS version_id,
       ptv.system_instructions
     FROM prompt_templates pt
     INNER JOIN prompt_template_versions ptv
       ON ptv.role_key = pt.role_key AND ptv.version = pt.published_version
     WHERE pt.role_key = $1
     LIMIT 1`,
    [roleKey]
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error(`No published prompt template found for role "${roleKey}".`);
  }

  return {
    roleKey: row.role_key,
    displayName: row.display_name,
    version: row.version,
    versionId: Number(row.version_id),
    systemInstructions: row.system_instructions,
  };
}

export async function createPromptVersion(input: {
  actor: AuthenticatedEmployee;
  roleKey: PromptRoleKey;
  systemInstructions: string;
  changeNotes?: string;
  publishImmediately?: boolean;
}): Promise<PromptTemplateVersionRecord> {
  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();

  const trimmedInstructions = input.systemInstructions.trim();
  const changeNotes = (input.changeNotes ?? "").trim().slice(0, 300);
  const publishNow = Boolean(input.publishImmediately);

  let createdVersion: PromptTemplateVersionRecord;
  try {
    await client.query("BEGIN");

    const tmplRes = await client.query<{
      role_key: PromptRoleKey;
      published_version: number | null;
    }>(
      `SELECT role_key, published_version
       FROM prompt_templates
       WHERE role_key = $1
       FOR UPDATE`,
      [input.roleKey]
    );
    if (tmplRes.rows.length === 0) {
      throw new Error(`Prompt role "${input.roleKey}" does not exist.`);
    }

    const maxRes = await client.query<{ max_ver: number | string | null }>(
      `SELECT COALESCE(MAX(version), 0) AS max_ver
       FROM prompt_template_versions
       WHERE role_key = $1`,
      [input.roleKey]
    );
    const nextVersion = Number(maxRes.rows[0]?.max_ver ?? 0) + 1;

    if (publishNow) {
      await client.query(
        `UPDATE prompt_template_versions
         SET status = 'archived'
         WHERE role_key = $1 AND status = 'published'`,
        [input.roleKey]
      );
    }

    const insertRes = await client.query<DbPromptVersionRow>(
      `INSERT INTO prompt_template_versions (
         role_key, version, system_instructions, change_notes, status,
         created_by, published_by, published_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [
        input.roleKey,
        nextVersion,
        trimmedInstructions,
        changeNotes || (publishNow ? `Published v${nextVersion}` : `Draft v${nextVersion}`),
        publishNow ? "published" : "draft",
        input.actor.id,
        publishNow ? input.actor.id : null,
        publishNow ? new Date().toISOString() : null,
      ]
    );

    if (publishNow) {
      await client.query(
        `UPDATE prompt_templates
         SET published_version = $2, updated_at = NOW()
         WHERE role_key = $1`,
        [input.roleKey, nextVersion]
      );
    } else {
      await client.query(
        `UPDATE prompt_templates SET updated_at = NOW() WHERE role_key = $1`,
        [input.roleKey]
      );
    }

    await client.query("COMMIT");
    createdVersion = mapVersionRow(insertRes.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: publishNow ? "prompt.version_published" : "prompt.version_drafted",
    resourceType: "prompt_template",
    resourceId: `${input.roleKey}@v${createdVersion.version}`,
    decision: "allow",
    reason: publishNow
      ? `Created and published ${input.roleKey} v${createdVersion.version}`
      : `Created draft ${input.roleKey} v${createdVersion.version}`,
    metadata: {
      roleKey: input.roleKey,
      version: createdVersion.version,
      changeNotes: createdVersion.changeNotes,
    },
  });

  if (publishNow) {
    await detectAndMarkConfigDrift();
  }

  return createdVersion;
}

export async function publishPromptVersion(input: {
  actor: AuthenticatedEmployee;
  roleKey: PromptRoleKey;
  version: number;
}): Promise<
  | { ok: true; template: PromptTemplateSummary; publishedVersion: PromptTemplateVersionRecord }
  | { ok: false; status: 404; error: string }
> {
  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();

  let previousVersion: number | null = null;
  let publishedRow: DbPromptVersionRow | null = null;

  try {
    await client.query("BEGIN");

    const tmplRes = await client.query<{ published_version: number | null }>(
      `SELECT published_version FROM prompt_templates WHERE role_key = $1 FOR UPDATE`,
      [input.roleKey]
    );
    if (tmplRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: `Prompt role "${input.roleKey}" not found.` };
    }
    previousVersion = tmplRes.rows[0].published_version;

    const targetRes = await client.query<DbPromptVersionRow>(
      `SELECT * FROM prompt_template_versions WHERE role_key = $1 AND version = $2 FOR UPDATE`,
      [input.roleKey, input.version]
    );
    if (targetRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 404,
        error: `Version v${input.version} for role "${input.roleKey}" does not exist.`,
      };
    }

    await client.query(
      `UPDATE prompt_template_versions
       SET status = 'archived'
       WHERE role_key = $1 AND status = 'published' AND version <> $2`,
      [input.roleKey, input.version]
    );

    const updateRes = await client.query<DbPromptVersionRow>(
      `UPDATE prompt_template_versions
       SET status = 'published',
           published_by = $3,
           published_at = NOW()
       WHERE role_key = $1 AND version = $2
       RETURNING *`,
      [input.roleKey, input.version, input.actor.id]
    );
    publishedRow = updateRes.rows[0];

    await client.query(
      `UPDATE prompt_templates
       SET published_version = $2, updated_at = NOW()
       WHERE role_key = $1`,
      [input.roleKey, input.version]
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const isRevert = previousVersion !== null && input.version < previousVersion;
  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: isRevert ? "prompt.version_reverted" : "prompt.version_published",
    resourceType: "prompt_template",
    resourceId: `${input.roleKey}@v${input.version}`,
    decision: "allow",
    reason: isRevert
      ? `Reverted ${input.roleKey} active prompt from v${previousVersion} to v${input.version}`
      : `Published ${input.roleKey} v${input.version}`,
    metadata: {
      roleKey: input.roleKey,
      previousVersion,
      publishedVersion: input.version,
    },
  });

  await detectAndMarkConfigDrift();

  const allTemplates = await listPromptTemplates();
  const template = allTemplates.find((t) => t.roleKey === input.roleKey)!;

  return {
    ok: true,
    template,
    publishedVersion: mapVersionRow(publishedRow!),
  };
}
