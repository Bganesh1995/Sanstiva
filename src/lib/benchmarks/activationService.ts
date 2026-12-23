import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { validatePrivateInferenceEndpointUrl } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getModelRegistryEntryById } from "@/lib/models/registryService";
import { getRoutingPolicyByVersion } from "@/lib/routing/policyRepo";
import {
  detectAndMarkConfigDrift,
  getCapabilityProfileWithResults,
} from "./benchmarksRepo";
import {
  buildModelConfigFingerprint,
  getPromptAndToolVersionSnapshot,
} from "./fingerprint";
import type {
  CapabilityGateEligibility,
  CapabilityGateKey,
  ModelCapabilityProfileRecord,
  RoutableTaskCategory,
} from "./types";

const ALL_ROUTABLE_CATEGORIES: RoutableTaskCategory[] = [
  "general_chat",
  "document_qa",
  "project_analysis",
  "tool_use",
  "structured_json",
  "reporting",
  "coding",
];

export async function reviewCapabilityProfile(input: {
  actor: AuthenticatedEmployee;
  profileId: string;
  humanReviewStatus: "approved" | "rejected" | "needs_changes";
  reviewNotes?: string;
  caseVerdicts?: Array<{
    resultId: number;
    verdict: "approved" | "rejected";
  }>;
}): Promise<
  | { ok: true; profile: ModelCapabilityProfileRecord }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const detail = await getCapabilityProfileWithResults(input.profileId);
  if (!detail) {
    return {
      ok: false,
      status: 404,
      error: `Capability profile "${input.profileId}" not found.`,
    };
  }
  if (detail.profile.activationState === "evaluating") {
    return {
      ok: false,
      status: 409,
      error: "Cannot review profile while benchmark evaluation is still running.",
    };
  }

  if (Array.isArray(input.caseVerdicts)) {
    for (const cv of input.caseVerdicts) {
      await dbQuery(
        `UPDATE benchmark_case_results
         SET human_review_verdict = $3
         WHERE id = $1 AND profile_id = $2`,
        [cv.resultId, input.profileId, cv.verdict]
      );
    }
  } else {
    // Sync all pending human-review cases on this profile cleanly when reviewer submits overall decision
    const defaultCaseVerdict =
      input.humanReviewStatus === "approved"
        ? "approved"
        : input.humanReviewStatus === "rejected"
        ? "rejected"
        : "pending";
    await dbQuery(
      `UPDATE benchmark_case_results
       SET human_review_verdict = $2
       WHERE profile_id = $1 AND requires_human_review = TRUE`,
      [input.profileId, defaultCaseVerdict]
    );
  }

  // Reflect subjective human review outcome directly on reportDrafting eligibility gate
  const updatedEligibility: Record<CapabilityGateKey, CapabilityGateEligibility> = {
    ...detail.profile.capabilityEligibility,
  };
  const repCat = detail.profile.categorySummaries.report_drafting;
  const repObjectiveOk =
    Boolean(repCat) && repCat!.runsPassed === repCat!.runsTotal;

  updatedEligibility.reportDrafting = {
    eligible: repObjectiveOk && input.humanReviewStatus === "approved",
    requiredPassed: repObjectiveOk,
    reason: !repObjectiveOk
      ? `Report drafting failed objective checks (${repCat?.failedCaseIds.join(", ") || "not run"}).`
      : input.humanReviewStatus === "approved"
      ? `Objective checks passed and administrator "${input.actor.id}" approved report quality.`
      : `Objective report checks passed; human quality review status="${input.humanReviewStatus}".`,
  };

  // Update category summary counters as well
  const updatedSummaries = { ...detail.profile.categorySummaries };
  if (updatedSummaries.report_drafting) {
    const revCount = await dbQuery<{
      approved: string;
      pending: string;
      rejected: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE requires_human_review AND human_review_verdict = 'approved') AS approved,
         COUNT(*) FILTER (WHERE requires_human_review AND human_review_verdict = 'pending') AS pending,
         COUNT(*) FILTER (WHERE requires_human_review AND human_review_verdict = 'rejected') AS rejected
       FROM benchmark_case_results WHERE profile_id = $1`,
      [input.profileId]
    );
    const counts = revCount.rows[0];
    updatedSummaries.report_drafting = {
      ...updatedSummaries.report_drafting,
      humanReviewApprovedCount: Number(counts.approved),
      humanReviewPendingCount: Number(counts.pending),
      humanReviewRejectedCount: Number(counts.rejected),
    };
  }

  // If rejected while approved/restricted, immediately demote out of active routing!
  const nextState =
    input.humanReviewStatus === "rejected" &&
    (detail.profile.activationState === "approved" ||
      detail.profile.activationState === "restricted")
      ? "awaiting_review"
      : detail.profile.activationState;

  await dbQuery(
    `UPDATE model_capability_profiles
     SET human_review_status = $2,
         reviewed_by = $3,
         review_notes = $4,
         reviewed_at = NOW(),
         activation_state = $5,
         capability_eligibility_json = $6::jsonb,
         category_summaries_json = $7::jsonb,
         updated_at = NOW()
     WHERE id = $1`,
    [
      input.profileId,
      input.humanReviewStatus,
      input.actor.id,
      input.reviewNotes?.trim() || null,
      nextState,
      JSON.stringify(updatedEligibility),
      JSON.stringify(updatedSummaries),
    ]
  );

  if (nextState !== detail.profile.activationState) {
    await dbQuery(
      `UPDATE model_registry SET activation_state = $2, updated_at = NOW() WHERE id = $1 AND active_profile_id = $3`,
      [detail.profile.modelId, nextState, detail.profile.id]
    );
  }

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "model.profile_reviewed",
    resourceType: "model",
    resourceId: detail.profile.modelId,
    decision: "allow",
    reason: `Reviewer marked capability profile ${input.profileId} as "${input.humanReviewStatus}".`,
    metadata: { profileId: input.profileId, reviewNotes: input.reviewNotes ?? "" },
  });

  const refreshed = await getCapabilityProfileWithResults(input.profileId);
  return { ok: true, profile: refreshed!.profile };
}

export async function activateOrUpdateModelApproval(input: {
  actor: AuthenticatedEmployee;
  modelId: string;
  profileId?: string;
  action: "approve" | "restrict" | "disable" | "rollback";
  approvedCategories?: RoutableTaskCategory[];
  reason?: string;
}): Promise<
  | { ok: true; state: string; approvedCategories: RoutableTaskCategory[] }
  | { ok: false; status: 400 | 404 | 409; error: string; code: string }
> {
  await ensureDatabaseSchema();
  await detectAndMarkConfigDrift();

  const { model } = await getModelRegistryEntryById(input.modelId);
  if (!model) {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      error: `Model "${input.modelId}" not found.`,
    };
  }

  const prevState = model.activationState;
  const prevCats = model.activeProfile?.approvedCategories ?? [];

  if (input.action === "disable") {
    await dbQuery(
      `UPDATE model_registry SET activation_state = 'disabled', updated_at = NOW() WHERE id = $1`,
      [model.id]
    );
    if (model.activeProfileId) {
      await dbQuery(
        `UPDATE model_capability_profiles SET activation_state = 'disabled', updated_at = NOW() WHERE id = $1`,
        [model.activeProfileId]
      );
    }
    await dbQuery(
      `INSERT INTO model_approval_history (
        model_id, profile_id, previous_state, next_state,
        previous_categories, next_categories, action, reason, actor_id
      ) VALUES ($1,$2,$3,'disabled',$4::jsonb,'[]'::jsonb,'disabled',$5,$6)`,
      [
        model.id,
        model.activeProfileId,
        prevState,
        JSON.stringify(prevCats),
        input.reason?.trim() || "Disabled manually by administrator.",
        input.actor.id,
      ]
    );
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "model.disabled",
      resourceType: "model",
      resourceId: model.id,
      decision: "allow",
      reason: input.reason?.trim() || "Administrator disabled model.",
    });
    return { ok: true, state: "disabled", approvedCategories: [] };
  }

  if (input.action === "rollback") {
    const histRes = await dbQuery<{
      profile_id: string | null;
      next_state: string;
      next_categories: RoutableTaskCategory[];
    }>(
      `SELECT profile_id, next_state, next_categories
       FROM model_approval_history
       WHERE model_id = $1
         AND next_state IN ('approved', 'restricted')
         AND profile_id IS NOT NULL
         AND ($2::text IS NULL OR profile_id <> $2)
       ORDER BY id DESC
       LIMIT 1`,
      [model.id, model.activeProfileId]
    );

    const target = histRes.rows[0];
    if (!target || !target.profile_id) {
      return {
        ok: false,
        status: 409,
        code: "NO_PRIOR_APPROVAL",
        error: `No prior approved configuration exists for "${model.id}".`,
      };
    }

    const priorProfileRes = await getCapabilityProfileWithResults(target.profile_id);
    if (!priorProfileRes) {
      return {
        ok: false,
        status: 409,
        code: "PROFILE_MISSING",
        error: `Prior capability profile "${target.profile_id}" is no longer available.`,
      };
    }

    if (
      model.configFingerprint &&
      priorProfileRes.profile.configFingerprint !== model.configFingerprint
    ) {
      return {
        ok: false,
        status: 409,
        code: "STALE_ROLLBACK_TARGET",
        error: `Cannot roll back to profile ${target.profile_id} because model artifact or prompt/tool configuration changed since that profile was benchmarked. Run a fresh benchmark instead.`,
      };
    }

    const cats = Array.isArray(target.next_categories) ? target.next_categories : [];
    const nextState = cats.length >= ALL_ROUTABLE_CATEGORIES.length ? "approved" : "restricted";
    const restrictedCats = ALL_ROUTABLE_CATEGORIES.filter((c) => !cats.includes(c));

    await dbQuery(
      `UPDATE model_capability_profiles
       SET activation_state = $2,
           approved_categories = $3::jsonb,
           restricted_categories = $4::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [
        target.profile_id,
        nextState,
        JSON.stringify(cats),
        JSON.stringify(restrictedCats),
      ]
    );
    await dbQuery(
      `UPDATE model_registry
       SET activation_state = $2,
           active_profile_id = $3,
           updated_at = NOW()
       WHERE id = $1`,
      [model.id, nextState, target.profile_id]
    );
    await dbQuery(
      `INSERT INTO model_approval_history (
        model_id, profile_id, previous_state, next_state,
        previous_categories, next_categories, action, reason, actor_id
      ) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,'rollback',$7,$8)`,
      [
        model.id,
        target.profile_id,
        prevState,
        nextState,
        JSON.stringify(prevCats),
        JSON.stringify(cats),
        input.reason?.trim() || `Rolled back to verified profile ${target.profile_id}`,
        input.actor.id,
      ]
    );
    return { ok: true, state: nextState, approvedCategories: cats };
  }

  // Approve or Restrict
  const targetProfileId = input.profileId?.trim() || model.activeProfileId;
  if (!targetProfileId) {
    return {
      ok: false,
      status: 409,
      code: "BENCHMARK_REQUIRED",
      error: `Model "${model.id}" has no completed capability profile. Run a full benchmark first.`,
    };
  }

  const profileDetail = await getCapabilityProfileWithResults(targetProfileId);
  if (!profileDetail || profileDetail.profile.modelId !== model.id) {
    return {
      ok: false,
      status: 404,
      code: "PROFILE_NOT_FOUND",
      error: `Capability profile "${targetProfileId}" not found for model "${model.id}".`,
    };
  }

  const profile = profileDetail.profile;
  if (profile.activationState === "evaluating") {
    return {
      ok: false,
      status: 409,
      code: "BENCHMARK_IN_PROGRESS",
      error: "Cannot activate profile while evaluation job is still running.",
    };
  }

  if (
    profile.activationState === "stale" ||
    (model.configFingerprint && profile.configFingerprint !== model.configFingerprint)
  ) {
    return {
      ok: false,
      status: 409,
      code: "STALE_PROFILE_REQUIRES_REVALIDATION",
      error: `Profile "${profile.id}" is stale (model artifact, runtime config, or prompt/tool versions changed). Run a fresh benchmark before approving.`,
    };
  }

  if (input.action === "approve" && !profile.requiredCapabilitiesPassed) {
    return {
      ok: false,
      status: 409,
      code: "CAPABILITY_REQUIRED_FAILED",
      error: `Profile "${profile.id}" failed one or more required held-out capability tests (a high average cannot override failed required capabilities). Restrict only to categories whose required gates passed, or remediate and re-benchmark.`,
    };
  }
  if (!profile.capabilityEligibility.textGeneration?.eligible) {
    return {
      ok: false,
      status: 409,
      code: "CAPABILITY_REQUIRED_FAILED",
      error: `Profile "${profile.id}" failed baseline text generation capability checks.`,
    };
  }

  const requestedCats = Array.isArray(input.approvedCategories)
    ? input.approvedCategories.filter((c) => ALL_ROUTABLE_CATEGORIES.includes(c))
    : [];

  if (requestedCats.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "NO_CATEGORIES_SELECTED",
      error: "Select at least one task category to approve or restrict.",
    };
  }

  // Enforce active routing policy thresholds for EVERY requested category!
  const policy = await getRoutingPolicyByVersion();
  const categoryBlockReasons: string[] = [];

  for (const cat of requestedCats) {
    const threshold = policy.categoryThresholds[cat];
    if (!threshold) continue;

    if (profile.configuredContextLimit < threshold.minContextLimit) {
      categoryBlockReasons.push(
        `Category "${cat}": context ${profile.configuredContextLimit} < policy min ${threshold.minContextLimit}.`
      );
    }

    for (const reqCap of threshold.requiredCapabilities) {
      const gate = profile.capabilityEligibility[reqCap];
      if (!gate || !gate.eligible) {
        categoryBlockReasons.push(
          `Category "${cat}": required capability "${reqCap}" not eligible (${gate?.reason ?? "untested"}).`
        );
      }
    }

    if (threshold.requireHumanReview && profile.humanReviewStatus !== "approved") {
      categoryBlockReasons.push(
        `Category "${cat}" requires administrator human quality review approval first (current="${profile.humanReviewStatus}").`
      );
    }
  }

  if (categoryBlockReasons.length > 0) {
    return {
      ok: false,
      status: 409,
      code: "CATEGORY_THRESHOLD_NOT_MET",
      error: categoryBlockReasons.join(" "),
    };
  }

  const nextState =
    input.action === "approve" &&
    requestedCats.length >= ALL_ROUTABLE_CATEGORIES.length
      ? "approved"
      : "restricted";
  const restrictedCats = ALL_ROUTABLE_CATEGORIES.filter(
    (c) => !requestedCats.includes(c)
  );

  await dbQuery(
    `UPDATE model_capability_profiles
     SET activation_state = $2,
         approved_categories = $3::jsonb,
         restricted_categories = $4::jsonb,
         updated_at = NOW()
     WHERE id = $1`,
    [
      profile.id,
      nextState,
      JSON.stringify(requestedCats),
      JSON.stringify(restrictedCats),
    ]
  );

  await dbQuery(
    `UPDATE model_registry
     SET activation_state = $2,
         active_profile_id = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [model.id, nextState, profile.id]
  );

  await dbQuery(
    `INSERT INTO model_approval_history (
      model_id, profile_id, previous_state, next_state,
      previous_categories, next_categories, action, reason, actor_id
    ) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9)`,
    [
      model.id,
      profile.id,
      prevState,
      nextState,
      JSON.stringify(prevCats),
      JSON.stringify(requestedCats),
      input.action,
      input.reason?.trim() ||
        `Administrator approved categories [${requestedCats.join(", ")}] under routing policy v${policy.version}.`,
      input.actor.id,
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "model.activation_updated",
    resourceType: "model",
    resourceId: model.id,
    decision: "allow",
    reason: `Model ${model.id} set to ${nextState} (${requestedCats.join(", ")})`,
    metadata: {
      profileId: profile.id,
      previousState: prevState,
      nextState,
      approvedCategories: requestedCats,
    },
  });

  return { ok: true, state: nextState, approvedCategories: requestedCats };
}

export async function updateModelRuntimeConfiguration(input: {
  actor: AuthenticatedEmployee;
  modelId: string;
  endpointUrl?: string | null;
  configuredContextLimit?: number;
  dataLocationPolicy?: "local_only" | "private_network";
  hardwareTier?: string;
  generationDefaults?: { temperature?: number; maxOutputTokens?: number };
}): Promise<
  | { ok: true; markedStale: boolean }
  | { ok: false; status: 400 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const { model } = await getModelRegistryEntryById(input.modelId);
  if (!model) {
    return { ok: false, status: 404, error: `Model "${input.modelId}" not found.` };
  }

  let validatedEndpoint: string | null = model.endpointUrl;
  if (input.endpointUrl !== undefined) {
    if (input.endpointUrl === null || input.endpointUrl.trim() === "") {
      validatedEndpoint = null;
    } else {
      try {
        validatedEndpoint = validatePrivateInferenceEndpointUrl(input.endpointUrl);
      } catch (err) {
        return {
          ok: false,
          status: 400,
          error:
            err instanceof Error
              ? err.message
              : "Invalid or external endpoint URL blocked by data-location policy.",
        };
      }
    }
  }

  const nextCtx =
    typeof input.configuredContextLimit === "number" &&
    Number.isInteger(input.configuredContextLimit) &&
    input.configuredContextLimit >= 1024 &&
    input.configuredContextLimit <= 131072
      ? input.configuredContextLimit
      : model.configuredContextLimit;

  const nextPolicy = input.dataLocationPolicy ?? model.dataLocationPolicy;
  const nextTier = input.hardwareTier?.trim() || model.hardwareTier;
  const nextGenDefaults = {
    temperature:
      typeof input.generationDefaults?.temperature === "number"
        ? Math.max(0, Math.min(2, input.generationDefaults.temperature))
        : model.generationDefaults.temperature,
    maxOutputTokens:
      typeof input.generationDefaults?.maxOutputTokens === "number" &&
      Number.isInteger(input.generationDefaults.maxOutputTokens)
        ? Math.max(64, Math.min(4096, input.generationDefaults.maxOutputTokens))
        : model.generationDefaults.maxOutputTokens,
  };

  const { promptVersions, toolSchemaHash } =
    await getPromptAndToolVersionSnapshot();
  const artifactRev =
    model.artifactSha256 ||
    model.ggufHeaderSha256 ||
    `${model.fileSizeBytes ?? "missing"}:${model.fileMtimeMs ?? "0"}`;
  const nextFp = buildModelConfigFingerprint({
    modelId: model.id,
    artifactRevision: artifactRev,
    quantization: model.quantization,
    configuredContextLimit: nextCtx,
    endpointUrl: validatedEndpoint,
    generationDefaults: nextGenDefaults,
    promptVersions,
    toolSchemaHash,
  });

  const configChanged = nextFp !== model.configFingerprint;
  const shouldStale =
    configChanged &&
    (model.activationState === "approved" ||
      model.activationState === "restricted");

  await dbQuery(
    `UPDATE model_registry
     SET endpoint_url = $2,
         configured_context_limit = $3,
         data_location_policy = $4,
         hardware_tier = $5,
         generation_defaults = $6::jsonb,
         config_fingerprint = $7,
         activation_state = CASE WHEN $8 THEN 'stale' ELSE activation_state END,
         updated_at = NOW()
     WHERE id = $1`,
    [
      model.id,
      validatedEndpoint,
      nextCtx,
      nextPolicy,
      nextTier,
      JSON.stringify(nextGenDefaults),
      nextFp,
      shouldStale,
    ]
  );

  if (shouldStale && model.activeProfileId) {
    await dbQuery(
      `UPDATE model_capability_profiles SET activation_state = 'stale', updated_at = NOW() WHERE id = $1`,
      [model.activeProfileId]
    );
    await dbQuery(
      `INSERT INTO model_approval_history (
        model_id, profile_id, previous_state, next_state,
        previous_categories, next_categories, action, reason, actor_id
      ) VALUES ($1,$2,$3,'stale',$4::jsonb,'[]'::jsonb,'config_changed_stale',$5,$6)`,
      [
        model.id,
        model.activeProfileId,
        model.activationState,
        JSON.stringify(model.activeProfile?.approvedCategories ?? []),
        "Runtime configuration modified by administrator; revalidation required.",
        input.actor.id,
      ]
    );
  }

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "model.config_updated",
    resourceType: "model",
    resourceId: model.id,
    decision: "allow",
    reason: shouldStale
      ? "Updated model runtime config and marked active profile stale for revalidation."
      : "Updated model runtime configuration.",
    metadata: {
      endpointUrl: validatedEndpoint ?? "default",
      configuredContextLimit: nextCtx,
      dataLocationPolicy: nextPolicy,
      markedStale: shouldStale,
    },
  });

  return { ok: true, markedStale: shouldStale };
}
