/** Browser mock catalog and scripted fallbacks. Desktop builds do not use these results. */

import i18n from "../../i18n";
import { demoFile, demoFixture, demoPlan, demoReport, demoScript } from "../demoScript";
import mockPlanMarkdown from "../../../src-tauri/resources/debug/plan.md?raw";
import { inTauri } from "./transport";
import type { ChatEndedEvent, ChatEvent, ChatEventKind, ChatRequest, FailureEvidence, Plan, ProviderDetected, ProviderMeltedEvent, ProviderRecoveredEvent, RepairDecision, RepairStep } from "./types";
import type { AdapterCap, AdapterInfo, ModelGroup, ModelInfo, ProviderId, ProviderInfo } from "./providerTypes";

type MockProvider = Omit<ProviderInfo, "modelGroups" | "account" | "trustArgs" | "chat" | "adapter" | "directLimit"> &
  Partial<Pick<ProviderInfo, "modelGroups" | "account" | "trustArgs">>;

/** Mirrors the adapter registry in src-tauri/src/chat/adapter.rs. */
const BASE_CAPS: AdapterCap[] = ["STRUCTURED_OUTPUT", "RESUME", "MODEL_SELECT", "READ_ONLY_MODE"];
const MOCK_ADAPTERS: Partial<Record<ProviderId, AdapterInfo>> = {
  CLAUDE_CODE: { caps: [...BASE_CAPS, "NATIVE_FORK", "TOOL_RULES"], versions: ">= 2.1.288, < 3", tested: "2.1.288" },
  CODEX_CLI: { caps: [...BASE_CAPS, "OWN_SANDBOX", "NATIVE_WORKSPACE_SANDBOX"], versions: ">= 0.160.0, < 1", tested: "0.160.0" },
  CURSOR_CLI: { caps: [...BASE_CAPS, "DENIAL_EVENT"], versions: ">= 2026.10.01", tested: "2026.10.01" },
  COPILOT_CLI: { caps: [...BASE_CAPS, "TOOL_RULES"], versions: ">= 1.0.91, < 2", tested: "1.0.91" },
  ANTIGRAVITY_CLI: { caps: [...BASE_CAPS, "TOOL_RULES", "DENIAL_EVENT", "OS_SANDBOX", "SHELL_WRAP"], versions: ">= 1.0.0, < 3", tested: "1.14.0" },
  AIDER: { caps: ["MODEL_SELECT", "READ_ONLY_MODE", "RESUME", "OS_SANDBOX"], versions: ">= 0.50.0, < 2", tested: "0.72.0" },
  OPENCODE: { caps: [...BASE_CAPS, "TOOL_RULES", "DENIAL_EVENT", "OS_SANDBOX", "SHELL_WRAP"], versions: ">= 0.1.0, < 2", tested: "0.8.4" },
  REASONIX: {
    caps: [...BASE_CAPS, "NATIVE_FORK", "TOOL_RULES", "DENIAL_EVENT", "OS_SANDBOX", "SHELL_WRAP", "NATIVE_SESSIONS"],
    versions: ">= 1.0.0",
    tested: "2.31.0",
  },
};

/** Mirrors `trust_args` in src-tauri/src/providers.rs. */
const MOCK_TRUST: Partial<Record<ProviderId, string[]>> = {
  CLAUDE_CODE: ["--add-dir", "<workspace>"],
  CODEX_CLI: ["--skip-git-repo-check"],
  CURSOR_CLI: ["--trust", "--workspace", "<workspace>"],
  COPILOT_CLI: ["--add-dir", "<workspace>"],
  ANTIGRAVITY_CLI: ["--workspace", "<workspace>"],
  OPENCODE: ["--workspace", "<workspace>"],
};

const single = (m: ModelInfo, efforts: string[] = [], fast = false): ModelGroup => ({
  key: m.id,
  name: m.name,
  efforts,
  defaultEffort: efforts[1] ?? null,
  contexts: [],
  thinking: false,
  fast,
  tags: [],
  tiers: [],
  defaultTier: null,
  variants: [{ id: m.id, effort: null, context: null, thinking: false, fast: false }],
});

const MOCK_RAW: MockProvider[] = [
  {
    id: "CLAUDE_CODE",
    name: "Claude Code",
    executable: "claude",
    featured: true,
    status: "READY",
    version: "2.1.0",
    path: "/opt/homebrew/bin/claude",
    installMethods: [
      { kind: "SCRIPT", command: "curl -fsSL https://claude.ai/install.sh | bash", recommended: true, available: true, requires: null },
      { kind: "HOMEBREW", command: "brew install --cask claude-code", recommended: false, available: true, requires: null },
      { kind: "NPM", command: "npm install -g @anthropic-ai/claude-code", recommended: false, available: true, requires: "Node.js 22+" },
    ],
    authMethod: "oauth_token",
    account: { billing: "PAY_AS_YOU_GO", official: false, endpoint: "https://relay.example.org/v1/***", plan: null, balance: null, usage: null },
    models: ["fable", "opus", "opus[1m]", "sonnet", "sonnet[1m]", "haiku"].map((id) => ({
      id,
      name: id[0].toUpperCase() + id.slice(1).replace("[1m]", " 1M"),
    })),
    modelGroups: [
      single({ id: "fable", name: "Fable" }),
      ...["opus", "sonnet"].map((k) => ({
        ...single({ id: k, name: k[0].toUpperCase() + k.slice(1) }),
        contexts: ["default", "1m"],
        variants: [
          { id: k, effort: null, context: null, thinking: false, fast: false },
          { id: `${k}[1m]`, effort: null, context: "1m", thinking: false, fast: false },
        ],
      })),
      single({ id: "haiku", name: "Haiku" }),
    ],
    modelsSource: "BUILTIN",
    guidance: [],
  },
  {
    id: "CODEX_CLI",
    name: "Codex CLI",
    executable: "codex",
    featured: true,
    status: "READY",
    version: "0.160.0",
    path: "/opt/homebrew/bin/codex",
    installMethods: [
      { kind: "SCRIPT", command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh", recommended: true, available: true, requires: null },
      { kind: "HOMEBREW", command: "brew install --cask codex", recommended: false, available: true, requires: null },
      { kind: "NPM", command: "npm install -g @openai/codex", recommended: false, available: true, requires: null },
    ],
    authMethod: "ChatGPT",
    account: {
      billing: "SUBSCRIPTION",
      official: true,
      endpoint: null,
      plan: "plus",
      balance: null,
      usage: {
        windows: [
          { windowMinutes: 300, usedPercent: 24, resetsAt: Math.floor(Date.now() / 1000) + 2 * 3600 },
          { windowMinutes: 10080, usedPercent: 86, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 },
        ],
        observedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
        source: "SESSION_LOG",
      },
    },
    models: [
      { id: "gpt-6.1-sol", name: "GPT-6.1-Sol" },
      { id: "gpt-6-luna", name: "GPT-6-Luna" },
    ],
    modelGroups: [
      single({ id: "gpt-6.1-sol", name: "GPT-6.1-Sol" }, ["low", "medium", "high", "xhigh", "max", "ultra"], true),
      single({ id: "gpt-6-luna", name: "GPT-6-Luna" }, ["low", "medium", "high", "xhigh", "max"], true),
    ],
    modelsSource: "CLI",
    guidance: [],
  },
  {
    id: "ANTIGRAVITY_CLI",
    name: "Antigravity CLI",
    executable: "agy",
    featured: true,
    status: "READY",
    version: "1.2.16",
    path: "/Users/me/.local/bin/agy",
    authMethod: "Gemini API key",
    account: { billing: "PAY_AS_YOU_GO", official: true, endpoint: null, plan: null, balance: null, usage: null },
    models: [
      { id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
      { id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
      { id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)" },
    ],
    modelGroups: [
      {
        key: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        efforts: ["low", "high"],
        defaultEffort: null,
        contexts: [],
        thinking: false,
        fast: false,
        tags: [],
        tiers: [],
        defaultTier: null,
        variants: [
          { id: "gemini-3.8-flash-low", effort: "low", context: null, thinking: false, fast: false },
          { id: "gemini-3.8-flash-high", effort: "high", context: null, thinking: false, fast: false },
        ],
      },
      single({ id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)" }),
    ],
    modelsSource: "CLI",
    guidance: [],
    installMethods: [
      { kind: "SCRIPT", command: "curl -fsSL https://antigravity.google/cli/install.sh | bash", recommended: true, available: true, requires: null },
    ],
  },
  {
    id: "AIDER",
    name: "Aider",
    executable: "aider",
    featured: false,
    status: "NOT_INSTALLED",
    version: null,
    path: null,
    installMethods: [
      { kind: "SCRIPT", command: "curl -LsSf https://aider.chat/install.sh | sh", recommended: true, available: true, requires: null },
      { kind: "HOMEBREW", command: "brew install aider", recommended: false, available: true, requires: null },
      { kind: "UV", command: "uv tool install --force --python python3.12 --with pip aider-chat@latest", recommended: false, available: false, requires: null },
      { kind: "PIPX", command: "pipx install aider-chat", recommended: false, available: false, requires: null },
    ],
    authMethod: null,
    models: [],
    modelsSource: null,
    guidance: [{ code: "INSTALL", command: null }],
  },
];

// Browser preview only: Cursor with Auto, own-pool (Grok) and third-party models.
const cursorVariants = (base: string, efforts: string[], fastFor: string[]) =>
  efforts.flatMap((e) =>
    [false, true]
      .filter((f) => !f || fastFor.includes(e))
      .map((fast) => ({ id: `${base}-${e}${fast ? "-fast" : ""}`, effort: e, context: null, thinking: false, fast })),
  );
MOCK_RAW.push({
  id: "CURSOR_CLI",
  name: "Cursor CLI",
  executable: "cursor-agent",
  featured: true,
  status: "READY",
  version: "2026.09.30",
  path: "/Users/me/.local/bin/cursor-agent",
  authMethod: "Cursor account",
  installMethods: [],
  models: [],
  modelGroups: [
    single({ id: "auto", name: "Auto" }),
    {
      key: "cursor-grok-4.6",
      name: "Grok 4.6",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: null,
      contexts: [],
      thinking: false,
      fast: true,
      tags: [],
      tiers: [],
      defaultTier: null,
      variants: cursorVariants("cursor-grok-4.6", ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh"]),
    },
    {
      key: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: null,
      contexts: [],
      thinking: false,
      fast: true,
      tags: ["1m"],
      tiers: [],
      defaultTier: null,
      variants: cursorVariants("claude-opus-5-5", ["low", "medium", "high", "xhigh", "max"], ["low", "max"]),
    },
    {
      key: "claude-fable-5",
      name: "Claude Fable 5",
      efforts: ["low", "high"],
      defaultEffort: null,
      contexts: [],
      thinking: false,
      fast: false,
      tags: ["no-zdr", "1m"],
      tiers: [],
      defaultTier: null,
      variants: cursorVariants("claude-fable-5", ["low", "high"], []),
    },
    single({ id: "gpt-5.2", name: "GPT-5.2" }),
  ],
  modelsSource: "CLI",
  guidance: [],
});

// Browser preview only: a few not-installed whitelist entries so the "Add CLI" picker has content.
const notInstalled = (id: ProviderId, name: string, executable: string, featured = false): MockProvider => ({
  id,
  name,
  executable,
  featured,
  status: "NOT_INSTALLED",
  version: null,
  path: null,
  authMethod: null,
  models: [],
  modelsSource: null,
  guidance: [{ code: "INSTALL", command: null }],
  installMethods: [],
});
MOCK_RAW.push(
  notInstalled("COPILOT_CLI", "GitHub Copilot CLI", "copilot"),
  notInstalled("OPENCODE", "OpenCode", "opencode", true),
  notInstalled("REASONIX", "Reasonix", "reasonix"),
  notInstalled("GROK_CLI", "Grok Build", "grok"),
  notInstalled("KIMI_CODE", "Kimi Code", "kimi"),
);

export const MOCK_PROVIDERS: ProviderInfo[] = MOCK_RAW.map((p) => ({
  ...p,
  account: p.account ?? null,
  modelGroups: p.modelGroups ?? p.models.map((m) => single(m)),
  trustArgs: p.trustArgs ?? MOCK_TRUST[p.id] ?? [],
  chat: p.id in MOCK_ADAPTERS,
  adapter: MOCK_ADAPTERS[p.id] ?? null,
  directLimit: p.id === "CODEX_CLI" ? { code: "CODEX_READ_ONLY" } : null,
}));

/** Browser stand-in for the `provider-detected` listener. */
export const mockDetectedSlot: { current: ((e: ProviderDetected) => void) | null } = { current: null };

export const mockTimers = new Map<string, number>();

export const mockListeners = new Set<(e: ChatEvent) => void>();

export const mockEndedListeners = new Set<(e: ChatEndedEvent) => void>();

/** Test/browser helper: emit a synthetic `chat-ended` to mock listeners. */
export function emitMockChatEnded(event: ChatEndedEvent): void {
  mockEndedListeners.forEach((fn) => fn(event));
}

export function seedDemoBrowserFiles(cwd: string): void {
  if (inTauri) return;
  for (const [path, content] of Object.entries(demoFixture.initialFiles)) MOCK_FILES[`${cwd}/${path}`] = content;
}

export const browserDemoPlans = new Map<string, Plan>();

export const MOCK_FILES: Record<string, string> = {
  "m.py": "def add(a, b):\n    return a + b\n",
  "test_m.py": "from m import add\n\n\ndef test_add():\n    assert add(2, 3) == 5\n",
};

export function mockTurn(r: ChatRequest): ChatEventKind[] {
  if (r.debug?.output === "mock") {
    const route: ChatEventKind = { kind: "debugRoute", output: "mock", requestedProvider: r.provider, requestedModel: r.model, actualProvider: "DEBUG_PROVIDER", actualModel: "mock", workdir: r.cwd };
    const output: ChatEventKind[] = [route, { kind: "thread", id: `tokage-debug:${JSON.stringify(["mock", r.provider, r.model, r.turnId])}` }, { kind: "model", name: "mock" }];
    if (r.debug.scenario === "error" && (!r.debug.demo || r.taskCode === "T3") && r.mode !== "plan" && r.role !== "PLANNER") return [...output, { kind: "error", message: r.debug.demo ? demoScript(r.debug.demoLanguage ?? "en").failure : "Debug Provider: scripted execution failure" }];
    const file = r.writeScope?.map(p => p.endsWith("/**") ? p.slice(0, -3) : p).find((p) => !p.includes("*") && !p.includes("?") && !p.includes("..") && !p.startsWith("/"));
    if (file && r.role !== "PLANNER" && r.role !== "REVIEWER" && r.mode !== "plan") {
      const text = (r.debug.demo ? demoFile(file, r.debug.demoLanguage ?? "en", r.phase === "REPAIR", r.debug.scenario) : undefined) ?? `export const debugResult = '${r.phase === "REPAIR" ? "repaired" : "success"}';\n`;
      MOCK_FILES[`${r.cwd}/${file}`] = text;
      output.push({ kind: "toolStart", id: "mock-edit", tool: "edit", title: file, detail: r.debug.demo ? demoScript(r.debug.demoLanguage ?? "en").working : "Simulated edit" }, { kind: "toolEnd", id: "mock-edit", ok: true, output: null }, { kind: "fileChange", toolId: "mock-edit", path: file, absPath: `${r.cwd}/${file}`, previewPath: null, change: "added", diff: `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${text}`, additions: 1, deletions: 0 });
    }
    const reply = r.debug.demo ? (r.mode === "plan" || r.role === "PLANNER" ? demoPlan(r.debug.demoLanguage ?? "en").rawMarkdown : demoReport(r.debug.demoLanguage ?? "en", r.taskCode)) : r.mode === "plan" ? mockPlanMarkdown : r.taskId != null || r.timeoutTier === "AGENT"
      ? "### What was completed\nScripted task completed.\n### Deviations from contracts\nNone\n### Hints for downstream\nUse the debug result.\n### Self-check against acceptance criteria\n- Simulated acceptance passed.\n### Defects found\nNone\n"
      : r.debug.mockReply || "Debug Provider returned a scripted response. No model API was called.";
    const chars = [...reply];
    for (let i = 0; i < chars.length; i += 32) output.push({ kind: "text", text: chars.slice(i, i + 32).join("") });
    output.push({ kind: "done", inputTokens: 0, outputTokens: 0, apiCalls: 0, contextTokens: 0, costUsd: 0, premiumRequests: 0, source: "STRUCTURED" });
    return output;
  }
  const words = (s: string) => s.split(/(\s+)/).filter(Boolean);
  const think = "The user wants the bug in `m.py` fixed. `add` returns `a - b`; it should return the sum. I'll fix it and add a test.";
  const reply =
    r.mode === "plan"
      ? `## Plan\n\n1. **Fix** \`add\` in \`m.py\` to return \`a + b\`.\n2. **Test**: add \`test_m.py\`.\n\n| Task | Domain | Depends on |\n| --- | --- | --- |\n| T1 | backend | – |\n| T2 | testing | T1 |\n\n> Request: ${r.prompt}`
      : "Fixed `add` in `m.py` (it subtracted) and added a regression test.\n\n```python\ndef add(a, b):\n    return a + b\n```\n\n- Ran `python3 -m pytest`: **1 passed**";
  const out: ChatEventKind[] = [
    { kind: "thread", id: `mock-${r.turnId}` },
    { kind: "model", name: r.model },
    ...words(think).map((text) => ({ kind: "reasoning" as const, text })),
    { kind: "toolStart", id: "t1", tool: "read", title: "m.py", detail: null },
    { kind: "toolEnd", id: "t1", ok: true, output: "def add(a, b):\n    return a - b" },
    { kind: "toolStart", id: "t2", tool: "command", title: "git status --short", detail: "Check the working tree" },
    { kind: "toolEnd", id: "t2", ok: true, output: "" },
  ];
  if (r.mode === "direct") {
    out.push(
      { kind: "toolStart", id: "t3", tool: "edit", title: "m.py, test_m.py", detail: null },
      { kind: "toolEnd", id: "t3", ok: true, output: null },
      {
        kind: "fileChange",
        toolId: "t3",
        path: "m.py",
        absPath: `${r.cwd}/m.py`,
        previewPath: null,
        change: "modified",
        diff: "--- a/m.py\n+++ b/m.py\n@@ -1,2 +1,2 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n",
        additions: 1,
        deletions: 1,
      },
      {
        kind: "fileChange",
        toolId: "t3",
        path: "test_m.py",
        absPath: `${r.cwd}/test_m.py`,
        previewPath: null,
        change: "added",
        diff: "--- /dev/null\n+++ b/test_m.py\n@@ -0,0 +1,5 @@\n+from m import add\n+\n+\n+def test_add():\n+    assert add(2, 3) == 5\n",
        additions: 5,
        deletions: 0,
      },
      { kind: "toolStart", id: "t4", tool: "command", title: "python3 -m pytest -q", detail: null },
      { kind: "toolEnd", id: "t4", ok: true, output: "1 passed in 0.01s" },
    );
  }
  out.push(...words(reply).map((text) => ({ kind: "text" as const, text })));
  out.push({
    kind: "done",
    inputTokens: 12840,
    outputTokens: 412,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    apiCalls: 1,
    contextTokens: 12840,
    costUsd: null,
    premiumRequests: null,
    source: "STRUCTURED",
  });
  return out;
}

/** Local ladder mirror for mock / browser (matches Rust `decide_repair_action`). */
export function mockDecideRepairAction(
  currentStep: RepairStep,
  currentAttemptId: string,
  currentModel: string,
  provider: string,
  evidence: FailureEvidence,
  isProviderMelted: boolean,
): [RepairStep, RepairDecision] {
  const evidenceMd = evidence.outputTail || "";
  if (isProviderMelted && (currentStep === "INITIAL" || currentStep === "IN_WINDOW_REPAIR")) {
    return [
      "REASSIGNED",
      { tryReassign: { excludeModels: [currentModel], evidence: evidenceMd } },
    ];
  }
  if (currentStep === "INITIAL") {
    return [
      "IN_WINDOW_REPAIR",
      { tryInWindowRepair: { attemptId: currentAttemptId, evidence: evidenceMd } },
    ];
  }
  if (currentStep === "IN_WINDOW_REPAIR") {
    return [
      "REASSIGNED",
      { tryReassign: { excludeModels: [currentModel], evidence: evidenceMd } },
    ];
  }
  return [
    "BLOCKED",
    {
      markBlocked: {
        terminalResumeCommand: `${provider} --resume ${currentAttemptId}`,
        reason: i18n.t("mock.repair.ladderExhausted"),
      },
    },
  ];
}

export const mockMeltListeners = new Set<(e: ProviderMeltedEvent) => void>();

export const mockRecoverListeners = new Set<(e: ProviderRecoveredEvent) => void>();

/** Test/browser helper for melt events. */
export function emitMockProviderMelted(event: ProviderMeltedEvent): void {
  mockMeltListeners.forEach((fn) => fn(event));
}

/** Test/browser helper for recover events. */
export function emitMockProviderRecovered(event: ProviderRecoveredEvent): void {
  mockRecoverListeners.forEach((fn) => fn(event));
}
