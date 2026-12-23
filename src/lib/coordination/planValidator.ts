import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getAgentDefinitionById } from "@/lib/agents/registry";
import type { AgentDefinitionRecord } from "@/lib/agents/types";
import { getAuthorizedDocument } from "@/lib/documents/documentsRepo";
import { getActiveEmployeeById } from "@/lib/persistence/employeesRepo";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { getAuthorizedTask } from "@/lib/persistence/tasksRepo";
import { selectModelForRequest } from "@/lib/routing/router";
import { getCoordinationConfig } from "./config";
import type { CoordinationPlan, PlanValidationReport } from "./types";

const STEP_KEY_REGEX = /^[a-z0-9_-]{2,40}$/;

function extractEmbeddedIds(text: string): {
  projectIds: string[];
  uuids: string[];
  docIds: string[];
} {
  const projectIds = Array.from(
    new Set(text.match(/\bproj_[a-f0-9]{8,32}\b/gi) ?? [])
  );
  const docIds = Array.from(
    new Set(text.match(/\bdoc_[a-f0-9]{8,32}\b/gi) ?? [])
  );
  const uuids = Array.from(
    new Set(
      text.match(
        /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
      ) ?? []
    )
  );
  return { projectIds, uuids, docIds };
}

function hasDependencyCycle(
  subtasks: Array<{ stepKey: string; dependsOn: string[] }>
): string | null {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const s of subtasks) {
    inDegree.set(s.stepKey, 0);
    adjacency.set(s.stepKey, []);
  }

  for (const s of subtasks) {
    for (const dep of s.dependsOn) {
      if (!adjacency.has(dep)) continue;
      adjacency.get(dep)!.push(s.stepKey);
      inDegree.set(s.stepKey, (inDegree.get(s.stepKey) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  inDegree.forEach((deg, k) => {
    if (deg === 0) queue.push(k);
  });

  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of adjacency.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (visited !== subtasks.length) {
    return "Dependency cycle detected across subtasks.";
  }
  return null;
}

export async function validateCoordinationPlan(input: {
  actor: AuthenticatedEmployee;
  plan: CoordinationPlan;
  preferredModelId?: string | null;
  budgetLimits: {
    maxTotalTokens: number;
    maxSteps: number;
    maxDurationMs: number;
  };
  signal?: AbortSignal;
}): Promise<{
  report: PlanValidationReport;
  agentMap: Record<string, AgentDefinitionRecord>;
}> {
  const cfg = getCoordinationConfig();
  const errors: string[] = [];
  const warnings: string[] = [];
  const checksRun: string[] = [];
  const agentMap: Record<string, AgentDefinitionRecord> = {};

  // 1. Live active employee verification
  checksRun.push("employee_active_check");
  const liveEmp = await getActiveEmployeeById(input.actor.id);
  if (!liveEmp) {
    errors.push(`Employee "${input.actor.id}" is inactive or missing.`);
  }

  // 2. Plan structure & bounds validation
  checksRun.push("plan_structure_bounds");
  const { plan } = input;
  if (plan.mode === "direct") {
    if (plan.subtasks.length !== 0) {
      errors.push('Mode "direct" must not contain specialist subtasks.');
    }
  } else if (plan.mode === "simple_workflow") {
    if (plan.subtasks.length !== 1) {
      errors.push('Mode "simple_workflow" must contain exactly 1 subtask.');
    }
  } else if (plan.mode === "structured_plan") {
    if (plan.subtasks.length < 1 || plan.subtasks.length > cfg.maxSubtasksPerPlan) {
      errors.push(
        `Mode "structured_plan" requires 1..${cfg.maxSubtasksPerPlan} subtasks (received ${plan.subtasks.length}).`
      );
    }
  } else {
    errors.push(`Unsupported complexity mode "${String(plan.mode)}".`);
  }

  // 3. Subtask keys, dependencies, and cycle detection
  checksRun.push("dag_dependency_acyclicity");
  const seenKeys = new Set<string>();
  for (const st of plan.subtasks) {
    if (!STEP_KEY_REGEX.test(st.stepKey)) {
      errors.push(`Invalid subtask stepKey "${st.stepKey}".`);
    } else if (seenKeys.has(st.stepKey)) {
      errors.push(`Duplicate subtask stepKey "${st.stepKey}".`);
    }
    seenKeys.add(st.stepKey);

    if (!st.instruction || st.instruction.trim().length < 4) {
      errors.push(`Subtask "${st.stepKey}" requires non-empty instruction.`);
    }
    if (!Number.isFinite(st.estimatedTokens) || st.estimatedTokens < 200) {
      errors.push(
        `Subtask "${st.stepKey}" has invalid estimatedTokens (${st.estimatedTokens}).`
      );
    }
  }

  for (const st of plan.subtasks) {
    for (const dep of st.dependsOn) {
      if (dep === st.stepKey) {
        errors.push(`Subtask "${st.stepKey}" cannot depend on itself.`);
      } else if (!seenKeys.has(dep)) {
        errors.push(
          `Subtask "${st.stepKey}" depends on missing stepKey "${dep}".`
        );
      }
    }
  }

  if (plan.subtasks.length > 0 && errors.length === 0) {
    const cycleErr = hasDependencyCycle(plan.subtasks);
    if (cycleErr) errors.push(cycleErr);
  }

  // 4. Specialist agent capability & registry check
  checksRun.push("agent_registry_capabilities");
  let requiresToolCalling = false;
  let maxRequiredContextLimit = 4096;
  for (const st of plan.subtasks) {
    const agent = await getAgentDefinitionById(st.agentId);
    if (!agent || !agent.isEnabled) {
      errors.push(
        `Specialist agent "${st.agentId}" (step "${st.stepKey}") is not registered or enabled.`
      );
      continue;
    }
    agentMap[st.agentId] = agent;
    if (st.requiresTools && agent.permittedTools.length === 0) {
      errors.push(
        `Subtask "${st.stepKey}" requested tools, but agent "${agent.id}" has no permitted tools.`
      );
    }
    if (st.requiresTools || agent.modelRequirements.requiresVerifiedToolCalling) {
      requiresToolCalling = true;
    }
    if (agent.modelRequirements.minContextLimit > maxRequiredContextLimit) {
      maxRequiredContextLimit = agent.modelRequirements.minContextLimit;
    }
  }

  // 5. Controlled activation & capability routing check (agent selection kept separate)
  checksRun.push("model_capability_routing");
  let verifiedModelId: string | null = null;
  let toolCallingVerified = false;
  let routingDecisionId: string | null = null;
  let routingPolicyVersion: number | null = null;
  let selectionReason: string | null = null;
  try {
    const taskCategoryOverride = plan.subtasks.some((s) => s.agentId === "reporting")
      ? ("reporting" as const)
      : plan.subtasks.some((s) => s.agentId === "knowledge")
      ? ("document_qa" as const)
      : plan.subtasks.some((s) => s.agentId === "project")
      ? ("project_analysis" as const)
      : requiresToolCalling
      ? ("tool_use" as const)
      : ("general_chat" as const);

    const routeChoice = await selectModelForRequest({
      actor: input.actor,
      requestKind: "coordination",
      prompt:
        plan.subtasks.map((s) => s.instruction).join(" ") ||
        plan.rationale ||
        "Coordinate request",
      explicitModelId: input.preferredModelId,
      taskCategoryOverride,
      minContextLimit: maxRequiredContextLimit,
      requiresTools: requiresToolCalling,
      signal: input.signal,
    });

    routingDecisionId = routeChoice.decisionId;
    routingPolicyVersion = routeChoice.policyVersion;

    if (!routeChoice.ok) {
      errors.push(routeChoice.error);
    } else {
      verifiedModelId = routeChoice.primary.model.id;
      toolCallingVerified =
        routeChoice.primary.model.capabilities.toolCalling.status === "verified" ||
        routeChoice.primary.model.activeProfile?.capabilityEligibility.toolCalling
          ?.eligible === true;
      selectionReason = routeChoice.selectionReason;
    }
  } catch (err) {
    errors.push(
      `Failed verifying model capabilities: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  // 6. Resource authorization pre-flight check (explicit IDs in plan + embedded IDs in instructions)
  checksRun.push("resource_permissions_preflight");
  const allProjectIds = new Set(plan.referencedProjectIds);
  const allDocIds = new Set(plan.referencedDocumentIds);
  const allTaskOrGenericUuids = new Set(plan.referencedTaskIds);

  for (const st of plan.subtasks) {
    const embedded = extractEmbeddedIds(st.instruction);
    for (const id of embedded.projectIds) allProjectIds.add(id);
    for (const id of embedded.docIds) allDocIds.add(id);
    for (const id of embedded.uuids) allTaskOrGenericUuids.add(id);
  }

  if (liveEmp) {
    for (const pid of Array.from(allProjectIds)) {
      const auth = await getAuthorizedProject(liveEmp, pid, "read");
      if (!auth.ok) {
        errors.push(
          `Permission denied or missing referenced project "${pid}": ${auth.error}`
        );
        await recordAuditEvent({
          actorId: liveEmp.id,
          actorRole: liveEmp.role,
          action: "coordination.plan_permission_denied",
          resourceType: "project",
          resourceId: pid,
          decision: "deny",
          reason: auth.error,
        });
      }
    }

    for (const tid of Array.from(allTaskOrGenericUuids)) {
      const taskAuth = await getAuthorizedTask(liveEmp, tid, "read");
      if (!taskAuth.ok) {
        // Also check if UUID happens to be a document UUID before denying!
        const docAuth = await getAuthorizedDocument(liveEmp, tid, "read");
        if (!docAuth.ok) {
          errors.push(
            `Permission denied or missing referenced record "${tid}": ${taskAuth.error}`
          );
          await recordAuditEvent({
            actorId: liveEmp.id,
            actorRole: liveEmp.role,
            action: "coordination.plan_permission_denied",
            resourceType: "task",
            resourceId: tid,
            decision: "deny",
            reason: taskAuth.error,
          });
        }
      }
    }

    for (const did of Array.from(allDocIds)) {
      const docAuth = await getAuthorizedDocument(liveEmp, did, "read");
      if (!docAuth.ok) {
        errors.push(
          `Permission denied or missing referenced document "${did}": ${docAuth.error}`
        );
        await recordAuditEvent({
          actorId: liveEmp.id,
          actorRole: liveEmp.role,
          action: "coordination.plan_permission_denied",
          resourceType: "document",
          resourceId: did,
          decision: "deny",
          reason: docAuth.error,
        });
      }
    }
  }

  // 7. Total budget check BEFORE execution
  checksRun.push("total_budget_bounds");
  const subtasksTokenSum = plan.subtasks.reduce(
    (sum, s) => sum + (Number.isFinite(s.estimatedTokens) ? s.estimatedTokens : 0),
    0
  );
  const reservedSynthesisTokens =
    plan.mode === "direct" ? 800 : cfg.synthesisReserveTokens;
  const estimatedTotalTokens = subtasksTokenSum + reservedSynthesisTokens;
  const estimatedTotalSteps = plan.subtasks.length + 1;

  if (estimatedTotalTokens > input.budgetLimits.maxTotalTokens) {
    errors.push(
      `Plan estimated token budget (${estimatedTotalTokens}) exceeds run limit (${input.budgetLimits.maxTotalTokens}).`
    );
  }
  if (estimatedTotalSteps > input.budgetLimits.maxSteps) {
    errors.push(
      `Plan step count (${estimatedTotalSteps}) exceeds run maxSteps (${input.budgetLimits.maxSteps}).`
    );
  }
  if (input.budgetLimits.maxDurationMs < 15000) {
    errors.push(
      `Run maxDurationMs (${input.budgetLimits.maxDurationMs}) is below safe minimum (15000ms).`
    );
  }

  if (plan.mode === "structured_plan" && plan.subtasks.length > 2) {
    const wave1 = plan.subtasks.filter((s) => s.dependsOn.length === 0);
    if (wave1.length > cfg.maxConcurrentSubtasks) {
      warnings.push(
        `Wave 1 has ${wave1.length} independent subtasks; concurrency will be bounded to ${cfg.maxConcurrentSubtasks}.`
      );
    }
  }

  return {
    agentMap,
    report: {
      valid: errors.length === 0,
      errors,
      warnings,
      checksRun,
      estimatedTotalTokens,
      reservedSynthesisTokens,
      verifiedModelId,
      toolCallingVerified,
      routingDecisionId,
      routingPolicyVersion,
      selectionReason,
      maxConcurrentSubtasks: cfg.maxConcurrentSubtasks,
      validatedAt: new Date().toISOString(),
    },
  };
}
