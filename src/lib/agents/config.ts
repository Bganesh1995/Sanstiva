import { ConfigValidationError } from "@/lib/config";

export interface AgentWorkerRuntimeConfig {
  pollIntervalMs: number;
  leaseSeconds: number;
  maxAttempts: number;
  langgraphProjectReportEnabled: boolean;
}

function parseBoundedInt(
  rawValue: string | undefined,
  envName: string,
  fallback: number,
  min: number,
  max: number
): number {
  if (!rawValue || rawValue.trim() === "") {
    return fallback;
  }
  const num = Number(rawValue);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new ConfigValidationError(
      `${envName} must be an integer between ${min} and ${max}.`
    );
  }
  return num;
}

export function getAgentWorkerConfig(): AgentWorkerRuntimeConfig {
  return {
    pollIntervalMs: parseBoundedInt(
      process.env.AGENT_WORKER_POLL_INTERVAL_MS,
      "AGENT_WORKER_POLL_INTERVAL_MS",
      1500,
      300,
      30_000
    ),
    leaseSeconds: parseBoundedInt(
      process.env.AGENT_WORKER_LEASE_SECONDS,
      "AGENT_WORKER_LEASE_SECONDS",
      45,
      15,
      300
    ),
    maxAttempts: parseBoundedInt(
      process.env.AGENT_WORKER_MAX_ATTEMPTS,
      "AGENT_WORKER_MAX_ATTEMPTS",
      3,
      1,
      10
    ),
    langgraphProjectReportEnabled:
      (process.env.SANCTIVA_LANGGRAPH_PROJECT_REPORT_ENABLED ?? "false")
        .trim()
        .toLowerCase() === "true",
  };
}
