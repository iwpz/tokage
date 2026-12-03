// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import i18n from "../../i18n";
import { DirectDelegationCard, useDirectDelegationFeed } from "./DirectDelegation";
import { delegationModels, useDirectDelegations, type DelegationBatch, type DelegationSelection } from "../../lib/directDelegation";
import { builtinDebugCatalog } from "../../lib/debugProvider";

const { invoke, dispatch, opus, codex } = vi.hoisted(() => ({
  invoke: vi.fn(), dispatch: vi.fn(),
  opus: { provider: "CLAUDE_CODE" as const, model: "opus" },
  codex: { provider: "CODEX_CLI" as const, model: "gpt-5.5" },
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...await original<typeof import("../../lib/ipc")>(), inTauri: true,
}));
vi.mock("../../lib/dispatch", () => ({ dispatchAsync: dispatch }));
vi.mock("../../lib/db", () => ({ flush: vi.fn(async () => {}) }));
vi.mock("../../lib/directDelegation", async (original) => ({
  ...await original<typeof import("../../lib/directDelegation")>(),
  useDelegationModels: () => [{ ref: opus, label: "Claude · Opus" }, { ref: codex, label: "Codex · GPT-5.5" }],
}));

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await i18n.changeLanguage("en");
  invoke.mockReset();
  dispatch.mockReset();
  useDirectDelegations.setState({ sessions: {} });
});

it("offers verified Antigravity models to a delegating agent using either supported sign-in", () => {
  const sample = builtinDebugCatalog().find((provider) => provider.id === "CODEX_CLI")!;
  const provider = { ...sample, id: "ANTIGRAVITY_CLI" as const, debugVirtual: false, authMethod: "Google account (ACP)" };
  expect(delegationModels([{ provider, models: sample.modelGroups }])).not.toHaveLength(0);
  expect(delegationModels([{ provider: { ...provider, authMethod: "Gemini API key" }, models: sample.modelGroups }])).not.toHaveLength(0);
  expect(delegationModels([{ provider: { ...provider, status: "UNKNOWN_AUTH" }, models: sample.modelGroups }])).toEqual([]);
});

it("renders two proposed tasks, runs only the edited selection, and forwards only on request", async () => {
  const task = { title: "Trace callback", scope: "src/auth", deliverable: "File and line", modelId: "CLAUDE_CODE:opus", reason: "" };
  const other = { ...task, title: "Check coverage" };
  const batch: DelegationBatch = {
    id: "batch", createdAt: 1, cwd: "/workspace", prompt: "Investigate sign-in", candidates: [opus, codex],
    tasks: [task, other], jobs: null, proposal: { id: "proposal", model: opus, status: "completed" },
  };
  let selections: DelegationSelection[] = [];
  invoke.mockImplementation(async (command, args) => {
    if (command === "list_delegations") return [batch];
    if (command !== "start_delegation") throw new Error(command);
    selections = args.input.selections;
    return { ...batch, jobs: selections.map((selection) => ({
      task: selection.task, attempts: [{ id: selection.attemptId, model: selection.model, status: "completed",
        finding: { conclusion: "Callback lacks timeout", evidence: ["src/auth.ts:84"], unconfirmed: [] } }],
    })) };
  });
  dispatch.mockResolvedValue("sent");
  const host = document.createElement("ol");
  const root = createRoot(host);
  function Feed() {
    const { batches } = useDirectDelegationFeed("session");
    return batches.map((batch) => <DirectDelegationCard key={batch.id} sessionId="session" batch={batch} />);
  }
  const button = (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label)!;
  try {
    await act(async () => root.render(<Feed />));
    expect(host.querySelectorAll("fieldset")).toHaveLength(2);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(["list_delegations"]);
    await act(async () => {
      const model = host.querySelector("select")!;
      model.value = "CODEX_CLI:gpt-5.5";
      model.dispatchEvent(new Event("change", { bubbles: true }));
      host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1].click();
    });
    await act(async () => button("Start selected tasks").click());
    expect(selections).toHaveLength(1);
    expect(selections[0]).toMatchObject({ index: 0, model: codex, task });
    expect(host.textContent).toContain("src/auth.ts:84");
    expect(dispatch).not.toHaveBeenCalled();
    expect(button("Send to main agent").disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    await act(async () => button("Send to main agent").click());
    expect(dispatch).toHaveBeenCalledWith("session", expect.stringContaining("Callback lacks timeout"), "direct", undefined, opus);
  } finally {
    await act(async () => root.unmount());
  }
});
