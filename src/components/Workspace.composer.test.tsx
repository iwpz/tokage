// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { builtinDebugCatalog } from "../lib/debugProvider";
import { updateComposerDraft } from "../lib/composerDraft";
import { useAuth } from "../stores/auth";
import { useChat } from "../stores/chat";
import { useExecution } from "../stores/execution";
import { useProjects } from "../stores/projects";
import { useProviders } from "../stores/providers";
import { useSettings } from "../stores/settings";
import { Workspace } from "./Workspace";

const codex = builtinDebugCatalog().find(p => p.id === "CODEX_CLI")!;
const cursor = { ...codex, id: "CURSOR_CLI" as const, directLimit: { code: "CURSOR_UNSAFE_PERMISSIONS" as const, detail: [] } };
const model = { provider: codex.id, model: codex.modelGroups[0].key };
let host: HTMLDivElement;
let root: Root;
const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
const click = async (element: HTMLElement) => { await act(async () => element.click()); };
const render = async () => { await act(async () => root.render(<Workspace />)); };

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await i18n.changeLanguage("en");
  useProjects.setState({
    projects: [{ id: "p", name: "Project", path: "/tmp/project", expanded: true, trusted: true,
      sessions: [{ id: "s", title: "Session", state: "draft", updatedAt: 1 }] }],
    activeProjectId: "p", activeSessionId: "s",
  });
  useSettings.setState({ requestMode: "direct", rememberMode: false, providerEnabled: {}, providerTrust: {},
    modelChannelAccess: {}, blockedModels: [], contextMode: "off" });
  useProviders.setState({ providers: [
    { ...codex, adapter: { ...codex.adapter!, caps: ["NATIVE_WORKSPACE_SANDBOX"] } }, cursor,
  ] });
  useChat.setState({ conversations: { s: { messages: [], thread: null, directModel: model } } });
  useAuth.setState({ sessionModes: {}, fullAutoGrants: {} });
  updateComposerDraft("chat:s", "");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("keeps explanations inside their controls and shows the effective Codex permission", async () => {
  updateComposerDraft("chat:s", "Plan this change");
  await render();
  const mode = button('button[aria-label="Current mode: Chat mode"]');
  const picker = button('button[aria-haspopup="tree"]');
  expect(picker.textContent).toContain("Read-only");
  expect(host.textContent).not.toContain("Cursor CLI cannot");
  expect(host.textContent).not.toContain("Talk to one agent");
  await click(picker);
  expect(host.textContent).toContain("Cursor CLI cannot");
  expect(host.textContent).toContain(i18n.t("workspace.direct.routing.manual"));
  await click(picker);
  await act(async () => useAuth.getState().grantFullAuto("s", "session"));
  expect(picker.textContent).toContain(i18n.t("settings.security.modes.full_auto"));
  expect(picker.textContent).not.toContain("Read-only");
  await click(mode);
  const orchestration = [...host.querySelectorAll<HTMLButtonElement>("[aria-pressed]")].find(b => b.textContent?.includes("Orchestration mode"))!;
  expect(host.textContent).toContain("Talk to one agent");
  await click(orchestration);
  expect(useSettings.getState().lastMode).toBe("plan");
  await click(button('button[aria-label="Current mode: Orchestration mode"]'));
  const strategy = host.querySelector("select")!;
  await act(async () => { strategy.value = "fixed"; strategy.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(useSettings.getState().lastMode).toBe("fixed");
  expect(button('button[aria-label="Current mode: Orchestration mode"]')).toBeTruthy();
  await act(async () => root.render(null)); await render();
  expect(host.querySelector("textarea")?.value).toBe("Plan this change");
  await click(button('button[aria-label="Current mode: Orchestration mode"]'));
  expect(host.querySelector("select")?.value).toBe("fixed");
});

it("offers one repair action for a missing session model and keeps the draft through a settings visit", async () => {
  useChat.setState({ conversations: { s: { messages: [], thread: null, directModel: { ...model, model: "retired" } } } });
  updateComposerDraft("chat:s", "My unsent message");
  await render();
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(button('button[aria-label="Send"]').disabled).toBe(true);
  await click(button('[role="alert"] button'));
  expect(button('button[aria-haspopup="tree"]').getAttribute("aria-expanded")).toBe("true");
  await act(async () => useProviders.setState({ providers: [] }));
  expect(button('[role="alert"] button').textContent).toBe("Configure CLI");
  await click(button('[role="alert"] button'));
  await act(async () => root.render(null));
  await render();
  expect(host.querySelector("textarea")?.value).toBe("My unsent message");
  await act(async () => {
    useProviders.setState({ providers: [codex] });
    useChat.getState().setDirectModel("s", model);
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button('button[aria-label="Send"]').disabled).toBe(false);
});

it("keeps queued messages folded, editable and retrievable beside the draft", async () => {
  updateComposerDraft("chat:s", "Draft");
  useChat.getState().enqueue("s", "First", "direct");
  useChat.getState().enqueue("s", "Second", "direct");
  await render();
  const panel = host.querySelector<HTMLElement>('section[aria-label="Queued messages"]')!;
  const toggle = button(`button[aria-controls="${panel.id}"]`);
  expect(panel.hidden).toBe(true);
  expect(toggle.textContent).toContain("2 queued");
  await click(toggle);
  await click(button('button[aria-label="Edit"]'));
  expect(panel.querySelector("textarea")?.value).toBe("First");
  await click(toggle);
  await click(toggle);
  await click([...panel.querySelectorAll("button")].find(b => b.textContent === "Save")!);
  await click(button('button[aria-label="Withdraw to the composer"]'));
  expect(toggle.textContent).toContain("1 queued");
  expect(host.querySelector("textarea")?.value).toBe("Draft\n\nFirst");
  await click(button('button[aria-label="Delete"]'));
  expect(host.querySelector('section[aria-label="Queued messages"]')).toBeNull();
});

it("preserves the last queued message and surfaces a send-now failure outside the closed queue", async () => {
  const cancel = vi.spyOn(useChat.getState(), "cancel").mockRejectedValueOnce(new Error("Could not stop the running turn"));
  try {
    useChat.setState({ conversations: { s: {
      thread: null, directModel: model, messages: [{ id: "turn", role: "assistant", text: "", status: "streaming" }],
    } } });
    useChat.getState().enqueue("s", "Keep this message", "direct");
    await render();
    const toggle = [...host.querySelectorAll("button")].find(b => b.textContent === "1 queued")!;
    await click(toggle);
    await click(button('button[aria-label^="Send now"]'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not stop the running turn");
    expect(useChat.getState().conversations.s.queue?.map(item => item.text)).toEqual(["Keep this message"]);
  } finally { cancel.mockRestore(); }
});

it("uses Enter to send, ⌘↵ to queue, and turns the send control into Stop while streaming", async () => {
  updateComposerDraft("chat:s", "Hello");
  await render();
  const area = host.querySelector("textarea")!;
  expect(button('button[aria-label="Send"]').title).toContain("↵");
  expect(button('button[aria-label="Send"]').title).toContain("⌘↵");
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  });
  expect(useChat.getState().conversations.s.queue?.map(item => item.text)).toEqual(["Hello"]);
  expect(area.value).toBe("");

  useChat.setState({ conversations: { s: {
    thread: null, directModel: model, queue: [],
    messages: [{ id: "turn", role: "assistant", text: "", status: "streaming" }],
  } } });
  await render();
  const cancel = vi.spyOn(useChat.getState(), "cancel").mockResolvedValue();
  try {
    expect(button('button[aria-label="Stop"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="Send"]')).toBeNull();
    await click(button('button[aria-label="Stop"]'));
    expect(cancel).toHaveBeenCalledWith("s");
  } finally { cancel.mockRestore(); }
});

it("shows Pause orchestration on an empty composer while the pipeline is running", async () => {
  updateComposerDraft("chat:s", "");
  useExecution.setState({
    pipelines: {
      s: {
        sessionId: "s",
        status: "RUNNING",
        tasks: [{
          id: "t1", domain: "code", title: "Task", goal: "Do it", depends_on: [], contracts: [],
          write_scope: [], deliverables: [], acceptance: { commands: [], criteria: [] },
          size: "S", difficulty: 1,
        }],
        taskStates: { t1: "RUNNING" },
        taskLogs: {},
        startedAt: 1,
      },
    },
  });
  const pause = vi.spyOn(useExecution.getState(), "pauseExecution");
  try {
    await render();
    expect(button('button[aria-label="Pause orchestration"]')).toBeTruthy();
    await click(button('button[aria-label="Pause orchestration"]'));
    expect(pause).toHaveBeenCalledWith("s");
    expect(useExecution.getState().pipelines.s.status).toBe("PAUSED");
  } finally {
    pause.mockRestore();
    useExecution.setState({ pipelines: {} });
  }
});
