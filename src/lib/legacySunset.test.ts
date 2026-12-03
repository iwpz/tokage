import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createRuntimePlan: vi.fn(),
  loadPlan: vi.fn(),
  createSession: vi.fn(() => "fresh-run"),
  planTurn: vi.fn(() => ({ ref: { provider: "openai", model: "gpt" }, variant: { id: "gpt" } })),
}));

vi.mock("./ipc", async () => ({
  ...(await vi.importActual<typeof import("./ipc")>("./ipc")),
  inTauri: true,
  loadPlan: mocks.loadPlan,
}));
vi.mock("./runtimeDispatch", () => ({ createRuntimePlan: mocks.createRuntimePlan }));
vi.mock("./turn", () => ({ planTurn: mocks.planTurn }));
vi.mock("../stores/settings", () => ({
  useSettings: { getState: () => ({ debugProvider: { output: "off" } }) },
}));
vi.mock("../stores/execution", () => ({
  useExecution: { getState: () => ({ pipelines: {} }) },
}));
vi.mock("../stores/runtime", () => ({
  useRuntime: { getState: () => ({ runs: {} }) },
}));
vi.mock("../stores/projects", () => ({
  sessionCwd: () => "/repo",
  useProjects: {
    getState: () => ({
      projects: [
        {
          id: "p1",
          trusted: true,
          path: "/repo",
          sessions: [{ id: "legacy-session", title: "old", worktree: undefined }],
        },
      ],
      createSession: mocks.createSession,
    }),
  },
}));
vi.mock("../stores/chat", () => {
  const state = {
    conversations: {
      "legacy-session": { messages: [{ role: "user", text: "Ship the feature" }], thread: null },
    },
    setLockedModel: vi.fn(),
  };
  return {
    useChat: Object.assign((sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state), {
      getState: () => state,
      setState: (fn: (s: typeof state) => Partial<typeof state>) => Object.assign(state, fn(state)),
    }),
  };
});

import { startRuntimeFromPlan, upgradeSessionToRuntime } from "./legacySunset";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createSession.mockReturnValue("fresh-run");
  mocks.createRuntimePlan.mockResolvedValue(undefined);
  mocks.loadPlan.mockResolvedValue({
    spec: { goal: "Ship the feature" },
    tasks: [{ id: "T1", title: "One", goal: "Do it", depends_on: [], write_scope: [], domain: "general" }],
  });
});

it("starts shared runtime under a fresh session id linked to the legacy source", async () => {
  const id = await startRuntimeFromPlan("legacy-session", {
    spec: { goal: "Ship the feature" },
    tasks: [{ id: "T1", title: "One", goal: "Do it", depends_on: [], write_scope: [], domain: "general" }],
  } as never);
  expect(id).toBe("fresh-run");
  expect(mocks.createSession).toHaveBeenCalledWith("p1", "Ship the feature", undefined);
  expect(mocks.createRuntimePlan).toHaveBeenCalledWith(
    "fresh-run",
    "/repo",
    "Ship the feature",
    expect.anything(),
    false,
    expect.objectContaining({ tasks: [expect.objectContaining({ id: "T1" })] }),
  );
});

it("upgradeSessionToRuntime loads the on-disk plan then opens a fresh run", async () => {
  await expect(upgradeSessionToRuntime("legacy-session")).resolves.toBe("fresh-run");
  expect(mocks.loadPlan).toHaveBeenCalledWith("/repo", "legacy-session");
  expect(mocks.createRuntimePlan.mock.calls[0][0]).toBe("fresh-run");
});
