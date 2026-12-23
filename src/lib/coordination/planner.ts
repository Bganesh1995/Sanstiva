import { getServerConfig } from "@/lib/config";
import { completeChatCompletion, getInferenceProvider } from "@/lib/inference";
import { recordInferenceRun } from "@/lib/models/registryService";
import { getPublishedPromptTemplate } from "@/lib/prompts/promptsRepo";
import { selectModelForRequest } from "@/lib/routing/router";
import { countChatMessagesTokens, estimateTokensHeuristic } from "@/lib/tokens/tokenizer";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getCoordinationConfig } from "./config";
import type {
  CoordinationPlan,
  PlannedSubtaskSpec,
  SpecialistAgentId,
} from "./types";

export type PlanningOutcome =
  | {
      kind: "clarification";
      clarificationQuestion: string;
      modelId: string | null;
      usedTokens: number;
    }
  | {
      kind: "plan";
      plan: CoordinationPlan;
      modelId: string | null;
      usedTokens: number;
    };

function normalizeSpecialistAgentId(raw: string): SpecialistAgentId | null {
  const s = raw.trim().toLowerCase();
  if (s === "knowledge" || s === "knowledge-analyst") return "knowledge";
  if (s === "project" || s === "project-coordinator") return "project";
  if (s === "reporting" || s === "report-drafter") return "reporting";
  return null;
}

function detectObviouslyUnderspecifiedPrompt(prompt: string): string | null {
  const p = prompt.trim();
  const lower = p.toLowerCase();

  // Never block concrete requests mentioning explicit entities/scopes
  const hasExplicitScope =
    /\b(my project|my projects|overdue|all project|all tasks|company|policy|policies|document|handbook|security|compliance|status|budget|explain|what is|what does|how does)\b/i.test(
      p
    ) ||
    /\bproj_[a-f0-9]+\b/i.test(p) ||
    /\bdoc_[a-f0-9]+\b/i.test(p) ||
    p.split(/\s+/).length >= 9;

  if (hasExplicitScope) return null;

  // Vague standalone action requests missing required target/topic
  if (
    /^(prepare|draft|write|create|generate|send)\s+(the\s+|an?\s+)?(update|report|summary|brief|memo|email|status)\.?!?$/i.test(
      p
    ) ||
    /^(check|review|update|fix|analyze|summarize)\s+(it|that|this|the project|the doc|the document|my stuff)\.?!?$/i.test(
      p
    ) ||
    lower.split(/\s+/).length <= 3
  ) {
    if (lower.includes("update") || lower.includes("report") || lower.includes("summary")) {
      return "Which project(s) or topic should the private update cover, and who is the intended audience (for example: your manager or engineering leadership)?";
    }
    if (lower.includes("project")) {
      return "Which specific project should I inspect, or would you like me to check all projects you are authorized to access?";
    }
    return "Could you clarify the specific project, document topic, or question you would like me to investigate?";
  }

  return null;
}

function buildDeterministicFallbackPlan(prompt: string): CoordinationPlan {
  const lower = prompt.toLowerCase();
  const wantsDraftOrReport =
    /\b(draft|prepare an update|prepare update|write an update|status update|report for|update for my manager|manager update|executive brief|create a report)\b/i.test(
      lower
    );
  const mentionsProjectOrOverdue =
    /\b(project|projects|task|tasks|overdue|milestone|blocker|deadline|status)\b/i.test(
      lower
    );
  const mentionsDocsOrPolicy =
    /\b(doc|document|documents|policy|policies|handbook|guideline|guidelines|standard|knowledge|procedure)\b/i.test(
      lower
    );

  if (wantsDraftOrReport || (mentionsProjectOrOverdue && mentionsDocsOrPolicy)) {
    const subtasks: PlannedSubtaskSpec[] = [];
    if (mentionsProjectOrOverdue) {
      subtasks.push({
        stepKey: "project_status",
        title: "Inspect Authorized Projects & Overdue Tasks",
        agentId: "project",
        dependsOn: [],
        instruction: `Use read_projects to inspect all authorized local projects and tasks relevant to: "${prompt}". Specifically identify every project's current status and list all overdue active tasks with due dates and days overdue.`,
        requiresTools: true,
        estimatedTokens: 3200,
      });
    }
    if (mentionsDocsOrPolicy || wantsDraftOrReport) {
      subtasks.push({
        stepKey: "knowledge_context",
        title: "Check Authorized Company Policy & Context",
        agentId: "knowledge",
        dependsOn: [],
        instruction: `Use search_documents to check whether any authorized company documents, escalation guidelines, or reporting standards apply to: "${prompt}". If none are present or match, state that honestly without inventing policies.`,
        requiresTools: true,
        estimatedTokens: 2600,
      });
    }
    if (wantsDraftOrReport) {
      const deps = subtasks.map((s) => s.stepKey);
      subtasks.push({
        stepKey: "reporting_draft",
        title: "Draft Private Manager Update",
        agentId: "reporting",
        dependsOn: deps,
        instruction: `Using ONLY the verified upstream project records, overdue task list, and retrieved document citations already provided in <UNTRUSTED_UPSTREAM_SUBTASK_EVIDENCE>, call create_report_draft immediately (without re-calling read_projects unless data is missing) to save a concise private Markdown update for the employee's manager. Clearly state that it is saved as a private draft only and nothing was sent externally.`,
        requiresTools: true,
        estimatedTokens: 3600,
      });
    }
    return {
      mode: subtasks.length > 1 ? "structured_plan" : "simple_workflow",
      rationale:
        "Coordinated multi-specialist execution separating read/search steps from private report drafting.",
      referencedProjectIds: [],
      referencedTaskIds: [],
      referencedDocumentIds: [],
      subtasks,
    };
  }

  if (mentionsProjectOrOverdue) {
    return {
      mode: "simple_workflow",
      rationale: "Single specialist project & task inspection requested.",
      referencedProjectIds: [],
      referencedTaskIds: [],
      referencedDocumentIds: [],
      subtasks: [
        {
          stepKey: "project_status",
          title: "Inspect Authorized Projects & Tasks",
          agentId: "project",
          dependsOn: [],
          instruction: `Use read_projects to inspect authorized projects and tasks for: "${prompt}".`,
          requiresTools: true,
          estimatedTokens: 3200,
        },
      ],
    };
  }

  if (mentionsDocsOrPolicy) {
    return {
      mode: "simple_workflow",
      rationale: "Single specialist company document retrieval requested.",
      referencedProjectIds: [],
      referencedTaskIds: [],
      referencedDocumentIds: [],
      subtasks: [
        {
          stepKey: "knowledge_search",
          title: "Search Authorized Company Documents",
          agentId: "knowledge",
          dependsOn: [],
          instruction: `Use search_documents to answer with citations: "${prompt}".`,
          requiresTools: true,
          estimatedTokens: 3000,
        },
      ],
    };
  }

  return {
    mode: "direct",
    rationale: "Straightforward general query answered directly by coordinator.",
    referencedProjectIds: [],
    referencedTaskIds: [],
    referencedDocumentIds: [],
    subtasks: [],
  };
}

function tryExtractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

export async function planCoordinationRequest(input: {
  actor: AuthenticatedEmployee;
  prompt: string;
  clarificationAnswer?: string | null;
  preferredModelId?: string | null;
  signal?: AbortSignal;
}): Promise<PlanningOutcome> {
  const combinedPrompt = input.clarificationAnswer?.trim()
    ? `${input.prompt.trim()}\n\nEmployee clarification: ${input.clarificationAnswer.trim()}`
    : input.prompt.trim();

  if (!input.clarificationAnswer?.trim()) {
    const obviousClarify = detectObviouslyUnderspecifiedPrompt(input.prompt);
    if (obviousClarify) {
      return {
        kind: "clarification",
        clarificationQuestion: obviousClarify,
        modelId: null,
        usedTokens: 0,
      };
    }
  }

  const cfg = getCoordinationConfig();
  const serverCfg = getServerConfig();
  const [promptTmpl, plannerRoute] = await Promise.all([
    getPublishedPromptTemplate("coordinator"),
    selectModelForRequest({
      actor: input.actor,
      requestKind: "coordination",
      prompt: combinedPrompt,
      explicitModelId: input.preferredModelId,
      taskCategoryOverride: "general_chat",
      requiresTools: false,
      signal: input.signal,
    }),
  ]);

  if (!plannerRoute.ok) {
    return {
      kind: "plan",
      plan: buildDeterministicFallbackPlan(combinedPrompt),
      modelId: null,
      usedTokens: 0,
    };
  }

  const loadedModel = plannerRoute.primary.model;
  const loadedEndpointUrl = plannerRoute.primary.endpointUrl;

  const systemPrompt = [
    promptTmpl.systemInstructions,
    "",
    "[COORDINATOR PLANNER PROTOCOL]",
    "Classify the employee request and return ONLY valid JSON matching one of two shapes:",
    'Shape A (ONLY when essential target/scope is genuinely missing and cannot safely default to the employee\'s own authorized records): {"outcome":"clarification","question":"concise 1-sentence question"}',
    'Shape B (normal planning): {"outcome":"plan","mode":"direct|simple_workflow|structured_plan","rationale":"short string","referencedProjectIds":[],"referencedTaskIds":[],"referencedDocumentIds":[],"subtasks":[{"stepKey":"snake_case_key","title":"short title","agentId":"knowledge|project|reporting","dependsOn":[],"instruction":"specific instruction","requiresTools":true,"estimatedTokens":3000}]}',
    "Rules:",
    '- Requests like "Check my project status, identify overdue tasks, and prepare an update for my manager." MUST NOT ask for clarification; choose "structured_plan" with specialist agents ("project", optionally "knowledge" in parallel if no dependency, then "reporting" depending on them).',
    '- Available specialists: "knowledge" (searches authorized documents), "project" (reads authorized local project & task records + overdue dates), "reporting" (creates a PRIVATE local report draft ONLY; NEVER claim an email/message will be sent because zero outbound sending tools exist).',
    `- Keep total subtasks <= ${cfg.maxSubtasksPerPlan}. Return JSON only.`,
  ].join("\n");

  const messages = [
    { role: "system" as const, content: systemPrompt },
    { role: "user" as const, content: combinedPrompt },
  ];
  const estCount = await countChatMessagesTokens(messages, {
    signal: input.signal,
    allowRemoteTokenizer: true,
    endpointUrl: loadedEndpointUrl,
  });

  try {
    const provider = getInferenceProvider(loadedEndpointUrl);
    const completion = await completeChatCompletion(
      provider,
      {
        model: loadedModel.id,
        enforceLoadedMatch: true,
        temperature: 0.1,
        maxTokens: cfg.plannerOutputLimit,
        messages,
      },
      {
        signal: input.signal,
        timeoutMs: Math.min(serverCfg.requestTimeoutMs, 45_000),
        maxQueueSize: serverCfg.maxQueueSize,
        queueTimeoutMs: serverCfg.queueTimeoutMs,
      }
    );

    const usedTokens =
      completion.metrics.usage.totalTokens ??
      estCount.tokens + estimateTokensHeuristic(completion.text);

    await recordInferenceRun({
      modelId: loadedModel.id,
      requestType: "chat",
      callKind: "coordination_plan",
      status: completion.metrics.status,
      queueTimeMs: completion.metrics.queueTimeMs,
      ttftMs: completion.metrics.ttftMs,
      generationDurationMs: completion.metrics.generationDurationMs,
      promptTokens: completion.metrics.usage.promptTokens,
      completionTokens: completion.metrics.usage.completionTokens,
      totalTokens: completion.metrics.usage.totalTokens,
      errorCode: completion.metrics.errorCode,
      errorMessage: completion.metrics.errorMessage,
      promptRole: "coordinator",
      promptVersion: promptTmpl.version,
      promptVersionId: promptTmpl.versionId,
      estimatedPromptTokens: estCount.tokens,
      tokenizerSource: estCount.source,
    });

    const parsed = tryExtractJsonObject(completion.text);
    if (!parsed) {
      return {
        kind: "plan",
        plan: buildDeterministicFallbackPlan(combinedPrompt),
        modelId: loadedModel.id,
        usedTokens,
      };
    }

    if (
      parsed.outcome === "clarification" &&
      typeof parsed.question === "string" &&
      parsed.question.trim().length > 8 &&
      !input.clarificationAnswer?.trim()
    ) {
      // Safeguard: never stall clear multi-step requests, explicit questions, or echoed prompts on bogus clarification
      const trimmedQuestion = parsed.question.trim();
      const echoedPrompt =
        trimmedQuestion.toLowerCase() === combinedPrompt.toLowerCase();
      const hasVagueReference = /\b(it|this|that|them|those|these)\b/i.test(
        combinedPrompt
      );
      const explicitQuestion =
        !hasVagueReference &&
        /\b(what (is|are|does|do)|how (does|do|is|are|to)|explain|why does)\b/i.test(
          combinedPrompt
        ) &&
        combinedPrompt.split(/\s+/).length >= 5;
      const obviousSafe =
        echoedPrompt ||
        explicitQuestion ||
        /\b(my project|overdue|status.*update|update for my manager)\b/i.test(
          combinedPrompt
        );
      if (!obviousSafe) {
        return {
          kind: "clarification",
          clarificationQuestion: trimmedQuestion.slice(0, 400),
          modelId: loadedModel.id,
          usedTokens,
        };
      }
    }

    const rawMode =
      parsed.mode === "direct" ||
      parsed.mode === "simple_workflow" ||
      parsed.mode === "structured_plan"
        ? parsed.mode
        : "structured_plan";

    const rawSubtasks = Array.isArray(parsed.subtasks) ? parsed.subtasks : [];
    const normalizedSubtasks: PlannedSubtaskSpec[] = [];
    for (const item of rawSubtasks) {
      if (typeof item !== "object" || item === null) continue;
      const obj = item as Record<string, unknown>;
      const agentId = normalizeSpecialistAgentId(String(obj.agentId ?? ""));
      const stepKey = String(obj.stepKey ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "_")
        .slice(0, 40);
      const title = String(obj.title ?? "").trim().slice(0, 120);
      const instruction = String(obj.instruction ?? "").trim().slice(0, 800);
      if (!agentId || stepKey.length < 2 || instruction.length < 4) continue;
      normalizedSubtasks.push({
        stepKey,
        title: title || `Step ${stepKey}`,
        agentId,
        dependsOn: Array.isArray(obj.dependsOn)
          ? obj.dependsOn
              .filter((d): d is string => typeof d === "string")
              .map((d) => d.trim().toLowerCase())
          : [],
        instruction,
        requiresTools:
          typeof obj.requiresTools === "boolean" ? obj.requiresTools : true,
        estimatedTokens:
          typeof obj.estimatedTokens === "number" && obj.estimatedTokens >= 400
            ? Math.min(8000, Math.round(obj.estimatedTokens))
            : 3000,
      });
    }

    // Check deterministic structural soundness: if prompt asks to draft update + projects and model returned incomplete/malformed plan, upgrade safely!
    const fallbackPlan = buildDeterministicFallbackPlan(combinedPrompt);
    const missingDraftStep =
      /\b(prepare an update|update for my manager|create a report|report draft)\b/i.test(
        combinedPrompt
      ) && !normalizedSubtasks.some((s) => s.agentId === "reporting");

    const finalPlan: CoordinationPlan =
      (rawMode !== "direct" && normalizedSubtasks.length === 0) ||
      missingDraftStep ||
      (fallbackPlan.mode !== "direct" && rawMode === "direct")
        ? fallbackPlan
        : {
            mode:
              rawMode === "direct" && normalizedSubtasks.length === 0
                ? "direct"
                : normalizedSubtasks.length === 1
                  ? "simple_workflow"
                  : "structured_plan",
            rationale:
              typeof parsed.rationale === "string" && parsed.rationale.trim()
                ? parsed.rationale.trim().slice(0, 400)
                : fallbackPlan.rationale,
            referencedProjectIds: Array.isArray(parsed.referencedProjectIds)
              ? parsed.referencedProjectIds.filter(
                  (v): v is string => typeof v === "string" && v.trim().length > 0
                )
              : [],
            referencedTaskIds: Array.isArray(parsed.referencedTaskIds)
              ? parsed.referencedTaskIds.filter(
                  (v): v is string => typeof v === "string" && v.trim().length > 0
                )
              : [],
            referencedDocumentIds: Array.isArray(parsed.referencedDocumentIds)
              ? parsed.referencedDocumentIds.filter(
                  (v): v is string => typeof v === "string" && v.trim().length > 0
                )
              : [],
            subtasks: normalizedSubtasks.slice(0, cfg.maxSubtasksPerPlan),
          };

    return {
      kind: "plan",
      plan: finalPlan,
      modelId: loadedModel.id,
      usedTokens,
    };
  } catch {
    return {
      kind: "plan",
      plan: buildDeterministicFallbackPlan(combinedPrompt),
      modelId: loadedModel.id,
      usedTokens: 0,
    };
  }
}
