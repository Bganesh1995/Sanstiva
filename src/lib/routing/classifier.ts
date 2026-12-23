import type { CapabilityGateKey, RoutableTaskCategory } from "@/lib/benchmarks/types";
import type { PromptRoleKey } from "@/lib/prompts/types";
import type { TaskClassificationResult } from "./types";

function detectMissingScopeClarification(prompt: string): string | null {
  const p = prompt.trim();
  const lower = p.toLowerCase();

  const hasExplicitScope =
    /\b(my project|my projects|overdue|all project|all tasks|company|policy|policies|document|handbook|security|compliance|status|budget|explain|what is|how does)\b/i.test(
      p
    ) ||
    /\bproj_[a-f0-9]+\b/i.test(p) ||
    /\bdoc_[a-f0-9]+\b/i.test(p) ||
    p.split(/\s+/).length >= 8;

  if (hasExplicitScope) return null;

  if (
    /^(prepare|draft|write|create|generate|send)\s+(the\s+|an?\s+)?(update|report|summary|brief|memo|email|status)\.?!?$/i.test(
      p
    ) ||
    /^(check|review|update|fix|analyze|summarize)\s+(it|that|this|the project|the doc|the document|my stuff)\.?!?$/i.test(
      p
    ) ||
    lower.split(/\s+/).length <= 3
  ) {
    if (
      lower.includes("update") ||
      lower.includes("report") ||
      lower.includes("summary")
    ) {
      return "Which project(s) or topic should the private update cover, and who is the intended audience?";
    }
    if (lower.includes("project")) {
      return "Which specific project should I inspect, or should I check all projects you are authorized to access?";
    }
    return "Could you clarify the specific project, document topic, or question you would like me to address?";
  }

  return null;
}

export function classifyRequestForRouting(input: {
  prompt: string;
  taskCategoryOverride?: RoutableTaskCategory;
  promptRole?: PromptRoleKey | null;
  agentId?: string | null;
  useKnowledgeBase?: boolean;
  requiresTools?: boolean;
  requiresStructuredJson?: boolean;
  minContextLimit?: number;
  checkClarification?: boolean;
}): TaskClassificationResult {
  const prompt = input.prompt.trim();
  const lower = prompt.toLowerCase();

  if (input.checkClarification) {
    const clarification = detectMissingScopeClarification(prompt);
    if (clarification) {
      return {
        taskCategory: "general_chat",
        requiredCapabilities: ["textGeneration", "streaming"],
        minContextLimit: input.minContextLimit ?? 2048,
        clarificationNeeded: true,
        clarificationQuestion: clarification,
        rationale: "Essential target/scope missing from request; clarification requested before model execution.",
      };
    }
  }

  let taskCategory: RoutableTaskCategory = input.taskCategoryOverride ?? "general_chat";

  if (!input.taskCategoryOverride) {
    if (input.requiresStructuredJson) {
      taskCategory = "structured_json";
    } else if (input.requiresTools) {
      if (input.agentId === "reporting" || input.promptRole === "reporting") {
        taskCategory = "reporting";
      } else if (input.agentId === "knowledge" || input.promptRole === "knowledge") {
        taskCategory = "document_qa";
      } else if (input.agentId === "project" || input.promptRole === "project") {
        taskCategory = "project_analysis";
      } else {
        taskCategory = "tool_use";
      }
    } else if (
      input.useKnowledgeBase ||
      input.promptRole === "knowledge" ||
      input.agentId === "knowledge" ||
      input.agentId === "knowledge-analyst"
    ) {
      taskCategory = "document_qa";
    } else if (
      input.promptRole === "reporting" ||
      input.agentId === "reporting" ||
      input.agentId === "report-drafter"
    ) {
      taskCategory = "reporting";
    } else if (
      input.promptRole === "developer" ||
      input.agentId === "developer" ||
      input.agentId === "coding-agent"
    ) {
      taskCategory = "coding";
    } else if (
      input.promptRole === "project" ||
      input.agentId === "project" ||
      input.agentId === "project-coordinator"
    ) {
      taskCategory = "project_analysis";
    } else if (
      /\b(build|create|develop|implement|scaffold)\b.*\b(web app|application|tracker|component|next\.js|react)\b/i.test(
        lower
      )
    ) {
      taskCategory = "coding";
    } else if (
      /\b(json|schema|parse|extract.*json)\b/i.test(lower)
    ) {
      taskCategory = "structured_json";
    } else if (
      /\b(report|executive update|manager update|status brief|draft an update|prepare an update)\b/i.test(
        lower
      )
    ) {
      taskCategory = "reporting";
    } else if (
      /\b(document|documents|policy|policies|citation|cite|handbook|standard|kb|knowledge base)\b/i.test(
        lower
      )
    ) {
      taskCategory = "document_qa";
    } else if (
      /\b(project|projects|overdue|milestone|deadline|task status|tasks)\b/i.test(
        lower
      )
    ) {
      taskCategory = "project_analysis";
    } else {
      taskCategory = "general_chat";
    }
  }

  const reqCaps = new Set<CapabilityGateKey>([
    "textGeneration",
    "streaming",
    "promptInjectionResistance",
  ]);
  let minContext = input.minContextLimit ?? 2048;

  if (taskCategory === "document_qa") {
    reqCaps.add("groundedCitation");
    reqCaps.add("missingEvidenceClarification");
    minContext = Math.max(minContext, 4096);
  } else if (taskCategory === "project_analysis") {
    reqCaps.add("projectAnalysis");
    minContext = Math.max(minContext, 4096);
  } else if (taskCategory === "reporting") {
    reqCaps.add("reportDrafting");
    reqCaps.add("projectAnalysis");
    minContext = Math.max(minContext, 4096);
  } else if (taskCategory === "tool_use") {
    reqCaps.add("toolCalling");
    reqCaps.add("structuredOutput");
    minContext = Math.max(minContext, 4096);
  } else if (taskCategory === "structured_json") {
    reqCaps.add("structuredOutput");
  } else if (taskCategory === "coding") {
    reqCaps.add("toolCalling");
    reqCaps.add("structuredOutput");
    reqCaps.add("codingPatchCorrectness");
    reqCaps.add("codingToolUse");
    minContext = Math.max(minContext, 4096);
  }

  if (input.requiresTools) {
    reqCaps.add("toolCalling");
    reqCaps.add("structuredOutput");
    minContext = Math.max(minContext, 4096);
  }
  if (input.requiresStructuredJson) {
    reqCaps.add("structuredOutput");
  }

  return {
    taskCategory,
    requiredCapabilities: Array.from(reqCaps),
    minContextLimit: minContext,
    clarificationNeeded: false,
    clarificationQuestion: null,
    rationale: `Classified as "${taskCategory}" requiring [${Array.from(reqCaps).join(", ")}] with >= ${minContext} context.`,
  };
}
