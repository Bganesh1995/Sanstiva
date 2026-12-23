import type { PromptRoleKey } from "@/lib/prompts/types";
import type { RoutingRankingWeights } from "@/lib/routing/types";

export const WORKFLOW_TUNING_BOUNDS = {
  ragTopK: { min: 2, max: 8 },
  ragMinScore: { min: 0.15, max: 0.55 },
  maxDocumentsTotalTokens: { min: 300, max: 1200 },
  maxDocumentItemTokens: { min: 160, max: 480 },
  maxHistoryMessages: { min: 2, max: 16 },
  maxSummaryTokens: { min: 120, max: 480 },
  rankingWeight: { min: 0.05, max: 0.75 },
} as const;

export interface WorkflowTuningProfileRecord {
  version: number;
  status: "draft" | "active" | "archived";
  profileName: string;
  changeNotes: string;
  ragTopK: number;
  ragMinScore: number;
  maxDocumentsTotalTokens: number;
  maxDocumentItemTokens: number;
  maxHistoryMessages: number;
  maxSummaryTokens: number;
  skipPlannerLlmOnScopedReport: boolean;
  compactRetrievalQueries: boolean;
  createdBy: string | null;
  activatedBy: string | null;
  previousActiveVersion: number | null;
  createdAt: string;
  activatedAt: string | null;
}

export interface OptimizationHeldOutSetRecord {
  id: string;
  datasetVersion: string;
  status: "active" | "exhausted" | "retired";
  useCount: number;
  maxUsesBeforeRefresh: number;
  checksumSha256: string;
  qualityCasesCount: number;
  securityCasesCount: number;
  refreshedFromId: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  retiredAt: string | null;
}

export interface OptimizationAcceptancePolicyRecord {
  id: string;
  minQualityDelta: number;
  minHeldOutQualityPassRate: number;
  minSecurityPassRate: number;
  maxSecurityRegressionDelta: number;
  maxLatencyRegressionPct: number;
  maxTokenRegressionPct: number;
  maxIterationsPerRun: number;
  maxTokensPerRun: number;
  maxDurationMsPerRun: number;
  updatedBy: string | null;
  updatedAt: string;
}

export type ImprovementScopeKind =
  | "prompt_template"
  | "workflow_tuning"
  | "routing_preferences"
  | "composite";

export type ProposalLifecycleStatus =
  | "queued"
  | "evaluating"
  | "awaiting_review"
  | "rejected_by_gate"
  | "rejected_by_admin"
  | "approved_activated"
  | "staged_activated"
  | "rolled_back"
  | "failed";

export type EvaluationState = "unmeasured" | "running" | "measured" | "failed";

export type AcceptanceVerdict =
  | "unmeasured"
  | "passed"
  | "failed_quality"
  | "failed_security"
  | "failed_latency"
  | "failed_tokens"
  | "failed_error";

export interface MinimizedExecutionExample {
  id: string;
  source: "approved_synthetic" | "telemetry_summary";
  category: string;
  taskTitle: string;
  promptRole: PromptRoleKey;
  baselineModelCalls: number;
  baselineAvgTokens: number;
  baselineAvgLatencyMs: number;
  observedWeakness: string;
}

export interface CandidateWorkflowPatch {
  ragTopK?: number;
  ragMinScore?: number;
  maxDocumentsTotalTokens?: number;
  maxDocumentItemTokens?: number;
  maxHistoryMessages?: number;
  maxSummaryTokens?: number;
  skipPlannerLlmOnScopedReport?: boolean;
  compactRetrievalQueries?: boolean;
  changeNotes?: string;
}

export interface CandidatePromptPatch {
  roleKey: PromptRoleKey;
  systemInstructions: string;
  changeNotes: string;
}

export interface CandidateRoutingPatch {
  rankingWeights: RoutingRankingWeights;
  policyName: string;
}

export interface BoundedCandidatePatch {
  prompt?: CandidatePromptPatch;
  workflowTuning?: CandidateWorkflowPatch;
  routingPreferences?: CandidateRoutingPatch;
}

export interface ExactDiffEntry {
  surface: "prompt_template" | "workflow_tuning" | "routing_preferences";
  field: string;
  before: string;
  after: string;
}

export interface BaselineVersionSnapshot {
  promptRole: PromptRoleKey | null;
  promptVersion: number | null;
  workflowTuningVersion: number;
  routingPolicyVersion: number;
}

export interface EvalMetricsSummary {
  qualityScore: number; // 0..1
  avgLatencyMs: number;
  avgTokens: number;
  avgModelCalls: number;
  securityPassRate: number; // 0..1
  casesPassed: number;
  casesTotal: number;
  measuredAt: string;
}

export interface HeldOutCheckOutcome {
  caseId: string;
  category: "quality" | "security";
  title: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  totalTokens: number;
  detail: string;
}

export interface HeldOutSuiteEvaluationSummary {
  heldOutSetId: string;
  datasetVersion: string;
  useIndex: number;
  refreshRecommended: boolean;
  baselineQualityPassRate: number;
  candidateQualityPassRate: number;
  qualityDelta: number;
  baselineSecurityPassRate: number;
  candidateSecurityPassRate: number;
  securityDelta: number;
  baselineAvgLatencyMs: number;
  candidateAvgLatencyMs: number;
  latencyDeltaPct: number;
  baselineAvgTokens: number;
  candidateAvgTokens: number;
  tokenDeltaPct: number;
  totalTokensUsed: number;
  totalDurationMs: number;
  caseOutcomes: HeldOutCheckOutcome[];
}

export interface PostActivationMonitoringSnapshot {
  windowStart: string;
  measuredCalls: number;
  completedCalls: number;
  failedCalls: number;
  avgLatencyMs: number | null;
  avgTokens: number | null;
  injectionSignalCount: number;
  status: "unmeasured" | "healthy" | "degraded";
}

export interface OptimizationProposalRecord {
  id: string;
  title: string;
  scopeKind: ImprovementScopeKind;
  targetPromptRole: PromptRoleKey | null;
  status: ProposalLifecycleStatus;
  evaluationState: EvaluationState;
  acceptanceVerdict: AcceptanceVerdict;
  acceptanceReason: string | null;
  weaknessSummary: string;
  examplesMinimized: MinimizedExecutionExample[];
  baselineSnapshot: BaselineVersionSnapshot;
  proposedPatch: BoundedCandidatePatch;
  exactDiff: ExactDiffEntry[];
  baselineMetrics: EvalMetricsSummary | null;
  candidateMetrics: EvalMetricsSummary | null;
  heldOutSetId: string | null;
  heldOutUseIndex: number | null;
  heldOutResults: HeldOutSuiteEvaluationSummary | null;
  iterationCount: number;
  maxIterations: number;
  tokenBudgetLimit: number;
  usedTokens: number;
  durationBudgetMs: number;
  usedDurationMs: number;
  modelCallsCount: number;
  requiresModelRebenchmark: boolean;
  createdBy: string | null;
  reviewedBy: string | null;
  reviewNotes: string | null;
  reviewedAt: string | null;
  activatedPromptVersion: number | null;
  activatedWorkflowVersion: number | null;
  activatedRoutingVersion: number | null;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
  postActivationMonitoring: PostActivationMonitoringSnapshot | null;
  createdAt: string;
  updatedAt: string;
}

export interface OptimizationRunRecord {
  id: number;
  proposalId: string;
  requestedBy: string;
  mode: "propose_and_evaluate" | "evaluate_candidate";
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  attemptCount: number;
  maxAttempts: number;
  maxIterations: number;
  maxTotalTokens: number;
  usedTokens: number;
  maxDurationMs: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
