import i18n from "../i18n";
import { inTauri, inServer } from "./ipc";
import { demoIdentity } from "./demoIdentity";
import { useSettings } from "../stores/settings";
import { useExecution } from "../stores/execution";
import { sessionCwd, useProjects } from "../stores/projects";
import { useChat } from "../stores/chat";
import { useRuntime } from "../stores/runtime";
import { loadPlan, type Plan } from "./ipc";
import { createRuntimePlan } from "./runtimeDispatch";
import { planTurn } from "./turn";

/** Durable desktop sessions that must not enter the retired frontend engine for new work. */
export function usesSharedTransport(sessionId: string): boolean {
  return (inTauri || inServer) && !demoIdentity(sessionId) && useSettings.getState().debugProvider.output !== "mock";
}

/** An unfinished legacy pipeline may still finish delivery; nothing else may start. */
export function hasActiveLegacyPipeline(sessionId: string): boolean {
  const old = useExecution.getState().pipelines[sessionId];
  return !!old && !old.delivery?.phase?.match(/^(merged|exported|kept)$/);
}

export function mayExecuteLegacyPipeline(sessionId: string): boolean {
  if (!usesSharedTransport(sessionId)) return true;
  if (useRuntime.getState().runs?.[sessionId]) return false;
  return hasActiveLegacyPipeline(sessionId);
}

/**
 * Import a plan into a fresh shared runtime session.
 * Legacy run IDs are reserved by admission; the source session stays for history.
 */
export async function startRuntimeFromPlan(sourceSessionId: string, plan: Plan, requirementText?: string): Promise<string> {
  if (!usesSharedTransport(sourceSessionId)) {
    throw new Error(i18n.t("runtimeErr.upgradeSharedOnly"));
  }
  if (hasActiveLegacyPipeline(sourceSessionId)) {
    throw new Error(i18n.t("runtimeErr.finishLegacyFirst"));
  }
  if (!plan?.tasks?.length) throw new Error(i18n.t("runtimeErr.upgradeNoPlan"));
  const project = useProjects.getState().projects.find((p) => p.sessions.some((s) => s.id === sourceSessionId));
  if (!project) throw new Error(i18n.t("runtimeErr.upgradeNoProject"));
  const source = project.sessions.find((s) => s.id === sourceSessionId);
  if (!source) throw new Error(i18n.t("runtimeErr.upgradeNoProject"));
  const cwd = sessionCwd(project, sourceSessionId);
  const conv = useChat.getState().conversations[sourceSessionId];
  const requirement =
    requirementText?.trim() ||
    conv?.messages.find((m) => m.role === "user")?.text ||
    plan.spec.goal;
  const locked = conv?.lockedModel;
  const selected = planTurn(
    requirement,
    locked ? "fixed" : "plan",
    locked ? { ref: locked, mode: "plan" } : null,
    "plan",
    sourceSessionId,
  );
  if (!selected) throw new Error(i18n.t("workspace.composer.noModels"));
  const id = useProjects.getState().createSession(
    project.id,
    requirement.split("\n")[0].slice(0, 60),
    source.worktree,
  );
  useChat.setState((s) => ({
    conversations: {
      ...s.conversations,
      [id]: { messages: [], thread: null, linkedFrom: { sessionId: sourceSessionId, kind: "plan-upgrade" } },
    },
  }));
  if (locked) useChat.getState().setLockedModel(id, locked);
  await createRuntimePlan(id, cwd, requirement, selected, !!locked, plan);
  return id;
}

/** Load the on-disk plan and open it as a fresh shared runtime session. */
export async function upgradeSessionToRuntime(sessionId: string): Promise<string> {
  if (!usesSharedTransport(sessionId)) {
    throw new Error(i18n.t("runtimeErr.upgradeSharedOnly"));
  }
  if (useRuntime.getState().runs?.[sessionId]) {
    throw new Error(i18n.t("runtimeErr.alreadyHasRun"));
  }
  if (hasActiveLegacyPipeline(sessionId)) {
    throw new Error(i18n.t("runtimeErr.finishLegacyFirst"));
  }
  const project = useProjects.getState().projects.find((p) => p.sessions.some((s) => s.id === sessionId));
  if (!project) throw new Error(i18n.t("runtimeErr.upgradeNoProject"));
  const cwd = sessionCwd(project, sessionId);
  const plan = await loadPlan(cwd, sessionId);
  if (!plan?.tasks?.length) throw new Error(i18n.t("runtimeErr.upgradeNoPlan"));
  return startRuntimeFromPlan(sessionId, plan);
}
