import crypto from "crypto";
import fs from "fs";
import path from "path";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { getDeploymentProvider } from "./deploymentProvider";
import { getSandboxProvider } from "./sandbox/dockerVmSandbox";
import { getCanonicalWorkspacesRoot } from "./workspace";

export interface OrphanedResourceEntry {
  kind: "workspace_dir" | "delivery_package_dir" | "staging_dir" | "dev_database";
  identifier: string;
  detail: string;
}

export interface FailedCleanupEntry {
  resourceKind: string;
  resourceId: string;
  error: string;
}

export interface RetentionRunRecord {
  id: string;
  actorId: string | null;
  expiredPreviews: number;
  expiredPackages: number;
  expiredWorkspaces: number;
  orphanedResources: OrphanedResourceEntry[];
  failedCleanups: FailedCleanupEntry[];
  alertLevel: "none" | "warning" | "critical";
  executedAt: string;
}

export interface CodingOperationsSummary {
  generatedAt: string;
  scope: { projectId: string | null };
  metrics: {
    codingJobsTotal: number;
    codingJobsSucceeded: number;
    codingJobsFailed: number;
    codingJobsCancelled: number;
    successRatePct: number | null;
    avgJobDurationMs: number | null;
    codingInferenceCalls: number;
    codingPromptTokens: number;
    codingCompletionTokens: number;
    codingTotalTokens: number;
    releasesTotal: number;
    releasesDeployed: number;
    releasesRolledBack: number;
    releasesFailed: number;
    avgReleaseDurationMs: number | null;
    storageBytesDeliveryPackages: number;
    storageBytesStagingDeployments: number;
    processRssBytes: number;
    processHeapUsedBytes: number;
  };
  alerts: Array<{
    level: "warning" | "critical";
    source: string;
    message: string;
    at: string;
  }>;
  latestRetentionRun: RetentionRunRecord | null;
}

function measureDirBytes(rootDir: string): number {
  if (!fs.existsSync(rootDir)) return 0;
  let total = 0;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) total += fs.statSync(p).size;
    }
  };
  walk(rootDir);
  return total;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

/**
 * Runs retention cleanup across expired previews, delivery packages, and workspaces,
 * and audits failed cleanups or orphaned disk/DB resources.
 */
export async function runCodingRetentionAndOrphanSweep(input: {
  actor: AuthenticatedEmployee;
  dryRun?: boolean;
}): Promise<RetentionRunRecord> {
  await ensureDatabaseSchema();

  const failedCleanups: FailedCleanupEntry[] = [];
  const orphans: OrphanedResourceEntry[] = [];

  // 1. Expired previews
  const expPreviews = await dbQuery<{
    id: string;
    container_id: string | null;
  }>(
    `SELECT id, container_id FROM coding_previews
     WHERE status IN ('starting', 'running') AND expires_at < NOW()`
  );
  let expiredPreviewsCount = 0;
  if (!input.dryRun) {
    const sandbox = getSandboxProvider();
    for (const p of expPreviews.rows) {
      try {
        await sandbox.stopPreview({ previewId: p.id, containerId: p.container_id });
        await dbQuery(
          `UPDATE coding_previews SET status = 'expired', stopped_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [p.id]
        );
        expiredPreviewsCount += 1;
      } catch (err) {
        failedCleanups.push({
          resourceKind: "coding_preview",
          resourceId: p.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } else {
    expiredPreviewsCount = expPreviews.rows.length;
  }

  // 2. Expired delivery packages
  const expPackages = await dbQuery<{
    id: string;
    package_rel_path: string;
  }>(
    `SELECT id, package_rel_path FROM coding_delivery_packages WHERE expires_at < NOW()`
  );
  let expiredPackagesCount = 0;
  if (!input.dryRun) {
    for (const pkg of expPackages.rows) {
      try {
        const abs = path.resolve(process.cwd(), pkg.package_rel_path);
        const pkgsRoot = path.resolve(process.cwd(), "data", "delivery-packages");
        if (fs.existsSync(abs) && abs.startsWith(pkgsRoot + path.sep)) {
          fs.rmSync(abs, { force: true });
        }
        await dbQuery(`DELETE FROM coding_delivery_packages WHERE id = $1`, [pkg.id]);
        expiredPackagesCount += 1;
      } catch (err) {
        failedCleanups.push({
          resourceKind: "delivery_package",
          resourceId: pkg.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } else {
    expiredPackagesCount = expPackages.rows.length;
  }

  // 3. Expired workspaces
  let expiredWorkspacesCount = 0;
  if (!input.dryRun) {
    const updWs = await dbQuery<{ id: string }>(
      `UPDATE coding_workspaces
       SET status = 'expired', updated_at = NOW()
       WHERE status = 'active' AND expires_at < NOW()
       RETURNING id`
    );
    expiredWorkspacesCount = updWs.rows.length;
  } else {
    const cntWs = await dbQuery<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM coding_workspaces WHERE status = 'active' AND expires_at < NOW()`
    );
    expiredWorkspacesCount = Number(cntWs.rows[0]?.cnt ?? 0);
  }

  // 4. Orphan detection across known projects, workspaces, releases, and PG dev DBs
  const [wsRows, pkgProjRows, relRows, pgDevRows, pgActualDbs] = await Promise.all([
    dbQuery<{ workspace_rel_path: string }>(
      `SELECT workspace_rel_path FROM coding_workspaces WHERE status != 'cleaned'`
    ),
    dbQuery<{ id: string }>(`SELECT id FROM projects`),
    dbQuery<{ id: string }>(`SELECT id FROM coding_releases`),
    dbQuery<{ db_name: string }>(
      `SELECT db_name FROM project_dev_databases WHERE status != 'destroyed'`
    ),
    dbQuery<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datname LIKE 'sanctiva_dev_%'`
    ),
  ]);

  const activeWsRelSet = new Set(
    wsRows.rows.map((r) => r.workspace_rel_path.replace(/\\/g, "/"))
  );
  const wsRoot = getCanonicalWorkspacesRoot();
  if (fs.existsSync(wsRoot)) {
    for (const clientDir of fs.readdirSync(wsRoot, { withFileTypes: true })) {
      if (!clientDir.isDirectory()) continue;
      const clientAbs = path.join(wsRoot, clientDir.name);
      for (const projDir of fs.readdirSync(clientAbs, { withFileTypes: true })) {
        if (!projDir.isDirectory()) continue;
        const projAbs = path.join(clientAbs, projDir.name);
        for (const wsDir of fs.readdirSync(projAbs, { withFileTypes: true })) {
          if (!wsDir.isDirectory()) continue;
          const rel = `${clientDir.name}/${projDir.name}/${wsDir.name}`;
          if (!activeWsRelSet.has(rel)) {
            orphans.push({
              kind: "workspace_dir",
              identifier: rel,
              detail: "Workspace directory on disk has no active coding_workspaces row.",
            });
          }
        }
      }
    }
  }

  const validProjIds = new Set(pkgProjRows.rows.map((r) => r.id));
  const pkgDiskRoot = path.resolve(process.cwd(), "data", "delivery-packages");
  if (fs.existsSync(pkgDiskRoot)) {
    for (const projDir of fs.readdirSync(pkgDiskRoot, { withFileTypes: true })) {
      if (projDir.isDirectory() && !validProjIds.has(projDir.name)) {
        orphans.push({
          kind: "delivery_package_dir",
          identifier: projDir.name,
          detail: "Delivery package directory belongs to deleted project.",
        });
      }
    }
  }

  const validReleaseIds = new Set(relRows.rows.map((r) => r.id));
  const stageDiskRoot = path.resolve(process.cwd(), "data", "staging-deployments");
  if (fs.existsSync(stageDiskRoot)) {
    for (const cDir of fs.readdirSync(stageDiskRoot, { withFileTypes: true })) {
      if (!cDir.isDirectory()) continue;
      for (const pDir of fs.readdirSync(path.join(stageDiskRoot, cDir.name), {
        withFileTypes: true,
      })) {
        if (!pDir.isDirectory()) continue;
        for (const rDir of fs.readdirSync(path.join(stageDiskRoot, cDir.name, pDir.name), {
          withFileTypes: true,
        })) {
          if (rDir.isDirectory() && !validReleaseIds.has(rDir.name)) {
            orphans.push({
              kind: "staging_dir",
              identifier: `${cDir.name}/${pDir.name}/${rDir.name}`,
              detail: "Staging deployment directory has no active coding_releases record.",
            });
          }
        }
      }
    }
  }

  const trackedDbNames = new Set(pgDevRows.rows.map((r) => r.db_name));
  for (const d of pgActualDbs.rows) {
    if (!trackedDbNames.has(d.datname)) {
      orphans.push({
        kind: "dev_database",
        identifier: d.datname,
        detail: "PostgreSQL sanctiva_dev_* database exists without active project_dev_databases record.",
      });
    }
  }

  const alertLevel: RetentionRunRecord["alertLevel"] =
    failedCleanups.length > 0 ? "critical" : orphans.length > 0 ? "warning" : "none";

  const runId = `ret_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const inserted = await dbQuery<{
    id: string;
    actor_id: string | null;
    expired_previews: number;
    expired_packages: number;
    expired_workspaces: number;
    orphaned_resources_json: OrphanedResourceEntry[];
    failed_cleanups_json: FailedCleanupEntry[];
    alert_level: RetentionRunRecord["alertLevel"];
    executed_at: Date | string;
  }>(
    `INSERT INTO coding_retention_runs (
      id, actor_id, expired_previews, expired_packages, expired_workspaces,
      orphaned_resources_json, failed_cleanups_json, alert_level
    ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)
    RETURNING *`,
    [
      runId,
      input.actor.id,
      expiredPreviewsCount,
      expiredPackagesCount,
      expiredWorkspacesCount,
      JSON.stringify(orphans.slice(0, 50)),
      JSON.stringify(failedCleanups.slice(0, 50)),
      alertLevel,
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coding.retention_sweep",
    resourceType: "coding_retention",
    resourceId: runId,
    decision: alertLevel === "critical" ? "deny" : "allow",
    reason: `Retention sweep finished (dryRun=${Boolean(input.dryRun)}): expiredPreviews=${expiredPreviewsCount}, expiredPackages=${expiredPackagesCount}, orphans=${orphans.length}, failedCleanups=${failedCleanups.length}.`,
  });

  const row = inserted.rows[0];
  return {
    id: row.id,
    actorId: row.actor_id,
    expiredPreviews: row.expired_previews,
    expiredPackages: row.expired_packages,
    expiredWorkspaces: row.expired_workspaces,
    orphanedResources: row.orphaned_resources_json,
    failedCleanups: row.failed_cleanups_json,
    alertLevel: row.alert_level,
    executedAt: toIso(row.executed_at),
  };
}

export async function getCodingOperationsSummary(input: {
  actor: AuthenticatedEmployee;
  projectId?: string | null;
}): Promise<CodingOperationsSummary> {
  await ensureDatabaseSchema();

  let projectFilter: string | null = null;
  if (input.projectId?.trim()) {
    const auth = await getAuthorizedProject(input.actor, input.projectId.trim(), "read");
    if (!auth.ok) {
      throw new Error(auth.error);
    }
    projectFilter = auth.data.project.id;
  } else if (input.actor.role !== "admin") {
    throw new Error("Global coding operations metrics require administrator role or explicit projectId.");
  }

  const [jobRes, tokenRes, relRes, alertRelRes, activeDeployedRes, retRes] =
    await Promise.all([
      dbQuery<{
        total: string;
        succeeded: string;
        failed: string;
        cancelled: string;
        avg_ms: string | null;
      }>(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(*) FILTER (WHERE state IN ('preview_ready','awaiting_review','completed'))::text AS succeeded,
           COUNT(*) FILTER (WHERE state = 'failed')::text AS failed,
           COUNT(*) FILTER (WHERE state = 'cancelled')::text AS cancelled,
           ROUND(AVG(EXTRACT(EPOCH FROM (updated_at - created_at)) * 1000))::text AS avg_ms
         FROM coding_jobs
         WHERE ($1::text IS NULL OR project_id = $1)`,
        [projectFilter]
      ),
      dbQuery<{
        calls: string;
        prompt_tokens: string;
        completion_tokens: string;
        total_tokens: string;
      }>(
        `SELECT
           COUNT(*)::text AS calls,
           COALESCE(SUM(prompt_tokens), 0)::text AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0)::text AS completion_tokens,
           COALESCE(SUM(total_tokens), 0)::text AS total_tokens
         FROM inference_runs
         WHERE call_kind IN ('coding_plan','coding_edit','coding_repair','coding_summarize')
           AND ($1::text IS NULL OR task_id IN (SELECT task_id FROM coding_jobs WHERE project_id = $1 AND task_id IS NOT NULL))`,
        [projectFilter]
      ),
      dbQuery<{
        total: string;
        deployed: string;
        rolled_back: string;
        failed: string;
        avg_ms: string | null;
      }>(
        `SELECT
           COUNT(*)::text AS total,
           COUNT(*) FILTER (WHERE pipeline_stage = 'deployed')::text AS deployed,
           COUNT(*) FILTER (WHERE pipeline_stage = 'rolled_back')::text AS rolled_back,
           COUNT(*) FILTER (WHERE pipeline_stage = 'failed')::text AS failed,
           ROUND(AVG(elapsed_ms))::text AS avg_ms
         FROM coding_releases
         WHERE ($1::text IS NULL OR project_id = $1)`,
        [projectFilter]
      ),
      dbQuery<{
        id: string;
        alert_level: "warning" | "critical";
        alert_message: string | null;
        updated_at: Date | string;
      }>(
        `SELECT id, alert_level, alert_message, updated_at
         FROM coding_releases
         WHERE alert_level IN ('warning', 'critical')
           AND ($1::text IS NULL OR project_id = $1)
         ORDER BY updated_at DESC LIMIT 10`,
        [projectFilter]
      ),
      dbQuery<{
        id: string;
        project_id: string;
        client_org_id: string;
        target_id: string;
        environment: "staging" | "production";
        git_commit_sha: string;
        artifact_sha256: string;
        provider_kind: "local_staging" | "configured_webhook";
        endpoint_url: string;
        health_path: string | null;
      }>(
        `SELECT r.id, r.project_id, r.client_org_id, r.target_id, r.environment,
                r.git_commit_sha, r.artifact_sha256, t.provider_kind, t.endpoint_url,
                t.approved_config_json->>'healthPath' AS health_path
         FROM coding_releases r
         JOIN deployment_targets t ON t.id = r.target_id
         WHERE r.pipeline_stage = 'deployed'
           AND ($1::text IS NULL OR r.project_id = $1)
         ORDER BY r.updated_at DESC LIMIT 5`,
        [projectFilter]
      ),
      dbQuery<{
        id: string;
        actor_id: string | null;
        expired_previews: number;
        expired_packages: number;
        expired_workspaces: number;
        orphaned_resources_json: OrphanedResourceEntry[];
        failed_cleanups_json: FailedCleanupEntry[];
        alert_level: RetentionRunRecord["alertLevel"];
        executed_at: Date | string;
      }>(`SELECT * FROM coding_retention_runs ORDER BY executed_at DESC LIMIT 1`),
    ]);

  const alerts: CodingOperationsSummary["alerts"] = alertRelRes.rows.map((r) => ({
    level: r.alert_level,
    source: `release:${r.id}`,
    message: r.alert_message || "Release alert raised.",
    at: toIso(r.updated_at),
  }));

  // Live health probe on active staging releases
  for (const dep of activeDeployedRes.rows) {
    if (dep.provider_kind === "local_staging") {
      const provider = getDeploymentProvider("local_staging");
      const status = await provider.getStatus({
        releaseId: dep.id,
        projectId: dep.project_id,
        clientOrgId: dep.client_org_id,
        targetId: dep.target_id,
        environment: dep.environment,
        providerKind: dep.provider_kind,
        deployDir: null,
        listenUrl: dep.endpoint_url,
        healthPath: dep.health_path || "/api/health",
        expectedCommitSha: dep.git_commit_sha,
        expectedArtifactSha256: dep.artifact_sha256,
      });
      if (!status.alive) {
        alerts.push({
          level: "warning",
          source: `health:${dep.id}`,
          message: `Deployed staging release ${dep.id} listener is inactive in current server process (${status.detail}).`,
          at: new Date().toISOString(),
        });
      }
    }
  }

  const latestRetention: RetentionRunRecord | null = retRes.rows[0]
    ? {
        id: retRes.rows[0].id,
        actorId: retRes.rows[0].actor_id,
        expiredPreviews: retRes.rows[0].expired_previews,
        expiredPackages: retRes.rows[0].expired_packages,
        expiredWorkspaces: retRes.rows[0].expired_workspaces,
        orphanedResources: retRes.rows[0].orphaned_resources_json,
        failedCleanups: retRes.rows[0].failed_cleanups_json,
        alertLevel: retRes.rows[0].alert_level,
        executedAt: toIso(retRes.rows[0].executed_at),
      }
    : null;

  if (
    latestRetention &&
    (latestRetention.failedCleanups.length > 0 ||
      latestRetention.orphanedResources.length > 0)
  ) {
    alerts.push({
      level: latestRetention.failedCleanups.length > 0 ? "critical" : "warning",
      source: `retention:${latestRetention.id}`,
      message: `Retention audit found ${latestRetention.orphanedResources.length} orphan(s) and ${latestRetention.failedCleanups.length} failed cleanup(s).`,
      at: latestRetention.executedAt,
    });
  }

  const j = jobRes.rows[0];
  const t = tokenRes.rows[0];
  const rel = relRes.rows[0];
  const totalFinished = Number(j.succeeded) + Number(j.failed);
  const successRatePct =
    totalFinished > 0
      ? Math.round((Number(j.succeeded) / totalFinished) * 1000) / 10
      : null;

  const pkgBytes = measureDirBytes(
    projectFilter
      ? path.resolve(process.cwd(), "data", "delivery-packages", projectFilter)
      : path.resolve(process.cwd(), "data", "delivery-packages")
  );
  const stageBytes = measureDirBytes(
    path.resolve(process.cwd(), "data", "staging-deployments")
  );
  const mem = process.memoryUsage();

  return {
    generatedAt: new Date().toISOString(),
    scope: { projectId: projectFilter },
    metrics: {
      codingJobsTotal: Number(j.total),
      codingJobsSucceeded: Number(j.succeeded),
      codingJobsFailed: Number(j.failed),
      codingJobsCancelled: Number(j.cancelled),
      successRatePct,
      avgJobDurationMs: j.avg_ms ? Number(j.avg_ms) : null,
      codingInferenceCalls: Number(t.calls),
      codingPromptTokens: Number(t.prompt_tokens),
      codingCompletionTokens: Number(t.completion_tokens),
      codingTotalTokens: Number(t.total_tokens),
      releasesTotal: Number(rel.total),
      releasesDeployed: Number(rel.deployed),
      releasesRolledBack: Number(rel.rolled_back),
      releasesFailed: Number(rel.failed),
      avgReleaseDurationMs: rel.avg_ms ? Number(rel.avg_ms) : null,
      storageBytesDeliveryPackages: pkgBytes,
      storageBytesStagingDeployments: stageBytes,
      processRssBytes: mem.rss,
      processHeapUsedBytes: mem.heapUsed,
    },
    alerts,
    latestRetentionRun: latestRetention,
  };
}
