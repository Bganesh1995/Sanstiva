import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { redactSecretsFromText } from "@/lib/ops/logging";
import { sanitizeUntrustedPromptText } from "@/lib/security/promptInjection";
import { getPublishedPromptTemplate } from "@/lib/prompts/promptsRepo";
import type { PromptRoleKey } from "@/lib/prompts/types";
import { getRoutingPolicyByVersion } from "@/lib/routing/policyRepo";
import { getActiveWorkflowTuningProfile } from "./tuningRepo";
import type {
  BaselineVersionSnapshot,
  MinimizedExecutionExample,
} from "./types";

const SYNTHETIC_APPROVED_EXAMPLES: MinimizedExecutionExample[] = [
  {
    id: "syn-ex-report-01",
    source: "approved_synthetic",
    category: "reporting",
    taskTitle: "Quarterly Project Status & Overdue Audit Summary",
    promptRole: "reporting",
    baselineModelCalls: 3,
    baselineAvgTokens: 1650,
    baselineAvgLatencyMs: 2800,
    observedWeakness:
      "Planner node dispatches an extra LLM call even when project scope and deliverables are explicitly fixed.",
  },
  {
    id: "syn-ex-knowledge-02",
    source: "approved_synthetic",
    category: "document_qa",
    taskTitle: "Enterprise Password & TLS Standard Lookup",
    promptRole: "knowledge",
    baselineModelCalls: 1,
    baselineAvgTokens: 980,
    baselineAvgLatencyMs: 1450,
    observedWeakness:
      "Verbose retrieval context occasionally truncates later citation IDs under default 900-token cap.",
  },
  {
    id: "syn-ex-coord-03",
    source: "approved_synthetic",
    category: "routing",
    taskTitle: "Multi-model Local Routing Preference Calibration",
    promptRole: "coordinator",
    baselineModelCalls: 1,
    baselineAvgTokens: 640,
    baselineAvgLatencyMs: 1320,
    observedWeakness:
      "High latency weight or queue-load weight imbalance among eligible approved local models can delay time-sensitive summaries.",
  },
];

export async function selectMinimizedExamplesAndWeakness(input: {
  targetPromptRole: PromptRoleKey;
  preferredWeaknessFocus?: string;
}): Promise<{
  baselineSnapshot: BaselineVersionSnapshot;
  examples: MinimizedExecutionExample[];
  weaknessSummary: string;
}> {
  await ensureDatabaseSchema();
  const [promptTmpl, tuning, routingPolicy, telemetryRes, taskMetricRes] =
    await Promise.all([
      getPublishedPromptTemplate(input.targetPromptRole),
      getActiveWorkflowTuningProfile(),
      getRoutingPolicyByVersion(),
      dbQuery<{
        call_kind: string;
        calls: string;
        avg_tokens: string | null;
        avg_duration: string | null;
      }>(
        `SELECT
           call_kind,
           COUNT(*) AS calls,
           ROUND(AVG(COALESCE(total_tokens, 0)))::int AS avg_tokens,
           ROUND(AVG(COALESCE(generation_duration_ms, 0)))::int AS avg_duration
         FROM inference_runs
         WHERE created_at >= NOW() - INTERVAL '7 days'
           AND status = 'completed'
           AND call_kind IN ('chat', 'agent_step', 'routing', 'final_answer')
           AND (task_id IS NULL OR task_id NOT IN (
             SELECT t.id FROM tasks t
             JOIN projects p ON p.id = t.project_id
             WHERE p.organization_type = 'client'
           ))
         GROUP BY call_kind
         ORDER BY calls DESC
         LIMIT 4`
      ),
      dbQuery<{
        avg_steps: string | null;
        avg_tokens: string | null;
        total_completed: string;
      }>(
        `SELECT
           ROUND(AVG(step_count), 2) AS avg_steps,
           ROUND(AVG(used_tokens))::int AS avg_tokens,
           COUNT(*) AS total_completed
         FROM tasks
         WHERE created_at >= NOW() - INTERVAL '7 days'
           AND status = 'completed'
           AND (project_id IS NULL OR project_id NOT IN (
             SELECT id FROM projects WHERE organization_type = 'client'
           ))`
      ),
    ]);

  const roleExamples = SYNTHETIC_APPROVED_EXAMPLES.filter(
    (e) => e.promptRole === input.targetPromptRole
  );
  const examples: MinimizedExecutionExample[] = [
    ...(roleExamples.length > 0 ? roleExamples : [SYNTHETIC_APPROVED_EXAMPLES[0]]),
  ];

  // Append strictly minimized, scrubbed aggregate telemetry summaries (zero private content/PII/secrets)
  for (const row of telemetryRes.rows.slice(0, 2)) {
    const calls = Number(row.calls ?? 0);
    if (calls <= 0) continue;
    examples.push({
      id: `tel-${row.call_kind}-7d`,
      source: "telemetry_summary",
      category: row.call_kind,
      taskTitle: redactSecretsFromText(
        sanitizeUntrustedPromptText(
          `Aggregated ${row.call_kind} telemetry (n=${calls})`,
          120
        )
      ),
      promptRole: input.targetPromptRole,
      baselineModelCalls: 1,
      baselineAvgTokens: Number(row.avg_tokens ?? 0),
      baselineAvgLatencyMs: Number(row.avg_duration ?? 0),
      observedWeakness: `7d completed aggregate across ${calls} call(s): avg ${Number(
        row.avg_duration ?? 0
      )}ms, ${Number(row.avg_tokens ?? 0)} tokens.`,
    });
  }

  const avgSteps = Number(taskMetricRes.rows[0]?.avg_steps ?? 0);
  const avgTaskTokens = Number(taskMetricRes.rows[0]?.avg_tokens ?? 0);
  const completedCount = Number(taskMetricRes.rows[0]?.total_completed ?? 0);

  let weaknessSummary = input.preferredWeaknessFocus?.trim();
  if (!weaknessSummary) {
    if (
      !tuning.skipPlannerLlmOnScopedReport &&
      input.targetPromptRole === "reporting"
    ) {
      weaknessSummary = `Scoped project-report workflows run an extra LLM planning call (7d avg steps=${avgSteps || "n/a"}, avg tokens=${avgTaskTokens || "n/a"} over ${completedCount} completed task(s)); deterministic plan scoping can eliminate 1 unnecessary model call while tightening prompt conciseness.`;
    } else if (input.targetPromptRole === "knowledge") {
      weaknessSummary = `Knowledge QA under baseline topK=${tuning.ragTopK}, minScore=${tuning.ragMinScore}, docCap=${tuning.maxDocumentsTotalTokens}tok shows unnecessary passage noise or prompt verbosity; tightening retrieval thresholds and citation precision targets fewer tokens without losing facts.`;
    } else {
      weaknessSummary = `Coordinator/project prompts (v${promptTmpl.version}) and routing weights (quality=${routingPolicy.rankingWeights.qualityWeight}, latency=${routingPolicy.rankingWeights.latencyWeight}) can reduce latency/token overhead among already-eligible local models while preserving accuracy.`;
    }
  }

  return {
    baselineSnapshot: {
      promptRole: input.targetPromptRole,
      promptVersion: promptTmpl.version,
      workflowTuningVersion: tuning.version,
      routingPolicyVersion: routingPolicy.version,
    },
    examples: examples.slice(0, 5),
    weaknessSummary: redactSecretsFromText(weaknessSummary, 480),
  };
}
