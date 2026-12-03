import i18n from "../i18n";
import { inTauri } from "./ipc";
import { demoIdentity } from "./demoIdentity";
import { useSettings } from "../stores/settings";
import { useExecution } from "../stores/execution";
import { sessionCwd, useProjects } from "../stores/projects";
import { useChat } from "../stores/chat";
import { useRuntime } from "../stores/runtime";
import { loadPlan } from "./ipc";
import { createRuntimePlan } from "./runtimeDispatch";
import { planTurn } from "./turn";

/** Durable desktop sessions that must not enter the retired frontend engine for new work. */
export function usesSharedTransport(sessionId: string): boolean {
  return inTauri && !demoIdentity(sessionId) && useSettings.getState().debugProvider.output !== "mock";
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

/** Import the on-disk plan into shared runtime under the same session id. */
export async function upgradeSessionToRuntime(sessionId: string): Promise<void> {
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
  const conv = useChat.getState().conversations[sessionId];
  const requirement = conv?.messages.find((m) => m.role === "user")?.text ?? plan.spec.goal;
  const locked = conv?.lockedModel;
  const selected = planTurn(requirement, locked ? "fixed" : "plan", locked ? { ref: locked, mode: "plan" } : null, "plan", sessionId);
  if (!selected) throw new Error(i18n.t("workspace.composer.noModels"));
  await createRuntimePlan(sessionId, cwd, requirement, selected, !!locked, plan);
}
