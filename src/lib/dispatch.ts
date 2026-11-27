import { inTauri } from "./ipc";
import i18n from "../i18n";
import { demoIdentity } from "./demoIdentity";
import { createRuntimePlan } from "./runtimeDispatch";
import { sessionCwd, useProjects } from "../stores/projects";
import { queueOf, setTurnDoneListener, streamingMessage, useChat } from "../stores/chat";
import { useSettings, type RequestMode } from "../stores/settings";
import { recordLastDirectTurn } from "./appendTriage";
import { isFixedMode } from "./fixedModel";
import { getReadySmartHandoffMessage } from "./modelHandoff";
import type { ModelRef } from "./models";
import { planTurn, planTurnAsync, settleDirectSavings, type TurnPlan } from "./turn";
import {restoreDirectSession} from "./directRecovery";

export type DispatchResult = "sent" | "untrusted" | "noModel" | "noSession" | "busy";
const submissions = new Map<string, { turnCompleted: boolean }>();

/** Pending DIRECT savings keyed by sessionId (cleared on settle). */
const pendingDirectSavings = new Map<string, NonNullable<TurnPlan["directSavings"]>>();

function applySessionModelLock(sessionId: string, mode: RequestMode, ref: TurnPlan["ref"]) {
  const chat=useChat.getState();
  chat.setLockedModel(sessionId, isFixedMode(mode) ? ref : null);
  if(mode==="direct" && !Object.prototype.hasOwnProperty.call(chat.conversations[sessionId]??{},"directModel")) {
    chat.setDirectModel(sessionId,chat.conversations[sessionId]?.messages.some(m=>m.role==="assistant"&&m.mode==="direct")?null:chat.picks.direct);
  }
}

/**
 * F16.d: async dispatch that uses triageRequest + assignDirectTask for Auto→DIRECT.
 */
export async function dispatchAsync(
  sessionId: string,
  text: string,
  mode: RequestMode,
  prefer?: Parameters<typeof planTurn>[2],
  delegationModel?: ModelRef,
): Promise<DispatchResult> {
  if (submissions.has(sessionId) || streamingMessage(useChat.getState().conversations[sessionId])) return "busy";
  const submission = { turnCompleted: false };
  submissions.set(sessionId, submission);
  try {
    return await dispatchTurnAsync(sessionId, text, mode, prefer, delegationModel);
  } finally {
    submissions.delete(sessionId);
    if (submission.turnCompleted) queueMicrotask(() => drain(sessionId));
  }
}

async function dispatchTurnAsync(sessionId:string,text:string,mode:RequestMode,prefer?:Parameters<typeof planTurn>[2],delegationModel?:ModelRef):Promise<DispatchResult> {
  const project = useProjects.getState().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
  if (!project) return "noSession";
  if (project.trusted !== true) return "untrusted";
  const cwd = sessionCwd(project, sessionId);
  if(mode==="direct"&&inTauri&&!demoIdentity(sessionId)&&useSettings.getState().debugProvider.output!=="mock"){
    await restoreDirectSession(project.id,sessionId);
    const recovered=useChat.getState().conversations[sessionId];
    if(recovered?.recoveryUnresolved)throw new Error(i18n.t("workspace.direct.unresolved"));
    if(recovered?.messages.some(m=>m.status==="waiting_approval"))throw new Error(i18n.t("workspace.direct.recoveryApproval"));
  }
  const readyHandoff = getReadySmartHandoffMessage(useChat.getState().conversations[sessionId]);
  const plan = readyHandoff
    ? planTurn(text, mode, prefer, "direct", sessionId)
    : await planTurnAsync(text, mode, cwd, prefer, sessionId);
  if (!plan) return "noModel";
  if (delegationModel && (plan.mode !== "direct" || plan.ref.provider !== delegationModel.provider ||
    plan.variant.id !== delegationModel.model || useSettings.getState().debugProvider.output !== "off")) return "noModel";
  useProjects.getState().touchSession(sessionId);
  applySessionModelLock(sessionId, mode, plan.ref);
  if (plan.directSavings) pendingDirectSavings.set(sessionId, plan.directSavings);
  else pendingDirectSavings.delete(sessionId);
  if (plan.mode === "direct") recordLastDirectTurn(sessionId, plan.ref);
  if(!readyHandoff && inTauri && !demoIdentity(sessionId) && useSettings.getState().debugProvider.output!=="mock" && plan.mode==="plan") {
    await createRuntimePlan(sessionId,cwd,text,plan,isFixedMode(mode));
    return "sent";
  }
  await useChat.getState().send({ sessionId, cwd, text, ...plan,
    ...(delegationModel ? { delegatedEvidence: true, skipContextAction: true } : {}),
  });
  return "sent";
}

/** Sends the oldest queued message, if the session is idle. Failures leave it queued. */
function drain(sessionId: string) {
  const chat = useChat.getState();
  const conv = chat.conversations[sessionId];
  const next = queueOf(conv)[0];
  if (!next || submissions.has(sessionId) || streamingMessage(conv)) return;
  const item = chat.takeQueued(sessionId, next.id)!;
  void dispatchAsync(sessionId, item.text, item.mode).then((result) => {
    if (result !== "sent") {
      useChat.getState().enqueue(sessionId, item.text, item.mode, true);
    }
  }).catch(error=>{
    useChat.getState().enqueue(sessionId,item.text,item.mode,true);
    useChat.getState().postSystemMessage(sessionId,String(error));
  });
}

// A cleanly finished turn hands over to the queue. Defer so the store settles first.
setTurnDoneListener((sessionId) => {
  // F16.d: settle DIRECT savings if this turn was a direct dispatch.
  const pending = pendingDirectSavings.get(sessionId);
  if (pending) {
    pendingDirectSavings.delete(sessionId);
    const conv = useChat.getState().conversations[sessionId];
    const last = [...(conv?.messages ?? [])].reverse().find((m) => m.role === "assistant");
    const actual = last?.usage?.costUsd ?? null;
    void settleDirectSavings(sessionId, pending, actual);
  }
  const submission = submissions.get(sessionId);
  if (submission) submission.turnCompleted = true;
  else queueMicrotask(() => drain(sessionId));
});

/**
 * "Send now": stops the running turn and sends the queued message in its place.
 * Tokage re-triages the message; if it lands in the interrupted turn's mode, the same model
 * picks up (continuing its CLI session and cache), otherwise the mode's usual model takes it.
 */
export async function sendQueuedNow(sessionId: string, id: string): Promise<DispatchResult> {
  const chat = useChat.getState();
  const running = streamingMessage(chat.conversations[sessionId]);
  const item = chat.takeQueued(sessionId, id);
  if (!item) return "noSession";
  const prefer =
    running?.ref && running.mode ? { ref: running.ref, mode: running.mode } : null;
  if (running) {
    // cancel awaits CLI exit (F2.c); only then is it safe to start another turn (F2.e).
    await useChat.getState().cancel(sessionId);
    if (streamingMessage(useChat.getState().conversations[sessionId])) {
      useChat.getState().enqueue(sessionId, item.text, item.mode, true);
      return "noSession";
    }
  }
  const result = await dispatchAsync(sessionId, item.text, item.mode, prefer);
  if (result !== "sent") useChat.getState().enqueue(sessionId, item.text, item.mode, true);
  return result;
}
