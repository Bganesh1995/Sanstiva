export interface SandboxIsolationCapabilities {
  backend: "docker_vm" | "remote_vm" | "disabled" | "mock";
  executionEnabled: boolean;
  strongIsolation: boolean;
  isolationMechanism: string;
  blockerReason: string | null;
  checkedAt: string;
  details: {
    dockerAvailable: boolean;
    runtimeName: string | null;
    hostOs: string;
    hostExecutionForbidden: true;
  };
}

export interface SandboxResourceLimits {
  cpus: number;
  memoryMb: number;
  diskMb: number;
  pidsLimit: number;
  maxDurationMs: number;
  maxOutputBytes: number;
  allowDependencyRegistryEgress: boolean;
}

export const DEFAULT_SANDBOX_LIMITS: SandboxResourceLimits = {
  cpus: 1.0,
  memoryMb: 1024,
  diskMb: 1024,
  pidsLimit: 128,
  maxDurationMs: 60_000,
  maxOutputBytes: 65_536,
  allowDependencyRegistryEgress: false,
};

export interface SandboxCommandRequest {
  jobId: string;
  workspaceRoot: string;
  command: string;
  purpose: "install" | "build" | "test" | "lint" | "typecheck";
  limits?: Partial<SandboxResourceLimits>;
  signal?: AbortSignal;
  /** Runtime-only project-scoped environment variables; never logged or stored in checkpoints. */
  runtimeEnv?: Record<string, string>;
}

export interface SandboxCommandResult {
  status: "passed" | "failed" | "timed_out" | "cancelled" | "blocked";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  durationMs: number;
  blockerReason: string | null;
  executedInSandbox: boolean;
  sandboxMechanism: string;
  containerArgs?: string[];
}

export interface SandboxPreviewStartRequest {
  previewId: string;
  jobId: string;
  workspaceRoot: string;
  internalPort: number;
  limits?: Partial<SandboxResourceLimits>;
  /** Runtime-only project-scoped environment variables injected into preview container only. */
  runtimeEnv?: Record<string, string>;
}

export interface SandboxPreviewStartResult {
  ok: boolean;
  status: "running" | "blocked" | "failed";
  targetHost: string | null;
  targetPort: number | null;
  containerId: string | null;
  blockerReason: string | null;
}

export interface SandboxProvider {
  readonly name: string;
  probeCapabilities(): Promise<SandboxIsolationCapabilities>;
  runCommand(req: SandboxCommandRequest): Promise<SandboxCommandResult>;
  inspectProcess(input: {
    jobId: string;
    containerId?: string | null;
  }): Promise<{ alive: boolean; status: string; detail: string }>;
  cancelJobContainers(jobId: string): Promise<void>;
  startPreview(req: SandboxPreviewStartRequest): Promise<SandboxPreviewStartResult>;
  stopPreview(input: { previewId: string; containerId?: string | null }): Promise<void>;
  cleanupExpired(): Promise<number>;
}

let testOverrideProvider: SandboxProvider | null = null;

export function setSandboxProviderOverrideForTest(
  provider: SandboxProvider | null
): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Sandbox provider test overrides are forbidden in production.");
  }
  testOverrideProvider = provider;
}

export function getSandboxProviderOverrideForTest(): SandboxProvider | null {
  return testOverrideProvider;
}
