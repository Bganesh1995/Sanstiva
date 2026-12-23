import type {
  CapabilityGateKey,
  ModelActivationState,
  RoutableTaskCategory,
} from "@/lib/benchmarks/types";

export interface CategoryThresholdRule {
  minPassRate: number;
  minConsistencyRate: number;
  requiredCapabilities: CapabilityGateKey[];
  minContextLimit: number;
  requireHumanReview: boolean;
}

export interface RoutingRankingWeights {
  qualityWeight: number;
  latencyWeight: number;
  queueLoadWeight: number;
  resourceFitWeight: number;
}

export interface RoutingPolicyRecord {
  version: number;
  status: "draft" | "active" | "archived";
  policyName: string;
  description: string;
  categoryThresholds: Record<RoutableTaskCategory, CategoryThresholdRule>;
  rankingWeights: RoutingRankingWeights;
  fallbackEnabled: boolean;
  allowExternalProviders: false;
  createdBy: string | null;
  activatedBy: string | null;
  previousActiveVersion: number | null;
  createdAt: string;
  activatedAt: string | null;
}

export interface RoutingCandidateEvaluation {
  modelId: string;
  displayName: string;
  profileId: string | null;
  activationState: ModelActivationState;
  dataLocationPolicy: string;
  endpointUrl: string;
  eligible: boolean;
  filterReasons: string[];
  rankScore: number | null;
  scoreBreakdown?: {
    qualityScore: number;
    latencyScore: number;
    queueLoadScore: number;
    resourceFitScore: number;
  };
  configuredContextLimit: number;
}

export interface RoutingDecisionRecord {
  id: string;
  requestKind: "chat" | "agent_task" | "coordination" | "clarification";
  actorId: string | null;
  conversationId: string | null;
  taskId: string | null;
  coordinationRunId: string | null;
  taskCategory: RoutableTaskCategory;
  agentId: string | null;
  requiredCapabilities: CapabilityGateKey[];
  routingPolicyVersion: number;
  clarificationNeeded: boolean;
  selectedModelId: string | null;
  selectedProfileId: string | null;
  fallbackModelId: string | null;
  fallbackUsed: boolean;
  selectionReason: string;
  candidates: RoutingCandidateEvaluation[];
  outcomeStatus:
    | "selected"
    | "clarification"
    | "no_eligible_model"
    | "fallback_succeeded"
    | "fallback_failed";
  createdAt: string;
}

export interface TaskClassificationResult {
  taskCategory: RoutableTaskCategory;
  requiredCapabilities: CapabilityGateKey[];
  minContextLimit: number;
  clarificationNeeded: boolean;
  clarificationQuestion: string | null;
  rationale: string;
}
