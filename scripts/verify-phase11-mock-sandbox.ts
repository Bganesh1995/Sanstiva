import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildHardenedDockerArgs,
  parseAndValidateSandboxCommand,
} from "../src/lib/coding/sandbox/dockerVmSandbox";
import {
  DEFAULT_SANDBOX_LIMITS,
  type SandboxCommandRequest,
  type SandboxCommandResult,
  type SandboxIsolationCapabilities,
  type SandboxPreviewStartRequest,
  type SandboxPreviewStartResult,
  type SandboxProvider,
} from "../src/lib/coding/sandbox/provider";
import { runCodingTool } from "../src/lib/coding/codingTools";
import {
  createCodingJob,
  getAuthorizedCodingJob,
  upsertCodingPreviewRecord,
} from "../src/lib/coding/codingRepo";
import { executeCodingLangGraphJob } from "../src/lib/coding/codingGraph";
import { initializeProjectGitWorkspace } from "../src/lib/coding/workspace";
import { createProject } from "../src/lib/persistence/projectsRepo";
import type { AuthenticatedEmployee } from "../src/lib/auth/types";
import { dbQuery, getPgPool } from "../src/lib/db/pool";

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

class MockIsolatedSandboxProvider implements SandboxProvider {
  readonly name = "mock";
  public buildAttempts = 0;
  public testAttempts = 0;
  public canceledJobs: string[] = [];
  public stoppedPreviews: string[] = [];

  async probeCapabilities(): Promise<SandboxIsolationCapabilities> {
    return {
      backend: "mock",
      executionEnabled: true,
      strongIsolation: true,
      isolationMechanism: "mock-unit-sandbox",
      blockerReason: null,
      checkedAt: new Date().toISOString(),
      details: {
        dockerAvailable: false,
        runtimeName: "mock",
        hostOs: process.platform,
        hostExecutionForbidden: true,
      },
    };
  }

  async runCommand(req: SandboxCommandRequest): Promise<SandboxCommandResult> {
    if (req.purpose === "build") {
      this.buildAttempts += 1;
      if (this.buildAttempts === 1) {
        return {
          status: "failed",
          exitCode: 1,
          stdout: "next build started...\n",
          stderr:
            "Type error in src/app/page.tsx: mock intentional first-attempt failure",
          outputTruncated: false,
          durationMs: 42,
          blockerReason: null,
          executedInSandbox: true,
          sandboxMechanism: "mock-unit-sandbox",
        };
      }
      return {
        status: "passed",
        exitCode: 0,
        stdout: "Route (app) / built cleanly.\n",
        stderr: "",
        outputTruncated: false,
        durationMs: 55,
        blockerReason: null,
        executedInSandbox: true,
        sandboxMechanism: "mock-unit-sandbox",
      };
    }

    if (req.purpose === "test") {
      this.testAttempts += 1;
      const huge = "x".repeat(DEFAULT_SANDBOX_LIMITS.maxOutputBytes + 500);
      const maxOut = req.limits?.maxOutputBytes ?? DEFAULT_SANDBOX_LIMITS.maxOutputBytes;
      return {
        status: "passed",
        exitCode: 0,
        stdout: huge.slice(0, maxOut),
        stderr: "",
        outputTruncated: huge.length > maxOut,
        durationMs: 31,
        blockerReason: null,
        executedInSandbox: true,
        sandboxMechanism: "mock-unit-sandbox",
      };
    }

    return {
      status: "timed_out",
      exitCode: null,
      stdout: "",
      stderr: "Timeout reached",
      outputTruncated: false,
      durationMs: 60_000,
      blockerReason: "Command exceeded maxDurationMs.",
      executedInSandbox: true,
      sandboxMechanism: "mock-unit-sandbox",
    };
  }

  async inspectProcess(): Promise<{ alive: boolean; status: string; detail: string }> {
    return { alive: true, status: "true:running", detail: "Mock preview healthy" };
  }

  async cancelJobContainers(jobId: string): Promise<void> {
    this.canceledJobs.push(jobId);
  }

  async startPreview(req: SandboxPreviewStartRequest): Promise<SandboxPreviewStartResult> {
    return {
      ok: true,
      status: "running",
      targetHost: "127.0.0.1",
      targetPort: req.internalPort,
      containerId: `mock-ctr-${req.previewId}`,
      blockerReason: null,
    };
  }

  async stopPreview(input: { previewId: string; containerId?: string | null }): Promise<void> {
    this.stoppedPreviews.push(input.previewId);
  }

  async cleanupExpired(): Promise<number> {
    return 0;
  }
}

async function main() {
  loadEnvOverrides();
  console.log(
    "=== Phase 11 [MOCKED SANDBOX PROVIDER] Unit & State-Transition Verification ==="
  );

  const badShell = parseAndValidateSandboxCommand("npm test && curl https://evil.test");
  assert.equal(badShell.ok, false, "Shell chaining & curl must be rejected.");
  const badBin = parseAndValidateSandboxCommand("powershell -Command dir");
  assert.equal(badBin.ok, false, "Shell binary must be rejected.");
  const goodCmd = parseAndValidateSandboxCommand("npm run build");
  assert.equal(goodCmd.ok, true, "npm run build must pass command allowlist.");

  fs.mkdirSync(path.join(process.cwd(), "workspaces"), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), "workspaces", "mock-arg-check-"));
  try {
    const dockerArgs = buildHardenedDockerArgs({
      containerName: "sanctiva-sbx-test",
      jobId: "cjob_test1",
      workspaceRoot: tmpDir,
      image: "node:20-alpine",
      runtimeName: "runsc",
      command: { binary: "npm", args: ["test"] },
      limits: DEFAULT_SANDBOX_LIMITS,
    });
    const joined = dockerArgs.join(" ");
    assert.ok(joined.includes("--user 10001:10001"), "Non-root user required");
    assert.ok(joined.includes("--cap-drop=ALL"), "All capabilities must be dropped");
    assert.ok(
      joined.includes("--security-opt=no-new-privileges:true"),
      "no-new-privileges required"
    );
    assert.ok(joined.includes("--network none"), "Default network egress must be disabled");
    assert.ok(joined.includes("--runtime runsc"), "Isolated runtime flag must be forwarded");
    assert.ok(!joined.includes("docker.sock"), "Docker socket must never be mounted");
    assert.ok(!joined.includes("DATABASE_URL"), "DB secrets must never appear");
    console.log("PASS: Command allowlist & hardened Docker-in-VM arguments verified.");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const actorRes = await dbQuery<{
    id: string;
    email: string;
    display_name: string;
    role: "employee" | "admin";
    department: string;
  }>(
    `SELECT id, email, display_name, role, department FROM employees WHERE is_active = TRUE LIMIT 1`
  );
  const empRow = actorRes.rows[0];
  assert.ok(empRow, "At least one active employee required in PostgreSQL.");
  const actor: AuthenticatedEmployee = {
    id: empRow.id,
    email: empRow.email,
    displayName: empRow.display_name,
    role: empRow.role,
    department: empRow.department,
    groups: [empRow.department],
    authMethod: "dev",
  };

  const projRes = await createProject(actor, {
    name: "Phase11 Mock Sandbox Verification",
    description: "Temporary project to test mocked SandboxProvider repair & preview transitions",
    visibility: "private",
  });
  assert.ok(projRes.ok, "Failed creating test project.");
  const projectId = projRes.project.id;

  const jobCreate = await createCodingJob({
    actor,
    projectId,
    userPrompt:
      "Build an internal team task tracker web app where employees can create, edit, and filter tasks by status.",
    clientOrg: "internal",
  });
  assert.ok(jobCreate.ok, "Failed creating coding job.");
  const jobId = jobCreate.job.id;

  const mockSandbox = new MockIsolatedSandboxProvider();

  try {
    await executeCodingLangGraphJob({
      job: jobCreate.job,
      workerSignal: new AbortController().signal,
      renewLease: async () => {},
      sandboxProvider: mockSandbox,
    });

    const after = await getAuthorizedCodingJob(actor, jobId, "read");
    assert.ok(after.ok, "Failed reloading coding job.");
    console.log("Mock workflow final state:", after.job.state);
    console.log(
      "Build attempts:",
      mockSandbox.buildAttempts,
      "Test attempts:",
      mockSandbox.testAttempts
    );
    assert.equal(
      mockSandbox.buildAttempts,
      2,
      "Expected 1 build failure -> bounded repair -> 2nd build pass."
    );
    assert.equal(mockSandbox.testAttempts, 1, "Expected 1 test run after build passed.");
    assert.equal(
      after.job.state,
      "preview_ready",
      "Expected job to reach preview_ready under working mock sandbox."
    );
    assert.ok(
      after.job.executionEvidence.commands.some((c) => c.outputTruncated),
      "Expected output truncation flag recorded."
    );
    assert.equal(after.preview?.status, "running", "Expected mock preview status running.");

    const wsRoot = path.resolve(
      process.env.SANCTIVA_WORKSPACES_ROOT || path.join(process.cwd(), "workspaces"),
      after.workspace!.workspaceRelPath
    );
    const stopRes = await runCodingTool(
      {
        actor,
        projectId,
        jobId,
        workspaceRoot: wsRoot,
        sandboxProvider: mockSandbox,
      },
      "ws_manage_preview",
      { action: "stop", previewId: after.preview!.id }
    );
    assert.ok(stopRes.ok, "Preview stop should succeed.");
    assert.ok(mockSandbox.stoppedPreviews.includes(after.preview!.id));

    await upsertCodingPreviewRecord({
      previewId: after.preview!.id,
      jobId,
      workspaceId: after.workspace!.id,
      projectId,
      ownerId: actor.id,
      status: "stopped",
      targetHost: null,
      targetPort: null,
      containerId: null,
      blockerReason: null,
    });

    assert.ok(typeof initializeProjectGitWorkspace === "function");
    console.log(
      "PASS: [MOCKED SANDBOX PROVIDER] build -> inspect -> bounded_repair -> test -> preview_ready & cleanup passed."
    );
  } finally {
    const jobAfter = await getAuthorizedCodingJob(actor, jobId, "read").catch(() => null);
    if (jobAfter && jobAfter.ok && jobAfter.workspace) {
      const wsDir = path.resolve(
        process.env.SANCTIVA_WORKSPACES_ROOT || path.join(process.cwd(), "workspaces"),
        jobAfter.workspace.workspaceRelPath
      );
      if (fs.existsSync(wsDir)) fs.rmSync(wsDir, { recursive: true, force: true });
    }
    await dbQuery(`DELETE FROM projects WHERE id = $1`, [projectId]).catch(() => undefined);
    if (jobCreate.job.taskId) {
      await dbQuery(`DELETE FROM tasks WHERE id = $1`, [jobCreate.job.taskId]).catch(
        () => undefined
      );
    }
    await getPgPool().end();
  }
}

main().catch((err) => {
  console.error("Phase 11 mocked sandbox test failed:", err);
  process.exit(1);
});
