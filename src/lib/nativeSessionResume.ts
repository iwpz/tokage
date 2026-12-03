import type { TurnMode } from "./ipc";
import type { ProviderId } from "./ipc/providerTypes";
import { sameRef, type ModelRef } from "./models";

export interface NativeThread {
  ref: ModelRef;
  id: string;
  fork?: boolean;
  mode?: TurnMode;
}

/** Cursor persists ask mode in native sessions; switching modes needs a fresh
 * session with Tokage history, otherwise an executor still cannot edit files. */
export function canResumeNativeThread(thread: NativeThread | null, ref: ModelRef, mode: TurnMode): boolean {
  if (!thread || !sameRef(thread.ref, ref)) return false;
  return ref.provider !== "CURSOR_CLI" || thread.mode === mode;
}

/** Browser fallback for the desktop `terminal_resume_command`. Grok session ids use the unified CLI. */
export function fallbackTerminalResumeArgv(provider: ProviderId, threadId: string): string[] | null {
  if (provider === "AIDER") return null;
  if (provider === "CURSOR_CLI" && threadId.startsWith("grok:")) {
    const id = threadId.slice("grok:".length);
    return id ? ["grok", "--resume", id] : null;
  }
  const argv: Partial<Record<ProviderId, string[]>> = {
    REASONIX: ["reasonix", "--resume", threadId],
    CLAUDE_CODE: ["claude", "--resume", threadId],
    CODEX_CLI: ["codex", "resume", threadId],
    CURSOR_CLI: ["cursor-agent", "--resume", threadId],
    COPILOT_CLI: ["copilot", "--resume", threadId],
    ANTIGRAVITY_CLI: ["agy", "--conversation", threadId],
    OPENCODE: ["opencode", "--session", threadId],
  };
  return argv[provider] ?? null;
}
