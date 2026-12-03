import type { Plan, PlanAllocationResult, TaskAssignment } from "./ipc";

/** Project the planner's assigned_model onto the review table. Does not score or replace it. */
export function plannerAllocation(
  plan: Plan,
  available: { provider: string; cliModelArg: string }[] | undefined,
): PlanAllocationResult {
  const list = available ?? [];
  const assignments: TaskAssignment[] = plan.tasks.map((task) => {
    const spec = task.assigned_model?.trim() ?? "";
    const sep = spec.indexOf(":");
    const provider = sep > 0 ? spec.slice(0, sep) : "";
    const cliModelArg = sep > 0 ? spec.slice(sep + 1) : "";
    const ok = provider.length > 0 && list.some((m) => m.provider === provider && m.cliModelArg === cliModelArg);
    return {
      taskId: task.id,
      provider,
      modelId: cliModelArg,
      displayName: cliModelArg || spec,
      cliModelArg,
      pSuccess: ok ? 1 : 0,
      estCostUsd: 0,
      meetsThreshold: ok,
      explanation: ok ? "Assigned by the planning model." : "Assigned model is not installed.",
      alternatives: [],
    };
  });
  return {
    assignments,
    totalEstCostUsd: 0,
    allMeetThreshold: assignments.length > 0 && assignments.every((a) => a.meetsThreshold),
    providerUtilizations: {},
  };
}
