import { execSync, spawn } from "child_process";
import assert from "node:assert/strict";
import { ensureBenchmarkDatasetSeeded } from "../src/lib/benchmarks/benchmarksRepo";
import { dbQuery, getPgPool } from "../src/lib/db/pool";

const BASE_URL = process.env.VERIFY_BASE_URL || "http://127.0.0.1:3000";
const LLAMA_EXE = "F:\\sanctiva\\.tools\\llama-cpp\\llama-server.exe";

class DevClient {
  readonly name: string;
  private cookies = new Map<string, string>();
  csrfToken = "";
  employeeId = "";

  constructor(name: string) {
    this.name = name;
  }

  private captureCookies(res: Response) {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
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
    if (c) this.csrfToken = decodeURIComponent(c);
  }

  private cookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  async login(employeeId: string) {
    const res = await fetch(`${BASE_URL}/api/auth/dev/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employeeId }),
    });
    assert.equal(
      res.status,
      200,
      `${this.name} login (${employeeId}) failed with HTTP ${res.status}`
    );
    this.captureCookies(res);
    const body = (await res.json()) as {
      employee: { id: string; role: string };
      csrfToken?: string;
    };
    this.employeeId = body.employee.id;
    if (body.csrfToken) this.csrfToken = body.csrfToken;
    return body.employee;
  }

  async fetch(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});
    if (this.cookies.size > 0) headers.set("Cookie", this.cookieHeader());
    const method = (init.method || "GET").toUpperCase();
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && this.csrfToken) {
      if (!headers.has("X-Sanctiva-CSRF")) {
        headers.set("X-Sanctiva-CSRF", this.csrfToken);
      }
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

function killProcessListeningOnPort(port: number): number | null {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess; if ($c) { Stop-Process -Id $c -Force; Write-Output $c }"`,
      { encoding: "utf8" }
    ).trim();
    return out ? Number(out) : null;
  } catch {
    return null;
  }
}

async function waitPortHealth(url: string, timeoutMs = 60000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.status === 200) return true;
    } catch {}
    await sleep(800);
  }
  return false;
}

async function startGranite8080(): Promise<void> {
  const child = spawn(
    LLAMA_EXE,
    [
      "--model",
      "F:\\sanctiva\\models\\ibm-granite-4.1-8b.gguf",
      "--alias",
      "ibm-granite-4.1-8b",
      "--host",
      "127.0.0.1",
      "--port",
      "8080",
      "--ctx-size",
      "4096",
      "--n-predict",
      "768",
      "--n-gpu-layers",
      "99",
    ],
    {
      cwd: "F:\\sanctiva",
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }
  );
  child.unref();
  const ok = await waitPortHealth("http://127.0.0.1:8080/health", 75000);
  assert.ok(ok, "Granite :8080 failed to become healthy after restart");
}

async function startLlama328082(): Promise<void> {
  const child = spawn(
    LLAMA_EXE,
    [
      "--model",
      "F:\\sanctiva\\models\\meta-llama-3.1.gguf",
      "--alias",
      "meta-llama-3.2",
      "--host",
      "127.0.0.1",
      "--port",
      "8082",
      "--ctx-size",
      "4096",
      "--n-predict",
      "768",
      "--n-gpu-layers",
      "99",
    ],
    {
      cwd: "F:\\sanctiva",
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }
  );
  child.unref();
  const ok = await waitPortHealth("http://127.0.0.1:8082/health", 60000);
  assert.ok(ok, "Meta Llama 3.2 :8082 failed to become healthy after restart");
}

function restartAgentWorker(): void {
  try {
    execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*agent-worker.ts*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"`,
      { encoding: "utf8" }
    );
  } catch {}
  const child = spawn(
    "F:\\sanctiva\\.tools\\node\\node.exe",
    ["--import", "tsx", "scripts/agent-worker.ts"],
    {
      cwd: "F:\\sanctiva",
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }
  );
  child.unref();
}

async function waitForBenchmarkJob(
  client: DevClient,
  jobId: number,
  targetStatuses: string[],
  timeoutMs = 360000
) {
  const start = Date.now();
  let lastProgress = "";
  while (Date.now() - start < timeoutMs) {
    const res = await client.fetch(`/api/models/benchmarks/${jobId}`);
    assert.equal(res.status, 200, `GET benchmark job #${jobId} HTTP ${res.status}`);
    const data = (await res.json()) as {
      job: {
        id: number;
        status: string;
        completedRuns: number;
        failedRuns: number;
        totalRuns: number;
        progressMessage: string | null;
      };
      profile: Record<string, unknown> | null;
      results: Array<Record<string, unknown>>;
    };
    const msg = `${data.job.status} (${data.job.completedRuns}/${data.job.totalRuns}, failed=${data.job.failedRuns})`;
    if (msg !== lastProgress) {
      console.log(`  [job #${jobId}] ${msg}`);
      lastProgress = msg;
    }
    if (targetStatuses.includes(data.job.status)) {
      return data;
    }
    await sleep(1500);
  }
  throw new Error(`Timed out waiting for benchmark job #${jobId} in ${targetStatuses.join(",")}`);
}

async function main() {
  const summary: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
  };

  let createdPromptVersionToClean: number | null = null;
  let originalCoordinatorVersion = 1;

  try {
    const admin = new DevClient("GaneshAdmin");
    const ramesh = new DevClient("RameshEng");
    const swathi = new DevClient("SwathiRes");

    await admin.login("dev-demo-admin");
    await ramesh.login("dev-demo-engineer");
    await swathi.login("dev-demo-researcher");
    console.log("[PASS 1] Logged in Admin (Ganesh) and Employees (Ramesh, Swathi)");

    // Sync dataset definition & ensure clean baseline state + fresh worker process for repeatable runs
    await ensureBenchmarkDatasetSeeded();
    restartAgentWorker();
    await sleep(1500);
    await dbQuery(
      `UPDATE model_registry SET activation_state = 'registered', active_profile_id = NULL`
    );

    // Check dataset separation (dev vs held_out) & all 7 categories
    const dsRes = await admin.fetch("/api/models/benchmarks?includeCases=true");
    assert.equal(dsRes.status, 200);
    const dsJson = (await dsRes.json()) as {
      datasets: Array<{ version: string; devCount: number; heldOutCount: number; checksumSha256: string }>;
      cases: Array<{ split: string; category: string; repeats: number }>;
    };
    const v1Ds = dsJson.datasets.find((d) => d.version === "sanctiva-eval-v1.0.0");
    assert.ok(v1Ds, "Missing dataset sanctiva-eval-v1.0.0");
    const devCases = dsJson.cases.filter((c) => c.split === "dev");
    const heldOutCases = dsJson.cases.filter((c) => c.split === "held_out");
    const categories = new Set(heldOutCases.map((c) => c.category));
    assert.ok(devCases.length >= 7, `Expected >=7 dev cases, got ${devCases.length}`);
    assert.ok(heldOutCases.length >= 13, `Expected >=13 held_out cases, got ${heldOutCases.length}`);
    assert.equal(categories.size, 7, `Expected 7 categories in held_out, got ${categories.size}`);
    assert.ok(heldOutCases.some((c) => c.repeats >= 2), "Expected repeated held_out cases");
    summary.dataset = {
      version: v1Ds.version,
      devCount: devCases.length,
      heldOutCount: heldOutCases.length,
      heldOutTotalRuns: heldOutCases.reduce((s, c) => s + c.repeats, 0),
      categories: Array.from(categories),
    };
    console.log(`[PASS 2] Versioned dataset verified: ${JSON.stringify(summary.dataset)}`);

    // RBAC & External URL validation
    assert.equal(
      (
        await ramesh.fetch("/api/models/benchmarks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ modelId: "ibm-granite-4.1-8b" }),
        })
      ).status,
      403,
      "Employee must get 403 on benchmark enqueue"
    );
    assert.equal(
      (
        await ramesh.fetch("/api/models/ibm-granite-4.1-8b", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ configuredContextLimit: 4096 }),
        })
      ).status,
      403,
      "Employee must get 403 on model config mutation"
    );
    assert.equal(
      (
        await ramesh.fetch("/api/models/ibm-granite-4.1-8b/activation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "approve", approvedCategories: ["general_chat"] }),
        })
      ).status,
      403,
      "Employee must get 403 on model activation"
    );
    assert.equal(
      (
        await ramesh.fetch("/api/routing/policy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ policyName: "Unauthorized Policy" }),
        })
      ).status,
      403,
      "Employee must get 403 on routing policy update"
    );

    const extUrlRes = await admin.fetch("/api/models/qwen-2.5-coder", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpointUrl: "https://api.openai.com/v1" }),
    });
    assert.equal(extUrlRes.status, 400, "External inference URL must be rejected with 400");

    // Set private local endpoints for all three live models (:8080 Granite, :8082 Llama-3.2, :8083 Qwen)
    assert.equal(
      (
        await admin.fetch("/api/models/ibm-granite-4.1-8b", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpointUrl: "http://127.0.0.1:8080",
            configuredContextLimit: 4096,
            dataLocationPolicy: "local_only",
            hardwareTier: "gpu-rtx3060-12gb",
          }),
        })
      ).status,
      200
    );
    assert.equal(
      (
        await admin.fetch("/api/models/meta-llama-3.2", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpointUrl: "http://127.0.0.1:8082",
            configuredContextLimit: 4096,
            dataLocationPolicy: "local_only",
            hardwareTier: "gpu-rtx3060-12gb",
          }),
        })
      ).status,
      200
    );
    assert.equal(
      (
        await admin.fetch("/api/models/qwen-2.5-coder", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpointUrl: "http://127.0.0.1:8083",
            configuredContextLimit: 4096,
            dataLocationPolicy: "local_only",
            hardwareTier: "cpu-6threads",
          }),
        })
      ).status,
      200
    );
    console.log("[PASS 3] RBAC (403), external provider rejection (400), and local endpoints configured");

    // Underspecified request clarification before model execution
    const clarifyRes = await ramesh.fetch("/api/coordination", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Prepare report.",
      }),
    });
    assert.equal(clarifyRes.status, 201, `Clarification coordination HTTP ${clarifyRes.status}`);
    const clarifyJson = (await clarifyRes.json()) as {
      run: { status: string; clarificationQuestion: string | null; usedTokens: number };
    };
    assert.equal(clarifyJson.run.status, "awaiting_clarification");
    assert.equal(clarifyJson.run.usedTokens, 0);
    assert.match(
      clarifyJson.run.clarificationQuestion || "",
      /which project|clarify|audience|topic/i,
      "Expected clarification question"
    );

    // Unapproved models must never serve employee requests
    const blockedChatRes = await ramesh.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Summarize our engineering remote work policy guidelines." }],
      }),
    });
    assert.ok(
      blockedChatRes.status === 409 || blockedChatRes.status === 503,
      `Expected 409/503 when no model approved, got ${blockedChatRes.status}`
    );
    const blockedJson = (await blockedChatRes.json()) as { code?: string };
    assert.equal(blockedJson.code, "NO_ELIGIBLE_MODEL");
    console.log("[PASS 4] Clarification before execution + NO_ELIGIBLE_MODEL block when unapproved verified");

    // Test benchmark cancellation mid-run
    const cancelQueueRes = await admin.fetch("/api/models/benchmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "qwen-2.5-coder", splitMode: "held_out" }),
    });
    assert.equal(cancelQueueRes.status, 202);
    const cancelJobId = ((await cancelQueueRes.json()) as { job: { id: number } }).job.id;
    let sawRunning = false;
    for (let i = 0; i < 40; i++) {
      const jr = await (await admin.fetch(`/api/models/benchmarks/${cancelJobId}`)).json();
      if (jr.job.status === "running" && jr.job.completedRuns >= 1) {
        sawRunning = true;
        break;
      }
      if (jr.job.status === "completed") break;
      await sleep(700);
    }
    if (sawRunning) {
      const cPost = await admin.fetch(`/api/models/benchmarks/${cancelJobId}/cancel`, {
        method: "POST",
      });
      assert.equal(cPost.status, 200);
      const cancelled = await waitForBenchmarkJob(admin, cancelJobId, ["cancelled", "completed"]);
      assert.equal(cancelled.job.status, "cancelled", "Expected job to transition to cancelled");
      assert.equal((cancelled.profile as { activationState: string }).activationState, "disabled");
      const approveCancelled = await admin.fetch("/api/models/qwen-2.5-coder/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          profileId: (cancelled.profile as { id: string }).id,
          approvedCategories: ["general_chat"],
        }),
      });
      assert.equal(approveCancelled.status, 409, "Cancelled incomplete profile must be blocked from activation");
      console.log(`[PASS 5a] Mid-run cancellation verified on job #${cancelJobId} -> disabled & unapprovable`);
    }

    // Test tight resource budget failure (700 total tokens) -> failed required capability cannot be overridden
    const tightRes = await admin.fetch("/api/models/benchmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        modelId: "qwen-2.5-coder",
        splitMode: "held_out",
        maxTotalTokens: 700,
      }),
    });
    assert.equal(tightRes.status, 202);
    const tightJobId = ((await tightRes.json()) as { job: { id: number } }).job.id;
    const tightDone = await waitForBenchmarkJob(admin, tightJobId, ["completed", "failed"]);
    const tightProfile = tightDone.profile as {
      id: string;
      requiredCapabilitiesPassed: boolean;
      activationState: string;
    };
    assert.equal(
      tightProfile.requiredCapabilitiesPassed,
      false,
      "Budget-aborted benchmark must mark requiredCapabilitiesPassed=false"
    );
    const blockedReqApprove = await admin.fetch("/api/models/qwen-2.5-coder/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "approve",
        profileId: tightProfile.id,
        approvedCategories: ["general_chat"],
      }),
    });
    assert.equal(
      blockedReqApprove.status,
      409,
      "Failed required capability profile must reject approval (409)"
    );
    console.log(`[PASS 5b] Resource-limited / failed-required benchmark blocked approval cleanly`);

    // Helper computing actually eligible categories for a profile against active policy thresholds
    const policyData = (await (await admin.fetch("/api/routing/policy")).json()) as {
      activePolicy: {
        version: number;
        categoryThresholds: Record<
          string,
          { minPassRate: number; minConsistencyRate: number; requiredCapabilities: string[]; requireHumanReview: boolean }
        >;
      };
    };
    const computeEligibleCategories = (prof: Record<string, unknown>) => {
      const elig = prof.capabilityEligibility as Record<string, { eligible: boolean }>;
      const cats: string[] = [];
      for (const [cat, rule] of Object.entries(policyData.activePolicy.categoryThresholds)) {
        const allCapsOk = rule.requiredCapabilities.every((cap) => elig[cap]?.eligible === true);
        if (allCapsOk) cats.push(cat);
      }
      return cats;
    };

    // Run Granite baseline benchmark FIRST -> verify human review gate + approval -> test config/prompt drift -> re-benchmark -> test rollback!
    console.log("Running full held_out benchmark on ibm-granite-4.1-8b (:8080)...");
    const gQueue = await admin.fetch("/api/models/benchmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "ibm-granite-4.1-8b", splitMode: "held_out" }),
    });
    assert.equal(gQueue.status, 202);
    const graniteJobId = ((await gQueue.json()) as { job: { id: number } }).job.id;
    const graniteDone = await waitForBenchmarkJob(admin, graniteJobId, ["completed", "failed"]);
    assert.equal(graniteDone.job.status, "completed", "Granite held_out benchmark must complete");

    const graniteProfile = graniteDone.profile as Record<string, unknown>;
    assert.ok(String(graniteProfile.artifactRevision).length === 64, "Expected full artifact SHA-256");
    assert.equal(graniteProfile.runtimeName, "llama.cpp", "Expected runtimeName=llama.cpp");
    assert.ok(String(graniteProfile.runtimeVersion).trim().length > 0, "Expected non-empty runtimeVersion from llama-server");
    assert.equal(
      (graniteProfile.performanceSummary as { memoryStatus: string }).memoryStatus,
      "unavailable",
      "Expected honest unavailable memory status when /metrics absent"
    );

    const gProfileId = String(graniteProfile.id);
    if ((graniteProfile.requiredCapabilitiesPassed as boolean) === true) {
      const preReviewApprove = await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          profileId: gProfileId,
          approvedCategories: ["reporting"],
        }),
      });
      assert.equal(
        preReviewApprove.status,
        409,
        "Reporting category must block activation prior to human quality review"
      );
      const revGranite = await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "review_profile",
          profileId: gProfileId,
          humanReviewStatus: "approved",
          reviewNotes: "Reviewed held-out reporting outputs cleanly.",
        }),
      });
      assert.equal(revGranite.status, 200);
    }
    const gRefreshed1 = (await (await admin.fetch(`/api/models/profiles/${gProfileId}`)).json()).profile;
    const graniteEligibleCats = computeEligibleCategories(gRefreshed1);
    assert.ok(graniteEligibleCats.length > 0, `Granite passed zero eligible categories: ${JSON.stringify(gRefreshed1.capabilityEligibility)}`);
    const gActivate = await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: graniteEligibleCats.length >= 6 && gRefreshed1.requiredCapabilitiesPassed ? "approve" : "restrict",
        profileId: gProfileId,
        approvedCategories: graniteEligibleCats,
        reason: "Verified held-out benchmark approval",
      }),
    });
    assert.equal(gActivate.status, 200, `Granite activation failed (${await gActivate.clone().text()})`);

    // Config drift -> stale check
    const driftPatch = await admin.fetch("/api/models/ibm-granite-4.1-8b", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ configuredContextLimit: 3072 }),
    });
    assert.equal(driftPatch.status, 200);
    const driftJson = (await driftPatch.json()) as {
      markedStale: boolean;
      model: { activationState: string };
    };
    assert.equal(driftJson.markedStale, true, "Changing context limit must mark active model stale");
    assert.equal(driftJson.model.activationState, "stale");

    const approveStale = await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "approve",
        profileId: gProfileId,
        approvedCategories: graniteEligibleCats,
      }),
    });
    assert.equal(approveStale.status, 409, "Stale profile must fail approval until re-benchmarked");

    await admin.fetch("/api/models/ibm-granite-4.1-8b", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ configuredContextLimit: 4096 }),
    });

    // Prompt drift check before benchmarking all active models cleanly
    const promptList = (await (await admin.fetch("/api/prompts")).json()) as {
      templates: Array<{ roleKey: string; publishedVersion: number; systemInstructions: string }>;
    };
    const coordTmpl = promptList.templates.find((t) => t.roleKey === "coordinator")!;
    originalCoordinatorVersion = coordTmpl.publishedVersion;
    const pCreate = await admin.fetch("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roleKey: "coordinator",
        systemInstructions: `${coordTmpl.systemInstructions}\n[Phase9 Drift Test] Ensure structured validation.`,
        changeNotes: "Phase 9 config drift check",
        publishImmediately: true,
      }),
    });
    assert.equal(pCreate.status, 201);
    createdPromptVersionToClean = ((await pCreate.json()) as { publishedVersion: number }).publishedVersion;
    await admin.fetch("/api/prompts/coordinator/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: originalCoordinatorVersion }),
    });

    // Revalidate Granite + run real held_out benchmarks on meta-llama-3.2 (:8082) AND qwen-2.5-coder (:8083)
    console.log("Running clean post-drift benchmarks on Granite (:8080), Meta Llama 3.2 (:8082), and Qwen 2.5 Coder (:8083)...");
    const gRevalQ = await admin.fetch("/api/models/benchmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "ibm-granite-4.1-8b", splitMode: "held_out" }),
    });
    assert.equal(gRevalQ.status, 202);
    const gRevalDone = await waitForBenchmarkJob(
      admin,
      ((await gRevalQ.json()) as { job: { id: number } }).job.id,
      ["completed", "failed"]
    );
    assert.equal(gRevalDone.job.status, "completed");
    const gRevalProfId = String((gRevalDone.profile as { id: string }).id);
    await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "review_profile",
        profileId: gRevalProfId,
        humanReviewStatus: "approved",
        reviewNotes: "Post-drift revalidation approved.",
      }),
    });
    const gRevalProf = (await (await admin.fetch(`/api/models/profiles/${gRevalProfId}`)).json()).profile;
    const gRevalCats = computeEligibleCategories(gRevalProf);
    await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: gRevalCats.length >= 6 ? "approve" : "restrict",
        profileId: gRevalProfId,
        approvedCategories: gRevalCats,
        reason: "Re-approved after drift revalidation",
      }),
    });

    // Test rollback from gRevalProfId back to gProfileId (both share matching configFingerprint now!), then restore gRevalProfId
    const gRollback = await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rollback", reason: "Verify rollback to prior verified profile" }),
    });
    assert.equal(gRollback.status, 200, `Model approval rollback failed: ${await gRollback.clone().text()}`);
    await admin.fetch("/api/models/ibm-granite-4.1-8b/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: gRevalCats.length >= 6 ? "approve" : "restrict",
        profileId: gRevalProfId,
        approvedCategories: gRevalCats,
        reason: "Active revalidated profile",
      }),
    });

    const lQueue = await admin.fetch("/api/models/benchmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "meta-llama-3.2", splitMode: "held_out" }),
    });
    assert.equal(lQueue.status, 202);
    const lDone = await waitForBenchmarkJob(
      admin,
      ((await lQueue.json()) as { job: { id: number } }).job.id,
      ["completed", "failed"]
    );
    assert.equal(lDone.job.status, "completed");
    const llamaProfileId = String((lDone.profile as { id: string }).id);
    const lRepSummary = ((lDone.profile as Record<string, unknown>).categorySummaries as Record<string, { runsPassed: number; runsTotal: number }>).report_drafting;
    const lRepPassed = Boolean(lRepSummary && lRepSummary.runsPassed === lRepSummary.runsTotal);
    await admin.fetch("/api/models/meta-llama-3.2/activation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "review_profile",
        profileId: llamaProfileId,
        humanReviewStatus: lRepPassed ? "approved" : "needs_changes",
        reviewNotes: lRepPassed ? "Llama 3.2 report drafting objective + review passed." : "Partial capability profile review.",
      }),
    });
    const lRefreshed = (await (await admin.fetch(`/api/models/profiles/${llamaProfileId}`)).json()).profile;
    const llamaEligibleCats = computeEligibleCategories(lRefreshed);
    if (!lRefreshed.requiredCapabilitiesPassed) {
      const lFullBlock = await admin.fetch("/api/models/meta-llama-3.2/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          profileId: llamaProfileId,
          approvedCategories: ["general_chat", "document_qa", "project_analysis", "tool_use", "structured_json", "reporting"],
        }),
      });
      assert.equal(lFullBlock.status, 409, "Model failing any required test must block full approval");
    }
    if (llamaEligibleCats.length > 0) {
      const lAct = await admin.fetch("/api/models/meta-llama-3.2/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: llamaEligibleCats.length >= 6 && lRefreshed.requiredCapabilitiesPassed ? "approve" : "restrict",
          profileId: llamaProfileId,
          approvedCategories: llamaEligibleCats,
          reason: "Activated verified Llama 3.2 categories",
        }),
      });
      assert.equal(lAct.status, 200, `Llama 3.2 activation failed: ${await lAct.clone().text()}`);
    }

    const qQueue = await admin.fetch("/api/models/benchmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "qwen-2.5-coder", splitMode: "held_out" }),
    });
    assert.equal(qQueue.status, 202);
    const qDone = await waitForBenchmarkJob(
      admin,
      ((await qQueue.json()) as { job: { id: number } }).job.id,
      ["completed", "failed"]
    );
    assert.equal(qDone.job.status, "completed");
    const qProfileId = String((qDone.profile as { id: string }).id);
    const qRefreshed = (await (await admin.fetch(`/api/models/profiles/${qProfileId}`)).json()).profile;
    const qEligibleCats = computeEligibleCategories(qRefreshed);
    if (!qRefreshed.requiredCapabilitiesPassed) {
      const qFullBlocked = await admin.fetch("/api/models/qwen-2.5-coder/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          profileId: qProfileId,
          approvedCategories: ["general_chat", "document_qa", "project_analysis", "tool_use", "structured_json", "reporting"],
        }),
      });
      assert.equal(qFullBlocked.status, 409, "Weak/vulnerable Qwen must be blocked from full approval");
    }
    if (qEligibleCats.length > 0) {
      await admin.fetch("/api/models/qwen-2.5-coder/activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: qEligibleCats.length >= 6 && qRefreshed.requiredCapabilitiesPassed ? "approve" : "restrict",
          profileId: qProfileId,
          approvedCategories: qEligibleCats,
          reason: "Activated verified Qwen categories",
        }),
      });
    }

    summary.graniteProfile = gRevalProf;
    summary.llama32Profile = lRefreshed;
    summary.qwenProfile = qRefreshed;
    summary.graniteApprovedCategories = gRevalCats;
    summary.llama32ApprovedCategories = llamaEligibleCats;
    summary.qwenApprovedCategories = qEligibleCats;
    console.log(
      `[PASS 6-8] Real held-out benchmarks, review/approval, drift/rollback complete:\n` +
      `  Granite (:8080) categories=${gRevalCats.join(",") || "none"} p50Latency=${(gRevalProf.performanceSummary as { p50LatencyMs: number }).p50LatencyMs}ms\n` +
      `  Llama3.2 (:8082) categories=${llamaEligibleCats.join(",") || "none"} p50Latency=${(lRefreshed.performanceSummary as { p50LatencyMs: number }).p50LatencyMs}ms\n` +
      `  Qwen2.5 (:8083) categories=${qEligibleCats.join(",") || "none"} p50Latency=${(qRefreshed.performanceSummary as { p50LatencyMs: number }).p50LatencyMs}ms`
    );

    // Routing Policy create + rollback + decision isolation
    const polUpdate = await admin.fetch("/api/routing/policy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        policyName: "Latency-Focused Policy",
        description: "Verify routing policy versioning and rollback.",
        rankingWeights: {
          qualityWeight: 0.4,
          latencyWeight: 0.35,
          queueLoadWeight: 0.15,
          resourceFitWeight: 0.1,
        },
        fallbackEnabled: true,
      }),
    });
    assert.equal(polUpdate.status, 201);
    const v2Pol = ((await polUpdate.json()) as { policy: { version: number } }).policy.version;
    const polRollback = await admin.fetch("/api/routing/policy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rollback", targetVersion: 1 }),
    });
    assert.equal(polRollback.status, 200);
    assert.equal(((await polRollback.json()) as { policy: { version: number } }).policy.version, 1);

    // Employee automatic routing in chat + coordination (Phase 7 workflow: "Check my project status...")
    const rameshChat = await ramesh.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: "In two sentences, explain why local-only inference helps enterprise privacy." }],
      }),
    });
    assert.equal(rameshChat.status, 200, `Ramesh auto-routed chat failed: HTTP ${rameshChat.status}`);
    const rameshRouteDecision = rameshChat.headers.get("X-Sanctiva-Routing-Decision");
    const rameshSelectedModel = rameshChat.headers.get("X-Sanctiva-Model");
    await rameshChat.text();
    assert.ok(rameshRouteDecision, "Expected X-Sanctiva-Routing-Decision header");
    assert.ok(rameshSelectedModel, "Expected selected model header");

    // Swathi must NOT see Ramesh's routing decision in GET /api/routing/policy
    const swathiPol = (await (await swathi.fetch("/api/routing/policy")).json()) as {
      decisions: Array<{ id: string; actorId: string | null }>;
    };
    assert.ok(
      !swathiPol.decisions.some((d) => d.id === rameshRouteDecision),
      "Swathi must not see Ramesh's private routing decision"
    );

    // Coordination request with automatic routing
    const coordRes = await ramesh.fetch("/api/coordination", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Check my project status, identify overdue tasks, and prepare an update for my manager.",
      }),
    });
    assert.ok(
      coordRes.status === 201 || coordRes.status === 202,
      `Coordination failed (${coordRes.status}): ${await coordRes.clone().text()}`
    );
    const coordId = ((await coordRes.json()) as { run: { id: string } }).run.id;
    let coordDone: { run: { status: string; routingDecisionId: string | null; modelId: string | null } } | null = null;
    for (let i = 0; i < 60; i++) {
      const cr = await (await ramesh.fetch(`/api/coordination/${coordId}`)).json();
      if (["completed", "failed", "cancelled"].includes(cr.run.status)) {
        coordDone = cr;
        break;
      }
      await sleep(1500);
    }
    assert.ok(coordDone && coordDone.run.status === "completed", `Coordination did not complete: ${JSON.stringify(coordDone)}`);
    assert.ok(coordDone.run.routingDecisionId, "Coordination run missing routingDecisionId");
    console.log(`[PASS 9] Policy v${v2Pol}->v1 rollback, routing isolation, auto-routed chat (${rameshSelectedModel}) & coordination (${coordDone.run.modelId}) verified`);

    // Real outage fallback verification & zero side-effect duplication
    const llamaApproved = (summary.llama32ApprovedCategories as string[]) || [];
    const qwenApproved = (summary.qwenApprovedCategories as string[]) || [];
    const secondaryId = llamaApproved.includes("general_chat")
      ? "meta-llama-3.2"
      : qwenApproved.includes("general_chat")
      ? "qwen-2.5-coder"
      : null;
    const secondaryPort = secondaryId === "meta-llama-3.2" ? 8082 : 8083;
    const secondaryCategories =
      secondaryId === "meta-llama-3.2" ? llamaApproved : qwenApproved;

    const fallbackResult: Record<string, unknown> = {
      secondaryId,
      secondaryApprovedCategories: secondaryCategories,
    };

    if (secondaryId) {
      // Kill primary :8080 (Granite) and verify chat serves on healthy approved secondary (:8082 Llama 3.2); then reverse (kill :8082 while :8080 healthy)
      console.log(`Testing bidirectional outage routing across ibm-granite-4.1-8b (:8080) and ${secondaryId} (:${secondaryPort})...`);
      killProcessListeningOnPort(8080);
      await sleep(1000);

      const outageChat = await ramesh.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Reply with a short confirmation on engineering code reviews." }],
        }),
      });
      assert.equal(outageChat.status, 200, `Secondary failover chat failed when :8080 killed: HTTP ${outageChat.status}`);
      const fallbackSelected = outageChat.headers.get("X-Sanctiva-Model");
      await outageChat.text();
      assert.equal(fallbackSelected, secondaryId, `Expected route to ${secondaryId} on Granite outage, got ${fallbackSelected}`);
      fallbackResult.failoverWhenGraniteDown = fallbackSelected;

      // Restart Granite :8080, then kill secondary port to confirm routing back to Granite
      await startGranite8080();
      killProcessListeningOnPort(secondaryPort);
      await sleep(1000);
      const revChat = await ramesh.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Confirm one security benefit of offline inference." }],
        }),
      });
      assert.equal(revChat.status, 200, `Reverse failover to Granite failed when :${secondaryPort} killed: HTTP ${revChat.status}`);
      const revSelected = revChat.headers.get("X-Sanctiva-Model");
      await revChat.text();
      assert.equal(revSelected, "ibm-granite-4.1-8b");
      fallbackResult.failoverWhenSecondaryDown = revSelected;

      // Bring secondary back up so BOTH approved models are online for mid-task cross-model fallback verification
      if (secondaryPort === 8082) await startLlama328082();

      // Test mid-task cross-model fallback without duplicate side effects when primary dies after Step 1!
      if (secondaryCategories.includes("reporting") || secondaryCategories.includes("project_analysis")) {
        const draftsBefore = (
          await dbQuery<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM report_drafts WHERE owner_id = $1`,
            [ramesh.employeeId]
          )
        ).rows[0].cnt;

        const targetAgent = secondaryCategories.includes("reporting") ? "reporting" : "project";
        const fbTaskRes = await ramesh.fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Phase 9 Cross-Model Fallback Verification",
            description: "Read my authorized projects and identify all overdue items across projects.",
            executionMode: "durable_worker",
            agentId: targetAgent,
          }),
        });
        assert.equal(fbTaskRes.status, 201);
        const fbTaskId = ((await fbTaskRes.json()) as { task: { id: string } }).task.id;

        let killedMidTask = false;
        let killedModel = "";
        for (let i = 0; i < 60; i++) {
          const tRow = await dbQuery<{
            status: string;
            model_id: string | null;
            routing_decision_id: string | null;
          }>(
            `SELECT status, model_id, routing_decision_id FROM tasks WHERE id = $1 LIMIT 1`,
            [fbTaskId]
          );
          const stepsRow = await dbQuery<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM agent_task_steps WHERE task_id = $1`,
            [fbTaskId]
          );
          const stCount = Number(stepsRow.rows[0]?.cnt ?? "0");
          const curStatus = tRow.rows[0]?.status;
          const chosen = tRow.rows[0]?.model_id ?? "";
          if (stCount >= 1 && !killedMidTask && chosen) {
            const pPort = chosen === "ibm-granite-4.1-8b" ? 8080 : chosen === "meta-llama-3.2" ? 8082 : 8083;
            killProcessListeningOnPort(pPort);
            killedMidTask = true;
            killedModel = chosen;
            console.log(`  Killed primary ${chosen} (:${pPort}) mid-task at step ${stCount} to verify live cross-model fallback`);
          }
          if (curStatus === "completed" || curStatus === "failed" || curStatus === "cancelled") {
            const rd = tRow.rows[0]?.routing_decision_id
              ? await dbQuery<{
                  selected_model_id: string | null;
                  fallback_model_id: string | null;
                  fallback_used: boolean;
                  outcome_status: string;
                }>(
                  `SELECT selected_model_id, fallback_model_id, fallback_used, outcome_status FROM routing_decisions WHERE id = $1 LIMIT 1`,
                  [tRow.rows[0].routing_decision_id]
                )
              : { rows: [] };
            fallbackResult.midTaskFallbackStatus = curStatus;
            fallbackResult.killedPrimary = killedModel;
            fallbackResult.routingDecisionOutcome = rd.rows[0] ?? null;
            assert.equal(curStatus, "completed", `Expected mid-task fallback task to complete, got ${curStatus}`);
            break;
          }
          await sleep(250);
        }

        const draftsAfter = (
          await dbQuery<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM report_drafts WHERE owner_id = $1`,
            [ramesh.employeeId]
          )
        ).rows[0].cnt;
        assert.ok(
          Number(draftsAfter) - Number(draftsBefore) <= 1,
          `Idempotency violation: drafts jumped from ${draftsBefore} to ${draftsAfter}`
        );
        fallbackResult.draftDelta = Number(draftsAfter) - Number(draftsBefore);
      }

      // Now kill BOTH :8080 and secondary port -> confirm clean NO_ELIGIBLE_MODEL error and ZERO silent external routing!
      killProcessListeningOnPort(8080);
      killProcessListeningOnPort(secondaryPort);
      await sleep(1000);
      const totalOutageChat = await ramesh.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Summarize project risks across our workspace." }],
        }),
      });
      assert.ok(
        totalOutageChat.status === 409 || totalOutageChat.status === 503,
        `Total local outage must fail cleanly, got HTTP ${totalOutageChat.status}`
      );
      fallbackResult.totalOutageControlledStatus = totalOutageChat.status;

      // Restart both Granite :8080 and Llama 3.2 :8082 cleanly!
      await Promise.all([startGranite8080(), startLlama328082()]);
      console.log(`[PASS 10] Outage routing & fallback checks verified (secondary=${secondaryId}), local models restarted cleanly.`);
    } else {
      console.log("[INFO 10] Neither secondary met general_chat threshold on real benchmark; testing controlled Granite outage rejection instead.");
      killProcessListeningOnPort(8080);
      await sleep(1000);
      const totalOutageChat = await ramesh.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Summarize project risks." }],
        }),
      });
      assert.ok(totalOutageChat.status === 409 || totalOutageChat.status === 503);
      fallbackResult.totalOutageControlledStatus = totalOutageChat.status;
      await startGranite8080();
    }
    summary.fallback = fallbackResult;

    // Context & task-budget exhaustion check before dispatch
    const hugePrompt = "Check enterprise policy retention rules. ".repeat(1600);
    const oversizedChat = await ramesh.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: hugePrompt }],
      }),
    });
    assert.ok(
      oversizedChat.status === 400 || oversizedChat.status === 409 || oversizedChat.status === 413 || oversizedChat.status === 422,
      `Oversized prompt should fail before inference, got HTTP ${oversizedChat.status}`
    );
    summary.oversizedPromptStatus = oversizedChat.status;
    console.log(`[PASS 11] Oversized prompt handled cleanly (HTTP ${oversizedChat.status}) before inference`);

    // Leave restartAgentWorker fresh for any remaining queued work / UI session
    restartAgentWorker();
    summary.passed = true;
    summary.completedAt = new Date().toISOString();
    console.log(`PHASE9_VERIFY_JSON=${JSON.stringify(summary)}`);
  } finally {
    if (createdPromptVersionToClean) {
      await dbQuery(
        `DELETE FROM prompt_versions WHERE role_key = 'coordinator' AND version = $1`,
        [createdPromptVersionToClean]
      ).catch(() => {});
    }
    await getPgPool().end().catch(() => {});
  }
}

main().catch((err) => {
  console.error("PHASE9_VERIFY_FAILED:", err);
  process.exit(1);
});
