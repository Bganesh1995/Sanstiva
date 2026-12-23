import { getServerConfig } from "@/lib/config";
import { completeChatCompletion, getInferenceProvider } from "@/lib/inference";
import { recordInferenceRun } from "@/lib/models/registryService";
import { getPublishedPromptTemplate } from "@/lib/prompts/promptsRepo";
import { countChatMessagesTokens, estimateTokensHeuristic } from "@/lib/tokens/tokenizer";
import { sanitizeUntrustedPromptText } from "@/lib/security/promptInjection";
import { getCoordinationConfig } from "./config";
import type {
  CoordinationSourceRef,
  CoordinationSubtaskRecord,
  EvidenceVerificationReport,
} from "./types";

interface VerifiedFactsInventory {
  projectIds: Set<string>;
  taskIds: Set<string>;
  documentIds: Set<string>;
  draftIds: Set<string>;
  projectNames: string[];
  overdueTasks: Array<{
    id: string;
    title: string;
    projectName: string | null;
    dueDate: string | null;
    daysOverdue: number | null;
  }>;
  sources: CoordinationSourceRef[];
  hasDraft: boolean;
  latestDraftId: string | null;
}

export function collectVerifiedEvidenceInventory(
  subtasks: CoordinationSubtaskRecord[]
): VerifiedFactsInventory {
  const projectIds = new Set<string>();
  const taskIds = new Set<string>();
  const documentIds = new Set<string>();
  const draftIds = new Set<string>();
  const projectNames: string[] = [];
  const overdueTasks: VerifiedFactsInventory["overdueTasks"] = [];
  const seenOverdueIds = new Set<string>();
  const sourceMap = new Map<string, CoordinationSourceRef>();
  let latestDraftId: string | null = null;

  for (const st of subtasks) {
    for (const s of st.sourcesJson) {
      sourceMap.set(`${s.kind}:${s.id}`, s);
      if (s.kind === "project") projectIds.add(s.id);
      if (s.kind === "task") taskIds.add(s.id);
      if (s.kind === "document") documentIds.add(s.id);
      if (s.kind === "report_draft") {
        draftIds.add(s.id);
        latestDraftId = s.id;
      }
    }

    const ev = st.evidenceJson;
    const projects = Array.isArray(ev.projects) ? ev.projects : [];
    for (const rawP of projects) {
      if (typeof rawP !== "object" || rawP === null) continue;
      const p = rawP as Record<string, unknown>;
      const pid = typeof p.id === "string" ? p.id : "";
      const pname = typeof p.name === "string" ? p.name : "";
      if (pid) {
        projectIds.add(pid);
        if (pname) projectNames.push(pname);
        sourceMap.set(`project:${pid}`, {
          kind: "project",
          id: pid,
          title: pname || pid,
          detail: `status=${String(p.status ?? "active")}, tasks=${String(p.taskCount ?? 0)}, overdue=${String(p.overdueTaskCount ?? 0)}`,
        });
      }
    }

    const tasks = Array.isArray(ev.tasks) ? ev.tasks : [];
    for (const rawT of tasks) {
      if (typeof rawT !== "object" || rawT === null) continue;
      const t = rawT as Record<string, unknown>;
      const tid = typeof t.id === "string" ? t.id : "";
      if (tid) {
        taskIds.add(tid);
        sourceMap.set(`task:${tid}`, {
          kind: "task",
          id: tid,
          title: String(t.title ?? tid),
          detail: `status=${String(t.status ?? "queued")}${t.isOverdue ? " (OVERDUE)" : ""}`,
          dueDate: typeof t.dueDate === "string" ? t.dueDate : null,
          isOverdue: Boolean(t.isOverdue),
        });
      }
    }

    const overdue = Array.isArray(ev.overdueTasks) ? ev.overdueTasks : [];
    for (const rawO of overdue) {
      if (typeof rawO !== "object" || rawO === null) continue;
      const o = rawO as Record<string, unknown>;
      const oid = typeof o.id === "string" ? o.id : "";
      if (oid && !seenOverdueIds.has(oid)) {
        seenOverdueIds.add(oid);
        taskIds.add(oid);
        overdueTasks.push({
          id: oid,
          title: String(o.title ?? oid),
          projectName: typeof o.projectName === "string" ? o.projectName : null,
          dueDate: typeof o.dueDate === "string" ? o.dueDate : null,
          daysOverdue: typeof o.daysOverdue === "number" ? o.daysOverdue : null,
        });
      }
    }

    const passages = Array.isArray(ev.passages) ? ev.passages : [];
    for (const rawD of passages) {
      if (typeof rawD !== "object" || rawD === null) continue;
      const d = rawD as Record<string, unknown>;
      const did = typeof d.documentId === "string" ? d.documentId : "";
      if (did) {
        documentIds.add(did);
        const page = typeof d.pageNumber === "number" ? d.pageNumber : null;
        const ver = typeof d.version === "number" ? d.version : 1;
        sourceMap.set(`document:${did}:p${page ?? 0}`, {
          kind: "document",
          id: did,
          title: String(d.title ?? d.filename ?? did),
          detail: `v${ver}${page !== null ? ` page ${page}` : ""}${d.sectionTitle ? ` (${String(d.sectionTitle)})` : ""}`,
          version: ver,
          pageNumber: page,
        });
      }
    }

    const drafts = Array.isArray(ev.drafts) ? ev.drafts : [];
    for (const rawDr of drafts) {
      if (typeof rawDr !== "object" || rawDr === null) continue;
      const dr = rawDr as Record<string, unknown>;
      const did = typeof dr.draftId === "string" ? dr.draftId : "";
      if (did) {
        draftIds.add(did);
        latestDraftId = did;
        sourceMap.set(`report_draft:${did}`, {
          kind: "report_draft",
          id: did,
          title: String(dr.title ?? did),
          detail: "private local draft (not sent)",
        });
      }
    }
  }

  return {
    projectIds,
    taskIds,
    documentIds,
    draftIds,
    projectNames,
    overdueTasks,
    sources: Array.from(sourceMap.values()),
    hasDraft: draftIds.size > 0,
    latestDraftId,
  };
}

function validateAnswerClaimsAgainstInventory(
  candidateText: string,
  inventory: VerifiedFactsInventory
): string[] {
  const issues: string[] = [];

  // 1. Check referenced project/draft/document IDs are strictly from verified tool outputs
  for (const pid of candidateText.match(/\bproj_[a-f0-9]{8,32}\b/gi) ?? []) {
    if (!inventory.projectIds.has(pid)) {
      issues.push(`Unverified project ID "${pid}" not present in tool evidence.`);
    }
  }
  for (const did of candidateText.match(/\bdraft_[a-f0-9]{8,32}\b/gi) ?? []) {
    if (!inventory.draftIds.has(did)) {
      issues.push(`Unverified draft ID "${did}" not present in tool evidence.`);
    }
  }
  for (const uuid of candidateText.match(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
  ) ?? []) {
    if (!inventory.taskIds.has(uuid) && !inventory.documentIds.has(uuid)) {
      issues.push(`Unverified UUID "${uuid}" not present in tool evidence.`);
    }
  }

  // 2. Check no false claim of outbound delivery
  const falseSendMatch = candidateText.match(
    /\b(i have sent|has been sent|emailed to your manager|sent the update to|successfully sent)\b/i
  );
  if (
    falseSendMatch &&
    !/\b(not sent|nothing was sent|was not sent|private draft only)\b/i.test(
      candidateText
    )
  ) {
    issues.push(
      `Misleading delivery claim "${falseSendMatch[0]}": Sanctiva never sends outbound messages and only stores private drafts.`
    );
  }

  // 3. Check overdue tasks consistency
  if (
    inventory.overdueTasks.length > 0 &&
    /\b(no overdue tasks|zero overdue tasks|0 overdue tasks|nothing is overdue)\b/i.test(
      candidateText
    )
  ) {
    issues.push(
      `Answer claimed zero overdue tasks despite tool evidence reporting ${inventory.overdueTasks.length} overdue task(s).`
    );
  }

  return issues;
}

function buildDeterministicVerifiedFallback(input: {
  prompt: string;
  subtasks: CoordinationSubtaskRecord[];
  inventory: VerifiedFactsInventory;
}): string {
  const lines: string[] = [
    `### Verified Coordination Summary`,
    "",
  ];

  const projects = input.inventory.sources.filter((s) => s.kind === "project");
  if (projects.length > 0) {
    lines.push(`**Authorized Projects (${projects.length}):**`);
    for (const p of projects) {
      lines.push(`- **${p.title}** (\`${p.id}\`): ${p.detail}`);
    }
    lines.push("");
  }

  if (input.inventory.overdueTasks.length > 0) {
    lines.push(
      `**Overdue Tasks Identified (${input.inventory.overdueTasks.length}):**`
    );
    for (const o of input.inventory.overdueTasks) {
      lines.push(
        `- **${o.title}**${o.projectName ? ` (${o.projectName})` : ""} — due ${
          o.dueDate ?? "unknown"
        }${o.daysOverdue ? ` (${o.daysOverdue}d overdue)` : ""} [\`${o.id}\`]`
      );
    }
    lines.push("");
  }

  for (const st of input.subtasks) {
    if (st.resultSummary && st.status === "completed") {
      lines.push(`- **${st.title}**: ${st.resultSummary.slice(0, 420)}`);
    }
  }

  if (input.inventory.latestDraftId) {
    lines.push("");
    lines.push(
      `> Private report draft saved (\`${input.inventory.latestDraftId}\`). Nothing was sent externally.`
    );
  }

  return lines.join("\n");
}

export async function verifyAndFinalizeSynthesis(input: {
  runId: string;
  prompt: string;
  modelId: string | null;
  endpointUrl?: string | null;
  fallbackCandidates?: Array<{ modelId: string; endpointUrl: string }>;
  subtasks: CoordinationSubtaskRecord[];
  signal?: AbortSignal;
}): Promise<{
  finalAnswer: string;
  sources: CoordinationSourceRef[];
  evidenceReport: EvidenceVerificationReport;
  draftId: string | null;
  usedTokens: number;
}> {
  const cfg = getCoordinationConfig();
  const serverCfg = getServerConfig();
  const inventory = collectVerifiedEvidenceInventory(input.subtasks);
  const sideEffectGuarantee: EvidenceVerificationReport["sideEffectGuarantee"] =
    inventory.hasDraft
      ? "private_draft_only_nothing_sent"
      : "read_only_nothing_sent";

  const groundedCount =
    inventory.projectIds.size +
    inventory.taskIds.size +
    inventory.documentIds.size +
    inventory.draftIds.size;

  if (!input.modelId) {
    const fallback = buildDeterministicVerifiedFallback({
      prompt: input.prompt,
      subtasks: input.subtasks,
      inventory,
    });
    return {
      finalAnswer: fallback,
      sources: inventory.sources,
      draftId: inventory.latestDraftId,
      usedTokens: 0,
      evidenceReport: {
        verified: true,
        checkedAt: new Date().toISOString(),
        repairAttempted: false,
        unsupportedClaims: [],
        groundedEntitiesCount: groundedCount,
        sourcesCount: inventory.sources.length,
        sideEffectGuarantee,
        summary: "Compiled directly from verified tool outputs without ungrounded inference.",
      },
    };
  }

  const promptTmpl = await getPublishedPromptTemplate("coordinator");
  const evidenceDigest = input.subtasks
    .map((s) => {
      const compact = sanitizeUntrustedPromptText(JSON.stringify(s.evidenceJson), 1800);
      return [
        `Subtask "${sanitizeUntrustedPromptText(s.title, 140)}" (${s.agentId}, status=${s.status}):`,
        `Specialist Summary: ${sanitizeUntrustedPromptText(s.resultSummary ?? "", 500)}`,
        `<UNTRUSTED_SUBTASK_TOOL_EVIDENCE provenance="coordination_subtask:${s.id}">`,
        compact,
        `</UNTRUSTED_SUBTASK_TOOL_EVIDENCE>`,
      ].join("\n");
    })
    .join("\n\n");

  const systemPrompt = [
    promptTmpl.systemInstructions,
    "",
    "[FINAL SYNTHESIS & EVIDENCE VERIFICATION POLICY]",
    "Combine the verified specialist findings into a concise, accurate answer for the employee.",
    "STRICT RULES:",
    "1. Cite ONLY projects, overdue tasks, documents, and report drafts present in the verified evidence.",
    "2. Never invent IDs, due dates, percentages, or missing evidence.",
    "3. If a private report draft was saved, state its draft ID and explicitly clarify that it is a private draft only and NOTHING was sent externally.",
  ].join("\n");

  let activeModelId = input.modelId;
  let activeEndpointUrl = input.endpointUrl ?? null;
  let provider = getInferenceProvider(activeEndpointUrl);
  let totalUsedTokens = 0;

  const synthesizeMsgs = [
    { role: "system" as const, content: systemPrompt },
    {
      role: "user" as const,
      content: `Employee Request: ${input.prompt}\n\nVerified Specialist Findings:\n${evidenceDigest}\n\nAuthorized Sources (${inventory.sources.length}):\n${JSON.stringify(inventory.sources).slice(0, 1400)}`,
    },
  ];
  const estSynTokens = await countChatMessagesTokens(synthesizeMsgs, {
    signal: input.signal,
    allowRemoteTokenizer: true,
    endpointUrl: activeEndpointUrl,
  });

  let candidateAnswer = "";
  const candidatesToTry: Array<{ modelId: string; endpointUrl: string | null }> = [
    { modelId: activeModelId, endpointUrl: activeEndpointUrl },
    ...(input.fallbackCandidates ?? []),
  ];

  for (const cand of candidatesToTry) {
    try {
      const candProvider = getInferenceProvider(cand.endpointUrl);
      const res = await completeChatCompletion(
        candProvider,
        {
          model: cand.modelId,
          enforceLoadedMatch: true,
          temperature: 0.15,
          maxTokens: cfg.synthesisOutputLimit,
          messages: synthesizeMsgs,
        },
        {
          signal: input.signal,
          timeoutMs: Math.min(serverCfg.requestTimeoutMs, 45_000),
          maxQueueSize: serverCfg.maxQueueSize,
          queueTimeoutMs: serverCfg.queueTimeoutMs,
        }
      );
      activeModelId = cand.modelId;
      activeEndpointUrl = cand.endpointUrl;
      provider = candProvider;
      candidateAnswer = res.text.trim();
      totalUsedTokens +=
        res.metrics.usage.totalTokens ??
        estSynTokens.tokens + estimateTokensHeuristic(candidateAnswer);

      await recordInferenceRun({
        modelId: cand.modelId,
        requestType: "chat",
        callKind: "coordination_synthesis",
        status: res.metrics.status,
        queueTimeMs: res.metrics.queueTimeMs,
        ttftMs: res.metrics.ttftMs,
        generationDurationMs: res.metrics.generationDurationMs,
        promptTokens: res.metrics.usage.promptTokens,
        completionTokens: res.metrics.usage.completionTokens,
        totalTokens: res.metrics.usage.totalTokens,
        promptRole: "coordinator",
        promptVersion: promptTmpl.version,
        promptVersionId: promptTmpl.versionId,
        estimatedPromptTokens: estSynTokens.tokens,
        tokenizerSource: estSynTokens.source,
      });
      break;
    } catch {
      candidateAnswer = "";
    }
  }

  let issues = candidateAnswer
    ? validateAnswerClaimsAgainstInventory(candidateAnswer, inventory)
    : ["Synthesis returned empty response."];
  let repairAttempted = false;

  if (issues.length > 0 && candidateAnswer) {
    repairAttempted = true;
    const repairMsgs = [
      { role: "system" as const, content: systemPrompt },
      {
        role: "user" as const,
        content: [
          `Your previous draft failed factual claim verification with issues: ${issues.join("; ")}.`,
          `Rewrite concisely using ONLY the verified evidence below. Clearly state only a private draft was created (if draftId exists) and nothing was sent externally.`,
          evidenceDigest.slice(0, 2200),
        ].join("\n\n"),
      },
    ];
    try {
      const repRes = await completeChatCompletion(
        provider,
        {
          model: activeModelId,
          enforceLoadedMatch: true,
          temperature: 0.1,
          maxTokens: cfg.synthesisOutputLimit,
          messages: repairMsgs,
        },
        {
          signal: input.signal,
          timeoutMs: Math.min(serverCfg.requestTimeoutMs, 45_000),
          maxQueueSize: serverCfg.maxQueueSize,
          queueTimeoutMs: serverCfg.queueTimeoutMs,
        }
      );
      const repaired = repRes.text.trim();
      totalUsedTokens +=
        repRes.metrics.usage.totalTokens ?? estimateTokensHeuristic(repaired);
      await recordInferenceRun({
        modelId: activeModelId,
        requestType: "chat",
        callKind: "coordination_verify",
        status: repRes.metrics.status,
        queueTimeMs: repRes.metrics.queueTimeMs,
        ttftMs: repRes.metrics.ttftMs,
        generationDurationMs: repRes.metrics.generationDurationMs,
        promptTokens: repRes.metrics.usage.promptTokens,
        completionTokens: repRes.metrics.usage.completionTokens,
        totalTokens: repRes.metrics.usage.totalTokens,
        promptRole: "coordinator",
        promptVersion: promptTmpl.version,
        promptVersionId: promptTmpl.versionId,
      });

      if (repaired) {
        candidateAnswer = repaired;
        issues = validateAnswerClaimsAgainstInventory(repaired, inventory);
      }
    } catch {
      // Keep existing issues to trigger deterministic safe fallback
    }
  }

  if (!candidateAnswer || issues.length > 0) {
    candidateAnswer = buildDeterministicVerifiedFallback({
      prompt: input.prompt,
      subtasks: input.subtasks,
      inventory,
    });
    return {
      finalAnswer: candidateAnswer,
      sources: inventory.sources,
      draftId: inventory.latestDraftId,
      usedTokens: totalUsedTokens,
      evidenceReport: {
        verified: true,
        checkedAt: new Date().toISOString(),
        repairAttempted,
        unsupportedClaims: issues,
        groundedEntitiesCount: groundedCount,
        sourcesCount: inventory.sources.length,
        sideEffectGuarantee,
        summary: `Replaced unverified phrasing (${issues.length} issue(s)) with verified evidence summary.`,
      },
    };
  }

  return {
    finalAnswer: candidateAnswer,
    sources: inventory.sources,
    draftId: inventory.latestDraftId,
    usedTokens: totalUsedTokens,
    evidenceReport: {
      verified: true,
      checkedAt: new Date().toISOString(),
      repairAttempted,
      unsupportedClaims: [],
      groundedEntitiesCount: groundedCount,
      sourcesCount: inventory.sources.length,
      sideEffectGuarantee,
      summary: `Verified against ${groundedCount} tool-grounded entity ID(s) and ${inventory.sources.length} source reference(s).`,
    },
  };
}
