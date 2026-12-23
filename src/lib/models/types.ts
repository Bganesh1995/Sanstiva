import type {
  ModelActivationState,
  ModelCapabilityProfileRecord,
} from "@/lib/benchmarks/types";

export type CapabilityStatus = "verified" | "unavailable" | "failed";

export interface TestedCapability {
  status: CapabilityStatus;
  testedAt: string | null;
  detail: string;
}

export interface ModelCapabilities {
  textGeneration: TestedCapability;
  streaming: TestedCapability;
  toolCalling: TestedCapability;
  structuredOutput: TestedCapability;
}

export interface TokenizerMetadata {
  model: string;
  pre: string;
  vocabSize: number | null;
  bosTokenId: number | null;
  eosTokenId: number | null;
  chatTemplatePresent: boolean;
}

export interface GgufMetadataResult {
  valid: boolean;
  validationError: string | null;
  ggufVersion: number | null;
  tensorCount: number | null;
  kvCount: number | null;
  ggufName: string | null;
  provenance: string;
  licenseRef: string;
  architecture: string;
  quantization: string;
  trainingContextLength: number | null;
  tokenizerInfo: TokenizerMetadata;
}

export interface SyncVaultSummary {
  vaultPath: string;
  totalDiskFiles: number;
  addedIds: string[];
  updatedIds: string[];
  removedIds: string[];
  missingProtectedIds: string[];
  prunedConfigIds: string[];
}

export interface ModelBenchmarkSummary {
  benchmarkedAt: string | null;
  queueTimeMs: number | null;
  ttftMs: number | null;
  generationDurationMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  tokensPerSecond: number | null;
  sampleOutput: string | null;
  error: string | null;
}

export interface ModelRegistryEntry {
  id: string;
  displayName: string;
  filePath: string;
  fileName: string;
  fileSizeBytes: number | null;
  fileMtimeMs: number | null;
  provenance: string;
  licenseRef: string;
  architecture: string;
  quantization: string;
  tokenizerInfo: TokenizerMetadata;
  trainingContextLength: number | null;
  configuredContextLimit: number;
  isDefaultConfigured: boolean;
  downloaded: boolean;
  validated: boolean;
  validationError: string | null;
  loaded: boolean;
  healthy: boolean;
  benchmarked: boolean;
  capabilities: ModelCapabilities;
  lastBenchmark: ModelBenchmarkSummary | null;
  endpointUrl: string | null;
  artifactSha256: string | null;
  ggufHeaderSha256: string | null;
  dataLocationPolicy: "local_only" | "private_network";
  hardwareTier: string;
  generationDefaults: {
    temperature: number;
    maxOutputTokens: number;
  };
  activationState: ModelActivationState;
  activeProfileId: string | null;
  configFingerprint: string | null;
  activeProfile?: ModelCapabilityProfileRecord | null;
  updatedAt: string;
}

export interface InferenceRunTelemetry {
  id: number;
  modelId: string;
  requestType: "chat" | "benchmark";
  callKind?: string;
  promptRole?: string | null;
  promptVersion?: number | null;
  taskId?: string | null;
  estimatedPromptTokens?: number | null;
  tokenizerSource?: string | null;
  status: "completed" | "cancelled" | "failed" | "overloaded" | "timed_out";
  queueTimeMs: number;
  ttftMs: number | null;
  generationDurationMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SchedulerRuntimeStatus {
  maxConcurrent: number;
  activeCount: number;
  queuedCount: number;
  maxQueueSize: number;
  queueTimeoutMs: number;
  activeModelId: string | null;
}
