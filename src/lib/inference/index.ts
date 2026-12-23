import {
  getServerConfig,
  validatePrivateInferenceEndpointUrl,
} from "@/lib/config";
import { LlamaCppAdapter } from "./llamaCppAdapter";
import { checkLlamaCppReadiness } from "./readiness";
import { inferenceScheduler } from "./scheduler";
import type { InferenceProviderAdapter, InferenceReadinessStatus } from "./types";
import type { SchedulerRuntimeStatus } from "@/lib/models/types";

export * from "./types";
export { LlamaCppAdapter, completeChatCompletion } from "./llamaCppAdapter";
export { checkLlamaCppReadiness, detectLlamaCppRuntimeVersion } from "./readiness";
export { inferenceScheduler, InferenceScheduler } from "./scheduler";

export function getInferenceProvider(
  endpointUrlOverride?: string | null
): InferenceProviderAdapter {
  const config = getServerConfig();
  const baseUrl =
    endpointUrlOverride && endpointUrlOverride.trim()
      ? validatePrivateInferenceEndpointUrl(endpointUrlOverride)
      : config.llamaCppBaseUrl;
  return new LlamaCppAdapter(
    baseUrl,
    config.requestTimeoutMs,
    config.readinessTimeoutMs,
    config.maxQueueSize,
    config.queueTimeoutMs,
    config.defaultModelAlias
  );
}

export async function getInferenceReadiness(
  signal?: AbortSignal,
  endpointUrlOverride?: string | null
): Promise<InferenceReadinessStatus> {
  const config = getServerConfig();
  const baseUrl =
    endpointUrlOverride && endpointUrlOverride.trim()
      ? validatePrivateInferenceEndpointUrl(endpointUrlOverride)
      : config.llamaCppBaseUrl;
  return checkLlamaCppReadiness(baseUrl, config.readinessTimeoutMs, signal);
}

export function getSchedulerRuntimeStatus(): SchedulerRuntimeStatus {
  const config = getServerConfig();
  return inferenceScheduler.getStatus(config.maxQueueSize, config.queueTimeoutMs);
}
