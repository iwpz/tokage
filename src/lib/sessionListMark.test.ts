import { expect, it } from "vitest";
import { sessionListMark } from "./sessionListMark";
import type { Conversation } from "../stores/chat";

const claude = { provider: "CLAUDE_CODE" as const, model: "sonnet" };
const codex = { provider: "CODEX_CLI" as const, model: "gpt-5" };

function conversation(partial: Partial<Conversation>): Conversation {
  return { messages: [], thread: null, ...partial };
}

it("uses the Tokage mark for planning sessions and the provider for a single task", () => {
  expect(sessionListMark(conversation({
    messages: [{ id: "a", role: "assistant", text: "plan", mode: "plan" }],
  }))).toEqual({ kind: "plan" });
  expect(sessionListMark(conversation({ messages: [] }), { hasPipeline: true })).toEqual({ kind: "plan" });
  expect(sessionListMark(conversation({ messages: [] }), { hasRuntime: true })).toEqual({ kind: "plan" });

  expect(sessionListMark(conversation({
    messages: [{ id: "a", role: "assistant", text: "done", mode: "direct", provider: "CLAUDE_CODE", ref: claude }],
  }))).toEqual({ kind: "task", provider: "CLAUDE_CODE" });
  expect(sessionListMark(undefined)).toEqual({ kind: "empty" });
});

it("keeps the original provider until an unsent switch is delivered", () => {
  const pending = sessionListMark(conversation({
    directModel: codex,
    directHandoff: { target: codex, brief: "carry on", sourceMessageId: "a" },
    messages: [{ id: "a", role: "assistant", text: "done", mode: "direct", provider: "CLAUDE_CODE", ref: claude }],
  }));
  expect(pending).toEqual({ kind: "task", provider: "CLAUDE_CODE" });

  const switched = sessionListMark(conversation({
    messages: [
      { id: "a", role: "assistant", text: "done", mode: "direct", provider: "CLAUDE_CODE", ref: claude },
      {
        id: "switch",
        role: "assistant",
        text: "",
        origin: "tokage",
        modelSwitch: { kind: "direct", fromRef: claude, toRef: codex, delivered: true },
      },
    ],
    directModel: codex,
  }));
  expect(switched).toEqual({ kind: "task", provider: "CODEX_CLI" });
});
