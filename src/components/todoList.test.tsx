// @vitest-environment happy-dom
import { beforeEach, it, expect } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AssistantReply } from "./Conversation";
import { reduceChatMessage, type ChatMessage } from "../stores/chat";

const base = (): ChatMessage => ({ id: "a", role: "assistant", text: "Done.", status: "done" });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

it("replaces the checklist and shows not started, in progress, and completed", async () => {
  const first = reduceChatMessage(base(), {
    turnId: "t",
    kind: "todoList",
    items: [
      { id: "1", text: "Read the file", status: "pending" },
      { id: "2", text: "Edit the parser", status: "pending" },
    ],
  });
  const message = reduceChatMessage(first, {
    turnId: "t",
    kind: "todoList",
    items: [
      { id: "1", text: "Read the file", status: "completed" },
      { id: "2", text: "Edit the parser", status: "in_progress" },
      { id: "3", text: "Run tests", status: "pending" },
      { id: "4", text: "Skip notes", status: "skipped" },
    ],
  });
  expect(message.todos).toHaveLength(4);
  await act(async () => {
    root.render(createElement(AssistantReply, { m: message, sessionId: "s" }));
  });
  const list = host.querySelector("[data-testid='todo-list']");
  expect(list?.textContent).toContain("To-do");
  expect(list?.textContent).toContain("1/4");
  expect(list?.textContent).toContain("Not started");
  expect(list?.textContent).toContain("In progress");
  expect(list?.textContent).toContain("Completed");
  expect(list?.textContent).toContain("Skipped");
  expect(host.querySelector("[data-status='pending']")?.textContent).toContain("Run tests");
  expect(host.querySelector("[data-status='in_progress']")?.textContent).toContain("Edit the parser");
  expect(host.querySelector("[data-status='completed']")?.textContent).toContain("Read the file");
});
