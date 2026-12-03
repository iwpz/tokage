/** Planning, pipeline, gate, and context IPC wrappers. */

import i18n from "../../i18n";
import { REPORT_NONE } from "../reportTokens";
import { debugAttempt, debugConfig, debugTurnConfig } from "../debugProvider";
import { demoConfig, demoIdentity } from "../demoIdentity";
import { demoPlan, demoScript } from "../demoScript";
import { useSettings } from "../../stores/settings";
import { inTauri, invoke } from "./transport";
import { browserDemoPlans, mockDecideRepairAction } from "./mock";
import { getProviderUtilizationNow, listProviderHealth } from "./runtime";
import type { AppendMessageRoute, AttemptRow, AvailableModel, CalibrationStatus, CompactIntent, ContextActionHistoryRow, DeliverySummary, DispatchIneligibleReason, FailureEvidence, GateCommandResult, GateRunRow, LearnedStatRow, PersistPlanResult, PickDispatchInput, PickDispatchOutput, PipelineState, Plan, PlanAllocationResult, PlanDiff, PlanSpec, RecordPlanApprovedResult, RepairDecision, RepairStep, RepoDigest, ScopeValidationResult, TaskAssignment, TaskBriefInput, TaskExecutionReport, TaskItem, TaskOutcomeRow, TaskReport, TaskReportRow, TaskSize, TriageMessageParams, TriageResult, ValidationResult, WindowConfig } from "./types";
import type { ProviderId } from "./providerTypes";

export async function getRepoDigest(
  path: string,
  maxTokens?: number
): Promise<RepoDigest> {
  if (!inTauri) {
    return {
      projectPath: path,
      generatedAt: new Date().toISOString(),
      primaryLanguages: ["TypeScript", "Rust"],
      manifests: [],
      commands: {
        build: ["cargo build", "pnpm build"],
        test: ["cargo test", "pnpm test"],
        check: ["pnpm check"],
        lint: ["pnpm lint"],
      },
      conventionsSummary: "",
      treeSummary: "",
      publicSymbols: [],
      hotspots: [],
      estimatedTokens: 100,
      markdown: "# Mock Repo Digest",
    };
  }
  return invoke<RepoDigest>("get_repo_digest", {
    path,
    maxTokens: maxTokens ?? null,
  });
}

export async function renderPlanningPrompt(args: {
  userRequest: string;
  repoDigest: string;
  domains?: string[];
  outputMaxTokens?: number;
  customFormatSpec?: string;
}): Promise<string> {
  if (!inTauri) {
    return `You are a technical planner...\n# Project digest\n${args.repoDigest}\n# Request\n${args.userRequest}\n# Spec`;
  }
  return invoke<string>("render_planning_prompt", {
    userRequest: args.userRequest,
    repoDigest: args.repoDigest,
    domains: args.domains ?? null,
    outputMaxTokens: args.outputMaxTokens ?? null,
    customFormatSpec: args.customFormatSpec ?? null,
  });
}

/** F16.b: format-repair prompt from PLAN_FORMAT_SPEC. */
export async function renderPlanRepairPrompt(rawText: string): Promise<string> {
  if (!inTauri) {
    return `Convert the following technical plan into Markdown that strictly follows the Tokage format:\n\n${rawText}`;
  }
  return invoke<string>("render_plan_repair_prompt", { rawText });
}

export async function parsePlanningOutput(args: {
  markdown: string;
  defaultTestCommands?: string[];
  defaultDomain?: string;
}): Promise<Plan> {
  if (!inTauri) {
    for (const language of ["en", "zh"] as const) {
      if (args.markdown.includes(demoScript(language).plan.spec.goal)) return demoPlan(language);
    }
    if (debugConfig().output === "mock" && args.markdown.includes("Exercise the complete Tokage pipeline")) return (await import("../debugMock")).debugMockPlan();
    return {
      spec: {
        raw: "",
        goal: "Mock Goal",
        inScope: [],
        outOfScope: [],
        decisions: [],
      },
      contracts: [],
      tasks: [
        {
          id: "T1",
          domain: args.defaultDomain || "general",
          title: "Mock Task",
          goal: "Execute mock task",
          depends_on: [],
          contracts: [],
          write_scope: [],
          deliverables: [],
          acceptance: {
            commands: args.defaultTestCommands || [],
            criteria: [],
          },
          size: "M",
          difficulty: 2,
        },
      ],
      rawMarkdown: args.markdown,
    };
  }
  return invoke<Plan>("parse_planning_output", {
    markdown: args.markdown,
    defaultTestCommands: args.defaultTestCommands ?? null,
    defaultDomain: args.defaultDomain ?? null,
  });
}

export async function validatePlan(args: {
  plan: Plan;
  maxTasks?: number;
  validDomains?: string[];
  allowedCommands?: string[];
  autoSerializeConflicts?: boolean;
}): Promise<ValidationResult> {
  if (!inTauri) {
    return {
      isValid: true,
      issues: [],
      plan: args.plan,
    };
  }
  return invoke<ValidationResult>("validate_plan", {
    plan: args.plan,
    maxTasks: args.maxTasks ?? null,
    validDomains: args.validDomains ?? null,
    allowedCommands: args.allowedCommands ?? null,
    autoSerializeConflicts: args.autoSerializeConflicts ?? null,
  });
}

export async function persistPlan(
  cwd: string,
  planId: string,
  plan: Plan
): Promise<PersistPlanResult> {
  if (!inTauri) {
    if (demoIdentity(planId)) browserDemoPlans.set(planId, structuredClone(plan));
    return {
      planId,
      planDir: `${cwd}/.tokage/plans/${planId}`,
      filesWritten: ["spec.md", "tasks.yaml", "plan.md"],
    };
  }
  return invoke<PersistPlanResult>("persist_plan", {
    cwd,
    planId,
    plan,
  });
}

export async function persistPlanUserEdited(
  cwd: string,
  planId: string,
  plan: Plan
): Promise<PersistPlanResult> {
  if (!inTauri) {
    if (demoIdentity(planId)) browserDemoPlans.set(planId, structuredClone(plan));
    return {
      planId,
      planDir: `${cwd}/.tokage/plans/${planId}/user_edited`,
      filesWritten: ["user_edited/spec.md", "user_edited/tasks.yaml", "user_edited/plan.md"],
    };
  }
  return invoke<PersistPlanResult>("persist_plan_user_edited", {
    cwd,
    planId,
    plan,
  });
}

export async function resetPlanToDefault(
  cwd: string,
  planId: string
): Promise<Plan> {
  if (!inTauri) {
    const identity = demoIdentity(planId);
    if (identity) { const plan = demoPlan(identity.language); browserDemoPlans.set(planId, plan); return structuredClone(plan); }
    return {
      version: 1,
      spec: { raw: "", goal: "Restored Default", inScope: [], outOfScope: [], decisions: [] },
      contracts: [],
      tasks: [],
      rawMarkdown: "",
      isUserEdited: false,
    };
  }
  return invoke<Plan>("reset_plan_to_default", {
    cwd,
    planId,
  });
}

export async function computePlanDiff(
  currentPlan: Plan,
  proposedPlan: Plan
): Promise<PlanDiff> {
  if (!inTauri) {
    return {
      fromVersion: currentPlan.version ?? 1,
      toVersion: (currentPlan.version ?? 1) + 1,
      specDiff: {
        goalChanged: currentPlan.spec.goal !== proposedPlan.spec.goal,
        oldGoal: currentPlan.spec.goal,
        newGoal: proposedPlan.spec.goal,
        inScopeAdded: [],
        inScopeRemoved: [],
        outOfScopeAdded: [],
        outOfScopeRemoved: [],
        decisionsAdded: [],
        decisionsRemoved: [],
      },
      contracts: [],
      tasks: [],
      notesChanged: false,
    };
  }
  return invoke<PlanDiff>("compute_plan_diff", {
    currentPlan,
    proposedPlan,
  });
}

export async function applyPlanDiff(
  currentPlan: Plan,
  diff: PlanDiff,
  proposedPlan: Plan,
  parentPlanId?: string | null
): Promise<Plan> {
  if (!inTauri) {
    return {
      ...proposedPlan,
      version: diff.toVersion,
      parentPlanId: parentPlanId ?? null,
    };
  }
  return invoke<Plan>("apply_plan_diff", {
    currentPlan,
    diff,
    proposedPlan,
    parentPlanId,
  });
}

export async function assembleReplanPrompt(args: {
  currentPlan: Plan;
  changeDescription: string;
  taskReports: TaskExecutionReport[];
  affectedContractIds?: string[];
  domains?: string[];
  replanInputMaxTokens?: number;
}): Promise<string> {
  if (!inTauri) {
    return `INCREMENTAL REPLAN: ${args.changeDescription}`;
  }
  return invoke<string>("assemble_replan_prompt", {
    currentPlan: args.currentPlan,
    changeDescription: args.changeDescription,
    taskReports: args.taskReports,
    affectedContractIds: args.affectedContractIds,
    domains: args.domains,
    replanInputMaxTokens: args.replanInputMaxTokens,
  });
}

export async function generateAdaptationTasks(args: {
  currentPlan: Plan;
  changedContractIds: string[];
  taskReports: TaskExecutionReport[];
}): Promise<TaskItem[]> {
  if (!inTauri) {
    return [];
  }
  return invoke<TaskItem[]>("generate_adaptation_tasks", {
    currentPlan: args.currentPlan,
    changedContractIds: args.changedContractIds,
    taskReports: args.taskReports,
  });
}

export async function loadPlan(
  cwd: string,
  planId: string,
  version?: number | null
): Promise<Plan> {
  if (!inTauri) {
    const identity = demoIdentity(planId);
    if (identity) return structuredClone(browserDemoPlans.get(planId) ?? demoPlan(identity.language));
    return {
      version: version ?? 1,
      spec: { raw: "", goal: "Mock", inScope: [], outOfScope: [], decisions: [] },
      contracts: [],
      tasks: [],
      rawMarkdown: "",
    };
  }
  return invoke<Plan>("load_plan", {
    cwd,
    planId,
    version,
  });
}

export async function triageRequest(
  prompt: string,
  projectPath?: string
): Promise<TriageResult> {
  if (!inTauri) {
    const isPlan = /实现|开发|搭建|重构|架构|implement|build|refactor/i.test(prompt);
    return {
      route: isPlan ? "PLAN" : "DIRECT",
      confidence: 0.8,
      detectedDomains: [],
      matchedRules: [],
      estimatedFiles: [],
      scorePlan: isPlan ? 2 : 0,
      scoreDirect: isPlan ? 0 : 2,
      reason: isPlan ? "Mock fallback: PLAN" : "Mock fallback: DIRECT",
    };
  }
  return invoke<TriageResult>("triage_request", {
    prompt,
    projectPath: projectPath ?? null,
  });
}

export async function allocatePlanModels(
  plan: Plan,
  manualOverrides?: Record<string, string>,
  initialProviderUtils?: Record<string, number>,
  availableModels?: AvailableModel[],
): Promise<PlanAllocationResult> {
  if (!inTauri) {
    const assignments: TaskAssignment[] = plan.tasks.map((t) => ({
      taskId: t.id,
      provider: "CLAUDE_CODE",
      modelId: "claude-sonnet-5-5",
      displayName: "Claude Sonnet 5.5",
      cliModelArg: "sonnet",
      pSuccess: 0.88,
      estCostUsd: 0.22,
      meetsThreshold: true,
      explanation: i18n.t("mock.assign.sonnet", { domain: t.domain, difficulty: t.difficulty, size: t.size }),
      alternatives: [],
    }));
    return {
      assignments,
      totalEstCostUsd: assignments.reduce((acc, a) => acc + a.estCostUsd, 0),
      allMeetThreshold: true,
      providerUtilizations: { CLAUDE_CODE: 0.1 },
    };
  }
  // F15.e: seed scarcity from live utilization when caller didn't pass utils.
  let utils = initialProviderUtils ?? null;
  if (!utils) {
    try {
      const providers = [...new Set(plan.tasks.map((t) => t.assigned_model?.split(":")[0]).filter(Boolean))] as ProviderId[];
      // Also probe common providers from health list when plan has no assignments yet.
      const health = await listProviderHealth().catch(() => []);
      const ids = new Set<ProviderId>([
        ...providers,
        ...health.map((h) => h.providerName as ProviderId),
      ]);
      const built: Record<string, number> = {};
      for (const id of ids) {
        if (!id) continue;
        try {
          const u = await getProviderUtilizationNow(id, 0);
          if (u.utilizationPct != null && Number.isFinite(u.utilizationPct)) built[id] = u.utilizationPct / 100;
        } catch {
          /* skip */
        }
      }
      if (Object.keys(built).length > 0) utils = built;
    } catch {
      /* best-effort */
    }
  }
  return invoke<PlanAllocationResult>("allocate_plan_models", {
    plan,
    manualOverrides: manualOverrides ?? null,
    initialProviderUtils: utils,
    availableModels: availableModels ?? null,
  });
}

export async function assignDirectTask(
  domain: string,
  difficulty: number,
  size?: TaskSize,
  initialProviderUtils?: Record<string, number>,
  availableModels?: AvailableModel[],
): Promise<TaskAssignment | null> {
  if (!inTauri) {
    return {
      taskId: "DIRECT",
      provider: "CLAUDE_CODE",
      modelId: "claude-haiku-4-5",
      displayName: "Claude Haiku 4.5",
      cliModelArg: "haiku",
      pSuccess: 0.90,
      estCostUsd: 0.05,
      meetsThreshold: true,
      explanation: i18n.t("mock.assign.haiku", { domain, difficulty, size: size ?? "S" }),
      alternatives: [],
    };
  }
  return invoke<TaskAssignment | null>("assign_direct_task", {
    domain,
    difficulty,
    size: size ?? null,
    initialProviderUtils: initialProviderUtils ?? null,
    availableModels: availableModels ?? null,
  });
}

/** F16.d: baseline cost if the DIRECT task ran on the reference model. */
export async function calculateDirectCounterfactualCost(args: {
  domain: string;
  difficulty: number;
  size?: TaskSize;
  referenceModel?: string;
}): Promise<number> {
  if (!inTauri) return 0.25;
  return invoke<number>("calculate_direct_counterfactual_cost", {
    domain: args.domain,
    difficulty: args.difficulty,
    size: args.size ?? null,
    referenceModel: args.referenceModel ?? null,
  });
}

export async function recordTaskOutcome(
  outcome: TaskOutcomeRow,
  attemptId?: string | null,
): Promise<number> {
  if (attemptId?.includes("tokage-demo-") || (debugTurnConfig(attemptId)?.output ?? debugConfig().output) !== "off") return 0;
  if (!inTauri) {
    return 1;
  }
  return invoke<number>("record_task_outcome", {
    outcome,
    attemptId: attemptId ?? null,
  });
}

export async function listLearnedStats(
  modelId: string
): Promise<LearnedStatRow[]> {
  if (!inTauri) {
    return [];
  }
  return invoke<LearnedStatRow[]>("list_learned_stats", { modelId });
}

/** F14.f */
export async function upsertModelOverride(
  providerName: string,
  modelId: string,
  patch: unknown,
): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("upsert_model_override", {
    providerName,
    modelId,
    patchJson: JSON.stringify(patch),
  });
}

export async function listModelOverrides(): Promise<
  { providerName: string; modelId: string; patchJson: string; updatedAt?: string }[]
> {
  if (!inTauri) return [];
  return invoke("list_model_overrides");
}

export async function deleteModelOverride(
  providerName: string,
  modelId: string,
): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("delete_model_override", { providerName, modelId });
}

export async function replaceCustomPacks(
  packs: {
    name: string;
    url?: string;
    pack: unknown;
    warnings?: string[];
    enabled: boolean;
  }[],
): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("replace_custom_packs_cmd", { packs });
}

export async function listCustomPacks(): Promise<
  { name: string; pack: unknown; position: number; enabled: boolean }[]
> {
  if (!inTauri) return [];
  return invoke("list_custom_packs_cmd");
}

export async function savePipelineState(cwd: string, state: PipelineState, expectedRevision?: number): Promise<void> {
  if (!inTauri) {
    return;
  }
  return invoke<void>("save_pipeline_state_cmd", { cwd, state, expectedRevision: expectedRevision ?? null });
}

export async function taskRecoveryEvidence(turnId: string, cwd: string, provider?: string, threadId?: string): Promise<{
  runtimeIdle: boolean; launchRecorded: boolean; nativeSessionPresent: boolean | null;
}> {
  if (!inTauri) return { runtimeIdle: true, launchRecorded: false, nativeSessionPresent: null };
  return invoke("task_recovery_evidence", { turnId, cwd, provider: provider ?? null, threadId: threadId ?? null });
}

export async function loadPipelineState(cwd: string, sessionId: string): Promise<PipelineState | null> {
  if (!inTauri) {
    return null;
  }
  return invoke<PipelineState | null>("load_pipeline_state_cmd", { cwd, sessionId });
}

/**
 * F9: ask Rust DagScheduler which tasks to promote / start / wait on.
 * Browser mock applies dep promotion + global concurrency only (no provider/scope).
 */
export async function pickDispatchableTasks(
  input: PickDispatchInput,
): Promise<PickDispatchOutput> {
  if (!inTauri) {
    const maxGlobal = Math.max(1, input.maxGlobalConcurrent || 1);
    const states = { ...input.taskStates };
    const promoted: string[] = [];
    for (const t of input.tasks) {
      if (states[t.id] !== "PENDING") continue;
      if (t.depends_on.every((d) => states[d] === "DONE")) {
        promoted.push(t.id);
        states[t.id] = "READY";
      }
    }
    const deviation = new Set(input.deviationSources ?? []);
    const dependents = new Map<string, string[]>();
    for (const t of input.tasks) {
      for (const d of t.depends_on) {
        const list = dependents.get(d) ?? [];
        list.push(t.id);
        dependents.set(d, list);
      }
    }
    /** taskId → deviation source that paused it */
    const pausedBy = new Map<string, string>();
    for (const src of deviation) {
      const queue = [src];
      const seen = new Set<string>();
      while (queue.length) {
        const cur = queue.pop()!;
        for (const down of dependents.get(cur) ?? []) {
          if (seen.has(down)) continue;
          seen.add(down);
          if (!pausedBy.has(down)) pausedBy.set(down, src);
          queue.push(down);
        }
      }
    }
    const isPaused = (taskId: string): string | null => pausedBy.get(taskId) ?? null;
    // Recount occupancy (D1 global): RUNNING + VERIFYING + REPAIRING
    let global = input.tasks.filter((t) => {
      const s = input.taskStates[t.id];
      return s === "RUNNING" || s === "VERIFYING" || s === "REPAIRING";
    }).length;
    const dispatchable: string[] = [];
    const ineligible: Record<string, DispatchIneligibleReason> = {};
    const ready = input.tasks.filter(
      (t) => states[t.id] === "READY" || promoted.includes(t.id),
    );
    for (const t of ready) {
      const src = isPaused(t.id);
      if (src) {
        ineligible[t.id] = { contractDeviationPaused: { sourceTaskId: src } };
        continue;
      }
      if (global >= maxGlobal) {
        ineligible[t.id] = { globalSlotsFull: { current: global, max: maxGlobal } };
        continue;
      }
      dispatchable.push(t.id);
      global += 1;
    }
    return { promoted, dispatchable, ineligible };
  }
  return invoke<PickDispatchOutput>("pick_dispatchable_tasks", { input });
}

export async function assembleTaskBrief(
  input: TaskBriefInput
): Promise<string> {
  if (!inTauri) {
    return `# Tokage Task Brief v1\n\n## Task\n- ID: ${input.task.id}  Domain: ${input.task.domain}\n- Title: ${input.task.title}\n- Goal: ${input.task.goal}\n- Write scope: ${input.task.write_scope.join(", ")}\n`;
  }
  return invoke<string>("assemble_task_brief_cmd", { input });
}

export async function parseOrGenerateTaskReport(
  task: TaskItem,
  rawOutput: string,
  model: string,
  attemptId: string,
  firstPass: boolean,
  changedFilesStat: string,
  changedFilesList: string[],
  gateResultsSummary: string,
  costUsd?: number | null
): Promise<TaskReport> {
  if (!inTauri) {
    return {
      taskId: task.id,
      title: task.title,
      model,
      attemptId,
      firstPass,
      isLocallyGenerated: !/^#+\s*What was completed/im.test(rawOutput),
      completedWork: rawOutput || "Execution finished",
      tipsForDownstream: REPORT_NONE,
      selfCheckCriteria: [],
      changedFilesStat,
      changedFilesList,
      gateResultsSummary,
      costUsd,
    };
  }
  return invoke<TaskReport>("parse_or_generate_task_report_cmd", {
    task,
    rawOutput,
    model,
    attemptId,
    firstPass,
    changedFilesStat,
    changedFilesList,
    gateResultsSummary,
    costUsd: costUsd ?? null,
  });
}

export async function recordTaskReport(
  report: TaskReportRow
): Promise<number> {
  if (!inTauri) {
    return 1;
  }
  return invoke<number>("record_task_report", { report });
}

/** Register injected tasks too; the database validates the plan's session ownership. */
export async function ensureExecutionTask(sessionId: string, planId: number, task: TaskItem): Promise<number> {
  if (!inTauri) return 1;
  return invoke<number>("ensure_execution_task", { sessionId, planId, task });
}

export async function getTaskReports(
  sessionId: string,
  planRecordId: number,
  taskId: string
): Promise<TaskReportRow[]> {
  if (!inTauri) {
    return [];
  }
  return invoke<TaskReportRow[]>("get_task_reports", { sessionId, planRecordId, taskId });
}

export async function executeGateCommand(
  command: string,
  workdir: string,
  timeoutSecs?: number,
  confirmed: boolean = false,
  envAllow?: string[],
  runId?: string
): Promise<GateCommandResult> {
  const demoSession = runId?.match(/tokage-demo-(?:success|repair|error|slow)-(?:en|zh)-[a-z0-9-]+/i)?.[0];
  const config = demoConfig(demoSession, useSettings.getState().demoChunkDelayMs) ?? debugConfig();
  if (!inTauri) {
    if (config.output === "mock") return (await import("../debugMock")).debugMockGate(command, workdir, runId, config);
    return {
      command,
      passed: true,
      exitCode: 0,
      durationMs: 120,
      outputTail: "Mock gate pass",
    };
  }
  return invoke<GateCommandResult>("execute_gate_command_cmd", {
    command,
    workdir,
    timeoutSecs: timeoutSecs ?? null,
    confirmed,
    envAllow: envAllow ?? null,
    runId: runId ?? null,
    debugConfig: config,
  });
}

export async function cancelGateCommand(runId: string): Promise<boolean> {
  if (!inTauri) return false;
  return invoke<boolean>("cancel_gate_command_cmd", { runId });
}

/**
 * F10: pasteable `cd '<cwd>' && <cli> …` resume line for terminal takeover.
 * Returns null when thread id is missing or the CLI cannot resume by id (Aider).
 */
export async function terminalResumeCommand(
  provider: ProviderId,
  threadId: string | null | undefined,
  cwd: string,
): Promise<string | null> {
  if (!inTauri && threadId?.startsWith("tokage-debug:")) return null;
  if (!inTauri) {
    if (!threadId) return null;
    if (provider === "AIDER") return null;
    const argvByProvider: Partial<Record<ProviderId, string[]>> = {
      REASONIX: ["reasonix", "--resume", threadId],
      CLAUDE_CODE: ["claude", "--resume", threadId],
      CODEX_CLI: ["codex", "resume", threadId],
      CURSOR_CLI: ["cursor-agent", "--resume", threadId],
      COPILOT_CLI: ["copilot", "--resume", threadId],
      ANTIGRAVITY_CLI: ["agy", "--conversation", threadId],
      OPENCODE: ["opencode", "--session", threadId],
    };
    const argv = argvByProvider[provider];
    if (!argv) return null;
    const escaped = `'${cwd.replace(/'/g, `'\\''`)}'`;
    return `cd ${escaped} && ${argv.join(" ")}`;
  }
  return invoke<string | null>("terminal_resume_command", {
    provider,
    threadId: threadId ?? null,
    cwd,
  });
}

export async function validateWriteScope(
  declaredScopes: string[],
  changedFiles: string[]
): Promise<ScopeValidationResult> {
  if (!inTauri) {
    return {
      passed: true,
      declaredScopes,
      changedFiles,
      allowedFiles: changedFiles,
      outOfScopeFiles: [],
    };
  }
  return invoke<ScopeValidationResult>("validate_write_scope_cmd", {
    declaredScopes,
    changedFiles,
  });
}

export async function revertOutOfScopeFiles(
  workdir: string,
  files: string[],
  turnId: string
): Promise<string> {
  if (!inTauri) throw new Error("Rollback requires native content backups");
  return invoke<string>("revert_out_of_scope_files_cmd", {
    workdir,
    files,
    turnId,
  });
}

export async function decideRepairAction(
  task: TaskItem,
  currentStep: RepairStep,
  currentAttemptId: string,
  currentModel: string,
  provider: string,
  evidence: FailureEvidence,
  isProviderMelted?: boolean,
): Promise<[RepairStep, RepairDecision]> {
  const melted = isProviderMelted ?? false;
  if (!inTauri) {
    return mockDecideRepairAction(
      currentStep,
      currentAttemptId,
      currentModel,
      provider,
      evidence,
      melted,
    );
  }
  return invoke<[RepairStep, RepairDecision]>("decide_repair_action_cmd", {
    task,
    currentStep,
    currentAttemptId,
    currentModel,
    provider,
    evidence,
    isProviderMelted: melted,
  });
}

/** F13.d: reassign one task excluding listed models. */
export async function reassignTask(
  plan: Plan,
  taskId: string,
  excludeModels: string[],
  availableModels?: AvailableModel[],
): Promise<TaskAssignment> {
  if (!inTauri) {
    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`task not found: ${taskId}`);
    const candidates = [
      { provider: "CLAUDE_CODE", modelId: "claude-3-7-sonnet", cliModelArg: "sonnet" },
      { provider: "CODEX_CLI", modelId: "gpt-4o", cliModelArg: "gpt-4o" },
      { provider: "CLAUDE_CODE", modelId: "claude-opus", cliModelArg: "opus" },
    ].filter((c) => !excludeModels.includes(c.modelId) && !excludeModels.includes(c.cliModelArg));
    const pick = candidates[0];
    if (!pick) throw new Error("no qualified candidate after exclusions");
    return {
      taskId,
      provider: pick.provider,
      modelId: pick.modelId,
      displayName: pick.modelId,
      cliModelArg: pick.cliModelArg,
      pSuccess: 0.8,
      estCostUsd: 0.1,
      meetsThreshold: true,
      explanation: "mock reassign",
      alternatives: [],
    };
  }
  return invoke<TaskAssignment>("reassign_task", {
    plan,
    taskId,
    excludeModels,
    availableModels: availableModels ?? null,
  });
}

/** F13.f: usage totals by phase for a plan. */
export async function planCostSummary(planId: number): Promise<{
  planning: number;
  execution: number;
  repair: number;
  total: number;
  unknownCostEvents: number;
}> {
  if (!inTauri) {
    return { planning: 0, execution: 0, repair: 0, total: 0, unknownCostEvents: 0 };
  }
  return invoke("plan_cost_summary", { planId });
}

export async function generateImplementationFixTask(
  testTask: TaskItem,
  implementationTask: TaskItem,
  defectDescription: string,
  testFailureEvidence: string
): Promise<TaskItem> {
  if (!inTauri) {
    return {
      ...implementationTask,
      id: `${implementationTask.id}-fix`,
      title: i18n.t("mock.repair.fixTitle", { title: implementationTask.title }),
      depends_on: [testTask.id],
    };
  }
  return invoke<TaskItem>("generate_implementation_fix_task_cmd", {
    testTask,
    implementationTask,
    defectDescription,
    testFailureEvidence,
  });
}

export async function recordGateRun(run: GateRunRow): Promise<number> {
  if (!inTauri) {
    return 1;
  }
  return invoke<number>("record_gate_run", { run });
}

export async function listGateRuns(
  sessionId: string,
  planRecordId: number,
  taskId?: string
): Promise<GateRunRow[]> {
  if (!inTauri) {
    return [];
  }
  return invoke<GateRunRow[]>("list_gate_runs", {
    taskId: taskId ?? null,
    sessionId,
    planRecordId,
  });
}

export async function generateDeliverySummary(
  plan: Plan,
  reports: TaskReport[],
  fullGateResult?: GateCommandResult | null,
  estimatedCost: number = 0.0,
  createReviewTask: boolean = false,
  planId?: string | null,
): Promise<DeliverySummary> {
  if (!inTauri) {
    return {
      planId: planId || "plan-mock",
      goal: plan.spec.goal,
      totalTasks: plan.tasks.length,
      completedTasks: reports.length,
      skippedTasks: plan.tasks.length - reports.length,
      allGatesPassed: fullGateResult?.passed === true,
      fullGateResult: fullGateResult ?? null,
      touchedFiles: reports.flatMap((r) => r.changedFilesList),
      estimatedCostUsd: estimatedCost,
      actualCostUsd: reports.reduce((acc, r) => acc + (r.costUsd ?? 0), 0),
      costVariancePct: 0,
      reviewTask: null,
      taskModels: {},
    };
  }
  return invoke<DeliverySummary>("generate_delivery_summary_cmd", {
    plan,
    reports,
    fullGateResult: fullGateResult ?? null,
    estimatedCost,
    createReviewTask,
    planId: planId ?? null,
  });
}

/** F12.c: write plans/contracts/tasks/edges on approve (idempotent per session+version). */
export async function recordPlanApproved(input: {
  sessionId: string;
  plan: Plan;
  assignments: TaskAssignment[];
  estCostUsd: number;
}): Promise<RecordPlanApprovedResult> {
  if (!inTauri) {
    const taskIds: Record<string, number> = {};
    input.plan.tasks.forEach((t, i) => {
      taskIds[t.id] = i + 1;
    });
    return { planId: 1, taskIds };
  }
  return invoke<RecordPlanApprovedResult>("record_plan_approved", {
    input: {
      sessionId: input.sessionId,
      plan: input.plan,
      assignments: input.assignments,
      estCostUsd: input.estCostUsd,
    },
  });
}

export async function deriveSessionTitleFromSpec(
  spec: PlanSpec
): Promise<string> {
  if (!inTauri) {
    return spec.goal.slice(0, 40) || i18n.t("mock.session.defaultTitle");
  }
  return invoke<string>("derive_session_title_from_spec_cmd", { spec });
}

export async function upsertAttempt(att: AttemptRow): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("upsert_attempt_cmd", { att: debugAttempt(att) });
}

export async function listAttempts(sessionId?: string, projectId?: string): Promise<AttemptRow[]> {
  if (!inTauri) return [];
  return invoke<AttemptRow[]>("list_attempts_cmd", {
    sessionId: sessionId ?? null,
    projectId: projectId ?? null,
  });
}

/** Read-only context inputs and cost preview; never authorizes an action. */
export function resolveContextInputs(request: import("../contextInputs").ContextInputRequest): Promise<import("../contextInputs").ResolvedContextInputs> {
  return invoke("resolve_context_inputs_cmd", { request });
}

/** R10: reject briefs whose fixed header drifted (docs/05 §8). */
export async function validateTaskBriefHeader(brief: string): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("validate_task_brief_header_cmd", { brief });
}

/** R9: reject in-window model/role/startup changes (docs/05 §8). */
export async function validateWindowContinuity(
  initial: WindowConfig,
  current: WindowConfig,
): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("validate_window_continuity_cmd", { initial, current });
}

/** R10: reject synthetic prefixes on user messages (docs/05 §8). */
export async function validateUserMessageIntegrity(
  rawUserInput: string,
  transmittedMessage: string,
): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("validate_user_message_integrity_cmd", {
    rawUserInput,
    transmittedMessage,
  });
}

export async function triageMainSessionMessage(
  params: TriageMessageParams
): Promise<AppendMessageRoute> {
  if (!inTauri) {
    return {
      type: "DIRECT_DISPATCH",
      fresh: true,
      reason: "Mock triage route",
    };
  }
  return invoke<AppendMessageRoute>("triage_main_session_message_cmd", { params });
}

export async function reassignUnstartedTasks(
  plan: Plan,
  currentAssignments: TaskAssignment[],
  completedOrRunningTaskIds: string[],
  meltedProviders: string[],
  availableModels?: AvailableModel[],
): Promise<PlanAllocationResult> {
  if (!inTauri) {
    return allocatePlanModels(plan);
  }
  return invoke<PlanAllocationResult>("reassign_unstarted_tasks_cmd", {
    plan,
    currentAssignments,
    completedOrRunningTaskIds,
    meltedProviders,
    availableModels: availableModels ?? null,
  });
}

/** Normal product send preparation; unavailable in browser mock. */
export async function prepareCompactTurn(request:import("../contextInputs").ContextInputRequest, expected:CompactIntent,userMessage:string,targetId:string,queuedActionId?:number):Promise<{contextPrefix:string;nativeCommand?:string|null;userMessage:string;requireNewWindow:boolean;readOnly:true;actionId:number}> {
  if(!inTauri) throw new Error("Context compaction requires the desktop application");
  return invoke("prepare_compact_turn_cmd",{request,expected,userMessage,targetId,queuedActionId:queuedActionId ?? null});
}

export async function failCompactTurn(actionId:number,targetId:string,cancelledBeforeSend:boolean):Promise<void> {
  if(!inTauri) throw new Error("Context action storage requires the desktop application");
  return invoke("fail_compact_turn_cmd",{actionId,targetId,cancelledBeforeSend});
}

export async function settleContextSavings(actionId:number,targetId:string,costUsd:number|null):Promise<void> {
  if(!inTauri) throw new Error("Context action storage requires the desktop application");
  return invoke("settle_context_savings_cmd",{actionId,targetId,costUsd});
}

/** Queue/undo are durable, non-inference context operations. */
export async function queueCompactTurn(request:import("../contextInputs").ContextInputRequest,expected:CompactIntent,automatic:boolean):Promise<number> {
  if(!inTauri) throw new Error("Context actions require the desktop application");
  return invoke("queue_compact_turn_cmd",{request,expected,automatic});
}

export async function undoQueuedCompact(actionId:number,sessionId:string):Promise<void> {
  if(!inTauri) throw new Error("Context actions require the desktop application");
  return invoke("undo_queued_compact_cmd",{actionId,sessionId});
}

export async function listContextActionHistory(sessionId:string,sourceTurnIds:string[]):Promise<ContextActionHistoryRow[]> {
  if(!inTauri)return [];
  return invoke("list_context_action_history_cmd",{sessionId,sourceTurnIds});
}

export async function contextCalibrationStatus(minimumSamples:number):Promise<CalibrationStatus>{
 if(!inTauri)throw new Error("Desktop runtime calibration is unavailable");
 return invoke("runtime_calibration_status",{minimumSamples});
}
