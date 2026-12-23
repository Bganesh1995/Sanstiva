export interface CoordinationConfig {
  maxConcurrentSubtasks: number;
  maxSubtasksPerPlan: number;
  defaultMaxTotalTokens: number;
  defaultMaxSteps: number;
  defaultMaxDurationMs: number;
  plannerOutputLimit: number;
  synthesisOutputLimit: number;
  synthesisReserveTokens: number;
}

export function getCoordinationConfig(): CoordinationConfig {
  const maxConcurrentRaw = Number(
    process.env.COORDINATION_MAX_CONCURRENT_SUBTASKS ?? "2"
  );
  const maxSubtasksRaw = Number(
    process.env.COORDINATION_MAX_SUBTASKS ?? "5"
  );

  return {
    maxConcurrentSubtasks:
      Number.isFinite(maxConcurrentRaw) && maxConcurrentRaw >= 1
        ? Math.min(2, Math.floor(maxConcurrentRaw))
        : 2,
    maxSubtasksPerPlan:
      Number.isFinite(maxSubtasksRaw) && maxSubtasksRaw >= 1
        ? Math.min(8, Math.floor(maxSubtasksRaw))
        : 5,
    defaultMaxTotalTokens: 24000,
    defaultMaxSteps: 10,
    defaultMaxDurationMs: 240000,
    plannerOutputLimit: 512,
    synthesisOutputLimit: 640,
    synthesisReserveTokens: 1200,
  };
}
