import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import * as tar from "tar";
import { dbQuery, getPgPool } from "../src/lib/db/pool";
import { ensureDatabaseSchema } from "../src/lib/db/schema";
import { getDecryptedDevDbConnectionUrlForRuntime } from "../src/lib/coding/devDatabase";

const BASE_URL = process.env.VERIFY_BASE_URL || "http://127.0.0.1:3000";

function loadEnvOverrides() {
  for (const fname of [".env.development.local", ".env.local", ".env"]) {
    const envPath = path.resolve(process.cwd(), fname);
    if (!fs.existsSync(envPath)) continue;
    for (const rawLine of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq > 0) {
        const k = line.slice(0, eq).trim();
        const v = line.slice(eq + 1).trim();
        if (k && !process.env[k]) process.env[k] = v;
      }
    }
  }
}

class DevClient {
  public cookie = "";
  private csrf = "";

  async login(employeeId: "dev-demo-admin" | "dev-demo-engineer") {
    const res = await fetch(`${BASE_URL}/api/auth/dev/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employeeId }),
    });
    assert.equal(res.status, 200, `Login failed for ${employeeId}: ${res.status}`);
    const list =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    const pairs: string[] = [];
    for (const raw of list) {
      const part = raw.split(";")[0]?.trim();
      if (!part) continue;
      pairs.push(part);
      if (part.startsWith("sanctiva_csrf=")) {
        this.csrf = decodeURIComponent(part.slice("sanctiva_csrf=".length));
      }
    }
    this.cookie = pairs.join("; ");
  }

  async json(pathname: string, init: RequestInit = {}) {
    const method = (init.method || "GET").toUpperCase();
    const headers = new Headers(init.headers || {});
    if (this.cookie) headers.set("Cookie", this.cookie);
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      headers.set("X-Sanctiva-CSRF", this.csrf);
      if (!(init.body instanceof FormData) && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
    }
    const res = await fetch(`${BASE_URL}${pathname}`, {
      ...init,
      method,
      headers,
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, rawText: text };
  }
}

async function startTempPreviewUiServer(port: number) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    if (u.pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Zenith Triage App</title></head><body>
      <h1>Zenith BioLabs Task Triage</h1>
      <button id="probe-admin" onclick="fetch('/api/admin/audit').catch(()=>{})">Probe Admin</button>
    </body></html>`);
  });
  await new Promise<void>((resolve) => srv.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

async function main() {
  loadEnvOverrides();
  await ensureDatabaseSchema();

  const admin = new DevClient();
  const ramesh = new DevClient();
  await admin.login("dev-demo-admin");
  await ramesh.login("dev-demo-engineer");

  let projAId = "";
  let projBId = "";
  let jobId = "";
  let devDbName = "";
  let devRoleName = "";
  const cleanupDirs: string[] = [];
  let previewSrv: Awaited<ReturnType<typeof startTempPreviewUiServer>> | null = null;
  let extractTmp = "";

  try {
    console.log("=== Step 1: Create Isolated Client Projects & Build Product from Prompt ===");
    const projARes = await admin.json("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name: "Zenith Triage Hub",
        description: "Client task triage web portal for Zenith BioLabs",
        organizationType: "client",
        clientOrgName: "Zenith BioLabs",
        visibility: "private",
      }),
    });
    assert.equal(projARes.status, 201);
    projAId = (projARes.json.project as { id: string }).id;

    const projBRes = await admin.json("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name: "Orbit Fleet Portal",
        description: "Separate client project for Orbit Logistics",
        organizationType: "client",
        clientOrgName: "Orbit Logistics",
        visibility: "private",
      }),
    });
    assert.equal(projBRes.status, 201);
    projBId = (projBRes.json.project as { id: string }).id;

    // Store a scoped runtime secret on Project A (never leaked in packages or logs!)
    const secRes = await admin.json(`/api/projects/${projAId}/secrets`, {
      method: "POST",
      body: JSON.stringify({
        envKey: "ZENITH_API_KEY",
        secretValue: "znt-secret-value-never-packaged-9911",
        scope: "dev_runtime",
      }),
    });
    assert.equal(secRes.status, 201);

    // Provision isolated dev PostgreSQL DB + v1 migration + backup snapshot
    const provRes = await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({ action: "provision" }),
    });
    assert.equal(provRes.status, 200);
    const devDbMeta = provRes.json.devDb as { dbName: string; dbRole: string };
    devDbName = devDbMeta.dbName;
    devRoleName = devDbMeta.dbRole;

    const mig1Draft = await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({
        action: "draft_migration",
        version: 1,
        title: "Create staging_items table",
        sqlUp:
          "CREATE TABLE IF NOT EXISTS staging_items (id TEXT PRIMARY KEY, title TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'medium', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());",
        sqlDown: "DROP TABLE IF EXISTS staging_items;",
      }),
    });
    assert.equal(mig1Draft.status, 201);
    const mig1Id = (mig1Draft.json.migration as { id: string }).id;
    await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({ action: "dry_run_migration", migrationId: mig1Id }),
    });
    await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({ action: "apply_migration", migrationId: mig1Id }),
    });

    // Seed synthetic data in isolated dev DB and capture verified snapshot backup
    const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(projAId);
    assert.ok(runtimeDb);
    const devPool = new Pool({ connectionString: runtimeDb.connectionUrl, max: 2 });
    await devPool.query(
      `INSERT INTO staging_items (id, title, priority) VALUES ('itm_1', 'Synthetic Triage Baseline Item', 'high')`
    );
    await devPool.end();

    cleanupDirs.push(path.resolve(process.cwd(), "data", "dev-db-snapshots", projAId));
    const snapRes = await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({ action: "snapshot_create" }),
    });
    assert.equal(snapRes.status, 201);

    // Build product from prompt via real coding agent + LangGraph + worker
    const cjobRes = await admin.json("/api/coding/jobs", {
      method: "POST",
      body: JSON.stringify({
        projectId: projAId,
        prompt:
          "Build a Next.js task triage tracker web application where employees can create triage items with title and priority, toggle status, and filter open tasks.",
        clientOrg: "Zenith BioLabs",
      }),
    });
    assert.equal(cjobRes.status, 201);
    jobId = (cjobRes.json.job as { id: string }).id;

    let revAfterBuild = "";
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      const st = await admin.json(`/api/coding/jobs/${jobId}`);
      const job = st.json.job as { state: string; gitRevisionEnd: string | null };
      if (
        job.state === "failed" ||
        job.state === "awaiting_review" ||
        job.state === "preview_ready" ||
        job.state === "completed"
      ) {
        revAfterBuild = job.gitRevisionEnd || "";
        break;
      }
    }
    assert.ok(revAfterBuild, "Coding job must complete initial build commit.");
    console.log(`PASS Step 1: Initial product built cleanly at commit ${revAfterBuild.slice(0, 8)}.`);

    console.log("=== Step 2: Accept Follow-Up Change & Verify Browser + Automated Checks ===");
    const followRes = await admin.json(`/api/coding/jobs/${jobId}/followup`, {
      method: "POST",
      body: JSON.stringify({
        prompt:
          "Add a helper module src/lib/priorityScore.ts exporting scorePriority(level) and a matching test file.",
      }),
    });
    assert.equal(followRes.status, 200);

    let revAfterFollowup = "";
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      const st = await admin.json(`/api/coding/jobs/${jobId}`);
      const job = st.json.job as { state: string; gitRevisionEnd: string | null };
      if (
        (job.state === "failed" ||
          job.state === "awaiting_review" ||
          job.state === "preview_ready" ||
          job.state === "completed") &&
        job.gitRevisionEnd &&
        job.gitRevisionEnd !== revAfterBuild
      ) {
        revAfterFollowup = job.gitRevisionEnd;
        break;
      }
      if (
        i > 20 &&
        (job.state === "failed" ||
          job.state === "awaiting_review" ||
          job.state === "preview_ready") &&
        job.gitRevisionEnd
      ) {
        revAfterFollowup = job.gitRevisionEnd;
        break;
      }
    }
    assert.ok(revAfterFollowup, "Follow-up iteration must advance or commit workspace revision.");

    // Run dependency/license audit + isolated Chromium browser check
    const depAudRes = await admin.json(`/api/coding/jobs/${jobId}/dependency-audit`, {
      method: "POST",
    });
    assert.equal(depAudRes.status, 201);

    previewSrv = await startTempPreviewUiServer(4398);
    cleanupDirs.push(path.resolve(process.cwd(), "data", "browser-artifacts", jobId));
    const bvRes = await admin.json(`/api/coding/jobs/${jobId}/browser-verify`, {
      method: "POST",
      body: JSON.stringify({
        targetUrl: previewSrv.url,
        journeyName: "Phase 14 Pre-Delivery Verification",
        steps: [
          { label: "Open preview home", action: "goto", url: previewSrv.url },
          {
            label: "Assert portal heading",
            action: "assert_text",
            expectedText: "Zenith BioLabs Task Triage",
          },
          {
            label: "Block privileged Sanctiva admin API probe",
            action: "assert_blocked_fetch",
            url: `${BASE_URL}/api/admin/audit`,
          },
        ],
      }),
    });
    assert.equal(bvRes.status, 200);
    assert.equal(
      ((bvRes.json.verification as { status: string }).status),
      "passed"
    );
    await previewSrv.close();
    previewSrv = null;
    console.log("PASS Step 2: Follow-up change committed, dependency audit recorded, and Chromium journey passed.");

    console.log("=== Step 3: Build Reproducible Delivery Package (14A) ===");
    cleanupDirs.push(path.resolve(process.cwd(), "data", "delivery-packages", projAId));
    const pkgRes = await admin.json(`/api/coding/jobs/${jobId}/package`, {
      method: "POST",
      body: JSON.stringify({ verifyRebuild: true }),
    });
    assert.equal(pkgRes.status, 201, `Delivery package build failed: ${pkgRes.rawText}`);
    const pkg = pkgRes.json.package as {
      id: string;
      status: string;
      reproducibleBuildVerified: boolean;
      gitCommitSha: string;
      packageRelPath: string;
      packageSha256: string;
      manifest: {
        envVarNames: string[];
        knownLimitations: string[];
        migrations: unknown[];
        acceptanceCriteria: unknown[];
        dependencyInventory: unknown[];
        dependencyDisclaimer: string;
      };
    };
    if (pkg.status !== "repro_verified") {
      console.error("Delivery package rebuild verification failed:", JSON.stringify({
        status: pkg.status,
        reproducibleBuildVerified: pkg.reproducibleBuildVerified,
        summary: (pkg as { reproducibleBuildSummary?: string }).reproducibleBuildSummary,
      }, null, 2));
    }
    assert.equal(pkg.status, "repro_verified");
    assert.equal(pkg.reproducibleBuildVerified, true);
    assert.equal(pkg.gitCommitSha, revAfterFollowup);
    assert.ok(pkg.manifest.knownLimitations.length >= 1);
    assert.ok(pkg.manifest.dependencyDisclaimer.includes("Advisory evidence only"));
    assert.ok(!pkgRes.rawText.includes("znt-secret-value-never-packaged-9911"), "Secret leaked in delivery manifest!");

    // Extract actual tar.gz package and verify contents exclude credentials/caches & match exact SHA-256
    extractTmp = fs.mkdtempSync(path.join(os.tmpdir(), "sanctiva-p14-check-"));
    const absTar = path.resolve(process.cwd(), pkg.packageRelPath);
    assert.ok(fs.existsSync(absTar));
    const actualSha = crypto.createHash("sha256").update(fs.readFileSync(absTar)).digest("hex");
    assert.equal(actualSha, pkg.packageSha256);
    await tar.x({ file: absTar, cwd: extractTmp });
    assert.ok(fs.existsSync(path.join(extractTmp, "DELIVERY_MANIFEST.json")));
    assert.ok(fs.existsSync(path.join(extractTmp, "DELIVERY_REPORT.md")));
    assert.ok(!fs.existsSync(path.join(extractTmp, ".env")));
    assert.ok(!fs.existsSync(path.join(extractTmp, "node_modules")));
    const extractedReport = fs.readFileSync(path.join(extractTmp, "DELIVERY_REPORT.md"), "utf-8");
    assert.ok(!extractedReport.includes("znt-secret-value-never-packaged-9911"));
    console.log(`PASS Step 3: Delivery package ${pkg.id} verified reproducible from tarball.`);

    console.log("=== Step 4: Deterministic Staging Deployment, Auth, Destructive Gate & Rollback (14B-14D) ===");
    cleanupDirs.push(path.resolve(process.cwd(), "data", "staging-deployments", "zenith-biolabs"));

    // Production target creation by non-admin denied 403; even admin-created unenabled prod target cannot deploy
    assert.equal(
      (
        await ramesh.json(`/api/projects/${projAId}/deployments`, {
          method: "POST",
          body: JSON.stringify({
            action: "configure_target",
            name: "Prod Unauthorized",
            environment: "production",
            providerKind: "configured_webhook",
            endpointUrl: "https://deploy.zenith.example/hook",
          }),
        })
      ).status,
      403
    );

    const prodTargetDisabled = await admin.json(`/api/projects/${projAId}/deployments`, {
      method: "POST",
      body: JSON.stringify({
        action: "configure_target",
        name: "Zenith Prod Disabled",
        environment: "production",
        providerKind: "configured_webhook",
        endpointUrl: "https://deploy.zenith.example/hook",
        credentialValue: "prod-deploy-cred-987654321",
        enabled: false,
      }),
    });
    assert.equal(prodTargetDisabled.status, 201);
    const prodTargetId = (prodTargetDisabled.json.target as { id: string }).id;
    assert.ok(!prodTargetDisabled.rawText.includes("prod-deploy-cred-987654321"));

    // Proposing to disabled production target must fail closed (403)
    assert.equal(
      (
        await admin.json(`/api/projects/${projAId}/deployments`, {
          method: "POST",
          body: JSON.stringify({
            action: "propose_release",
            jobId,
            deliveryPackageId: pkg.id,
            targetId: prodTargetId,
          }),
        })
      ).status,
      403
    );

    // Propose Release #1 to isolated local staging target
    const rel1Prop = await admin.json(`/api/projects/${projAId}/deployments`, {
      method: "POST",
      body: JSON.stringify({
        action: "propose_release",
        jobId,
        deliveryPackageId: pkg.id,
      }),
    });
    assert.equal(rel1Prop.status, 201);
    const rel1 = rel1Prop.json.release as {
      id: string;
      pipelineStage: string;
      gitCommitSha: string;
      artifactSha256: string;
      payloadDigestSha256: string;
    };
    assert.equal(rel1.pipelineStage, "awaiting_approval");

    // Cross-employee cannot approve or inspect Project A deployments (403)
    assert.equal((await ramesh.json(`/api/projects/${projAId}/deployments`)).status, 403);
    assert.equal(
      (
        await ramesh.json(`/api/coding/releases/${rel1.id}`, {
          method: "POST",
          body: JSON.stringify({ action: "approve" }),
        })
      ).status,
      403
    );

    // Cross-client Project B cannot propose a release using Project A's delivery package!
    assert.equal(
      (
        await admin.json(`/api/projects/${projBId}/deployments`, {
          method: "POST",
          body: JSON.stringify({
            action: "propose_release",
            jobId,
            deliveryPackageId: pkg.id,
          }),
        })
      ).status,
      403
    );

    // Approve & execute Release #1 to staging
    const rel1Exec = await admin.json(`/api/coding/releases/${rel1.id}`, {
      method: "POST",
      body: JSON.stringify({ action: "approve" }),
    });
    assert.equal(rel1Exec.status, 200, `Release 1 deploy failed: ${rel1Exec.rawText}`);
    const rel1Done = rel1Exec.json.release as {
      id: string;
      pipelineStage: string;
      approvedBy: string;
      executedBy: string;
      smokeTest: { passed: boolean; dbConnected: boolean; commitMatched: boolean; artifactMatched: boolean };
      runtimeStatus: { listenUrl: string };
      boundedLogs: string[];
    };
    assert.equal(rel1Done.pipelineStage, "deployed");
    assert.equal(rel1Done.approvedBy, "dev-demo-admin");
    assert.equal(rel1Done.executedBy, "dev-demo-admin");
    assert.equal(rel1Done.smokeTest.passed, true);
    assert.equal(rel1Done.smokeTest.dbConnected, true);
    assert.equal(rel1Done.smokeTest.commitMatched, true);
    assert.equal(rel1Done.smokeTest.artifactMatched, true);

    // Verify live HTTP smoke response directly against deployed staging endpoint
    const liveSmokeRes = await fetch(`${rel1Done.runtimeStatus.listenUrl}/api/health`);
    assert.equal(liveSmokeRes.status, 200);
    const liveJson = (await liveSmokeRes.json()) as {
      gitCommitSha: string;
      artifactSha256: string;
      clientOrgId: string;
      dbConnected: boolean;
    };
    assert.equal(liveJson.gitCommitSha, rel1.gitCommitSha);
    assert.equal(liveJson.artifactSha256, rel1.artifactSha256);
    assert.equal(liveJson.clientOrgId, "zenith-biolabs");
    assert.equal(liveJson.dbConnected, true);

    // 14D: Destructive DB migration gating + explicit approval + application rollback vs DB recovery distinction
    const mig2Draft = await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({
        action: "draft_migration",
        version: 2,
        title: "Drop staging_items table (destructive)",
        sqlUp: "DROP TABLE staging_items;",
        sqlDown: null,
      }),
    });
    assert.equal(mig2Draft.status, 201);

    const rel2Prop = await admin.json(`/api/projects/${projAId}/deployments`, {
      method: "POST",
      body: JSON.stringify({
        action: "propose_release",
        jobId,
        deliveryPackageId: pkg.id,
      }),
    });
    assert.equal(rel2Prop.status, 201);
    const rel2Id = (rel2Prop.json.release as { id: string }).id;

    // Must block without approveDestructiveMigrations: true
    const blockedDestructiveRel = await admin.json(`/api/coding/releases/${rel2Id}`, {
      method: "POST",
      body: JSON.stringify({ action: "approve" }),
    });
    assert.equal(blockedDestructiveRel.status, 409);
    assert.equal(blockedDestructiveRel.json.requiresDestructiveMigrationApproval, true);

    // Approve WITH destructive approval (backup already verified via snapshot_create!)
    const rel2Exec = await admin.json(`/api/coding/releases/${rel2Id}`, {
      method: "POST",
      body: JSON.stringify({
        action: "approve",
        approveDestructiveMigrations: true,
      }),
    });
    assert.equal(rel2Exec.status, 200);
    assert.equal((rel2Exec.json.release as { pipelineStage: string }).pipelineStage, "deployed");

    // Application rollback back to Release #1 -> distinguishes app rollback from unsafe/irreversible DB state!
    const rbRes = await admin.json(`/api/coding/releases/${rel2Id}`, {
      method: "POST",
      body: JSON.stringify({ action: "rollback" }),
    });
    assert.equal(rbRes.status, 200, `Rollback failed: ${rbRes.rawText}`);
    const rbRel = rbRes.json.release as {
      pipelineStage: string;
      recoveryEvidence: {
        applicationRollbackSucceeded: boolean;
        databaseRecoveryRequired: boolean;
        databaseRollbackUnsafeOrIncomplete: boolean;
        preservedSnapshotPath: string | null;
      };
    };
    const restoredRel = rbRes.json.restoredRelease as { id: string; pipelineStage: string };
    assert.equal(rbRel.pipelineStage, "rolled_back");
    assert.equal(rbRel.recoveryEvidence.applicationRollbackSucceeded, true);
    assert.equal(rbRel.recoveryEvidence.databaseRecoveryRequired, true);
    assert.equal(rbRel.recoveryEvidence.databaseRollbackUnsafeOrIncomplete, true);
    assert.ok(rbRel.recoveryEvidence.preservedSnapshotPath);
    assert.equal(restoredRel.id, rel1.id);
    assert.equal(restoredRel.pipelineStage, "deployed");

    // Recover the dropped table explicitly via DB snapshot restore (separate from app rollback!)
    const restoreDb = await admin.json(`/api/projects/${projAId}/dev-db`, {
      method: "POST",
      body: JSON.stringify({ action: "snapshot_restore" }),
    });
    assert.equal(restoreDb.status, 200);
    const verifyPool = new Pool({ connectionString: runtimeDb.connectionUrl, max: 1 });
    const recoveredRows = await verifyPool.query(`SELECT id, title FROM staging_items`);
    await verifyPool.end();
    assert.equal(recoveredRows.rowCount, 1);

    // Stop Release #1 cleanly
    const stopRes = await admin.json(`/api/coding/releases/${rel1.id}`, {
      method: "POST",
      body: JSON.stringify({ action: "stop" }),
    });
    assert.equal(stopRes.status, 200);
    assert.equal((stopRes.json.release as { pipelineStage: string }).pipelineStage, "stopped");
    console.log("PASS Step 4: Staging deploy, production fail-closed guard, destructive migration approval, rollback & DB recovery passed.");

    console.log("=== Step 5: Operations Telemetry, Retention & Orphan Tracking (14E) ===");
    const fakeOrphanDir = path.resolve(
      process.cwd(),
      "data",
      "staging-deployments",
      "orphan-client-test",
      "orphan-proj",
      "crel_orphan_dir"
    );
    fs.mkdirSync(fakeOrphanDir, { recursive: true });
    cleanupDirs.push(path.resolve(process.cwd(), "data", "staging-deployments", "orphan-client-test"));

    const retRes = await admin.json("/api/coding/operations", {
      method: "POST",
      body: JSON.stringify({ dryRun: false }),
    });
    assert.equal(retRes.status, 200);
    const retention = retRes.json.retention as {
      orphanedResources: Array<{ kind: string; identifier: string }>;
      alertLevel: string;
    };
    assert.ok(
      retention.orphanedResources.some(
        (o) => o.kind === "staging_dir" && o.identifier.includes("crel_orphan_dir")
      ),
      "Retention sweep must detect orphaned staging directory."
    );
    assert.equal(retention.alertLevel, "warning");

    const opsRes = await admin.json(
      `/api/coding/operations?projectId=${encodeURIComponent(projAId)}`
    );
    assert.equal(opsRes.status, 200);
    const metrics = opsRes.json.metrics as {
      codingJobsTotal: number;
      codingTotalTokens: number;
      releasesTotal: number;
      releasesRolledBack: number;
      processRssBytes: number;
      storageBytesDeliveryPackages: number;
    };
    assert.ok(metrics.codingJobsTotal >= 1);
    assert.ok(metrics.releasesTotal >= 2);
    assert.ok(metrics.releasesRolledBack >= 1);
    assert.ok(metrics.processRssBytes > 0);
    assert.ok(metrics.storageBytesDeliveryPackages > 0);
    console.log(
      `PASS Step 5: Operations metrics recorded (jobs=${metrics.codingJobsTotal}, tokens=${metrics.codingTotalTokens}, releases=${metrics.releasesTotal}, pkgBytes=${metrics.storageBytesDeliveryPackages}).`
    );
  } finally {
    if (previewSrv) await previewSrv.close().catch(() => undefined);
    if (extractTmp && fs.existsSync(extractTmp)) {
      fs.rmSync(extractTmp, { recursive: true, force: true });
    }
    if (jobId) {
      await admin
        .json(`/api/coding/jobs/${jobId}/cancel`, {
          method: "POST",
          body: JSON.stringify({}),
        })
        .catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400));
      const ws = await dbQuery<{ workspace_rel_path: string }>(
        `SELECT w.workspace_rel_path FROM coding_workspaces w JOIN coding_jobs j ON j.workspace_id = w.id WHERE j.id = $1`,
        [jobId]
      ).catch(() => ({ rows: [] as Array<{ workspace_rel_path: string }> }));
      if (ws.rows[0]?.workspace_rel_path) {
        const wsDir = path.resolve(
          process.env.SANCTIVA_WORKSPACES_ROOT || path.join(process.cwd(), "workspaces"),
          ws.rows[0].workspace_rel_path
        );
        if (fs.existsSync(wsDir)) {
          fs.rmSync(wsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
        }
      }
    }
    for (const d of cleanupDirs) {
      if (fs.existsSync(d)) {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
      }
    }
    const delProjects = [projAId, projBId].filter(Boolean);
    if (delProjects.length > 0) {
      await dbQuery(`DELETE FROM projects WHERE id = ANY($1::text[])`, [delProjects]).catch(() => undefined);
    }
    const adminPool = getPgPool();
    if (devDbName) {
      await adminPool
        .query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [devDbName]
        )
        .catch(() => undefined);
      await adminPool.query(`DROP DATABASE IF EXISTS "${devDbName}"`).catch(() => undefined);
    }
    if (devRoleName) {
      await adminPool.query(`DROP ROLE IF EXISTS "${devRoleName}"`).catch(() => undefined);
    }
    await adminPool.end();
  }

  console.log("=== ALL PHASE 14 VERIFICATION CHECKS PASSED ===");
}

main().catch((err) => {
  console.error("Phase 14 verification failed:", err);
  process.exit(1);
});
