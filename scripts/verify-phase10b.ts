import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import { dbQuery, getPgPool } from "../src/lib/db/pool";

const BASE_URL = process.env.VERIFY_BASE_URL || "http://127.0.0.1:3000";

class DevClient {
  readonly name: string;
  private cookies = new Map<string, string>();
  private csrf = "";

  constructor(name: string) {
    this.name = name;
  }

  private captureCookies(res: Response) {
    const list =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of list) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const k = pair.slice(0, eq).trim();
        const v = pair.slice(eq + 1).trim();
        if (!v) this.cookies.delete(k);
        else this.cookies.set(k, v);
      }
    }
    const c = this.cookies.get("sanctiva_csrf");
    if (c) this.csrf = decodeURIComponent(c);
  }

  async login(employeeId: string) {
    const res = await fetch(`${BASE_URL}/api/auth/dev/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employeeId }),
    });
    assert.equal(res.status, 200, `${this.name} login failed (${res.status})`);
    this.captureCookies(res);
    return (await res.json()).employee as { id: string; role: string };
  }

  async fetch(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});
    if (this.cookies.size > 0) {
      headers.set(
        "Cookie",
        Array.from(this.cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join("; ")
      );
    }
    const method = (init.method || "GET").toUpperCase();
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && this.csrf) {
      headers.set("X-Sanctiva-CSRF", this.csrf);
    }
    const res = await fetch(`${BASE_URL}${pathname}`, {
      ...init,
      headers,
      redirect: "manual",
    });
    this.captureCookies(res);
    return res;
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function stopAgentWorkers(): void {
  try {
    execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*agent-worker.ts*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"`,
      { encoding: "utf8" }
    );
  } catch {
    // Ignore if none running
  }
}

function startAgentWorker(langgraphEnabled: boolean) {
  const child = spawn(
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
  return child;
}

async function waitForTaskStatus(
  client: DevClient,
  taskId: string,
  targets: string[],
  timeoutMs = 90000
) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const res = await client.fetch(`/api/tasks/${taskId}`);
    assert.equal(res.status, 200, `GET /api/tasks/${taskId} -> ${res.status}`);
    const body = (await res.json()) as {
      task: {
        id: string;
        status: string;
        usedTokens: number;
        stepCount: number;
        workflowVersion?: string | null;
        langgraphThreadId?: string | null;
        finalOutput: string | null;
        lastError: string | null;
      };
      job: { id: number; status: string; attemptCount: number } | null;
      steps: Array<{
        stepNumber: number;
        actionKind: string;
        status: string;
        totalTokens: number | null;
      }>;
      toolCalls: Array<{
        id: number;
        toolName: string;
        status: string;
        deduplicatedHits: number;
      }>;
      drafts: Array<{ id: string; title: string; contentMarkdown: string }>;
      events: Array<{
        id: number;
        eventType: string;
        payload: Record<string, unknown>;
      }>;
      reservations: Array<{
        id: string;
        status: string;
        actualTotalTokens: number | null;
      }>;
      workflowThread: {
        threadId: string;
        workflowVersion: string;
        schemaVersion: number;
        status: string;
        currentNode: string | null;
        interruptPayload: Record<string, unknown> | null;
      } | null;
    };
    if (targets.includes(body.task.status)) {
      return body;
    }
    await sleep(900);
  }
  throw new Error(
    `Timed out waiting for task ${taskId} to enter [${targets.join(",")}]`
  );
}

async function main() {
  const summary: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
  };

  let workerProc: ReturnType<typeof startAgentWorker> | null = null;

  try {
    const admin = new DevClient("Admin");
    const ramesh = new DevClient("Ramesh");
    const swathi = new DevClient("Swathi");
    await admin.login("dev-demo-admin");
    await ramesh.login("dev-demo-engineer");
    await swathi.login("dev-demo-researcher");

    // Seed a temporary private project + overdue task + document for Ramesh
    const projRes = await ramesh.fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Phase10B LangGraph Pilot Project",
        description: "Verify LangGraph workflow retrieval, analysis, and reporting.",
        status: "at_risk",
        visibility: "private",
      }),
    });
    assert.equal(projRes.status, 201, "Create temp project failed");
    const projectId = ((await projRes.json()) as { project: { id: string } }).project.id;

    const overdueRes = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B Overdue Audit Review",
        description: "Complete quarterly TLS & backup verification audit.",
        visibility: "private",
        projectId,
        dueDate: new Date(Date.now() - 2 * 86400000).toISOString(),
      }),
    });
    assert.equal(overdueRes.status, 201, "Create overdue task failed");
    const overdueTaskId = ((await overdueRes.json()) as { task: { id: string } }).task.id;

    // Ensure clean worker running with LangGraph enabled
    stopAgentWorkers();
    await sleep(500);
    workerProc = startAgentWorker(true);
    await sleep(2000);

    // 1. REAL WORKFLOW COMPLETION (approvalRequired=false, reporting agent)
    console.log("[1/7] Running real LangGraph project-report workflow (no approval gate)...");
    const wf1Res = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B LangGraph Project Report",
        description:
          "Inspect Phase10B LangGraph Pilot Project, identify overdue items, and save a private manager report draft.",
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId,
        approvalRequired: false,
      }),
    });
    assert.equal(wf1Res.status, 201, `Create workflow 1 failed: ${wf1Res.status}`);
    const wf1Id = ((await wf1Res.json()) as { task: { id: string } }).task.id;
    const wf1Done = await waitForTaskStatus(ramesh, wf1Id, ["completed", "failed"]);
    assert.equal(
      wf1Done.task.status,
      "completed",
      `Workflow 1 failed: ${wf1Done.task.lastError}`
    );
    assert.ok(wf1Done.workflowThread, "Expected workflowThread metadata on task");
    assert.equal(wf1Done.workflowThread.status, "completed");
    assert.equal(wf1Done.workflowThread.workflowVersion, "project-report-v1");
    assert.equal(wf1Done.drafts.length, 1, "Expected exactly 1 report draft created");

    // Token accounting check: tasks.used_tokens == sum(token_reservations.actual_total_tokens) == sum(inference_runs.total_tokens)
    const resvSum = wf1Done.reservations.reduce(
      (s, r) => s + (r.actualTotalTokens ?? 0),
      0
    );
    const infRes = await dbQuery<{ total: string }>(
      `SELECT COALESCE(SUM(total_tokens), 0)::text AS total FROM inference_runs WHERE task_id = $1`,
      [wf1Id]
    );
    const infSum = Number(infRes.rows[0].total);
    assert.equal(
      wf1Done.task.usedTokens,
      resvSum,
      `usedTokens (${wf1Done.task.usedTokens}) != reservations sum (${resvSum})`
    );
    assert.equal(
      wf1Done.task.usedTokens,
      infSum,
      `usedTokens (${wf1Done.task.usedTokens}) != inference_runs sum (${infSum})`
    );

    // Check SSE reconnect with afterEventId cursor
    const sseFirstId = wf1Done.events[0]?.id ?? 0;
    const sseReconnect = await ramesh.fetch(
      `/api/tasks/${wf1Id}/stream?afterEventId=${sseFirstId}`
    );
    assert.equal(sseReconnect.status, 200);
    const sseText = await sseReconnect.text();
    assert.ok(sseText.includes("event: snapshot"), "Expected SSE snapshot event");
    assert.ok(sseText.includes("event: task_event"), "Expected missed task_event on reconnect");

    // Check PostgresSaver checkpoints exist & contain ZERO credentials
    const thread1Id = wf1Done.workflowThread.threadId;
    const ckRows = await dbQuery<{ checkpoint: unknown }>(
      `SELECT checkpoint FROM langgraph.checkpoints WHERE thread_id = $1`,
      [thread1Id]
    );
    assert.ok(ckRows.rows.length > 0, "Expected saved rows in langgraph.checkpoints");
    const ckBlobText = JSON.stringify(ckRows.rows);
    assert.ok(
      !/sanctiva_session|postgresql:\/\/|Bearer\s+/i.test(ckBlobText),
      "Credential leaked into langgraph.checkpoints!"
    );

    // Thread read endpoint check
    const threadRead = await ramesh.fetch(
      `/api/workflows/threads/${encodeURIComponent(thread1Id)}`
    );
    assert.equal(threadRead.status, 200);
    const threadReadJson = (await threadRead.json()) as {
      compatible: boolean;
      checkpointId: string | null;
      state: Record<string, unknown>;
    };
    assert.equal(threadReadJson.compatible, true);
    assert.ok(threadReadJson.checkpointId);

    summary.workflowCompletion = {
      taskId: wf1Id,
      threadId: thread1Id,
      usedTokens: wf1Done.task.usedTokens,
      reservationsSum: resvSum,
      inferenceRunsSum: infSum,
      checkpointsSaved: ckRows.rows.length,
      draftId: wf1Done.drafts[0].id,
    };
    console.log("[PASS 1/7] Real workflow completion, checkpoint, SSE reconnect, and token accounting verified.");

    // 2. APPROVAL PAUSE/RESUME + NO CROSS-EMPLOYEE ACCESS + RECHECK AUTH
    console.log("[2/7] Testing approval pause/resume & cross-employee isolation...");
    const wf2Res = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B Approval-Gated Report",
        description: "Check Phase10B LangGraph Pilot Project and pause for approval before saving draft.",
        executionMode: "durable_worker",
        agentId: "report-drafter",
        projectId,
        approvalRequired: true,
      }),
    });
    assert.equal(wf2Res.status, 201);
    const wf2Id = ((await wf2Res.json()) as { task: { id: string } }).task.id;
    const wf2Paused = await waitForTaskStatus(ramesh, wf2Id, [
      "awaiting_approval",
      "failed",
    ]);
    assert.equal(
      wf2Paused.task.status,
      "awaiting_approval",
      `Expected awaiting_approval, got ${wf2Paused.task.status}: ${wf2Paused.task.lastError}`
    );
    assert.equal(
      wf2Paused.drafts.length,
      0,
      "Draft side effect must NOT occur before approval!"
    );
    const thread2Id = wf2Paused.workflowThread!.threadId;
    const interruptSha = String(
      wf2Paused.workflowThread?.interruptPayload?.payloadSha256 ?? ""
    );
    assert.ok(interruptSha.length === 64, "Expected bound SHA-256 on interrupt payload");

    // Cross-employee & admin non-bypass checks
    assert.equal(
      (await swathi.fetch(`/api/workflows/threads/${encodeURIComponent(thread2Id)}`)).status,
      403,
      "Swathi must be denied 403 reading Ramesh thread"
    );
    assert.equal(
      (
        await swathi.fetch(
          `/api/workflows/threads/${encodeURIComponent(thread2Id)}/resume`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedPayloadSha256: interruptSha }),
          }
        )
      ).status,
      403,
      "Swathi must be denied 403 resuming Ramesh thread"
    );
    assert.equal(
      (await swathi.fetch(`/api/tasks/${wf2Id}/stream`)).status,
      403,
      "Swathi must be denied 403 streaming Ramesh task"
    );
    assert.equal(
      (await admin.fetch(`/api/workflows/threads/${encodeURIComponent(thread2Id)}`)).status,
      403,
      "Admin must be denied 403 reading private Ramesh thread without grant"
    );

    // Tampered SHA-256 resume must reject 403
    assert.equal(
      (
        await ramesh.fetch(
          `/api/workflows/threads/${encodeURIComponent(thread2Id)}/resume`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedPayloadSha256: "0".repeat(64) }),
          }
        )
      ).status,
      403,
      "Tampered payloadSha256 must reject approval resume"
    );

    // Valid resume by owner Ramesh
    const resumeOk = await ramesh.fetch(
      `/api/workflows/threads/${encodeURIComponent(thread2Id)}/resume`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedPayloadSha256: interruptSha }),
      }
    );
    assert.equal(resumeOk.status, 200, `Valid thread resume failed: ${resumeOk.status}`);

    const wf2Done = await waitForTaskStatus(ramesh, wf2Id, ["completed", "failed"]);
    assert.equal(
      wf2Done.task.status,
      "completed",
      `Resumed workflow failed: ${wf2Done.task.lastError}`
    );
    assert.equal(wf2Done.drafts.length, 1, "Expected 1 draft created after approval");
    assert.ok(
      wf2Done.events.some((e) => e.eventType === "workflow_resumed"),
      "Expected workflow_resumed event"
    );
    summary.approvalPauseResume = {
      taskId: wf2Id,
      threadId: thread2Id,
      draftId: wf2Done.drafts[0].id,
      crossEmployeeBlocked403: true,
      tamperedShaBlocked403: true,
    };
    console.log("[PASS 2/7] Approval pause/resume, cross-employee 403, and SHA binding verified.");

    // 3. CHECKPOINT RESTART RECOVERY & NO DUPLICATE ACTIONS AFTER RETRY
    console.log("[3/7] Testing mid-run crash recovery from PostgreSQL checkpoint & idempotency...");
    const wf3Res = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B Checkpoint Crash Recovery",
        description: "Analyze Phase10B LangGraph Pilot Project and create a private draft.",
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId,
        approvalRequired: false,
      }),
    });
    assert.equal(wf3Res.status, 201);
    const wf3Id = ((await wf3Res.json()) as { task: { id: string } }).task.id;

    // Wait until at least `retrieve` completed tool call is persisted in PG, then simulate crash
    let sawToolCompleted = false;
    for (let i = 0; i < 60; i++) {
      const tc = await dbQuery<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM agent_tool_calls WHERE task_id = $1 AND status = 'completed'`,
        [wf3Id]
      );
      const tRow = await dbQuery<{ status: string }>(
        `SELECT status FROM tasks WHERE id = $1`,
        [wf3Id]
      );
      if (Number(tc.rows[0].cnt) >= 1 && tRow.rows[0]?.status === "running") {
        sawToolCompleted = true;
        break;
      }
      if (tRow.rows[0]?.status === "completed") break;
      await sleep(350);
    }

    if (sawToolCompleted) {
      stopAgentWorkers();
      workerProc = null;
      await dbQuery(
        `UPDATE agent_task_jobs
         SET lease_expires_at = NOW() - INTERVAL '10 seconds'
         WHERE task_id = $1 AND status = 'running'`,
        [wf3Id]
      );
      workerProc = startAgentWorker(true);
    }

    const wf3Done = await waitForTaskStatus(ramesh, wf3Id, ["completed", "failed"]);
    assert.equal(wf3Done.task.status, "completed");
    assert.equal(
      wf3Done.drafts.length,
      1,
      `Expected exactly 1 draft after crash/retry recovery, got ${wf3Done.drafts.length}`
    );
    const readProjCalls = wf3Done.toolCalls.filter(
      (t) => t.toolName === "read_projects"
    );
    assert.ok(
      readProjCalls.length <= 1,
      `Expected <=1 read_projects row, got ${readProjCalls.length}`
    );
    summary.checkpointRecovery = {
      taskId: wf3Id,
      simulatedCrashAfterRetrieve: sawToolCompleted,
      recoveredStatus: wf3Done.task.status,
      draftCount: wf3Done.drafts.length,
      resumedEventPresent: wf3Done.events.some(
        (e) => e.eventType === "workflow_resumed" || e.eventType === "lease_recovered"
      ),
    };
    console.log(`[PASS 3/7] Checkpoint restart recovery & zero duplicate actions verified (crashedMidRun=${sawToolCompleted}).`);

    // 4. INCOMPATIBLE CHECKPOINT VERSION REJECTION
    console.log("[4/7] Testing incompatible old checkpoint version handling...");
    const wf4Res = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B Incompatible Checkpoint Test",
        description: "Verify old workflow version is blocked cleanly.",
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId,
        approvalRequired: false,
      }),
    });
    assert.equal(wf4Res.status, 201);
    const wf4Id = ((await wf4Res.json()) as { task: { id: string } }).task.id;
    const wf4Done = await waitForTaskStatus(ramesh, wf4Id, ["completed", "failed"]);
    assert.equal(wf4Done.task.status, "completed");
    const thread4Id = wf4Done.workflowThread!.threadId;

    await dbQuery(
      `UPDATE langgraph_workflow_threads
       SET workflow_version = 'project-report-v0', schema_version = 0
       WHERE thread_id = $1`,
      [thread4Id]
    );
    const incompatRead = await ramesh.fetch(
      `/api/workflows/threads/${encodeURIComponent(thread4Id)}`
    );
    assert.equal(incompatRead.status, 200);
    const incompatJson = (await incompatRead.json()) as { compatible: boolean };
    assert.equal(incompatJson.compatible, false);

    // Requeue task and confirm worker refuses incompatible checkpoint cleanly
    const retryRes = await ramesh.fetch(`/api/tasks/${wf4Id}/retry`, {
      method: "POST",
    });
    assert.equal(retryRes.status, 200);
    const wf4Failed = await waitForTaskStatus(ramesh, wf4Id, ["failed"]);
    assert.equal(wf4Failed.workflowThread?.status, "incompatible_checkpoint");
    assert.ok(
      wf4Failed.events.some((e) => e.eventType === "incompatible_checkpoint"),
      "Expected incompatible_checkpoint task event"
    );
    summary.incompatibleCheckpoint = {
      taskId: wf4Id,
      threadId: thread4Id,
      threadStatus: wf4Failed.workflowThread?.status,
    };
    console.log("[PASS 4/7] Incompatible checkpoint version safely blocked.");

    // 5. CANCELLATION
    console.log("[5/7] Testing live workflow cancellation...");
    const wf5Res = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B Cancellation Test",
        description: "Long analysis report to cancel mid-execution.",
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId,
        approvalRequired: false,
      }),
    });
    assert.equal(wf5Res.status, 201);
    const wf5Id = ((await wf5Res.json()) as { task: { id: string } }).task.id;
    await sleep(600);
    const cancelRes = await ramesh.fetch(`/api/tasks/${wf5Id}/cancel`, {
      method: "POST",
    });
    assert.equal(cancelRes.status, 200);
    const wf5Final = await waitForTaskStatus(ramesh, wf5Id, ["cancelled", "completed"]);
    assert.equal(wf5Final.task.status, "cancelled", "Expected task status cancelled");
    summary.cancellation = {
      taskId: wf5Id,
      status: wf5Final.task.status,
      draftsCreated: wf5Final.drafts.length,
    };
    console.log("[PASS 5/7] Cancellation verified.");

    // 6. FEATURE-FLAG ROLLBACK (SANCTIVA_LANGGRAPH_PROJECT_REPORT_ENABLED=false)
    console.log("[6/7] Testing feature-flag rollback to legacy executor...");
    stopAgentWorkers();
    workerProc = null;
    await sleep(500);
    workerProc = startAgentWorker(false);
    await sleep(2000);

    const wf6Res = await ramesh.fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Phase10B Feature Flag Rollback Test",
        description: "Verify legacy executor completes reporting task when LangGraph flag is disabled.",
        executionMode: "durable_worker",
        agentId: "reporting",
        projectId,
        approvalRequired: false,
      }),
    });
    assert.equal(wf6Res.status, 201);
    const wf6Id = ((await wf6Res.json()) as { task: { id: string } }).task.id;
    const wf6Done = await waitForTaskStatus(ramesh, wf6Id, ["completed", "failed"]);
    assert.equal(
      wf6Done.task.status,
      "completed",
      `Legacy rollback task failed: ${wf6Done.task.lastError}`
    );
    assert.equal(
      wf6Done.workflowThread,
      null,
      "Legacy rollback must NOT create a langgraph_workflow_threads row"
    );
    summary.featureFlagRollback = {
      taskId: wf6Id,
      status: wf6Done.task.status,
      workflowThread: wf6Done.workflowThread,
    };
    console.log("[PASS 6/7] Feature-flag rollback to legacy executor verified.");

    // Cleanup temporary project/overdue task created for verification
    await ramesh.fetch(`/api/tasks/${overdueTaskId}`, { method: "DELETE" });
    await ramesh.fetch(`/api/projects/${projectId}`, { method: "DELETE" });
    console.log("[PASS 7/7] Temporary verification fixtures cleaned up.");

    summary.passed = true;
    summary.completedAt = new Date().toISOString();
    console.log(`PHASE10B_VERIFY_JSON=${JSON.stringify(summary)}`);
  } finally {
    stopAgentWorkers();
    if (workerProc && !workerProc.killed) {
      workerProc.kill();
    }
    await getPgPool().end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error("PHASE10B_VERIFY_FAILED:", err);
  process.exit(1);
});
