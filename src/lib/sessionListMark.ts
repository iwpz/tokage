import type { ProviderId } from "./ipc";
import { getUnsentModelSwitchMessage, modelSwitchDelivered } from "./modelHandoff";
import type { Conversation } from "../stores/chat";

export type SessionListMark =
  | { kind: "plan" }
  | { kind: "task"; provider: ProviderId }
  | { kind: "empty" };

/** Planning sessions use the Tokage mark. A single-task chat uses its current provider. */
export function sessionListMark(
  conv: Conversation | undefined,
  signals: { hasPipeline?: boolean; hasRuntime?: boolean } = {},
): SessionListMark {
  if (signals.hasPipeline || signals.hasRuntime || conv?.messages.some((message) => message.mode === "plan" || message.plan)) {
    return { kind: "plan" };
  }
  const provider = taskProvider(conv);
  return provider ? { kind: "task", provider } : { kind: "empty" };
}

function taskProvider(conv: Conversation | undefined): ProviderId | null {
  if (!conv) return null;
  const unsent = getUnsentModelSwitchMessage(conv);
  if (unsent?.modelSwitch && !modelSwitchDelivered(unsent.modelSwitch)) {
    return unsent.modelSwitch.fromRef.provider;
  }
  if (conv.directHandoff) {
    const source = conv.messages.find((message) => message.id === conv.directHandoff!.sourceMessageId);
    const provider = source?.ref?.provider ?? source?.provider;
    if (provider) return provider;
  }
  if (conv.directModel?.provider) return conv.directModel.provider;
  for (let index = conv.messages.length - 1; index >= 0; index--) {
    const message = conv.messages[index];
    if (message.origin === "tokage" || message.modelSwitch) continue;
    if (message.role !== "assistant") continue;
    const provider = message.ref?.provider ?? message.provider;
    if (provider) return provider;
  }
  return conv.thread?.ref.provider ?? null;
}
