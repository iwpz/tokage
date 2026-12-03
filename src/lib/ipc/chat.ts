/** Chat-turn IPC wrappers. */

import i18n from "../../i18n";
import { debugConfig, rememberDebugRoute, rememberDebugTurn } from "../debugProvider";
import { registerDemoTurn } from "../demoAudit";
import { demoConfig } from "../demoIdentity";
import { useSettings } from "../../stores/settings";
import { inTauri, invoke, prepareDebugWorkspace } from "./transport";
import { emitMockChatEnded, mockEndedListeners, mockListeners, mockTimers, mockTurn } from "./mock";
import { getDebugProviderCatalog } from "./runtime";
import type { ChatEndedEvent, ChatEvent, ChatEventKind, ChatRequest } from "./types";

export async function onChatEvent(cb: (e: ChatEvent) => void): Promise<() => void> {
  if (!inTauri) {
    mockListeners.add(cb);
    return () => {
      mockListeners.delete(cb);
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<ChatEvent>("chat-event", (e) => {
    if (e.payload.kind === "debugRoute") rememberDebugRoute(e.payload.turnId, e.payload);
    cb(e.payload);
  });
}

export async function onChatEnded(cb: (e: ChatEndedEvent) => void): Promise<() => void> {
  if (!inTauri) {
    mockEndedListeners.add(cb);
    return () => {
      mockEndedListeners.delete(cb);
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<ChatEndedEvent>("chat-ended", (e) => cb(e.payload));
}

export async function startChatTurn(request: ChatRequest): Promise<void> {
  const config = demoConfig(request.sessionId, useSettings.getState().demoChunkDelayMs) ?? request.debug ?? debugConfig();
  registerDemoTurn(request);
  rememberDebugTurn(request, config);
  request = { ...request, debug: config };
  if (!inTauri) {
    if (config.output === "luna" || config.output === "deepseek") throw new Error(i18n.t("debugProvider.browserRealUnavailable"));
    const steps = mockTurn(request);
    let i = 0;
    const readyAt = Date.now() + (config.scenario === "slow" && config.output === "mock" && (!config.demo || request.taskCode === "T3") ? 30_000 : 0);
    const emit = (k: ChatEventKind) => {
      const payload: ChatEvent = { turnId: request.turnId, ...k };
      if (payload.kind === "debugRoute") rememberDebugRoute(request.turnId, payload);
      mockListeners.forEach((fn) => fn(payload));
    };
    const timer = globalThis.setInterval(() => {
      if (Date.now() < readyAt) return;
      if (i < steps.length) emit(steps[i++]);
      else {
        globalThis.clearInterval(timer);
        mockTimers.delete(request.turnId);
        emitMockChatEnded({ turnId: request.turnId, cancelled: false });
      }
    }, config.output === "mock" ? Math.max(1, config.chunkDelayMs) : 60);
    mockTimers.set(request.turnId, timer as any);
    return;
  }
  if (config.output === "mock") request.cwd = await prepareDebugWorkspace(request.cwd);
  if (config.output === "luna" || config.output === "deepseek") {
    // Vite can reload the frontend while an older desktop backend is still running.
    // Prove debug routing exists before sending a logical (possibly expensive) model.
    try { await getDebugProviderCatalog(); }
    catch { throw new Error(i18n.t("debugProvider.backendUnavailable")); }
  }
  await invoke("start_chat_turn", { request });
}

export async function cancelChatTurn(turnId: string): Promise<void> {
  if (!inTauri) {
    const timer = mockTimers.get(turnId);
    if (timer !== undefined) {
      (typeof window !== "undefined" ? window : globalThis).clearInterval(timer);
      mockTimers.delete(turnId);
    }
    emitMockChatEnded({ turnId, cancelled: true });
    return;
  }
  await invoke("cancel_chat_turn", { turnId });
}
