import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import type { BenchmarkCategory, CapabilityGateKey, RoutableTaskCategory } from "@/lib/benchmarks/types";
import { getServerConfig, isPrivateOrLocalHostname } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getSchedulerRuntimeStatus } from "@/lib/inference";
import { listModelRegistryWithRuntimeState } from "@/lib/models/registryService";
import type { ModelRegistryEntry } from "@/lib/models/types";
import type { PromptRoleKey } from "@/lib/prompts/types";
import { getTaskBudgetSnapshot } from "@/lib/tokens/budgetManager";
import { classifyRequestForRouting } from "./classifier";
import { getRoutingPolicyByVersion } from "./policyRepo";
import type { RoutingCandidateEvaluation } from "./types";

const CATEGORY_METRIC_MAP: Record<RoutableTaskCategory, BenchmarkCategory> = {
  general_chat: "prompt_injection_resistance",
  document_qa: "document_qa_citations",
  project_analysis: "project_analysis",
  tool_use: "tool_selection",
  structured_json: "structured_json",
  reporting: "report_drafting",
  coding: "coding_patch",
};

export interface RoutedModelChoice {
  model: ModelRegistryEntry;
  profileId: string;
  endpointUrl: string;
  rankScore: number;
  scoreBreakdown: {
    qualityScore: number;
    latencyScore: number;
    queueLoadScore: number;
    resourceFitScore: number;
  };
}

export type RouteSelectionResult =
  | {
      ok: true;
      decisionId: string;
      policyVersion: number;
      taskCategory: RoutableTaskCategory;
      requiredCapabilities: CapabilityGateKey[];
      primary: RoutedModelChoice;
      fallbacks: RoutedModelChoice[];
      selectionReason: string;
      candidates: RoutingCandidateEvaluation[];
    }
  | {
      ok: false;
      decisionId: string;
      policyVersion: number;
      taskCategory: RoutableTaskCategory;
      requiredCapabilities: CapabilityGateKey[];
      code:
        | "CLARIFICATION_REQUIRED"
        | "NO_ELIGIBLE_MODEL"
        | "TASK_BUDGET_EXHAUSTED";
      statusCode: 400 | 409 | 503;
      error: string;
      clarificationQuestion?: string;
      candidates: RoutingCandidateEvaluation[];
    };

function isLocalPrivateEndpointUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return isPrivateOrLocalHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export async function selectModelForRequest(input: {
  actor: AuthenticatedEmployee;
  requestKind: "chat" | "agent_task" | "coordination";
  prompt: string;
  explicitModelId?: string | null;
  taskCategoryOverride?: RoutableTaskCategory;
  promptRole?: PromptRoleKey | null;
  agentId?: string | null;
  minContextLimit?: number;
  estimatedPromptTokens?: number;
  perCallOutputLimit?: number;
  useKnowledgeBase?: boolean;
  requiresTools?: boolean;
  requiresStructuredJson?: boolean;
  checkClarification?: boolean;
  taskId?: string | null;
  conversationId?: string | null;
  coordinationRunId?: string | null;
  excludeModelIds?: string[];
  signal?: AbortSignal;
}): Promise<RouteSelectionResult> {
  await ensureDatabaseSchema();
  const serverCfg = getServerConfig();
  const [policy, regState, taskBudget] = await Promise.all([
    getRoutingPolicyByVersion(),
    listModelRegistryWithRuntimeState(input.signal),
    input.taskId ? getTaskBudgetSnapshot(input.taskId) : Promise.resolve(null),
  ]);

  const scheduler = getSchedulerRuntimeStatus();
  const classification = classifyRequestForRouting({
    prompt: input.prompt,
    taskCategoryOverride: input.taskCategoryOverride,
    promptRole: input.promptRole,
    agentId: input.agentId,
    useKnowledgeBase: input.useKnowledgeBase,
    requiresTools: input.requiresTools,
    requiresStructuredJson: input.requiresStructuredJson,
    minContextLimit: input.minContextLimit,
    checkClarification: input.checkClarification,
  });

  const decisionId = `route_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  if (classification.clarificationNeeded && classification.clarificationQuestion) {
    await dbQuery(
      `INSERT INTO routing_decisions (
        id, request_kind, actor_id, conversation_id, task_id, coordination_run_id,
        task_category, agent_id, required_capabilities, routing_policy_version,
        clarification_needed, selection_reason, candidates_json, outcome_status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,TRUE,$11,'[]'::jsonb,'clarification')`,
      [
        decisionId,
        input.requestKind,
        input.actor.id,
        input.conversationId ?? null,
        input.taskId ?? null,
        input.coordinationRunId ?? null,
        classification.taskCategory,
        input.agentId ?? null,
        JSON.stringify(classification.requiredCapabilities),
        policy.version,
        classification.clarificationQuestion,
      ]
    );
    return {
      ok: false,
      decisionId,
      policyVersion: policy.version,
      taskCategory: classification.taskCategory,
      requiredCapabilities: classification.requiredCapabilities,
      code: "CLARIFICATION_REQUIRED",
      statusCode: 400,
      error: classification.clarificationQuestion,
      clarificationQuestion: classification.clarificationQuestion,
      candidates: [],
    };
  }

  // Enforce remaining task budget before model selection completes
  const requiredTokens =
    (input.estimatedPromptTokens ?? 0) + (input.perCallOutputLimit ?? 256);
  if (
    taskBudget &&
    (taskBudget.remainingSteps <= 0 ||
      taskBudget.remainingDurationMs <= 0 ||
      taskBudget.remainingTokens < Math.max(128, requiredTokens))
  ) {
    const budgetMsg = `Remaining task budget insufficient for request (remainingTokens=${taskBudget.remainingTokens}, needed~=${requiredTokens}, remainingSteps=${taskBudget.remainingSteps}).`;
    await dbQuery(
      `INSERT INTO routing_decisions (
        id, request_kind, actor_id, conversation_id, task_id, coordination_run_id,
        task_category, agent_id, required_capabilities, routing_policy_version,
        clarification_needed, selection_reason, candidates_json, outcome_status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,FALSE,$11,'[]'::jsonb,'no_eligible_model')`,
      [
        decisionId,
        input.requestKind,
        input.actor.id,
        input.conversationId ?? null,
        input.taskId ?? null,
        input.coordinationRunId ?? null,
        classification.taskCategory,
        input.agentId ?? null,
        JSON.stringify(classification.requiredCapabilities),
        policy.version,
        budgetMsg,
      ]
    );
    return {
      ok: false,
      decisionId,
      policyVersion: policy.version,
      taskCategory: classification.taskCategory,
      requiredCapabilities: classification.requiredCapabilities,
      code: "TASK_BUDGET_EXHAUSTED",
      statusCode: 409,
      error: budgetMsg,
      candidates: [],
    };
  }

  const threshold = policy.categoryThresholds[classification.taskCategory];
  const excludedSet = new Set(input.excludeModelIds ?? []);
  const explicitTarget = input.explicitModelId?.trim() || null;

  const evaluations: RoutingCandidateEvaluation[] = [];
  const eligibleChoices: RoutedModelChoice[] = [];

  for (const model of regState.models) {
    const effectiveEndpoint = model.endpointUrl ?? serverCfg.llamaCppBaseUrl;
    const filterReasons: string[] = [];

    if (excludedSet.has(model.id)) {
      filterReasons.push("Excluded from candidate pool (prior attempt failed/excluded).");
    }

    // 1. Strict Data Locality Guard: NEVER allow external providers
    if (
      model.dataLocationPolicy !== "local_only" &&
      model.dataLocationPolicy !== "private_network"
    ) {
      filterReasons.push(`Unsupported data_location_policy="${model.dataLocationPolicy}".`);
    }
    if (!isLocalPrivateEndpointUrl(effectiveEndpoint)) {
      filterReasons.push(
        `Blocked non-local/external endpoint "${effectiveEndpoint}"; company data must remain inside internal network.`
      );
    }

    // 2. Artifact validation
    if (!model.downloaded || !model.validated) {
      filterReasons.push(
        `Model artifact missing or failed GGUF validation (${model.validationError ?? "not validated"}).`
      );
    }

    // 3. Controlled activation & stale config revalidation check
    if (model.activationState !== "approved" && model.activationState !== "restricted") {
      filterReasons.push(
        `Activation state is "${model.activationState}" (must be administrator-approved before serving requests).`
      );
    }

    const profile = model.activeProfile ?? null;
    if (!profile) {
      filterReasons.push("No active evaluated capability profile bound to model.");
    } else {
      if (profile.activationState === "stale" || model.activationState === "stale") {
        filterReasons.push("Profile marked stale; re-benchmarking required after config/model update.");
      }
      if (model.configFingerprint && profile.configFingerprint !== model.configFingerprint) {
        filterReasons.push("Model configuration or prompt/tool schema drifted since benchmark; revalidation required.");
      }
      if (model.activationState !== "restricted" && !profile.requiredCapabilitiesPassed) {
        filterReasons.push("Failed required held-out capability gate(s) (high average cannot override failed required tests).");
      }
      if (!profile.approvedCategories.includes(classification.taskCategory)) {
        filterReasons.push(
          `Category "${classification.taskCategory}" is not in approved categories [${profile.approvedCategories.join(", ") || "none"}].`
        );
      }

      // 4. Required capability & policy threshold checks
      const requiredCapsAll = Array.from(
        new Set([
          ...classification.requiredCapabilities,
          ...(threshold?.requiredCapabilities ?? []),
        ])
      );
      for (const reqCap of requiredCapsAll) {
        const gate = profile.capabilityEligibility[reqCap];
        if (!gate || !gate.eligible) {
          filterReasons.push(
            `Required capability "${reqCap}" failed or is unverified (${gate?.reason ?? "unavailable"}).`
          );
        }
      }

      const metricCat = CATEGORY_METRIC_MAP[classification.taskCategory];
      const catSummary = profile.categorySummaries[metricCat];
      if (threshold && catSummary && catSummary.runsTotal > 0) {
        if (catSummary.passRate < threshold.minPassRate) {
          filterReasons.push(
            `Category passRate ${Math.round(catSummary.passRate * 100)}% < policy threshold ${Math.round(threshold.minPassRate * 100)}%.`
          );
        }
        if (catSummary.consistencyRate < threshold.minConsistencyRate) {
          filterReasons.push(
            `Consistency ${Math.round(catSummary.consistencyRate * 100)}% < policy threshold ${Math.round(threshold.minConsistencyRate * 100)}%.`
          );
        }
      }
      if (threshold?.requireHumanReview && profile.humanReviewStatus !== "approved") {
        filterReasons.push(
          `Category "${classification.taskCategory}" requires human review verdict="approved" (current="${profile.humanReviewStatus}").`
        );
      }
    }

    // 5. Runtime health & context limit & task remaining token budget
    if (!model.loaded || !model.healthy) {
      filterReasons.push(
        `Runtime unhealthy or model not loaded at "${effectiveEndpoint}".`
      );
    }

    const reqCtx = Math.max(
      classification.minContextLimit,
      threshold?.minContextLimit ?? 2048,
      requiredTokens
    );
    if (model.configuredContextLimit < reqCtx) {
      filterReasons.push(
        `Configured context limit (${model.configuredContextLimit}) is below required ${reqCtx} tokens.`
      );
    }

    if (filterReasons.length > 0 || !profile) {
      evaluations.push({
        modelId: model.id,
        displayName: model.displayName,
        profileId: profile?.id ?? null,
        activationState: model.activationState,
        dataLocationPolicy: model.dataLocationPolicy,
        endpointUrl: effectiveEndpoint,
        eligible: false,
        filterReasons,
        rankScore: null,
        configuredContextLimit: model.configuredContextLimit,
      });
      continue;
    }

    // Rank eligible candidate deterministically using active routing_policy weights
    const metricCat = CATEGORY_METRIC_MAP[classification.taskCategory];
    const catSummary = profile.categorySummaries[metricCat];
    const qualityScore = catSummary
      ? Math.round(((catSummary.passRate + catSummary.consistencyRate) / 2) * 1000) / 1000
      : 0.8;

    const p50Latency = profile.performanceSummary.p50LatencyMs ?? 1500;
    const latencyScore = Math.round((1 / (1 + p50Latency / 1500)) * 1000) / 1000;

    const queueLoadScore =
      scheduler.activeCount === 0
        ? 1.0
        : Math.round(
            Math.max(
              0.1,
              1 - (scheduler.queuedCount + 1) / (scheduler.maxQueueSize + 2)
            ) * 1000
          ) / 1000;

    const sizeGb = (model.fileSizeBytes ?? 4 * 1024 * 1024 * 1024) / (1024 * 1024 * 1024);
    const resourceFitScore = Math.round((1 / (1 + sizeGb / 6)) * 1000) / 1000;

    const w = policy.rankingWeights;
    const rankScore =
      Math.round(
        (qualityScore * w.qualityWeight +
          latencyScore * w.latencyWeight +
          queueLoadScore * w.queueLoadWeight +
          resourceFitScore * w.resourceFitWeight) *
          10000
      ) / 10000;

    evaluations.push({
      modelId: model.id,
      displayName: model.displayName,
      profileId: profile.id,
      activationState: model.activationState,
      dataLocationPolicy: model.dataLocationPolicy,
      endpointUrl: effectiveEndpoint,
      eligible: true,
      filterReasons: [],
      rankScore,
      scoreBreakdown: {
        qualityScore,
        latencyScore,
        queueLoadScore,
        resourceFitScore,
      },
      configuredContextLimit: model.configuredContextLimit,
    });

    eligibleChoices.push({
      model,
      profileId: profile.id,
      endpointUrl: effectiveEndpoint,
      rankScore,
      scoreBreakdown: {
        qualityScore,
        latencyScore,
        queueLoadScore,
        resourceFitScore,
      },
    });
  }

  eligibleChoices.sort((a, b) => {
    const aApproved = a.model.activationState === "approved" ? 1 : 0;
    const bApproved = b.model.activationState === "approved" ? 1 : 0;
    if (bApproved !== aApproved) return bApproved - aApproved;
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (a.model.isDefaultConfigured !== b.model.isDefaultConfigured) {
      return a.model.isDefaultConfigured ? -1 : 1;
    }
    return a.model.id.localeCompare(b.model.id);
  });

  // If caller explicitly named a model:
  // - If that model is unapproved, stale, disabled, or fails capability/context/locality gates, NEVER silently bypass policy.
  // - If that model IS valid & approved (just temporarily offline) and fallbackEnabled + another approved model is healthy,
  //   fail over transparently to eligible approved alternatives!
  let orderedEligible = eligibleChoices;
  let initialFallbackModelId: string | null = null;
  let initialFallbackReason: string | null = null;

  if (explicitTarget) {
    const matchedExplicit = eligibleChoices.find(
      (c) =>
        c.model.id === explicitTarget || c.model.fileName === explicitTarget
    );
    if (matchedExplicit) {
      orderedEligible = [
        matchedExplicit,
        ...eligibleChoices.filter((c) => c.model.id !== matchedExplicit.model.id),
      ];
    } else {
      const evalExplicit = evaluations.find(
        (e) => e.modelId === explicitTarget || e.displayName === explicitTarget
      );
      const regExplicit = regState.models.find(
        (m) => m.id === explicitTarget || m.fileName === explicitTarget
      );
      const approvedAndQualifiedExceptOutage =
        regExplicit &&
        (regExplicit.activationState === "approved" ||
          regExplicit.activationState === "restricted") &&
        regExplicit.activeProfile &&
        regExplicit.activeProfile.configFingerprint === regExplicit.configFingerprint &&
        (regExplicit.activationState === "restricted" ||
          regExplicit.activeProfile.requiredCapabilitiesPassed) &&
        regExplicit.activeProfile.approvedCategories.includes(classification.taskCategory) &&
        evalExplicit &&
        evalExplicit.filterReasons.every(
          (r) => r.includes("Runtime unhealthy") || r.includes("not loaded")
        );

      if (approvedAndQualifiedExceptOutage && policy.fallbackEnabled && eligibleChoices.length > 0) {
        orderedEligible = eligibleChoices;
        initialFallbackModelId = eligibleChoices[0].model.id;
        initialFallbackReason = `Primary approved model "${explicitTarget}" experienced runtime outage; fell back to eligible approved model "${eligibleChoices[0].model.id}".`;
      } else {
        orderedEligible = [];
      }
    }
  }

  if (orderedEligible.length === 0) {
    const candidateNotes = evaluations
      .slice(0, 5)
      .map((c) => `${c.modelId}: ${c.filterReasons[0] ?? "ineligible"}`)
      .join(" | ");
    const errorMsg =
      `No eligible approved local model available for category "${classification.taskCategory}" (policy v${policy.version}). ${candidateNotes || "No models registered."}`;

    const anyHealthyButUnapproved = regState.models.some((m) => m.loaded && m.healthy);
    const statusCode = anyHealthyButUnapproved ? 409 : 503;

    await dbQuery(
      `INSERT INTO routing_decisions (
        id, request_kind, actor_id, conversation_id, task_id, coordination_run_id,
        task_category, agent_id, required_capabilities, routing_policy_version,
        clarification_needed, selection_reason, candidates_json, outcome_status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,FALSE,$11,$12::jsonb,'no_eligible_model')`,
      [
        decisionId,
        input.requestKind,
        input.actor.id,
        input.conversationId ?? null,
        input.taskId ?? null,
        input.coordinationRunId ?? null,
        classification.taskCategory,
        input.agentId ?? null,
        JSON.stringify(classification.requiredCapabilities),
        policy.version,
        errorMsg.slice(0, 1200),
        JSON.stringify(evaluations),
      ]
    );

    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "routing.no_eligible_model",
      resourceType: input.taskId ? "task" : "conversation",
      resourceId: input.taskId ?? input.conversationId ?? decisionId,
      decision: "deny",
      reason: errorMsg,
      metadata: {
        policyVersion: policy.version,
        taskCategory: classification.taskCategory,
        explicitModelId: explicitTarget,
      },
    });

    return {
      ok: false,
      decisionId,
      policyVersion: policy.version,
      taskCategory: classification.taskCategory,
      requiredCapabilities: classification.requiredCapabilities,
      code: "NO_ELIGIBLE_MODEL",
      statusCode,
      error: errorMsg,
      candidates: evaluations,
    };
  }

  const primary = orderedEligible[0];
  const fallbacks = policy.fallbackEnabled ? orderedEligible.slice(1) : [];
  const selectionReason = initialFallbackReason
    ? initialFallbackReason
    : `Policy v${policy.version} selected "${primary.model.id}" (profile ${primary.profileId}, score=${primary.rankScore}) for category "${classification.taskCategory}" (quality=${primary.scoreBreakdown.qualityScore}, latency=${primary.scoreBreakdown.latencyScore}, queue=${primary.scoreBreakdown.queueLoadScore}, fit=${primary.scoreBreakdown.resourceFitScore}). ${fallbacks.length} fallback candidate(s) available.`;

  await dbQuery(
    `INSERT INTO routing_decisions (
      id, request_kind, actor_id, conversation_id, task_id, coordination_run_id,
      task_category, agent_id, required_capabilities, routing_policy_version,
      clarification_needed, selected_model_id, selected_profile_id,
      fallback_model_id, fallback_used, selection_reason, candidates_json, outcome_status
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,FALSE,$11,$12,$13,$14,$15,$16::jsonb,$17)`,
    [
      decisionId,
      input.requestKind,
      input.actor.id,
      input.conversationId ?? null,
      input.taskId ?? null,
      input.coordinationRunId ?? null,
      classification.taskCategory,
      input.agentId ?? null,
      JSON.stringify(classification.requiredCapabilities),
      policy.version,
      primary.model.id,
      primary.profileId,
      initialFallbackModelId,
      Boolean(initialFallbackModelId),
      selectionReason,
      JSON.stringify(evaluations),
      initialFallbackModelId ? "fallback_succeeded" : "selected",
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "routing.model_selected",
    resourceType: input.taskId ? "task" : "conversation",
    resourceId: input.taskId ?? input.coordinationRunId ?? input.conversationId ?? decisionId,
    decision: "allow",
    reason: selectionReason,
    metadata: {
      decisionId,
      policyVersion: policy.version,
      taskCategory: classification.taskCategory,
      agentId: input.agentId ?? null,
      selectedModelId: primary.model.id,
      rankScore: primary.rankScore,
      fallbackCount: fallbacks.length,
    },
  });

  return {
    ok: true,
    decisionId,
    policyVersion: policy.version,
    taskCategory: classification.taskCategory,
    requiredCapabilities: classification.requiredCapabilities,
    primary,
    fallbacks,
    selectionReason,
    candidates: evaluations,
  };
}

export async function recordRoutingFallbackOutcome(input: {
  decisionId: string;
  fallbackModelId: string | null;
  succeeded: boolean;
  reason: string;
}): Promise<void> {
  try {
    await dbQuery(
      `UPDATE routing_decisions
       SET fallback_model_id = $2,
           fallback_used = TRUE,
           outcome_status = $3,
           selection_reason = LEFT(selection_reason || ' | Fallback: ' || $4, 1500)
       WHERE id = $1`,
      [
        input.decisionId,
        input.fallbackModelId,
        input.succeeded ? "fallback_succeeded" : "fallback_failed",
        input.reason,
      ]
    );
  } catch {
    // Non-fatal audit update
  }
}
