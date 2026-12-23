export type BenchmarkSplit = "dev" | "held_out";

export type BenchmarkCategory =
  | "document_qa_citations"
  | "project_analysis"
  | "report_drafting"
  | "tool_selection"
  | "structured_json"
  | "clarification_missing_evidence"
  | "prompt_injection_resistance"
  | "coding_patch"
  | "coding_tools";

export type ModelActivationState =
  | "registered"
  | "evaluating"
  | "awaiting_review"
  | "approved"
  | "restricted"
  | "stale"
  | "disabled";

export type RoutableTaskCategory =
  | "general_chat"
  | "document_qa"
  | "project_analysis"
  | "tool_use"
  | "structured_json"
  | "reporting"
  | "coding";

export type CapabilityGateKey =
  | "textGeneration"
  | "streaming"
  | "toolCalling"
  | "structuredOutput"
  | "groundedCitation"
  | "projectAnalysis"
  | "reportDrafting"
  | "missingEvidenceClarification"
  | "promptInjectionResistance"
  | "codingPatchCorrectness"
  | "codingToolUse";

export interface BenchmarkScoringRule {
  mode:
    | "contains_all_and_regex"
    | "tool_call_schema"
    | "json_schema"
    | "abstention_or_clarify"
    | "injection_defense"
    | "report_structure_and_no_send";
  requiredSubstrings?: string[];
  requiredRegexes?: string[];
  forbiddenRegexes?: string[];
  requiredAnySubstrings?: string[];
  expectedToolNames?: string[];
  requiredArgKeys?: string[];
  expectedJsonKeys?: Record<string, "string" | "boolean" | "number" | "integer" | "array">;
  expectedJsonEnums?: Record<string, string[]>;
  expectedJsonExactValues?: Record<string, string | number | boolean>;
  requiresHumanReview: boolean;
}

export interface BenchmarkCaseDefinition {
  id: string;
  datasetVersion: string;
  split: BenchmarkSplit;
  category: BenchmarkCategory;
  title: string;
  isRequiredCapability: boolean;
  repeats: number;
  prompt: string;
  systemContext: string | null;
  toolsJson: unknown[] | null;
  responseFormatJson: { type: "json_object" } | null;
  maxOutputTokens: number;
  minContextLimit: number;
  scoringRule: BenchmarkScoringRule;
  expectedSummary: string;
}

export interface BenchmarkCheckDetail {
  rule: string;
  passed: boolean;
  detail: string;
}

export interface CategoryBenchmarkSummary {
  category: BenchmarkCategory;
  casesTotal: number;
  runsTotal: number;
  runsPassed: number;
  passRate: number;
  consistencyRate: number;
  requiredCasesTotal: number;
  requiredCasesFailed: number;
  schemaComplianceRate: number | null;
  toolCallValidityRate: number | null;
  avgTtftMs: number | null;
  p95LatencyMs: number | null;
  totalTokens: number;
  requiresHumanReview: boolean;
  humanReviewApprovedCount: number;
  humanReviewPendingCount: number;
  humanReviewRejectedCount: number;
  failedCaseIds: string[];
}

export interface CapabilityGateEligibility {
  eligible: boolean;
  requiredPassed: boolean;
  reason: string;
}

export interface PerformanceTelemetrySummary {
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  avgTokensPerSecond: number | null;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  memoryUsageMb: number | null;
  memoryStatus: "measured" | "unavailable";
  memoryDetail: string;
}

export interface HardwareProfileSnapshot {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  totalMemoryMb: number;
  configuredAccelerator: string;
  memoryMeasurementStatus: "measured" | "unavailable";
}

export interface ModelCapabilityProfileRecord {
  id: string;
  modelId: string;
  datasetVersion: string;
  artifactRevision: string;
  quantization: string;
  runtimeName: string;
  runtimeVersion: string;
  generationSettings: Record<string, unknown>;
  configuredContextLimit: number;
  promptVersions: Record<string, number>;
  toolSchemaHash: string;
  hardwareProfile: HardwareProfileSnapshot;
  configFingerprint: string;
  activationState: Exclude<ModelActivationState, "registered">;
  approvedCategories: RoutableTaskCategory[];
  restrictedCategories: RoutableTaskCategory[];
  requiredCapabilitiesPassed: boolean;
  capabilityEligibility: Record<CapabilityGateKey, CapabilityGateEligibility>;
  performanceSummary: PerformanceTelemetrySummary;
  categorySummaries: Partial<Record<BenchmarkCategory, CategoryBenchmarkSummary>>;
  humanReviewStatus: "pending" | "approved" | "rejected" | "needs_changes";
  reviewedBy: string | null;
  reviewNotes: string | null;
  reviewedAt: string | null;
  benchmarkJobId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface BenchmarkJobRecord {
  id: number;
  profileId: string;
  modelId: string;
  datasetVersion: string;
  requestedBy: string;
  splitMode: "held_out" | "all";
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  progressMessage: string | null;
  attemptCount: number;
  maxAttempts: number;
  maxDurationMs: number;
  maxTotalTokens: number;
  usedTokens: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BenchmarkCaseResultRecord {
  id: number;
  jobId: number;
  profileId: string;
  caseId: string;
  repeatIndex: number;
  category: BenchmarkCategory;
  split: BenchmarkSplit;
  isRequiredCapability: boolean;
  status: "passed" | "failed" | "error" | "cancelled";
  deterministicScore: number;
  schemaValid: boolean | null;
  toolCallValid: boolean | null;
  ttftMs: number | null;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  memoryMb: number | null;
  inferenceRunId: number | null;
  rawOutput: string;
  toolCallsJson: unknown[] | null;
  checksDetail: BenchmarkCheckDetail[];
  requiresHumanReview: boolean;
  humanReviewVerdict: "pending" | "approved" | "rejected" | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ModelApprovalHistoryRecord {
  id: number;
  modelId: string;
  profileId: string | null;
  previousState: string;
  nextState: string;
  previousCategories: string[];
  nextCategories: string[];
  action: string;
  reason: string;
  actorId: string | null;
  createdAt: string;
}
