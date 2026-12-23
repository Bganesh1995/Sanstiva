import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dbQuery, getPgPool } from "../src/lib/db/pool";
import { ensureDatabaseSchema } from "../src/lib/db/schema";
import { getActiveEmployeeById } from "../src/lib/persistence/employeesRepo";
import {
  activateOrUpdateModelApproval,
  reviewCapabilityProfile,
} from "../src/lib/benchmarks/activationService";
import { enqueueModelBenchmarkJob } from "../src/lib/benchmarks/runner";
import { selectModelForRequest } from "../src/lib/routing/router";
import {
  initializeProjectGitWorkspace,
  resolveWorkspaceAbsoluteRoot,
  resolveWorkspacePath,
  WorkspacePathSecurityError,
} from "../src/lib/coding/workspace";
import {
  recoverExpiredCodingLeases,
  upsertCodingPreviewRecord,
} from "../src/lib/coding/codingRepo";
import { getSandboxProvider } from "../src/lib/coding/sandbox/dockerVmSandbox";
import {
  sanitizeHeadersForPreviewProxy,
  validatePreviewUpstreamTarget,
  validateSeparatePreviewOrigin,
} from "../src/lib/coding/previewGateway";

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
      typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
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

  async json(pathname: string, init: RequestInit = {}) {
    const method = (init.method || "GET").toUpperCase();
    const headers = new Headers(init.headers || {});
    if (this.cookie) headers.set("Cookie", this.cookie);
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      headers.set("X-Sanctiva-CSRF", this.csrf);
      if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${BASE_URL}${pathname}`, { ...init, method, headers });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, headers: res.headers, json };
  }
}

async function ensureCodingBenchmarkApproved() {
  const admin = await getActiveEmployeeById("dev-demo-admin");
  assert.ok(admin, "dev-demo-admin must exist.");

  const existing = await dbQuery<{
    active_profile_id: string | null;
    approved_categories: string[] | null;
    config_fingerprint: string | null;
    profile_fp: string | null;
  }>(
    `SELECT mr.active_profile_id, mcp.approved_categories,
            mr.config_fingerprint, mcp.config_fingerprint AS profile_fp
     FROM model_registry mr
     LEFT JOIN model_capability_profiles mcp ON mcp.id = mr.active_profile_id
     WHERE mr.id = 'ibm-granite-4.1-8b'`
  );
  const row = existing.rows[0];
  if (
    row?.active_profile_id &&
    row.config_fingerprint === row.profile_fp &&
    Array.isArray(row.approved_categories) &&
    row.approved_categories.includes("coding")
  ) {
    console.log("PASS: ibm-granite-4.1-8b already benchmark-certified for 'coding'.");
    return;
  }

  console.log(
    "Enqueuing sanctiva-eval-v1.1.0 benchmark on ibm-granite-4.1-8b for live worker execution..."
  );
  const enq = await enqueueModelBenchmarkJob({
    actor: admin,
    modelId: "ibm-granite-4.1-8b",
    splitMode: "held_out",
  });
  assert.ok(enq.ok, `Benchmark enqueue failed: ${enq.ok ? "" : enq.error}`);

  // Wait up to 180s for live agent-worker to complete benchmark job
  let jobStatus = "queued";
  for (let i = 0; i < 180; i += 1) {
    const r = await dbQuery<{ status: string; error_message: string | null }>(
      `SELECT status, error_message FROM benchmark_jobs WHERE id = $1`,
      [enq.job.id]
    );
    jobStatus = r.rows[0]?.status ?? "queued";
    if (jobStatus === "completed") break;
    if (jobStatus === "failed" || jobStatus === "cancelled") {
      throw new Error(`Benchmark job failed: ${r.rows[0]?.error_message ?? jobStatus}`);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  assert.equal(jobStatus, "completed", `Benchmark job timed out at status=${jobStatus}`);

  const rev = await reviewCapabilityProfile({
    actor: admin,
    profileId: enq.profileId,
    humanReviewStatus: "approved",
    reviewNotes: "Phase 11 coding capability benchmark verified.",
  });
  assert.ok(rev.ok, `Human review failed: ${rev.ok ? "" : rev.error}`);

  const act = await activateOrUpdateModelApproval({
    actor: admin,
    modelId: "ibm-granite-4.1-8b",
    profileId: enq.profileId,
    action: "approve",
    approvedCategories: [
      "general_chat",
      "document_qa",
      "project_analysis",
      "tool_use",
      "structured_json",
      "reporting",
      "coding",
    ],
    reason: "Phase 11 certified coding & enterprise model activation.",
  });
  assert.ok(act.ok, `Model activation failed: ${act.ok ? "" : act.error}`);
  console.log("PASS: ibm-granite-4.1-8b benchmarked & approved including 'coding' category.");
}

async function main() {
  loadEnvOverrides();
  await ensureDatabaseSchema();
  console.log("=== Phase 11 REAL-SERVICE End-to-End & Security Verification ===");

  await ensureCodingBenchmarkApproved();
  const rameshEmp = await getActiveEmployeeById("dev-demo-engineer");
  assert.ok(rameshEmp, "dev-demo-engineer must exist.");

  const chatOnlyRoute = await selectModelForRequest({
    actor: rameshEmp,
    requestKind: "agent_task",
    prompt: "Implement a React dashboard",
    taskCategoryOverride: "coding",
    explicitModelId: "glm-4",
  });
  assert.equal(
    chatOnlyRoute.ok,
    false,
    "Uncertified/chat model glm-4 must be rejected for 'coding'."
  );
  console.log("PASS: Capability gate rejected uncertified model for coding task category.");

  const sandboxCaps = await getSandboxProvider().probeCapabilities();
  assert.equal(sandboxCaps.details.hostExecutionForbidden, true);
  if (process.platform === "win32" && !sandboxCaps.executionEnabled) {
    console.log(
      `PASS: Fail-closed sandbox check confirmed executionEnabled=false (${sandboxCaps.blockerReason})`
    );
  }

  const ramesh = new DevClient();
  const swathi = new DevClient();
  await ramesh.login("dev-demo-engineer");
  await swathi.login("dev-demo-researcher");

  const projCreate = await ramesh.json("/api/projects", {
    method: "POST",
    body: JSON.stringify({
      name: "Phase 11 Task Tracker App",
      description: "Internal engineering task tracker verification project",
      visibility: "private",
    }),
  });
  assert.equal(
    projCreate.status,
    201,
    `Create project failed: ${JSON.stringify(projCreate.json)}`
  );
  const projectId = (projCreate.json.project as { id: string }).id;

  const createdJobIds: string[] = [];
  const createdTaskIds: string[] = [];

  try {
    // 1. Ambiguous prompt -> LangGraph clarify pause -> resume -> real LLM code + Git commit + fail-closed sandbox check
    const clarJobRes = await ramesh.json("/api/coding/jobs", {
      method: "POST",
      body: JSON.stringify({
        projectId,
        prompt: "Build an app",
        clientOrg: "eng-internal",
      }),
    });
    assert.equal(clarJobRes.status, 201);
    const job1Id = (clarJobRes.json.job as { id: string }).id;
    const task1Id = (clarJobRes.json.job as { taskId: string | null }).taskId;
    createdJobIds.push(job1Id);
    if (task1Id) createdTaskIds.push(task1Id);

    let job1State = "queued";
    for (let i = 0; i < 30; i += 1) {
      const check = await ramesh.json(`/api/coding/jobs/${job1Id}`);
      job1State = String((check.json.job as { state: string }).state);
      if (job1State === "clarifying") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.equal(
      job1State,
      "clarifying",
      `Expected ambiguous prompt to reach 'clarifying', got ${job1State}`
    );
    console.log("PASS: Ambiguous prompt paused in LangGraph checkpoint at 'clarifying'.");

    // Cross-employee isolation test while paused in LangGraph
    const swathiGet = await swathi.json(`/api/coding/jobs/${job1Id}`);
    assert.equal(
      swathiGet.status,
      403,
      "Other employee must receive 403 reading coding job & LangGraph thread."
    );
    const swathiFiles = await swathi.json(`/api/coding/jobs/${job1Id}/files`);
    assert.equal(
      swathiFiles.status,
      403,
      "Other employee must receive 403 reading coding workspace files."
    );
    console.log("PASS: Cross-employee isolation denied (403) for coding job and files.");

    const resumeRes = await ramesh.json(`/api/coding/jobs/${job1Id}/resume`, {
      method: "POST",
      body: JSON.stringify({
        answer:
          "Build an internal team task tracker in Next.js where employees can create tasks with title and priority, edit task status, and filter tasks by status.",
      }),
    });
    assert.equal(resumeRes.status, 200, `Resume failed: ${JSON.stringify(resumeRes.json)}`);

    let detail: Record<string, unknown> = {};
    for (let i = 0; i < 120; i += 1) {
      const poll = await ramesh.json(`/api/coding/jobs/${job1Id}`);
      detail = poll.json;
      const st = String((poll.json.job as { state: string }).state);
      if (
        st === "failed" ||
        st === "preview_ready" ||
        st === "awaiting_review" ||
        st === "completed"
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    const jobAfter = detail.job as {
      state: string;
      requirements: unknown[];
      acceptanceCriteria: Array<{ status: string }>;
      proposedPlan: { summary?: string } | null;
      gitRevisionStart: string | null;
      gitRevisionEnd: string | null;
      executionEvidence: {
        changedFiles: string[];
        sandboxExecutionEnabled: boolean;
        sandboxBlockerReason: string | null;
        commands: Array<{ status: string; executedInSandbox: boolean }>;
      };
      deliveryStatus: { partialWorkPreserved: boolean };
    };

    assert.ok(jobAfter.requirements.length >= 1, "Requirements must be separated and saved.");
    assert.ok(
      jobAfter.acceptanceCriteria.length >= 1,
      "Acceptance criteria must be stored before editing."
    );
    assert.ok(jobAfter.proposedPlan?.summary, "Proposed plan must be persisted.");
    assert.ok(jobAfter.gitRevisionStart && jobAfter.gitRevisionEnd, "Git revisions must exist.");
    assert.ok(
      jobAfter.executionEvidence.changedFiles.length >= 1,
      "LLM patches must modify workspace files."
    );

    if (!sandboxCaps.executionEnabled) {
      assert.equal(
        jobAfter.state,
        "failed",
        "Job must report failed/blocked honestly when sandbox execution is disabled."
      );
      assert.equal(jobAfter.executionEvidence.sandboxExecutionEnabled, false);
      assert.ok(jobAfter.executionEvidence.sandboxBlockerReason);
      assert.equal(
        jobAfter.executionEvidence.commands.every((c) => c.executedInSandbox === false),
        true
      );
      assert.equal(jobAfter.deliveryStatus.partialWorkPreserved, true);
      console.log(
        `PASS: Real LLM generated ${jobAfter.executionEvidence.changedFiles.length} task-tracker file(s) & committed Git rev ${jobAfter.gitRevisionEnd.slice(0, 8)}, while sandbox build stayed disabled fail-closed.`
      );
    }

    // 2. Path traversal & symlink escape blocking
    const traversalApi = await ramesh.json(
      `/api/coding/jobs/${job1Id}/files?path=../../.env.local`
    );
    assert.equal(traversalApi.status, 200);
    assert.ok(
      typeof traversalApi.json.readError === "string" && traversalApi.json.content === null,
      "Path traversal via files API must be blocked."
    );

    const wsRec = detail.workspace as { workspaceRelPath: string };
    const wsAbsRoot = resolveWorkspaceAbsoluteRoot(wsRec.workspaceRelPath);
    const evilLinkPath = path.join(wsAbsRoot, "src", "evil_outside_link");
    try {
      fs.symlinkSync("C:\\Windows\\System32", evilLinkPath, "junction");
      let escaped = false;
      try {
        resolveWorkspacePath(wsAbsRoot, "src/evil_outside_link/drivers/etc/hosts");
        escaped = true;
      } catch (e) {
        assert.ok(
          e instanceof WorkspacePathSecurityError,
          "Expected WorkspacePathSecurityError for symlink escape."
        );
      }
      assert.equal(escaped, false, "Symlink escape into host OS must be blocked!");
    } finally {
      if (fs.existsSync(evilLinkPath)) fs.rmSync(evilLinkPath, { force: true });
    }
    console.log("PASS: Workspace path traversal & symlink escape blocked.");

    // 3. Cancellation & expired lease recovery
    const cancelJobCreate = await ramesh.json("/api/coding/jobs", {
      method: "POST",
      body: JSON.stringify({
        projectId,
        prompt: "Build an inventory management web app with barcode filtering and CSV view",
      }),
    });
    assert.equal(cancelJobCreate.status, 201);
    const job2Id = (cancelJobCreate.json.job as { id: string }).id;
    const task2Id = (cancelJobCreate.json.job as { taskId: string | null }).taskId;
    createdJobIds.push(job2Id);
    if (task2Id) createdTaskIds.push(task2Id);

    const cancelRes = await ramesh.json(`/api/coding/jobs/${job2Id}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((cancelRes.json.job as { state: string }).state, "cancelled");

    await dbQuery(
      `UPDATE coding_job_queue
       SET status = 'running', lease_owner = 'crashed-worker-test',
           lease_expires_at = NOW() - INTERVAL '10 minutes', attempt_count = 1
       WHERE job_id = $1`,
      [job2Id]
    );
    const recovered = await recoverExpiredCodingLeases();
    assert.ok(recovered >= 1, "Expired coding job lease must recover cleanly.");
    await dbQuery(
      `UPDATE coding_job_queue SET status = 'cancelled', lease_owner = NULL WHERE job_id = $1`,
      [job2Id]
    );
    console.log("PASS: Coding job cancellation and abandoned worker lease recovery verified.");

    // 4. Preview isolation, cookie/CSRF stripping, SSRF block, cross-employee ACL (403), and expiry (410)
    const originCheck = validateSeparatePreviewOrigin(BASE_URL);
    assert.equal(originCheck.ok, true, "Preview origin must be distinct from portal origin.");

    const stripped = sanitizeHeadersForPreviewProxy(
      new Headers({
        Cookie: "sanctiva_session=secret; sanctiva_csrf=tok",
        Authorization: "Bearer supersecret",
        "X-Sanctiva-CSRF": "tok",
        Accept: "text/html",
      })
    );
    assert.equal(stripped.get("cookie"), null);
    assert.equal(stripped.get("authorization"), null);
    assert.equal(stripped.get("x-sanctiva-csrf"), null);
    assert.equal(stripped.get("accept"), "text/html");

    assert.equal(validatePreviewUpstreamTarget("169.254.169.254", 80).ok, false);
    assert.equal(validatePreviewUpstreamTarget("127.0.0.1", 5432).ok, false);
    assert.equal(validatePreviewUpstreamTarget("127.0.0.1", 8080).ok, false);
    assert.equal(validatePreviewUpstreamTarget("127.0.0.1", 3000).ok, false);
    assert.equal(validatePreviewUpstreamTarget("127.0.0.1", 3105).ok, true);

    const preview = await upsertCodingPreviewRecord({
      previewId: "prv_verify_sec",
      jobId: job1Id,
      workspaceId: (detail.workspace as { id: string }).id,
      projectId,
      ownerId: rameshEmp.id,
      status: "running",
      targetHost: "127.0.0.1",
      targetPort: 3105,
      containerId: null,
      blockerReason: null,
      ttlMinutes: 10,
    });
    const swathiPreview = await swathi.json(`/api/coding/previews/${preview.id}/`);
    assert.equal(swathiPreview.status, 403, "Other employee must get 403 accessing preview.");

    await dbQuery(
      `UPDATE coding_previews SET expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
      [preview.id]
    );
    const rameshExpired = await ramesh.json(`/api/coding/previews/${preview.id}/`);
    assert.equal(rameshExpired.status, 410, "Expired preview must return HTTP 410 Gone.");
    assert.ok(rameshExpired.headers.get("content-security-policy")?.includes("sandbox"));
    console.log(
      "PASS: Private preview origin separation, SSRF/cookie blocking, ACL (403), CSP sandbox, and expiry (410) verified."
    );

    assert.ok(typeof initializeProjectGitWorkspace === "function");
  } finally {
    for (const jId of createdJobIds) {
      const ws = await dbQuery<{ workspace_rel_path: string }>(
        `SELECT w.workspace_rel_path FROM coding_workspaces w JOIN coding_jobs j ON j.workspace_id = w.id WHERE j.id = $1`,
        [jId]
      );
      if (ws.rows[0]?.workspace_rel_path) {
        const dir = path.resolve(
          process.env.SANCTIVA_WORKSPACES_ROOT || path.join(process.cwd(), "workspaces"),
          ws.rows[0].workspace_rel_path
        );
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    await dbQuery(`DELETE FROM projects WHERE id = $1`, [projectId]).catch(() => undefined);
    for (const tId of createdTaskIds) {
      await dbQuery(`DELETE FROM tasks WHERE id = $1`, [tId]).catch(() => undefined);
    }
    await getPgPool().end();
  }

  console.log("=== ALL PHASE 11 REAL-SERVICE CHECKS PASSED ===");
}

main().catch((err) => {
  console.error("Phase 11 real-service verification failed:", err);
  process.exit(1);
});
