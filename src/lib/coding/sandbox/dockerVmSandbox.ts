import { execFile, spawn } from "child_process";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { getCodingRuntimeConfig } from "@/lib/config";
import {
  DEFAULT_SANDBOX_LIMITS,
  getSandboxProviderOverrideForTest,
  type SandboxCommandRequest,
  type SandboxCommandResult,
  type SandboxIsolationCapabilities,
  type SandboxPreviewStartRequest,
  type SandboxPreviewStartResult,
  type SandboxProvider,
  type SandboxResourceLimits,
} from "./provider";

const execFileAsync = promisify(execFile);

const ALLOWED_COMMAND_BINARIES = new Set([
  "npm",
  "npx",
  "node",
  "tsc",
  "next",
  "vitest",
  "eslint",
]);

const FORBIDDEN_COMMAND_METACHARS = /[;&|`$<>()\{\}\[\]!\\\r\n]/;

export function parseAndValidateSandboxCommand(rawCommand: string): {
  ok: true;
  binary: string;
  args: string[];
  normalizedCommand: string;
} | {
  ok: false;
  reason: string;
} {
  const trimmed = rawCommand.trim();
  if (!trimmed || trimmed.length > 240) {
    return { ok: false, reason: "Command must be 1-240 characters." };
  }
  if (FORBIDDEN_COMMAND_METACHARS.test(trimmed)) {
    return {
      ok: false,
      reason: "Shell metacharacters, pipes, chaining, and subshells are forbidden.",
    };
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return { ok: false, reason: "Empty command." };
  }
  const binary = tokens[0].toLowerCase();
  if (!ALLOWED_COMMAND_BINARIES.has(binary)) {
    return {
      ok: false,
      reason: `Binary "${tokens[0]}" is not on the sandbox allowlist (${Array.from(ALLOWED_COMMAND_BINARIES).join(", ")}).`,
    };
  }
  const args = tokens.slice(1);
  if (
    binary === "npm" &&
    args[0] &&
    !["test", "run", "ci", "install", "--version"].includes(args[0])
  ) {
    return {
      ok: false,
      reason: `Subcommand "npm ${args[0]}" is outside bounded coding workflow commands.`,
    };
  }
  for (const a of args) {
    if (a.includes("..") || path.isAbsolute(a) || /^[a-zA-Z]:/.test(a)) {
      return {
        ok: false,
        reason: `Argument "${a}" attempts path traversal or absolute host path access.`,
      };
    }
  }
  return {
    ok: true,
    binary,
    args,
    normalizedCommand: `${binary} ${args.join(" ")}`.trim(),
  };
}

export function buildHardenedDockerArgs(input: {
  containerName: string;
  jobId: string;
  workspaceRoot: string;
  image: string;
  runtimeName: string | null;
  command: { binary: string; args: string[] };
  limits: SandboxResourceLimits;
}): string[] {
  const resolvedWorkspace = fs.realpathSync(path.resolve(input.workspaceRoot));
  const args: string[] = [
    "run",
    "--rm",
    "--init",
    "--name",
    input.containerName,
    "--label",
    `sanctiva.coding.job=${input.jobId}`,
    "--label",
    "sanctiva.managed=true",
    "--user",
    "10001:10001",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=128m",
    "--tmpfs",
    "/workspace/.next:rw,nosuid,size=256m",
    "--cpus",
    String(input.limits.cpus),
    "--memory",
    `${input.limits.memoryMb}m`,
    "--memory-swap",
    `${input.limits.memoryMb}m`,
    "--pids-limit",
    String(input.limits.pidsLimit),
    "--network",
    input.limits.allowDependencyRegistryEgress ? "sanctiva_sandbox_egress_proxy" : "none",
    "--workdir",
    "/workspace",
    "-e",
    "NODE_ENV=development",
    "-e",
    "NEXT_TELEMETRY_DISABLED=1",
    "-e",
    "CI=true",
    "-v",
    `${resolvedWorkspace}:/workspace:rw`,
  ];

  if (input.runtimeName) {
    args.push("--runtime", input.runtimeName);
  }

  args.push(input.image, input.command.binary, ...input.command.args);
  return args;
}

class DisabledSandboxProvider implements SandboxProvider {
  readonly name = "disabled";
  private readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  async probeCapabilities(): Promise<SandboxIsolationCapabilities> {
    return {
      backend: "disabled",
      executionEnabled: false,
      strongIsolation: false,
      isolationMechanism: "none-disabled",
      blockerReason: this.reason,
      checkedAt: new Date().toISOString(),
      details: {
        dockerAvailable: false,
        runtimeName: null,
        hostOs: `${process.platform}-${process.arch}`,
        hostExecutionForbidden: true,
      },
    };
  }

  async runCommand(req: SandboxCommandRequest): Promise<SandboxCommandResult> {
    return {
      status: "blocked",
      exitCode: null,
      stdout: "",
      stderr: "",
      outputTruncated: false,
      durationMs: 0,
      blockerReason: `${this.reason} (blocked command: "${req.command}").`,
      executedInSandbox: false,
      sandboxMechanism: "none-disabled",
    };
  }

  async inspectProcess(): Promise<{ alive: boolean; status: string; detail: string }> {
    return {
      alive: false,
      status: "disabled",
      detail: this.reason,
    };
  }

  async cancelJobContainers(): Promise<void> {
    return;
  }

  async startPreview(): Promise<SandboxPreviewStartResult> {
    return {
      ok: false,
      status: "blocked",
      targetHost: null,
      targetPort: null,
      containerId: null,
      blockerReason: this.reason,
    };
  }

  async stopPreview(): Promise<void> {
    return;
  }

  async cleanupExpired(): Promise<number> {
    return 0;
  }
}

export class DockerVmSandboxProvider implements SandboxProvider {
  readonly name = "docker_vm";
  private readonly image =
    process.env.SANCTIVA_SANDBOX_IMAGE?.trim() || "node:20-alpine";
  private cachedRuntimeName: string | null = null;

  async probeCapabilities(): Promise<SandboxIsolationCapabilities> {
    const cfg = getCodingRuntimeConfig();
    if (cfg.sandboxBackend === "disabled") {
      return {
        backend: "disabled",
        executionEnabled: false,
        strongIsolation: false,
        isolationMechanism: "none-disabled",
        blockerReason: "Sandbox execution explicitly disabled by SANCTIVA_SANDBOX_BACKEND=disabled.",
        checkedAt: new Date().toISOString(),
        details: {
          dockerAvailable: false,
          runtimeName: null,
          hostOs: `${process.platform}-${process.arch}`,
          hostExecutionForbidden: true,
        },
      };
    }

    try {
      const { stdout } = await execFileAsync(
        "docker",
        ["info", "--format", "{{json .}}"],
        { timeout: 4000 }
      );
      const parsed = JSON.parse(stdout) as {
        Runtimes?: Record<string, unknown>;
        OperatingSystem?: string;
        OSType?: string;
        KernelVersion?: string;
      };
      const runtimes = Object.keys(parsed.Runtimes ?? {});
      const gvisorOrKata = runtimes.find((r) =>
        ["runsc", "kata", "kata-runtime", "kata-qemu"].includes(r.toLowerCase())
      );
      const explicitVmIsolated =
        process.env.SANCTIVA_SANDBOX_DEDICATED_VM === "true" &&
        parsed.OSType === "linux";

      if (gvisorOrKata || explicitVmIsolated) {
        this.cachedRuntimeName = gvisorOrKata ?? null;
        return {
          backend: "docker_vm",
          executionEnabled: true,
          strongIsolation: true,
          isolationMechanism: gvisorOrKata
            ? `docker-${gvisorOrKata}`
            : "docker-dedicated-linux-vm",
          blockerReason: null,
          checkedAt: new Date().toISOString(),
          details: {
            dockerAvailable: true,
            runtimeName: gvisorOrKata ?? null,
            hostOs: `${process.platform}-${process.arch}`,
            hostExecutionForbidden: true,
          },
        };
      }

      return {
        backend: "docker_vm",
        executionEnabled: false,
        strongIsolation: false,
        isolationMechanism: "unverified-container-runtime",
        blockerReason:
          `Docker daemon reachable without gVisor (runsc), Kata Containers, or SANCTIVA_SANDBOX_DEDICATED_VM=true. ` +
          `Available runtimes: [${runtimes.join(", ") || "none"}]. Refusing plain containers without strong isolation.`,
        checkedAt: new Date().toISOString(),
        details: {
          dockerAvailable: true,
          runtimeName: null,
          hostOs: `${process.platform}-${process.arch}`,
          hostExecutionForbidden: true,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        backend: "docker_vm",
        executionEnabled: false,
        strongIsolation: false,
        isolationMechanism: "unavailable",
        blockerReason:
          `Strong isolated sandbox runtime is unavailable on host (${process.platform}/${process.arch}): Docker/microVM daemon not found (${msg.split("\n")[0]}). ` +
          `Command execution, builds, tests, and live previews are disabled fail-closed and will never fall back to host OS execution.`,
        checkedAt: new Date().toISOString(),
        details: {
          dockerAvailable: false,
          runtimeName: null,
          hostOs: `${process.platform}-${process.arch}`,
          hostExecutionForbidden: true,
        },
      };
    }
  }

  async runCommand(req: SandboxCommandRequest): Promise<SandboxCommandResult> {
    const caps = await this.probeCapabilities();
    const parsedCmd = parseAndValidateSandboxCommand(req.command);
    if (!parsedCmd.ok) {
      return {
        status: "blocked",
        exitCode: null,
        stdout: "",
        stderr: "",
        outputTruncated: false,
        durationMs: 0,
        blockerReason: `Blocked unsafe command: ${parsedCmd.reason}`,
        executedInSandbox: false,
        sandboxMechanism: caps.isolationMechanism,
      };
    }

    const limits: SandboxResourceLimits = {
      ...DEFAULT_SANDBOX_LIMITS,
      ...req.limits,
    };
    const containerName = `sanctiva-sbx-${req.jobId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 18)}-${Date.now()}`;
    const dockerArgs = buildHardenedDockerArgs({
      containerName,
      jobId: req.jobId,
      workspaceRoot: req.workspaceRoot,
      image: this.image,
      runtimeName: this.cachedRuntimeName ?? caps.details.runtimeName,
      command: { binary: parsedCmd.binary, args: parsedCmd.args },
      limits,
    });

    if (!caps.executionEnabled || !caps.strongIsolation) {
      return {
        status: "blocked",
        exitCode: null,
        stdout: "",
        stderr: "",
        outputTruncated: false,
        durationMs: 0,
        blockerReason: caps.blockerReason,
        executedInSandbox: false,
        sandboxMechanism: caps.isolationMechanism,
        containerArgs: dockerArgs,
      };
    }

    const runtimeKeys = req.runtimeEnv ? Object.keys(req.runtimeEnv) : [];
    const envFlags: string[] = [];
    for (const k of runtimeKeys) {
      envFlags.push("-e", k);
    }
    const imageIdx = dockerArgs.indexOf(this.image);
    const execArgs =
      imageIdx >= 0 && envFlags.length > 0
        ? [
            ...dockerArgs.slice(0, imageIdx),
            ...envFlags,
            ...dockerArgs.slice(imageIdx),
          ]
        : dockerArgs;

    const startedAt = Date.now();
    return new Promise<SandboxCommandResult>((resolve) => {
      const child = spawn("docker", execArgs, {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "",
          NODE_ENV: process.env.NODE_ENV ?? "production",
          ...(req.runtimeEnv ?? {}),
        } as NodeJS.ProcessEnv,
      });

      let stdoutBuf = Buffer.alloc(0);
      let stderrBuf = Buffer.alloc(0);
      let truncated = false;
      let settled = false;

      const appendBounded = (prev: Buffer, chunk: Buffer): Buffer => {
        if (prev.length >= limits.maxOutputBytes) {
          truncated = true;
          return prev;
        }
        const remaining = limits.maxOutputBytes - prev.length;
        if (chunk.length > remaining) {
          truncated = true;
          return Buffer.concat([prev, chunk.subarray(0, remaining)]);
        }
        return Buffer.concat([prev, chunk]);
      };

      child.stdout?.on("data", (c: Buffer) => {
        stdoutBuf = appendBounded(stdoutBuf, c);
      });
      child.stderr?.on("data", (c: Buffer) => {
        stderrBuf = appendBounded(stderrBuf, c);
      });

      const killContainer = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        execFile("docker", ["rm", "-f", containerName], { timeout: 3000 }, () => {});
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killContainer();
        resolve({
          status: "timed_out",
          exitCode: null,
          stdout: stdoutBuf.toString("utf-8"),
          stderr: stderrBuf.toString("utf-8"),
          outputTruncated: truncated,
          durationMs: Date.now() - startedAt,
          blockerReason: `Command exceeded ${limits.maxDurationMs}ms sandbox limit.`,
          executedInSandbox: true,
          sandboxMechanism: caps.isolationMechanism,
          containerArgs: dockerArgs,
        });
      }, limits.maxDurationMs);

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killContainer();
        resolve({
          status: "cancelled",
          exitCode: null,
          stdout: stdoutBuf.toString("utf-8"),
          stderr: stderrBuf.toString("utf-8"),
          outputTruncated: truncated,
          durationMs: Date.now() - startedAt,
          blockerReason: "Cancelled by operator or worker.",
          executedInSandbox: true,
          sandboxMechanism: caps.isolationMechanism,
          containerArgs: dockerArgs,
        });
      };

      if (req.signal) {
        if (req.signal.aborted) {
          onAbort();
          return;
        }
        req.signal.addEventListener("abort", onAbort, { once: true });
      }

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        resolve({
          status: code === 0 ? "passed" : "failed",
          exitCode: code,
          stdout: stdoutBuf.toString("utf-8"),
          stderr: stderrBuf.toString("utf-8"),
          outputTruncated: truncated,
          durationMs: Date.now() - startedAt,
          blockerReason: null,
          executedInSandbox: true,
          sandboxMechanism: caps.isolationMechanism,
          containerArgs: dockerArgs,
        });
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        resolve({
          status: "failed",
          exitCode: null,
          stdout: stdoutBuf.toString("utf-8"),
          stderr: err.message,
          outputTruncated: truncated,
          durationMs: Date.now() - startedAt,
          blockerReason: null,
          executedInSandbox: false,
          sandboxMechanism: caps.isolationMechanism,
          containerArgs: dockerArgs,
        });
      });
    });
  }

  async inspectProcess(input: {
    jobId: string;
    containerId?: string | null;
  }): Promise<{ alive: boolean; status: string; detail: string }> {
    const caps = await this.probeCapabilities();
    if (!caps.executionEnabled) {
      return {
        alive: false,
        status: "blocked",
        detail: caps.blockerReason ?? "Sandbox disabled.",
      };
    }
    try {
      const target = input.containerId || `sanctiva-prv-${input.jobId}`;
      const { stdout } = await execFileAsync(
        "docker",
        ["inspect", "--format", "{{.State.Running}}:{{.State.Status}}", target],
        { timeout: 3000 }
      );
      const trimmed = stdout.trim();
      const alive = trimmed.startsWith("true:");
      return { alive, status: trimmed, detail: `Container ${target}: ${trimmed}` };
    } catch {
      return {
        alive: false,
        status: "not_found",
        detail: "No active sandbox container found.",
      };
    }
  }

  async cancelJobContainers(jobId: string): Promise<void> {
    const caps = await this.probeCapabilities();
    if (!caps.details.dockerAvailable) return;
    try {
      const { stdout } = await execFileAsync(
        "docker",
        ["ps", "-q", "--filter", `label=sanctiva.coding.job=${jobId}`],
        { timeout: 3000 }
      );
      const ids = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (ids.length > 0) {
        await execFileAsync("docker", ["rm", "-f", ...ids], { timeout: 5000 });
      }
    } catch {
      // ignore if none
    }
  }

  async startPreview(req: SandboxPreviewStartRequest): Promise<SandboxPreviewStartResult> {
    const caps = await this.probeCapabilities();
    if (!caps.executionEnabled || !caps.strongIsolation) {
      return {
        ok: false,
        status: "blocked",
        targetHost: null,
        targetPort: null,
        containerId: null,
        blockerReason: caps.blockerReason ?? "Sandbox execution disabled.",
      };
    }

    const containerName = `sanctiva-prv-${req.previewId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20)}`;
    const resolvedWorkspace = fs.realpathSync(path.resolve(req.workspaceRoot));
    const args: string[] = [
      "run",
      "-d",
      "--rm",
      "--name",
      containerName,
      "--label",
      `sanctiva.coding.job=${req.jobId}`,
      "--label",
      `sanctiva.coding.preview=${req.previewId}`,
      "--label",
      "sanctiva.managed=true",
      "--user",
      "10001:10001",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges:true",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=128m",
      "--tmpfs",
      "/workspace/.next:rw,nosuid,size=256m",
      "--cpus",
      String(req.limits?.cpus ?? 1),
      "--memory",
      `${req.limits?.memoryMb ?? 1024}m`,
      "--pids-limit",
      String(req.limits?.pidsLimit ?? 128),
      "--network",
      "sanctiva_preview_isolated",
      "-p",
      `127.0.0.1:${req.internalPort}:3000`,
      "--workdir",
      "/workspace",
      "-v",
      `${resolvedWorkspace}:/workspace:ro`,
    ];

    if (this.cachedRuntimeName ?? caps.details.runtimeName) {
      args.push("--runtime", (this.cachedRuntimeName ?? caps.details.runtimeName)!);
    }

    args.push(this.image, "npm", "run", "start", "--", "-p", "3000", "-H", "0.0.0.0");

    try {
      const { stdout } = await execFileAsync("docker", args, { timeout: 10_000 });
      return {
        ok: true,
        status: "running",
        targetHost: "127.0.0.1",
        targetPort: req.internalPort,
        containerId: stdout.trim().slice(0, 64) || containerName,
        blockerReason: null,
      };
    } catch (err) {
      return {
        ok: false,
        status: "failed",
        targetHost: null,
        targetPort: null,
        containerId: null,
        blockerReason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async stopPreview(input: {
    previewId: string;
    containerId?: string | null;
  }): Promise<void> {
    const caps = await this.probeCapabilities();
    if (!caps.details.dockerAvailable) return;
    try {
      if (input.containerId) {
        await execFileAsync("docker", ["rm", "-f", input.containerId], { timeout: 4000 });
      }
      const { stdout } = await execFileAsync(
        "docker",
        ["ps", "-q", "--filter", `label=sanctiva.coding.preview=${input.previewId}`],
        { timeout: 3000 }
      );
      const ids = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (ids.length > 0) {
        await execFileAsync("docker", ["rm", "-f", ...ids], { timeout: 4000 });
      }
    } catch {
      // ignore
    }
  }

  async cleanupExpired(): Promise<number> {
    const caps = await this.probeCapabilities();
    if (!caps.details.dockerAvailable) return 0;
    try {
      const { stdout } = await execFileAsync(
        "docker",
        ["ps", "-q", "--filter", "label=sanctiva.managed=true"],
        { timeout: 3000 }
      );
      return stdout.split(/\r?\n/).filter(Boolean).length;
    } catch {
      return 0;
    }
  }
}

export function getSandboxProvider(): SandboxProvider {
  const override = getSandboxProviderOverrideForTest();
  if (override) return override;

  const cfg = getCodingRuntimeConfig();
  if (cfg.sandboxBackend === "disabled") {
    return new DisabledSandboxProvider(
      "Sandbox execution disabled via SANCTIVA_SANDBOX_BACKEND=disabled."
    );
  }
  if (cfg.sandboxBackend === "remote_vm" && !cfg.remoteSandboxUrl) {
    return new DisabledSandboxProvider(
      "Remote VM sandbox configured without SANCTIVA_REMOTE_SANDBOX_URL; execution disabled."
    );
  }
  return new DockerVmSandboxProvider();
}
