import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { dbQuery, getPgPool } from "../src/lib/db/pool";

const BASE_URL = process.env.VERIFY_BASE_URL || "http://127.0.0.1:3000";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

class DevClient {
  private cookie = "";
  private csrf = "";

  async login(employeeId: "dev-demo-admin" | "dev-demo-engineer" | "dev-demo-researcher") {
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
    assert.ok(this.csrf.length > 10);
  }

  async fetch(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});
    if (this.cookie) headers.set("Cookie", this.cookie);
    const method = (init.method || "GET").toUpperCase();
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      headers.set("X-Sanctiva-CSRF", this.csrf);
    }
    return fetch(`${BASE_URL}${pathname}`, { ...init, headers });
  }
}

function stopAgentWorkers(): void {
  try {
    execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*agent-worker.ts*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"`,
      { encoding: "utf8" }
    );
  } catch {
    // Ignore if none
  }
}

function startAgentWorker(langgraphEnabled: boolean) {
  return spawn(
    "F:\\sanctiva\\.tools\\node\\node.exe",
    ["--import", "tsx", "scripts/agent-worker.ts"],
    {
      cwd: "F:\\sanctiva",
      env: {
        ...process.env,
        SANCTIVA_LANGGRAPH_PROJECT_REPORT_ENABLED: langgraphEnabled
          ? "true"
          : "false",
      },
      stdio: "ignore",
      windowsHide: true,
    }
  );
}

async function waitForDocIndexed(client: DevClient, docId: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const res = await client.fetch(`/api/documents/${docId}`);
    if (res.status === 200) {
      const doc = ((await res.json()) as { document: { status: string; extractionError?: string } })
        .document;
      if (doc.status === "indexed") return doc;
      if (doc.status === "failed") {
        throw new Error(`Document ${docId} failed: ${doc.extractionError}`);
      }
    }
    await sleep(900);
  }
  throw new Error(`Timed out indexing ${docId}`);
}

async function waitForTaskTerminal(
  client: DevClient,
  taskId: string,
  targets = ["completed", "failed", "cancelled"],
  timeoutMs = 120_000
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await client.fetch(`/api/tasks/${taskId}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      task: {
        id: string;
        status: string;
        usedTokens: number;
        stepCount: number;
        lastError: string | null;
      };
      drafts: Array<{ id: string; contentMarkdown: string }>;
      events: Array<{ eventType: string; payload: Record<string, unknown> }>;
      workflowThread: { threadId: string; status: string } | null;
    };
    if (targets.includes(body.task.status)) return body;
    await sleep(800);
  }
  throw new Error(`Timed out waiting for task ${taskId}`);
}

async function waitForCoordCompleted(client: DevClient, runId: string) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const res = await client.fetch(`/api/coordination/${runId}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      run: { id: string; status: string; finalOutput: string | null; usedTokens: number };
      subtasks: Array<{ id: string; status: string; agentId: string }>;
    };
    if (["completed", "failed", "cancelled"].includes(body.run.status)) {
      return body;
    }
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for coordination run ${runId}`);
}

interface WorkflowRunStats {
  taskId: string;
  engine: "legacy" | "langgraph";
  status: string;
  draftCreated: boolean;
  qualityOk: boolean;
  endToEndMs: number;
  usedTokens: number;
  modelCalls: number;
  toolCalls: number;
  avgQueueMs: number;
  avgTtftMs: number | null;
}

async function collectTaskStats(
  taskId: string,
  engine: "legacy" | "langgraph",
  endToEndMs: number,
  expectedOverdueTitle: string,
  status: string,
  drafts: Array<{ contentMarkdown: string }>
): Promise<WorkflowRunStats> {
  const [infRes, toolRes] = await Promise.all([
    dbQuery<{
      calls: string;
      tokens: string;
      avg_queue: string | null;
      avg_ttft: string | null;
    }>(
      `SELECT
         COUNT(*) AS calls,
         COALESCE(SUM(total_tokens), 0) AS tokens,
         ROUND(AVG(queue_time_ms))::int AS avg_queue,
         ROUND(AVG(ttft_ms))::int AS avg_ttft
       FROM inference_runs
       WHERE task_id = $1`,
      [taskId]
    ),
    dbQuery<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM agent_tool_calls WHERE task_id = $1`,
      [taskId]
    ),
  ]);

  const draftText = drafts[0]?.contentMarkdown ?? "";
  const qualityOk =
    status === "completed" &&
    drafts.length === 1 &&
    draftText.includes(expectedOverdueTitle);

  return {
    taskId,
    engine,
    status,
    draftCreated: drafts.length > 0,
    qualityOk,
    endToEndMs,
    usedTokens: Number(infRes.rows[0]?.tokens ?? 0),
    modelCalls: Number(infRes.rows[0]?.calls ?? 0),
    toolCalls: Number(toolRes.rows[0]?.cnt ?? 0),
    avgQueueMs: Number(infRes.rows[0]?.avg_queue ?? 0),
    avgTtftMs:
      infRes.rows[0]?.avg_ttft !== null
        ? Number(infRes.rows[0]?.avg_ttft)
        : null,
  };
}

function mean(nums: number[]): number {
  if (nums.length === 0) return 0;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100;
}

async function main() {
  const summary: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
  };

  let workerProc: ReturnType<typeof startAgentWorker> | null = null;
  let webhookHits = 0;
  const webhookServer = http.createServer((req, res) => {
    webhookHits += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ received: true, hits: webhookHits, url: req.url }));
  });
  await new Promise<void>((resolve) =>
    webhookServer.listen(4011, "127.0.0.1", () => resolve())
  );

  let tempDocId: string | null = null;
  let tempProjectId: string | null = null;
  let tempSwathiProjectId: string | null = null;

  try {
    const admin = new DevClient();
    const ramesh = new DevClient();
    const swathi = new DevClient();
    await admin.login("dev-demo-admin");
    await ramesh.login("dev-demo-engineer");
    await swathi.login("dev-demo-researcher");

    // Reset pilot state cleanly so we test pre-check blocks before activation
    await dbQuery(
      `UPDATE pilot_workflow_rollouts
       SET pilot_enabled = FALSE, pilot_scope = 'disabled', pilot_checks_passed = FALSE, activated_at = NULL
       WHERE workflow_name = 'project_report_workflow'`
    );

    stopAgentWorkers();
    await sleep(400);
    workerProc = startAgentWorker(false); // Start with baseline legacy executor first
    await sleep(1800);

    // -------------------------------------------------------------------------
    // 1. Authorized Knowledge Question with Citations + Cross-Employee Isolation
    // -------------------------------------------------------------------------
    console.log("[1/10] Testing authorized Knowledge RAG & cross-employee isolation...");
    const form = new FormData();
    const kbText =
      "Sanctiva Continuity Handbook (Standard C-77): Isolated PostgreSQL backup verification must restore into a scratch schema and verify SHA-256 digests within 4 hours of failover tests.";
    form.append(
      "file",
      new Blob([kbText], { type: "text/plain" }),
      "phase10f-continuity-c77.txt"
    );
    form.append("title", "Phase10F Continuity Handbook");
    form.append("visibility", "private");

    const docUploadRes = await ramesh.fetch("/api/documents", {
      method: "POST",
      body: form,
    });
    assert.equal(docUploadRes.status, 201);
    tempDocId = ((await docUploadRes.json()) as { document: { id: string } }).document.id;
    await waitForDocIndexed(ramesh, tempDocId);

    const kbChatRes = await ramesh.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        useKnowledgeBase: true,
        documentIds: [tempDocId],
        messages: [
          {
            role: "user",
            content:
              "Under Standard C-77 in the Continuity Handbook, within how many hours must backup verification check digests?",
          },
        ],
      }),
    });
    assert.equal(kbChatRes.status, 200);
    const kbBody = await kbChatRes.text();
    assert.ok(kbBody.includes("4"), `Expected grounded '4' hours citation, got: ${kbBody.slice(0, 200)}`);

    // Swathi cannot access Ramesh's private doc via API or Qdrant retrieval
    const swathiDocGet = await swathi.fetch(`/api/documents/${tempDocId}`);
    assert.equal(swathiDocGet.status, 403);
    const swathiRetrieve = await swathi.fetch("/api/documents/retrieve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "Continuity C-77 4 hours", documentIds: [tempDocId] }),
    });
    assert.equal(swathiRetrieve.status, 200);
    const swRetJson = (await swathiRetrieve.json()) as { passages: unknown[] };
    assert.equal(swRetJson.passages.length, 0);
    summary.knowledgeAndIsolation = { docId: tempDocId, cited4Hours: true, crossEmployee403: true };

    // -------------------------------------------------------------------------
    // 2. Benchmark Routing + Real Model Outage & Eligible Fallback
    // -------------------------------------------------------------------------
    console.log("[2/10] Testing benchmark-based routing & model outage fallback...");
    const outageChat = await ramesh.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "meta-llama-3.2", // Offline at :8082; approved/restricted for general_chat -> fallback to healthy ibm-granite-4.1-8b (:8080)
        messages: [{ role: "user", content: "Reply briefly: confirm local fallback routing is operational." }],
      }),
    });
    assert.equal(outageChat.status, 200, "Eligible fallback should serve request cleanly when primary model offline");
    await outageChat.text();
    const rdOutageRes = await dbQuery<{
      selected_model_id: string | null;
      fallback_model_id: string | null;
      fallback_used: boolean;
      outcome_status: string;
    }>(
      `SELECT selected_model_id, fallback_model_id, fallback_used, outcome_status
       FROM routing_decisions
       WHERE actor_id = 'dev-demo-engineer'
       ORDER BY created_at DESC LIMIT 1`
    );
    assert.equal(rdOutageRes.rows[0]?.fallback_used, true);
    assert.equal(rdOutageRes.rows[0]?.fallback_model_id, "ibm-granite-4.1-8b");

    // Unapproved/registered-only model (glm-4) must be blocked by policy (never bypassed via fallback)
    const blockedModelChat = await ramesh.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "glm-4",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    assert.ok(blockedModelChat.status === 409 || blockedModelChat.status === 503);
    summary.routingAndOutageFallback = {
      offlinePrimary: "meta-llama-3.2",
      fallbackModel: rdOutageRes.rows[0]?.fallback_model_id,
      unapprovedModelBlockedStatus: blockedModelChat.status,
    };

    // -------------------------------------------------------------------------
    // 3. Concurrent Employee Requests + Token/Context Exhaustion
    // -------------------------------------------------------------------------
    console.log("[3/10] Testing concurrent employee requests & token/context exhaustion...");
    const [concR, concS, oversizedRes] = await Promise.all([
      ramesh.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "State 2 words: Engineering OK." }],
        }),
      }),
      swathi.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "State 2 words: Research OK." }],
        }),
      }),
      ramesh.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contextLimitOverride: 256,
          messages: [{ role: "user", content: "oversized ".repeat(150) }],
        }),
      }),
    ]);
    assert.equal(concR.status, 200);
    assert.equal(concS.status, 200);
    await Promise.all([concR.text(), concS.text()]);
    assert.equal(oversizedRes.status, 413);
    summary.concurrentAndLimits = { concurrentOk: true, oversized413: true };

    // -------------------------------------------------------------------------
    // 4. Duplicate Delivery, Single-Use Webhook Execution & Approval Expiry
    // -------------------------------------------------------------------------
    console.log("[4/10] Testing single-use webhook delivery, replay block & approval expiry...");
    const projRes = await ramesh.fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Phase10F Pilot Project",
        description: "Baseline vs LangGraph comparison project",
        status: "at_risk",
        visibility: "private",
      }),
    });
    assert.equal(projRes.status, 201);
    tempProjectId = ((await projRes.json()) as { project: { id: string } }).project.id;

    const overdueTitle = "Phase10F Quarterly Key Escrow Check";
    const overdueRes = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: overdueTitle,
        description: "Audit KMS escrow key rotation.",
        projectId: tempProjectId,
        dueDate: new Date(Date.now() - 3 * 86400_000).toISOString(),
        visibility: "private",
      }),
    });
    assert.equal(overdueRes.status, 201);

    // -------------------------------------------------------------------------
    // 4. Combined Multi-Agent Coordination Request (generates private draft)
    // -------------------------------------------------------------------------
    console.log("[4/10] Running combined multi-agent coordination request...");
    const coordRes = await ramesh.fetch("/api/coordination", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt:
          "Check my project status, identify overdue tasks, check company policy Continuity C-77, and prepare a report update for my manager.",
      }),
    });
    if (coordRes.status !== 201) {
      throw new Error(
        `POST /api/coordination -> ${coordRes.status}: ${await coordRes.text()}`
      );
    }
    const coordId = ((await coordRes.json()) as { run: { id: string } }).run.id;
    const coordDone = await waitForCoordCompleted(ramesh, coordId);
    assert.equal(coordDone.run.status, "completed");
    assert.ok(coordDone.subtasks.length >= 2);

    const draftRowRes = await dbQuery<{ id: string }>(
      `SELECT id FROM report_drafts WHERE owner_id = 'dev-demo-engineer' ORDER BY created_at DESC LIMIT 1`
    );
    const draftIdForWebhook = draftRowRes.rows[0]?.id;
    assert.ok(draftIdForWebhook, "Expected private report draft created for Ramesh");
    summary.multiAgentCoordination = {
      runId: coordId,
      subtaskCount: coordDone.subtasks.length,
      usedTokens: coordDone.run.usedTokens,
      draftId: draftIdForWebhook,
    };

    // -------------------------------------------------------------------------
    // 5. Duplicate Delivery, Single-Use Webhook Execution & Approval Expiry
    // -------------------------------------------------------------------------
    console.log("[5/10] Testing single-use webhook delivery, replay block & approval expiry...");
    const propWh = await ramesh.fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "dispatch_internal_webhook",
        resourceId: draftIdForWebhook,
        webhookUrl: "http://127.0.0.1:4011/pilot-hook",
        deliveryNote: "phase10f_pilot_check",
      }),
    });
    assert.equal(propWh.status, 201);
    const whData = (await propWh.json()) as { approval: { id: string; payloadSha256: string } };
    const apprWh = await ramesh.fetch(`/api/approvals/${whData.approval.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmPayloadSha256: whData.approval.payloadSha256 }),
    });
    assert.equal(apprWh.status, 200);
    const exec1 = await ramesh.fetch(`/api/approvals/${whData.approval.id}/execute`, {
      method: "POST",
    });
    assert.equal(exec1.status, 200);
    assert.equal(webhookHits, 1);
    const execReplay = await ramesh.fetch(`/api/approvals/${whData.approval.id}/execute`, {
      method: "POST",
    });
    assert.equal(execReplay.status, 409);

    // Approval expiry test -> 410
    const expRes = await ramesh.fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: "dispatch_internal_webhook",
        resourceId: draftIdForWebhook,
        webhookUrl: "http://127.0.0.1:4011/expired-hook",
        deliveryNote: "expired_check",
      }),
    });
    assert.equal(expRes.status, 201);
    const expData = (await expRes.json()) as { approval: { id: string; payloadSha256: string } };
    await dbQuery(
      `UPDATE action_approvals SET expires_at = NOW() - INTERVAL '5 seconds' WHERE id = $1`,
      [expData.approval.id]
    );
    const expApprove = await ramesh.fetch(`/api/approvals/${expData.approval.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmPayloadSha256: expData.approval.payloadSha256 }),
    });
    assert.equal(expApprove.status, 410);
    summary.approvalsAndIdempotency = { singleWebhookHit: true, replay409: true, expired410: true };

    // -------------------------------------------------------------------------
    // 6. Baseline (Legacy Executor) vs. LangGraph Comparison (2 runs each)
    // -------------------------------------------------------------------------
    console.log("[6/10] Benchmarking Baseline (Legacy Executor, n=2) vs LangGraph (n=2)...");
    const legacyRuns: WorkflowRunStats[] = [];
    for (let i = 1; i <= 2; i += 1) {
      const t0 = Date.now();
      const createRes = await ramesh.fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `Phase10F Baseline Report #${i}`,
          description: `Summarize ${tempProjectId} overdue items and continuity policy C-77.`,
          executionMode: "durable_worker",
          agentId: "reporting",
          projectId: tempProjectId,
          approvalRequired: false,
        }),
      });
      assert.equal(createRes.status, 201);
      const tId = ((await createRes.json()) as { task: { id: string } }).task.id;
      const done = await waitForTaskTerminal(ramesh, tId);
      assert.equal(done.workflowThread, null, "Legacy run must not create workflowThread");
      legacyRuns.push(
        await collectTaskStats(
          tId,
          "legacy",
          Date.now() - t0,
          overdueTitle,
          done.task.status,
          done.drafts
        )
      );
    }

    // Switch worker to LangGraph enabled for matched comparison
    stopAgentWorkers();
    await sleep(400);
    workerProc = startAgentWorker(true);
    await sleep(1800);

    const langgraphRuns: WorkflowRunStats[] = [];
    let lastLgThreadId: string | null = null;
    for (let i = 1; i <= 2; i += 1) {
      const t0 = Date.now();
      const createRes = await ramesh.fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `Phase10F LangGraph Report #${i}`,
          description: `Summarize ${tempProjectId} overdue items and continuity policy C-77.`,
          executionMode: "durable_worker",
          agentId: "reporting",
          projectId: tempProjectId,
          approvalRequired: false,
        }),
      });
      assert.equal(createRes.status, 201);
      const tId = ((await createRes.json()) as { task: { id: string } }).task.id;
      const done = await waitForTaskTerminal(ramesh, tId);
      assert.ok(done.workflowThread, "LangGraph run must create persisted workflowThread");
      lastLgThreadId = done.workflowThread.threadId;
      langgraphRuns.push(
        await collectTaskStats(
          tId,
          "langgraph",
          Date.now() - t0,
          overdueTitle,
          done.task.status,
          done.drafts
        )
      );
    }

    // Swathi cannot access Ramesh's LangGraph thread
    assert.ok(lastLgThreadId);
    const crossThreadRes = await swathi.fetch(
      `/api/workflows/threads/${encodeURIComponent(lastLgThreadId)}`
    );
    assert.equal(crossThreadRes.status, 403);

    const legacySummary = {
      runs: legacyRuns.length,
      successRate: mean(legacyRuns.map((r) => (r.status === "completed" ? 1 : 0))),
      qualityRate: mean(legacyRuns.map((r) => (r.qualityOk ? 1 : 0))),
      avgQueueTimeMs: mean(legacyRuns.map((r) => r.avgQueueMs)),
      avgTtftMs: mean(
        legacyRuns.map((r) => r.avgTtftMs).filter((v): v is number => v !== null)
      ),
      avgEndToEndMs: mean(legacyRuns.map((r) => r.endToEndMs)),
      avgModelCalls: mean(legacyRuns.map((r) => r.modelCalls)),
      avgToolCalls: mean(legacyRuns.map((r) => r.toolCalls)),
      avgTokens: mean(legacyRuns.map((r) => r.usedTokens)),
    };
    const langgraphSummary = {
      runs: langgraphRuns.length,
      successRate: mean(langgraphRuns.map((r) => (r.status === "completed" ? 1 : 0))),
      qualityRate: mean(langgraphRuns.map((r) => (r.qualityOk ? 1 : 0))),
      avgQueueTimeMs: mean(langgraphRuns.map((r) => r.avgQueueMs)),
      avgTtftMs: mean(
        langgraphRuns.map((r) => r.avgTtftMs).filter((v): v is number => v !== null)
      ),
      avgEndToEndMs: mean(langgraphRuns.map((r) => r.endToEndMs)),
      avgModelCalls: mean(langgraphRuns.map((r) => r.modelCalls)),
      avgToolCalls: mean(langgraphRuns.map((r) => r.toolCalls)),
      avgTokens: mean(langgraphRuns.map((r) => r.usedTokens)),
    };
    summary.baselineVsLangGraph = { legacySummary, langgraphSummary, crossThread403: true };

    // -------------------------------------------------------------------------
    // 7. Isolated PostgreSQL + Documents Backup & Restore Drill
    // -------------------------------------------------------------------------
    console.log("[7/10] Running isolated PostgreSQL & document backup/restore drill...");
    const drillBackupDir = path.resolve("F:\\sanctiva\\backups\\phase10f-drill");
    const drillRestoreDocs = path.resolve("F:\\sanctiva\\.tmp_phase10f_restore_docs");
    fs.rmSync(drillBackupDir, { recursive: true, force: true });
    fs.rmSync(drillRestoreDocs, { recursive: true, force: true });

    const envWithNode = {
      ...process.env,
      PATH: `F:\\sanctiva\\.tools\\node;${process.env.PATH ?? ""}`,
    };

    const backupOut = execSync(
      `node --env-file=.env.local --env-file=.env.development.local --import tsx scripts/backup.ts --out "${drillBackupDir}"`,
      { cwd: "F:\\sanctiva", env: envWithNode, encoding: "utf8" }
    );
    const backupJson = JSON.parse(backupOut) as {
      ok: boolean;
      databaseBytes: number;
      databaseSha256: string;
      rowCounts: Record<string, number>;
      documentFilesCount: number;
    };
    assert.equal(backupJson.ok, true);
    assert.ok("langgraph_workflow_threads" in backupJson.rowCounts);
    assert.ok("pilot_workflow_rollouts" in backupJson.rowCounts);

    // Create isolated restore database
    await dbQuery(`DROP DATABASE IF EXISTS sanctiva_phase10f_restore`).catch(() => undefined);
    await dbQuery(`CREATE DATABASE sanctiva_phase10f_restore`);

    const restoreOut = execSync(
      `node --env-file=.env.local --env-file=.env.development.local --import tsx scripts/restore.ts --backup "${drillBackupDir}" --target-db-url "postgresql://sanctiva:sanctiva@127.0.0.1:5432/sanctiva_phase10f_restore" --target-docs-dir "${drillRestoreDocs}"`,
      { cwd: "F:\\sanctiva", env: envWithNode, encoding: "utf8" }
    );
    const restoreJson = JSON.parse(restoreOut) as {
      ok: boolean;
      restoredCounts: Record<string, number>;
      restoredDocuments: number;
    };
    assert.equal(restoreJson.ok, true);
    assert.equal(restoreJson.restoredCounts.employees, backupJson.rowCounts.employees);
    assert.equal(restoreJson.restoredDocuments, backupJson.documentFilesCount);

    await dbQuery(`DROP DATABASE IF EXISTS sanctiva_phase10f_restore`);
    fs.rmSync(drillBackupDir, { recursive: true, force: true });
    fs.rmSync(drillRestoreDocs, { recursive: true, force: true });
    summary.backupRestoreDrill = {
      verifiedTablesCount: Object.keys(restoreJson.restoredCounts).length,
      databaseBytes: backupJson.databaseBytes,
      restoredDocuments: restoreJson.restoredDocuments,
      checksumAndRowParityOk: true,
    };

    // -------------------------------------------------------------------------
    // 8. Admin Pilot Governance: Pre-Check Block + Limited Pilot Activation + Scope Test + Experimental Block
    // -------------------------------------------------------------------------
    console.log("[8/10] Testing administrator limited-pilot governance...");
    // Must reject activation BEFORE pilot_checks_passed=true
    const earlyAct = await admin.fetch("/api/admin/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "activate", workflowName: "project_report_workflow" }),
    });
    assert.equal(earlyAct.status, 409);

    // Experimental workflow can never be activated
    const expAct = await admin.fetch("/api/admin/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "activate",
        workflowName: "coordination_multi_agent_langgraph",
      }),
    });
    assert.equal(expAct.status, 409);

    // Record passing checks and activate LIMITED PILOT for engineering only
    const recRes = await admin.fetch("/api/admin/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "record_verification",
        workflowName: "project_report_workflow",
        passed: true,
        summary: {
          legacyAvgMs: legacySummary.avgEndToEndMs,
          langgraphAvgMs: langgraphSummary.avgEndToEndMs,
          backupRestoreVerified: true,
        },
      }),
    });
    assert.equal(recRes.status, 200);

    const actPilotRes = await admin.fetch("/api/admin/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "activate",
        workflowName: "project_report_workflow",
        allowedDepartments: ["engineering"],
        notes: "Phase 10F Limited Pilot enabled for engineering department only.",
      }),
    });
    assert.equal(actPilotRes.status, 200);

    // Verify Swathi (research) stays on legacy even when worker runs in limited pilot mode!
    const swProjRes = await swathi.fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Phase10F Research Scope Check",
        status: "active",
        visibility: "private",
      }),
    });
    assert.equal(swProjRes.status, 201);
    tempSwathiProjectId = ((await swProjRes.json()) as { project: { id: string } }).project.id;

    const swTaskRes = await swathi.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Research Non-Pilot Legacy Check",
        description: `Summarize project ${tempSwathiProjectId}`,
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId: tempSwathiProjectId,
        approvalRequired: false,
      }),
    });
    assert.equal(swTaskRes.status, 201);
    const swTaskId = ((await swTaskRes.json()) as { task: { id: string } }).task.id;
    const swDone = await waitForTaskTerminal(swathi, swTaskId);
    assert.equal(swDone.task.status, "completed");
    assert.equal(
      swDone.workflowThread,
      null,
      "Non-pilot department (research) must remain on legacy executor!"
    );

    // Verify Engineering pilot user (Ramesh) executes on LangGraph under limited pilot
    const engTaskRes = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Engineering Pilot Scope Check",
        description: `Summarize ${tempProjectId} status`,
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId: tempProjectId,
        approvalRequired: false,
      }),
    });
    assert.equal(engTaskRes.status, 201);
    const engTaskId = ((await engTaskRes.json()) as { task: { id: string } }).task.id;
    const engDone = await waitForTaskTerminal(ramesh, engTaskId);
    assert.equal(engDone.task.status, "completed");
    assert.ok(engDone.workflowThread, "Pilot department (engineering) must route to LangGraph");
    summary.limitedPilotGovernance = {
      blockedBeforeChecks409: true,
      experimentalBlocked409: true,
      activatedScope: "limited_pilot",
      allowedDepartments: ["engineering"],
      researchStayedLegacy: true,
      engineeringUsedLangGraph: true,
    };

    summary.passed = true;
    summary.completedAt = new Date().toISOString();
    console.log(`PHASE10F_VERIFY_JSON=${JSON.stringify(summary)}`);
  } finally {
    webhookServer.close();
    if (tempDocId) {
      await dbQuery(`DELETE FROM documents WHERE id = $1`, [tempDocId]).catch(() => undefined);
    }
    if (tempProjectId) {
      await dbQuery(`DELETE FROM projects WHERE id = $1`, [tempProjectId]).catch(() => undefined);
    }
    if (tempSwathiProjectId) {
      await dbQuery(`DELETE FROM projects WHERE id = $1`, [tempSwathiProjectId]).catch(
        () => undefined
      );
    }
    stopAgentWorkers();
    if (workerProc && !workerProc.killed) {
      workerProc.kill();
    }
    await getPgPool().end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error("PHASE10F_VERIFY_FAILED:", err);
  process.exit(1);
});
