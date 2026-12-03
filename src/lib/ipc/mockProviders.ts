import type {
  AdapterCap,
  AdapterInfo,
  ModelGroup,
  ModelInfo,
  ProviderId,
  ProviderInfo,
} from "./providerTypes";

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
