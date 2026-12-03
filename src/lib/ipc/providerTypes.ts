/** Provider / adapter wire types shared by IPC wrappers and browser mocks. */
// Mirrors docs/01 §8 ProviderStatus. Kept hand-written until specta bindings exist.
export type ProviderStatus =
  | "READY"
  | "NOT_INSTALLED"
  | "NEEDS_LOGIN"
  | "UNSUPPORTED_VERSION"
  | "UNKNOWN_AUTH"
  | "DEGRADED"
  | "MELTED";

/** Provider whitelist; mirrors `ProviderId` in src-tauri/src/providers.rs. */
export type ProviderId =
  | "CLAUDE_CODE"
  | "CODEX_CLI"
  | "CURSOR_CLI"
  | "ANTIGRAVITY_CLI"
  | "COPILOT_CLI"
  | "AIDER"
  | "OPENCODE"
  | "GROK_CLI"
  | "KIRO_CLI"
  | "QWEN_CODE"
  | "KIMI_CODE"
  | "QODER_CLI"
  | "AMP"
  | "CRUSH"
  | "GOOSE"
  | "CLINE"
  | "DROID"
  | "AUGGIE"
  | "MUSE_CODE"
  | "TRAE_CLI"
  | "REASONIX";

export type InstallKind =
  | "SCRIPT"
  | "POWERSHELL"
  | "CMD"
  | "HOMEBREW"
  | "MACPORTS"
  | "NPM"
  | "APT"
  | "DNF"
  | "YUM"
  | "APK"
  | "WINGET"
  | "PIPX"
  | "UV"
  | "SCOOP";

export interface InstallMethod {
  kind: InstallKind;
  command: string;
  recommended: boolean;
  /** Whether the tool the command relies on was found on PATH. */
  available: boolean;
  requires: string | null;
}

export interface ModelInfo {
  id: string;
  name: string;
}

/** One concrete id the CLI accepts, within a merged model group. */
export interface ModelVariant {
  id: string;
  effort: string | null;
  /** Context size the id names ("1m"); null is the model's default. */
  context: string | null;
  thinking: boolean;
  fast: boolean;
}

/** Catalog entries that differ only by effort / thinking / fast, merged for display. */
export interface ModelGroup {
  key: string;
  name: string;
  /** Ascending; "default" marks a variant whose id names no effort. Empty for single-mode models. */
  efforts: string[];
  defaultEffort: string | null;
  /** Ascending, "default" first. Empty when there is only one size. */
  contexts: string[];
  thinking: boolean;
  fast: boolean;
  /** Facts kept out of the name, for the info tooltip: context sizes ("1m"), "no-zdr", or a catalog tag. */
  tags: string[];
  /** Routing profiles for a CLI's own auto model (Copilot `--auto-tier`); empty otherwise. */
  tiers: string[];
  defaultTier: string | null;
  variants: ModelVariant[];
}

export type Billing = "SUBSCRIPTION" | "PAY_AS_YOU_GO" | "UNKNOWN";

export interface UsageWindow {
  windowMinutes: number;
  usedPercent: number;
  /** Unix seconds. */
  resetsAt: number | null;
}

export type UsageSourceType = "SESSION_LOG" | "CLI_OUTPUT" | "STATUSLINE_CACHE";

export interface UsageSnapshot {
  windows: UsageWindow[];
  details?: {
    plan: string;
    resetLabel: string | null;
    rows: { kind: "INCLUDED" | "AUTO" | "API" | "ON_DEMAND"; usedPercent: number | null; value: string }[];
  };
  /** When the CLI recorded the numbers (ISO 8601). */
  observedAt: string | null;
  source: UsageSourceType;
}

/** Identity-bound account usage. Vendor availability is separate from utilization. */
export interface AccountUsageSnapshot {
  available?: boolean;
  schema: number; scope: { provider: string; backend: string; endpoint: string | null; accountLabel: string | null; organization: string | null; workspace: string | null }; identityKey: string; identityGeneration: number; fetchedAt: number; validUntil: number; source: string;
  windows: { id: string; scope: string; period: string; windowMinutes: number | null; usedPercent: number | null; resetsAt: number | null }[];
  quantities: { id: string; unit: string; currency: string | null; used: string | null; limit: string | null; remaining: string | null }[];
  display: UsageSnapshot | null;
}
export interface AccountUsageResult {
  status: "NOT_REQUESTED" | "UNVERIFIED" | "LATEST" | "EXPIRED" | "FAILED" | "DISABLED" | "UNSUPPORTED" | "IDENTITY_UNKNOWN" | "IDENTITY_CHANGED" | "BACKOFF" | "CANCELLED";
  identityKey: string | null; identityGeneration: number | null; stateRevision?: number | null;
  sourceLogin?: { path: string; observedAt: number; status: "READY" | "NEEDS_LOGIN"; authMethod: string | null; account: Account | null } | null;
  latestSuccess: AccountUsageSnapshot | null; fromCache: boolean; attemptedAt: number; nextRetryAt: number | null;
  error: "AUTHENTICATION" | "RATE_LIMITED" | "REDIRECT" | "NETWORK" | "INVALID_DATA" | "NO_PERSONAL_QUOTA" | "TIMEOUT" | "IDENTITY" | "CANCELLED" | "PERSISTENCE" | null;
}
export interface UsageQueryCapability {
  backend?: string | null;
  method: "CLI" | "HTTP" | "NONE";
  state: "IDENTITY_REQUIRED" | "IDENTITY_PENDING" | "ADAPTER_PENDING" | "UNSUPPORTED";
  authentication: string;
}

export interface Account {
  billing: Billing;
  official: boolean;
  /** Custom endpoint without userinfo / query / fragment, token-like path segments masked; or a cloud name. */
  endpoint: string | null;
  plan: string | null;
  /** Live PAYG wallet from the CLI's `/status` (e.g. `¥29.55`), when available. */
  balance: string | null;
  usage: UsageSnapshot | null;
}

/** Where `models` came from: the CLI's own catalog, or aliases it documents. */
export type ModelsSource = "CLI" | "BUILTIN";

export type GuidanceCode =
  | "INSTALL"
  | "LOGIN"
  | "SET_API_KEY"
  | "ANTIGRAVITY_API_KEY_REQUIRED"
  | "VERIFY_EXECUTABLE"
  | "VERIFY_LOGIN"
  | "MODEL_VERIFICATION_REQUIRED"
  | "MODEL_VERIFICATION_EXPIRED"
  | "MODEL_VERIFICATION_CHANGED"
  | "MODEL_VERIFICATION_REJECTED"
  | "THIRD_PARTY_BACKEND"
  | "NO_MODELS"
  | "TIMEOUT"
  | "UNSUPPORTED_VERSION";

export interface Guidance {
  code: GuidanceCode;
  /** Copyable command; never executed by Tokage. */
  command: string | null;
}

export interface ModelVerification {
  state: "REQUIRED" | "VALID" | "EXPIRED" | "SOURCE_CHANGED" | "REJECTED";
  model: string | null;
  verifiedAt: number | null;
  expiresAt: number | null;
}

export interface CodexSource {
  login: "CHAT_GPT" | "API_KEY_CONFIGURED" | "SIGNED_IN" | "SIGNED_OUT" | "NOT_REQUIRED" | "UNKNOWN";
  gateway: { kind: "openAi" } | { kind: "custom"; provider: string | null; endpoint: string | null } | null;
}

export interface ProviderInfo {
  /** Older cached detections have no source proof. */
  cursorFamily?: "legacy" | "unified";
  codexSource?: CodexSource | null;
  id: ProviderId;
  name: string;
  executable: string;
  /** Shown by default; the rest of the whitelist is added by the user. */
  featured: boolean;
  status: ProviderStatus;
  version: string | null;
  path: string | null;
  authMethod: string | null;
  models: ModelInfo[];
  modelGroups: ModelGroup[];
  modelsSource: ModelsSource | null;
  account: Account | null;
  guidance: Guidance[];
  modelVerification?: ModelVerification | null;
  installMethods: InstallMethod[];
  /** Flags Tokage adds to pass workspace trust (`<workspace>` = project path); empty if none. */
  trustArgs: string[];
  /** Tokage can run conversation turns on this CLI (it has a headless adapter). */
  chat: boolean;
  /** The adapter's capability bits and tested versions; null when `chat` is false. */
  adapter: AdapterInfo | null;
  /** How Direct mode is restricted on this CLI until approvals exist (docs/11 §4.2). */
  directLimit: DirectLimit | null;
  /** Catalog identity whose execution is handled by the Debug Provider. */
  debugVirtual?: boolean;
  usageQuery?: UsageQueryCapability;
}

/**
 * `CODEX_READ_ONLY`: Codex `exec` can't ask before commands, so Direct runs read-only.
 * `CURSOR_UNSAFE_PERMISSIONS`: Cursor's config would run commands unasked; Direct is refused.
 */
export type DirectLimit =
  | { code: "CODEX_READ_ONLY" }
  | { code: "CURSOR_UNSAFE_PERMISSIONS"; detail: string[] };

/** Mirrors `Caps` in src-tauri/src/chat/adapter.rs (docs/01 §5, docs/11 §4.1). */
export type AdapterCap =
  | "STRUCTURED_OUTPUT"
  | "RESUME"
  | "MODEL_SELECT"
  | "READ_ONLY_MODE"
  | "WRITE_SCOPE"
  | "COMPACT_HEADLESS"
  | "COMPACT_PTY"
  | "USAGE_QUERY"
  | "NATIVE_SESSIONS"
  | "NATIVE_FORK"
  | "APPROVAL_CALLBACK"
  | "TOOL_RULES"
  | "DENIAL_EVENT"
  | "SHELL_WRAP"
  | "OS_SANDBOX"
  | "OWN_SANDBOX"
  | "NATIVE_WORKSPACE_SANDBOX";

export interface AdapterInfo {
  caps: AdapterCap[];
  /** Tested version range, e.g. ">= 2.1.288, < 3". */
  versions: string;
  /** Version the adapter's recorded sample comes from. */
  tested: string;
}
