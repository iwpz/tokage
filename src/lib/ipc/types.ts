/** Wire types shared by IPC wrappers. Provider catalog types live in `providerTypes.ts`. */

import type { DebugProviderConfig, DebugRoute } from "../debugProviderTypes";
import type { ProviderId, ProviderInfo, ProviderStatus } from "./providerTypes";

export type {
  ProviderStatus,
  ProviderId,
  InstallKind,
  InstallMethod,
  ModelInfo,
  ModelVariant,
  ModelGroup,
  Billing,
  UsageWindow,
  UsageSourceType,
  UsageSnapshot,
  AccountUsageSnapshot,
  AccountUsageResult,
  UsageQueryCapability,
  Account,
  ModelsSource,
  GuidanceCode,
  Guidance,
  ModelVerification,
  ProviderInfo,
  DirectLimit,
  AdapterCap,
  AdapterInfo,
} from "./providerTypes";

export interface ProviderDetected {
  scanId: string;
  provider: ProviderInfo;
}

export interface GitInfo {
  isRepo: boolean;
  branch: string | null;
  detached: boolean;
  /** False in a repository with no commit yet. */
  hasCommits: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Entries in `git status` (staged, unstaged, untracked, conflicted). */
  changes: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  /** Line counts of tracked changes against HEAD. */
  insertions: number;
  deletions: number;
  /** A linked worktree rather than the repository's main checkout. */
  linkedWorktree: boolean;
  root: string | null;
  headAuthorName?: string | null;
  headAuthorEmail?: string | null;
  headCoAuthors?: string[];
  headCoAuthoredByTokage?: boolean;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
}

export interface GitStatusFile {
  path: string;
  /** added | modified | deleted | untracked | conflicted | renamed */
  change: string;
  insertions: number;
  deletions: number;
}

export interface GitFileDiff {
  path: string;
  /** Maps to preview kinds: added | modified | deleted */
  change: string;
  diff: string | null;
  insertions: number;
  deletions: number;
}

export interface Worktree {
  /** Worktree checkout root. */
  root: string;
  /** Where turns run: the project's own folder inside the worktree. */
  cwd: string;
  branch: string;
}

export type WorktreeMergeOutcome =
  | { success: { mergedBranch: string } }
  | {
      conflict: {
        diagnostic?: string;
        conflictedFiles: string[];
        integrationTask: TaskItem;
      };
    };

export interface CheckoutIdentity { head: string; reference: string }

export interface ScopeSnapshot {
  /** Set only on the persisted execution baseline, never inferred again from mutable settings. */
  executionMode?: "worktree" | "inplace";
  root: string;
  workdir: string;
  prefix: string;
  clean: boolean;
  head: string;
  files: Record<string, { disk: string; index: string }>;
}

export interface OrphanWorktreeEntry {
  path: string;
  branch?: string | null;
  dirty: boolean;
}

export interface FileText {
  /** Null for binary or oversized files. */
  text: string | null;
  binary: boolean;
  size: number;
}

/** Build provenance, fixed at compile time (docs/11 §7.1). */
export interface BuildInfo {
  version: string;
  commit: string | null;
  kind: "official" | "local";
  repoUrl: string;
  /** Tree URL for this exact source: the release tag, else the commit. */
  sourceUrl: string;
  releaseSha256?: string;
  macosTeamId?: string;
  windowsSigner?: string;
  /** Official knowledge-pack update channel enabled (F8 / D6). */
  knowledgeUpdateEnabled: boolean;
}

export interface StagedUpdateInfo {
  packVersion: string;
  pendingPath: string;
  sha256: string;
}

export type OpenTarget = "FILE_MANAGER" | "VS_CODE" | "TERMINAL";

// Project context directory `.tokage/` (src-tauri/crates/tokage-native/src/context.rs).
export interface SavedPlan {
  path: string;
  version: number;
}

// Conversation turns (src-tauri/src/chat.rs). Output streams back as `chat-event` events.
export type TurnMode = "plan" | "direct";

export type AgentRole = "PLANNER" | "EXECUTOR" | "TESTER" | "REVIEWER";

export interface ChatRequest {
  conversation?:import("../direct").DirectConversationMetadata;
  directTip?:string|null;
  contextCompact?:string;
  turnId: string;
  cwd: string;
  prompt: string;
  mode: TurnMode;
  provider: ProviderId;
  model: string;
  /** Reasoning effort / speed tier for CLIs that take them as parameters (Codex). */
  effort: string | null;
  fast: boolean;
  /** Routing profile for a CLI's auto model (Copilot `--auto-tier`). */
  tier: string | null;
  history: { role: "user" | "assistant"; text: string }[];
  resume: string | null;
  /** Continue `resume` as a new CLI session (Claude Code `--fork-session`). */
  fork?: boolean;
  /** CLIs the user allowed to receive workspace trust; the backend runs no others. */
  trusted: ProviderId[];
  /** The session's saved plan under `.tokage/plans/`, relative to `cwd`. */
  planFile?: string | null;
  sessionId?: string | null;
  projectId?: string | null;
  sessionAllowed?: string[];
  authMode?: AuthMode | null;
  /** Task role of the agent/window (docs/01 §6, docs/11 §2). */
  role?: AgentRole | null;
  /** Allowed write paths for EXECUTOR / TESTER (docs/01 §3, docs/09 §4, docs/11 §2). */
  writeScope?: string[];
  /** Timeout tier (docs/09 §2.1, R2). Defaults based on mode if omitted. `AGENT` for sub-agents (F3). */
  timeoutTier?: "QUICK" | "STANDARD" | "LONG" | "PLANNING" | "GATE" | "AGENT" | null;
  /** Timeout multiplier from settings (e.g. 1.0, 2.0). Ignored for `AGENT`. */
  timeoutMultiplier?: number | null;
  /** Agent-tier idle timeout in seconds (default 1800). */
  idleTimeoutSecs?: number | null;
  /** Agent-tier hard timeout in seconds (default 7200). */
  hardTimeoutSecs?: number | null;
  /** `plans.id` for usage attribution (F12). */
  planId?: number | null;
  /** `tasks.id` (integer PK) for usage attribution (F12). */
  taskId?: number | null;
  taskCode?: string | null;
  /** Task domain for usage attribution (F12). */
  domain?: string | null;
  /** Usage phase override (F12). Pipeline dispatch uses EXECUTION; repair uses REPAIR. */
  phase?: "PLANNING" | "EXECUTION" | "REPAIR" | "CONTEXT" | "DIRECT" | null;
  /** `usage_events.attempt_id` (F12). Pipeline passes turnId. */
  attemptId?: string | null;
  debug?: DebugProviderConfig;
}

export type ToolKind = "command" | "read" | "search" | "edit" | "web" | "agent" | "other";

export type TodoStatus = "pending" | "in_progress" | "completed" | "skipped" | "failed";

/** One row of Tokage's checklist. Adapters already merged the vendor list. */
export interface TodoItem {
  id: string;
  text: string;
  status: TodoStatus;
}

export type FileChangeKind = "added" | "modified" | "deleted";

export type NativeUsageSnapshot = {protocol:string;total:{inputIncludingCache:number;cacheRead:number;cacheWrite:number;output:number}|null};

export type ChatEventKind =
  | {kind:"usageAccounting";snapshot:NativeUsageSnapshot}
  | {kind:"contextCompact";confirmed:boolean;receipt:Extract<ChatEventKind,{kind:"done"}>}
  | { kind: "structuredOutput"; json: string }
  | ({ kind: "debugRoute" } & DebugRoute)

  | { kind: "thread"; id: string }
  /** The model the CLI reports running (a resolved alias, or an auto router's pick). */
  | { kind: "model"; name: string }
  | { kind: "reasoning"; text: string }
  | { kind: "text"; text: string }
  | { kind: "toolStart"; id: string; tool: ToolKind; title: string; detail: string | null }
  | { kind: "toolEnd"; id: string; ok: boolean | null; output: string | null }
  /** Replaces the turn's checklist. */
  | { kind: "todoList"; items: TodoItem[] }
  | {
      kind: "fileChange";
      toolId: string | null;
      /** Relative to the turn's working directory when inside it. */
      path: string;
      absPath: string;
      /** Tokage's copy of a file written outside the working directory, readable by the preview. */
      previewPath: string | null;
      change: FileChangeKind;
      /** Unified diff; null when the previous content is unknown or the file is too large. */
      diff: string | null;
      additions: number;
      deletions: number;
    }
  | {
      kind: "approvalRequest";
      id: string;
      toolId: string | null;
      command: string;
      level: string;
      reason: string;
      recoverable: boolean | null;
    }
  | {
      kind: "approvalResolved";
      id: string;
      decision: string;
    }
  | {
      kind: "done";
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      apiCalls?: number | null;
      contextTokens?: number | null;
      costUsd: number | null;
      premiumRequests: number | null;
      credits?: number | null;
      source?: "STRUCTURED" | "STDOUT_REGEX" | "ESTIMATED";
    }
  | { kind: "error"; message: string }
  | { kind: "warning"; message: string }
  | { kind: "quota"; raw: string; resetAt?: string | null; retrying: boolean };

export type ChatEvent = { turnId: string } & ChatEventKind;

/** Fired once when a turn ends (normal, failed, or cancelled). */
export type ChatEndedEvent = { turnId: string; cancelled: boolean };

// Storage (docs/08). Rows are shaped by src/lib/db.ts; see src-tauri/src/storage/repo.rs.

export interface StoredSessionRow {
  id: string;
  projectId: string;
  title: string;
  state: string;
  position: number;
  archived: boolean;
  forkedFrom: string | null;
  worktree: unknown;
  updatedAt: number;
}

export interface StoredMessageRow {
  /** Explicit execution turn; task messages stay out of main chat replay. */
  attemptId?: string;
  sessionId: string;
  seq: number;
  turnIndex: number;
  provider: string | null;
  model: string | null;
  mode: string | null;
  message: unknown;
}

export interface WriteBatch {
  projects: { id: string; name: string; path: string; position: number; expanded: boolean; trusted: boolean | null }[];
  sessions: StoredSessionRow[];
  sessionChat: { sessionId: string; thread: unknown; queue: unknown }[];
  messages: StoredMessageRow[];
  settings: { key: string; value: unknown }[];
  providers: unknown[] | null;
  customPack: { url: string; loadedAt: number; pack: unknown; warnings: string[] } | null;
  clearCustomPack: boolean;
  deleteSessions: string[];
  deleteProjects: string[];
}

export interface StoredSnapshot {
  projects: unknown[];
  conversations: Record<string, unknown>;
  settings: Record<string, unknown>;
  providers: unknown[];
  customPack: WriteBatch["customPack"];
}

// Command lists (docs/11 §3). Mirrors `tokage_core::command_policy`.
export type CommandLevel = "read_only" | "project" | "sensitive" | "forbidden";

export interface PackCommandPolicy {
  read_only: string[];
  sensitive: string[];
  forbidden: string[];
  forbidden_paths: string[];
}

export interface CommandRule {
  id?: number;
  /** Null: every project. */
  projectId?: string | null;
  /** Null: every CLI. */
  provider?: ProviderId | null;
  pattern: string;
  level: CommandLevel;
  source: "digest" | "user" | "approval";
}

export interface CommandPolicy {
  pack: PackCommandPolicy;
  rules: CommandRule[];
}

export type CommandRuleChange =
  | { op: "upsert"; projectId?: string | null; provider?: ProviderId | null; pattern: string; level: CommandLevel }
  | { op: "delete"; id: number };

export interface CommandReason {
  level: CommandLevel;
  code: string;
  segment: string;
  detail?: string | null;
}

export interface CommandVerdict {
  level: CommandLevel;
  reasons: CommandReason[];
  /** False when part of the command could not be read statically. */
  resolved: boolean;
  writes: string[];
  recoverable: boolean | null;
}

export interface ClassifyRequest {
  command: string;
  cwd: string;
  workspaceRoots?: string[];
  writeScope?: string[] | null;
  projectId?: string | null;
  provider?: ProviderId | null;
  defaultBranch?: string | null;
  currentBranch?: string | null;
}

// Authorization modes (docs/11 §2). Mirrors `tokage_core::auth`.
export type AuthMode = "ask_always" | "ask_sensitive" | "full_auto" | "auto";

export type AuthRole = "PLANNER" | "EXECUTOR" | "TESTER" | "REVIEWER";

export type AuthScope = "global" | "project" | "session";

export interface AuthLayers {
  global: AuthMode;
  project: AuthMode | null;
  session: AuthMode | null;
}

export interface Authorization {
  verdict: CommandVerdict;
  mode: { mode: AuthMode; scope: AuthScope; fullAutoUnavailable: boolean; autoUnavailable: boolean };
  outcome: AuthOutcome;
  /** The same verdict under each mode. */
  byMode: Record<AuthMode, AuthOutcome>;
}

export interface AuthOutcome {
  decision: "allow" | "ask" | "deny";
  /** `forbidden`, `read_only`, `project`, `sensitive`, `ask_always`, `full_auto`, `unresolved`, `read_only_role`, `tester_role`. */
  reason: string;
  recoverable?: boolean | null;
}

export interface AuthorizeRequest extends ClassifyRequest {
  /** `command` is a file path written by the CLI's edit tool. */
  edit?: boolean;
  /** `command` is a file path read by the CLI's read tool. */
  read?: boolean;
  role?: AuthRole;
  layers: AuthLayers;
}

export type UserDecision = "allow_once" | "allow_session" | "allow_project" | "deny";

export interface ApprovalRecord {
  id?: number | null;
  attemptId?: string | null;
  sessionId?: string | null;
  turnId?: string | null;
  command: string;
  level: string;
  reason?: string | null;
  decision: string;
  mode: string;
  decidedAt?: string | null;
}

export interface ResolveApprovalRequest {
  id: string;
  sessionId?: string | null;
  turnId?: string | null;
  attemptId?: string | null;
  toolId?: string | null;
  command: string;
  decision: UserDecision;
  pattern?: string | null;
  projectId?: string | null;
  mode?: string | null;
}

export interface UsageEventRow {
  id?: number | null;
  attemptId?: string | null;
  taskId?: number | null;
  planId?: number | null;
  providerName: string;
  modelId?: string | null;
  role?: string | null;
  domain?: string | null;
  turnIndex?: number | null;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  apiCalls?: number | null;
  contextTokens?: number | null;
  gapSeconds?: number | null;
  credits?: number | null;
  costUsd?: number | null;
  equivCostUsd?: number | null;
  phase: "PLANNING" | "EXECUTION" | "REPAIR" | "CONTEXT" | "DIRECT";
  source: "STRUCTURED" | "STDOUT_REGEX" | "ESTIMATED";
  createdAt?: string | null;
}

// ---------------------------------------------------------------------------------------
// Network Proxy (docs/12, P3.m6)

export type ProxyMode = "inherit_global" | "cli_own" | "none" | "system" | "manual";

export type ProxyProtocol = "http" | "https" | "socks5";

export interface ProxyUpstream {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
}

export interface CliProxyConfig {
  mode: ProxyMode;
  forced: boolean;
  upstream?: ProxyUpstream | null;
}

export interface GlobalProxyConfig {
  mode: ProxyMode;
  upstream?: ProxyUpstream | null;
  no_proxy: string;
  ca_file?: string | null;
  local_relay: boolean;
  per_cli: Record<string, CliProxyConfig>;
}

export interface ProviderProxyStatus {
  provider: ProviderId;
  env_vars: string[];
  extra_env: Record<string, string>;
  own_config_proxy?: string | null;
  supports_socks: boolean;
  forced_supported: boolean;
  verified: boolean;
}

export interface ProxyTestResult {
  success: boolean;
  endpoint: string;
  latency_ms: number;
  message?: string | null;
}

export interface SystemProxyResponse {
  upstream: ProxyUpstream | null;
  noProxy: string | null;
}

// ---------------------------------------------------------------------------
// Planning Engine (02, P5.m1 / P5.m2)
// ---------------------------------------------------------------------------

export interface ProjectCommands {
  build: string[];
  test: string[];
  check: string[];
  lint: string[];
}

export interface ManifestSummary {
  manifestType: string;
  path: string;
  name?: string;
  version?: string;
  packageManager?: string;
  dependencies: string[];
  devDependencies: string[];
  scripts: Record<string, string>;
}

export interface HotspotItem {
  path: string;
  commitCount: number;
}

export interface RepoDigest {
  projectPath: string;
  generatedAt: string;
  primaryLanguages: string[];
  manifests: ManifestSummary[];
  commands: ProjectCommands;
  conventionsSummary: string;
  treeSummary: string;
  publicSymbols: string[];
  hotspots: HotspotItem[];
  estimatedTokens: number;
  markdown: string;
}

export type TaskSize = "S" | "M" | "L";

export interface TaskAcceptance {
  commands: string[];
  criteria: string[];
  /** Commands the user confirmed outside the pack allowlist (F5.c). */
  confirmedCommands?: string[];
}

export interface TaskItem {
  id: string;
  domain: string;
  title: string;
  goal: string;
  depends_on: string[];
  contracts: string[];
  write_scope: string[];
  deliverables: string[];
  acceptance: TaskAcceptance;
  size: TaskSize;
  difficulty: number;
  assigned_model?: string | null;
  /** Flags `assigned_model`'s id can't carry (CLIs that take effort / fast / tier as parameters). */
  model_params?: ModelParams | null;
}

/** Parameters stored beside a task's model id. */
export interface ModelParams {
  effort?: string | null;
  fast?: boolean;
  tier?: string | null;
}

/** A model that can run right now; the allocator only considers these. */
export interface AvailableModel {
  provider: string;
  cliModelArg: string;
}

export interface PlanSpec {
  raw: string;
  goal: string;
  inScope: string[];
  outOfScope: string[];
  decisions: string[];
}

export interface PlanContract {
  id: string;
  title: string;
  content: string;
}

export interface Plan {
  version?: number;
  parentPlanId?: string | null;
  spec: PlanSpec;
  contracts: PlanContract[];
  tasks: TaskItem[];
  notes?: string;
  rawMarkdown: string;
  isUserEdited?: boolean | null;
}

export type ValidationSeverity = "info" | "warning" | "error";

export interface ValidationIssue {
  severity: ValidationSeverity;
  rule: string;
  taskId?: string | null;
  /** English fallback text; use `localizeIssue` for the UI. */
  message: string;
  /** Positional values for the localized message of `rule`. */
  params?: string[];
}

export interface ValidationResult {
  isValid: boolean;
  issues: ValidationIssue[];
  plan: Plan;
}

export interface PersistPlanResult {
  planId: string;
  planDir: string;
  filesWritten: string[];
}

export interface ContractDiff {
  id: string;
  title: string;
  action: "added" | "modified" | "removed" | "unchanged";
  oldContent?: string | null;
  newContent?: string | null;
}

export interface TaskDiff {
  id: string;
  title: string;
  action: "added" | "modified" | "removed" | "unchanged";
  oldTask?: TaskItem | null;
  newTask?: TaskItem | null;
  contractsChanged: boolean;
  dependenciesChanged: boolean;
  scopeChanged: boolean;
}

export interface SpecDiff {
  goalChanged: boolean;
  oldGoal: string;
  newGoal: string;
  inScopeAdded: string[];
  inScopeRemoved: string[];
  outOfScopeAdded: string[];
  outOfScopeRemoved: string[];
  decisionsAdded: string[];
  decisionsRemoved: string[];
}

export interface PlanDiff {
  fromVersion: number;
  toVersion: number;
  specDiff: SpecDiff;
  contracts: ContractDiff[];
  tasks: TaskDiff[];
  notesChanged: boolean;
}

export type ReplanTaskStatus =
  | "PENDING"
  | "READY"
  | "RUNNING"
  | "VERIFYING"
  | "REPAIRING"
  | "DONE"
  | "FAILED"
  | "CANCELLED"
  | "SKIPPED";

export interface TaskExecutionReport {
  taskId: string;
  status: ReplanTaskStatus;
  completedSummary: string;
  fullReport?: string | null;
  modifiedFiles?: string[];
}

export type TriageRoute = "PLAN" | "DIRECT";

export interface TriageRuleMatch {
  ruleId: string;
  toward: TriageRoute;
  weight: number;
  reason: string;
}

export interface TriageResult {
  route: TriageRoute;
  confidence: number;
  detectedDomains: string[];
  matchedRules: TriageRuleMatch[];
  estimatedFiles: string[];
  scorePlan: number;
  scoreDirect: number;
  reason: string;
}

export interface AlternativeCandidate {
  provider: string;
  modelId: string;
  displayName: string;
  pSuccess: number;
  estCostUsd: number;
  meetsThreshold: boolean;
}

export interface TaskAssignment {
  taskId: string;
  provider: string;
  modelId: string;
  displayName: string;
  cliModelArg: string;
  pSuccess: number;
  estCostUsd: number;
  meetsThreshold: boolean;
  reuseAttemptId?: string | null;
  explanation: string;
  alternatives: AlternativeCandidate[];
}

export interface PlanAllocationResult {
  assignments: TaskAssignment[];
  totalEstCostUsd: number;
  allMeetThreshold: boolean;
  providerUtilizations: Record<string, number>;
}

export type TaskOutcomeResult =
  | "FIRST_PASS"
  | "FIXED_IN_WINDOW"
  | "REASSIGNED"
  | "BLOCKED"
  | "USER_TAKEOVER";

export interface TaskOutcomeRow {
  id?: number | null;
  taskId?: string | null;
  modelId: string;
  providerName: string;
  domain: string;
  difficulty: number;
  size: string;
  result: TaskOutcomeResult;
  pPredicted: number;
  estCostUsd?: number | null;
  actualCostUsd?: number | null;
  turns?: number | null;
  createdAt?: string | null;
}

export interface LearnedStatRow {
  providerName: string;
  modelId: string;
  domain: string;
  bucket: string;
  metric: string;
  value: number;
  samples: number;
  updatedAt?: string | null;
}

export type TaskState =
  | "PENDING"
  | "READY"
  | "RUNNING"
  | "VERIFYING"
  | "DONE"
  | "REPAIRING"
  | "BLOCKED"
  | "CANCELLED"
  | "SKIPPED"
  | "PAUSED_QUOTA"
  | "WAITING_UPSTREAM"
  | "INTERRUPTED";

export type PipelineStatus = "RUNNING" | "PAUSED" | "DONE" | "INTERRUPTED";

/** Per-task worktree metadata persisted in pipeline state (F11 / F7). */
export interface TaskWorktreeInfo {
  root: string;
  cwd: string;
  branch: string;
  baseCommit: string;
}

export interface IntegrationInfo {
  branch: string;
  root: string;
  cwd?: string | null;
  target?: CheckoutIdentity | null;
  /** Project HEAD when the integration worktree was created (F11.f export base). */
  baseCommit?: string | null;
}

export interface PipelineTaskInfo {
  id: string;
  title: string;
  state: string;
  assignedModel?: string | null;
  modelParams?: ModelParams | null;
  turnId?: string | null;
  startedAt?: number | null;
  endedAt?: number | null;
  /** F7.b */
  provider?: string | null;
  threadId?: string | null;
  cwd?: string | null;
  worktree?: TaskWorktreeInfo | null;
  repairStep?: string | null;
  allowedCommands?: string[];
  approvals?: unknown[];
  costUsd?: number | null;
}

export interface PipelineGateResult {
  status?: "passed" | "failed" | "error" | "cancelled" | "not_run";
  taskId: string;
  command: string;
  passed: boolean;
  exitCode?: number | null;
  durationMs: number;
  outputTail: string;
}

/** Durable delivery outcome; in-flight gate runs are restarted after recovery. */
export type DeliveryPhase =
  | "idle"
  | "running_gates"
  | "ready"
  | "merged"
  | "exported"
  | "kept"
  | "failed";

export interface PlanDeliveryState {
  phase: DeliveryPhase;
  intent?: { kind: "merge" | "export" | "keep"; source: { branch: string; commit: string; baseCommit: string }; patchPath?: string };
  summary?: DeliverySummary | null;
  fullGatePassed?: boolean;
  acceptance?: "passed" | "failed" | "not_configured" | "cancelled" | "stale";
  gateResults?: PipelineGateResult[];
  evidence?: { snapshot: ScopeSnapshot; plan?: string; commands: string[]; taskStates: Record<string, TaskState>; tasks: string };
  acceptedAt?: number;
  patchPath?: string | null;
  source?: { branch: string; commit: string; baseCommit: string };
  error?: string | null;
}

/** Durable intent written before any task Git mutation (m1d). */
export interface TaskGitDelivery {
  phase: "committing" | "committed" | "merged" | "conflict";
  worktree: TaskWorktreeInfo;
  integration: IntegrationInfo;
  scope: { snapshot: ScopeSnapshot; changedFiles: string[]; checkedAt: number };
  sourceCommit?: string;
  outcome?: WorktreeMergeOutcome;
  preparation?: TaskWorktreeInfo;
  preparationName?: string;
}

export interface CompletionReceipt {
  turnId: string; taskIdentity: string; planDefinition?: string;
  rawOutput: string; changedFiles: string[]; workdir: string; costUsd?: number | null;
}

export interface PipelineState {
  persistenceRevision?: number;
  delivery?: PlanDeliveryState | null;
  taskAttemptCounts?: Record<string, number>;
  /** 2 for new writes; missing → treat as 1. */
  schemaVersion?: number;
  sessionId: string;
  status: PipelineStatus;
  planDbId?: number | null;
  taskDbIds?: Record<string, number>;
  completionReceipts?: Record<string, CompletionReceipt>;
  recoveryTasks?: string[];
  gitDeliveries?: Record<string, TaskGitDelivery>;
  taskFailureEvidence?: Record<string, FailureEvidence & { workdir: string; turnId?: string }>;
  scopeBaselines?: Record<string, ScopeSnapshot>;
  scopeChecks?: Record<string, { snapshot: ScopeSnapshot; changedFiles: string[]; checkedAt: number }>;
  /** Explicit origin for unchanged completed tasks inherited by a replan. */
  taskReportPlanIds?: Record<string, number>;
  planDefinition?: string | null;
  baseCwd?: string | null;
  integration?: IntegrationInfo | null;
  tasks: PipelineTaskInfo[];
  /** Full TaskItem definitions (v2). Empty/missing on v1. */
  taskItems?: TaskItem[];
  contracts?: PlanContract[];
  upstreamArtifacts?: Record<string, UpstreamArtifact>;
  assignments?: Record<string, TaskAssignment>;
  deviationSources?: string[];
  taskStates: Record<string, string>;
  taskLogs: Record<string, string[]>;
  gateResults: PipelineGateResult[];
  startedAt: number;
  updatedAt?: number | null;
}

export interface ConcurrencyLimits {
  maxGlobalConcurrent: number;
  defaultProviderConcurrent: number;
  providerOverrides?: Record<string, number>;
}

/** F9 / A.10 — reason a READY (or promoted) task cannot start this round. */
export type DispatchIneligibleReason =
  | { globalSlotsFull: { current: number; max: number } }
  | { providerSlotsFull: { provider: string; current: number; max: number } }
  | { writeScopeCollision: { conflictingTaskId: string; overlappingPaths: readonly string[] } }
  | { contractDeviationPaused: { sourceTaskId: string } };

export interface PickDispatchInput {
  tasks: TaskItem[];
  taskStates: Record<string, TaskState>;
  /** taskId → [provider, model] */
  assignments: Record<string, [string, string]>;
  maxGlobalConcurrent: number;
  deviationSources: string[];
}

export interface PickDispatchOutput {
  promoted: string[];
  dispatchable: string[];
  ineligible: Record<string, DispatchIneligibleReason>;
}

export interface UpstreamArtifact {
  taskId: string;
  title: string;
  report: string;
  changedFiles: string[];
}

export interface TaskBriefInput {
  task: TaskItem;
  contracts: PlanContract[];
  upstreamArtifacts: UpstreamArtifact[];
  failureEvidence?: string | null;
}

export interface TaskReport {
  taskId: string;
  title: string;
  model: string;
  attemptId: string;
  firstPass: boolean;
  isLocallyGenerated: boolean;
  completedWork: string;
  contractDeviations?: string | null;
  tipsForDownstream: string;
  selfCheckCriteria: string[];
  changedFilesStat: string;
  changedFilesList: string[];
  gateResultsSummary: string;
  costUsd?: number | null;
  /** F13.e: testing-task defect notes (`- <implTaskId>: <desc>`). */
  defects?: string | null;
}

export interface TaskReportRow {
  sessionId: string;
  planRecordId: number;
  id?: number | null;
  taskId: string;
  modelId: string;
  attemptId: string;
  firstPass: boolean;
  isLocallyGenerated: boolean;
  summaryMd: string;
  fullMd: string;
  contractDeviation?: string | null;
  changedFilesStat: string;
  changedFilesList: string[];
  gateResults: string;
  costUsd?: number | null;
  createdAt?: string | null;
}

export interface GateCommandResult {
  command: string;
  passed: boolean;
  exitCode?: number | null;
  durationMs: number;
  outputTail: string;
  errorMessage?: string | null;
}

export interface ScopeValidationResult {
  passed: boolean;
  declaredScopes: string[];
  changedFiles: string[];
  allowedFiles: string[];
  outOfScopeFiles: string[];
}

export type RepairStep =
  | "INITIAL"
  | "IN_WINDOW_REPAIR"
  | "REASSIGNED"
  | "BLOCKED";

export interface FailureEvidence {
  failedCommand?: string | null;
  outputTail: string;
  outOfScopeFiles: string[];
  previousChangedFiles: string[];
}

export type RepairDecision =
  | {
      tryInWindowRepair: {
        attemptId: string;
        evidence: string;
      };
    }
  | {
      tryReassign: {
        excludeModels: string[];
        evidence: string;
      };
    }
  | {
      markBlocked: {
        terminalResumeCommand: string;
        reason: string;
      };
    };

export interface GateRunRow {
  sessionId: string;
  planRecordId: number;
  id?: number | null;
  taskId?: string | null;
  planId: string;
  attemptId?: string | null;
  command: string;
  exitCode?: number | null;
  passed: boolean;
  durationMs: number;
  outputTail: string;
  errorMessage?: string | null;
  createdAt?: string | null;
}

export interface DeliverySummary {
  planId: string;
  goal: string;
  totalTasks: number;
  completedTasks: number;
  skippedTasks: number;
  allGatesPassed: boolean;
  fullGateResult?: GateCommandResult | null;
  touchedFiles: string[];
  estimatedCostUsd: number;
  actualCostUsd: number;
  costVariancePct: number;
  reviewTask?: TaskItem | null;
  taskModels: Record<string, string>;
}

export interface AttemptRow {
  /** Runtime task code when no legacy numeric task row exists. */
  taskCode?: string | null;
  id: string;
  mainSessionId: string;
  taskId?: number | null;
  role: string;
  providerName: string;
  modelId: string;
  cliWindowIdentity?: string | null;
  reusedFromId?: string | null;
  predecessorId?: string | null;
  execMode: string;
  debugOutput?: DebugRoute["output"] | null;
  requestedProvider?: string | null;
  requestedModel?: string | null;
  workdir: string;
  status: string;
  baselineTokens: number;
  contextTokens: number;
  tokenSource: string;
  turnCount: number;
  lastTurnEndedAt?: string | null;
  touchedFilesJson: string;
  createdAt?: string | null;
  endedAt?: string | null;
}

export type MainSessionStatus =
  | "PLANNING"
  | "REVIEW"
  | "RUNNING"
  | "PAUSED"
  | "BLOCKED"
  | "IDLE"
  | "COMPLETED";

export interface AttemptNode {
  id: string;
  taskId?: string | null;
  role: "PLANNER" | "EXECUTOR" | "TESTER" | "REVIEWER";
  providerName: string;
  modelId: string;
  predecessorId?: string | null;
  reusedFromId?: string | null;
  status: string;
  turnCount: number;
}

export interface TaskNode {
  id: string;
  title: string;
  domain: string;
  state: TaskState;
  assignedModel?: string | null;
  attempts: AttemptNode[];
}

export interface PlanNode {
  planId: string;
  version: number;
  goal: string;
  tasks: TaskNode[];
}

export interface SessionTreeNode {
  sessionId: string;
  projectId: string;
  title: string;
  status: MainSessionStatus;
  plans: PlanNode[];
  mountedExternalSessions: string[];
}

export interface RecordPlanApprovedResult {
  planId: number;
  /** Task code → tasks.id */
  taskIds: Record<string, number>;
}

// F13.b: `update_main_session_status_cmd` removed — session state is TS `setSessionState`.

// ---------------------------------------------------------------------------
// Context Lifecycle Engine (docs/05, P8.m1)
// ---------------------------------------------------------------------------

export type ContextActionKind = "CONTINUE" | "COMPACT" | "FRESH";

export type ActionTrigger = "PLANNER" | "HARD_LIMIT" | "USER";

export type ContextActionStatus = "SUGGESTED" | "APPLIED" | "DISMISSED" | "UNDONE" | "FAILED";

export type CompactMethod = "NATIVE_SLASH_COMMAND" | "INSTRUCTION_PROMPT" | "SYNTHESIZED_FRESH_BRIEF";

export interface InWindowContextParams {
  baselineTokens: number;
  historyTokens: number;
  remainingTurns: number;
  apiCallsPerTurn: number;
  growthPerTurn: number;
  outputPerTurn: number;
  compactOutputRatio?: number;
  reworkPhi?: number;
  minSaving?: number;
  cacheReadMultiplier?: number;
  cacheWriteMultiplier?: number;
  cacheTtlSeconds?: number;
  elapsedSecondsSinceLastTurn: number;
  cacheType?: string;
  implicitHitReliability?: number;
  effectiveContext?: number;
  contextWindow?: number;
  cliAutoCompactRatio?: number;
  turnsSinceLastCompact?: number;
  pIn?: number;
  pOut?: number;
}

export interface ContextActionPlan {
  cooldownBlocked?: boolean;
  cooldownRemainingTurns?: number;
  recommendedAction: ContextActionKind;
  trigger: ActionTrigger;
  continueCostUsd: number;
  compactCostUsd: number;
  freshCostUsd: number;
  estimatedSavingPercentage: number;
  warmNow: boolean;
  cacheTtlRemainingSeconds: number;
  continueDisqualified: boolean;
  explanation: string;
}

export interface WindowReuseDecision {
  canReuse: boolean;
  costsEvaluated?: boolean;
  reuseCostUsd: number;
  freshCostUsd: number;
  reworkCostUsd: number;
  savingPercentage: number;
  reason: string;
}

export interface TaskSummaryForTriage {
  taskId: string;
  title: string;
  writeScope: string[];
}

export interface TriageMessageParams {
  message: string;
  activeTasks: TaskSummaryForTriage[];
  lastDirectAttemptId?: number | null;
  lastDirectTimestampMs?: number | null;
  currentTimeMs: number;
  explicitTaskId?: string | null;
}

export type AppendMessageRoute =
  | { type: "TASK_EXECUTION_WINDOW"; taskId: string; taskTitle: string; reason: string }
  | { type: "INCREMENTAL_REPLAN"; prompt: string; reason: string }
  | { type: "PREVIOUS_DIRECT_WINDOW"; attemptId: number; reason: string }
  | { type: "DIRECT_DISPATCH"; fresh: boolean; reason: string };

export interface BuildCompactRequest {
  providerName: string;
  taskGoal: string;
  contractPaths: string[];
  pendingErrors?: string | null;
  customInstruction?: string | null;
}

export interface CompactExecutionPayload {
  method: CompactMethod;
  command?: string | null;
  prompt: string;
  instruction: string;
}

export interface CompactScope {
  sessionId:string;turnId:string;window:string;providerName:string;model:string;role:string;taskId:string|null;revision:number|null;
}

export interface CompactIntent {
  action?: "COMPACT"|"FRESH"|null;
  scope:CompactScope;payload:CompactExecutionPayload;readOnly:true;requiresExplicitAcceptance:true;
  retained:import("../compactContext").RetentionContext;
  nextTurn: {type:"NATIVE_COMMAND";command:string;transportReady:boolean} | {type:"SAME_WINDOW_PROMPT";prefix:string} | {type:"FRESH_WINDOW_BRIEF";brief:string};
}

export interface ContextActionRow {
  id?: number | null;
  attemptId: string;
  kind: ContextActionKind;
  trigger: ActionTrigger;
  status: ContextActionStatus;
  estCostsJson: string;
  estSavingPct: number;
  actualSavingUsd?: number | null;
  newAttemptId?: string | null;
  createdAt?: string | null;
  appliedAt?: string | null;
}

export interface WindowConfig {
  model: string;
  role: string;
  startupArgs: string[];
}

// ---------------------------------------------------------------------------
// P8.m2: Quota & Circuit Breaker (docs/06 §4, §6, docs/09 R12)
// ---------------------------------------------------------------------------

/** Mirrors Rust `ProviderHealthRow` (camelCase serde). */
export interface ProviderHealthRow {
  providerName: string;
  position: number;
  status: string;
  cliVersion: string | null;
  infoJson: string;
  meltReason: string | null;
  meltedUntil: string | null;
  consecutiveFails: number;
  updatedAt: string | null;
}

export type ProviderMeltedEvent = {
  provider: string;
  reason: string;
  until: string | null;
};

export type ProviderRecoveredEvent = {
  provider: string;
  reason: string | null;
  until: string | null;
};

export interface ProviderUtilizationProjection {
  provider: string;
  utilizationPct: number | null;
  source: string;
  quotaEquivCostUsd: number | null;
}

export interface PlanBudgetCheckResult {
  estCostUsd: number;
  actualCostUsd: number;
  repairCostUsd?: number;
  overrunRatio: number;
  is50PctOverrun: boolean;
  isRepairOverrun?: boolean;
  isRedlineExceeded: boolean;
  shouldPauseQueue: boolean;
  message: string;
}

export interface OnlineUsagePermission { allowOnlineUsageQuery: boolean; generation: number }

export interface UsageRevisions { all: number; providers: Partial<Record<ProviderId, number>> }

// ---------------------------------------------------------------------------
// P8.m3: Usage & Quality Dashboard and Savings Ledger (docs/06 §7, P8.m3a/b)
// ---------------------------------------------------------------------------

export type MeltReason =
  | "QUOTA_SOFT"
  | "QUOTA_HARD"
  | "BUDGET"
  | "HEALTH"
  | "AUTH";

export interface AccountingTotals {
  receipts: number; reportedUsd: number | null; knownReportedUsd: number; unknownUsdReceipts: number;
  estimatedUsd: number | null; knownEstimatedUsd: number; unknownEstimateReceipts: number;
  reportedTokens: {input:number;cacheRead:number;cacheWrite:number;output:number} | null;
  estimatedTokens: {input:number;cacheRead:number;cacheWrite:number;output:number} | null;
  unknownTokenReceipts: number;
}

export interface ContextAuditAction {
 key:string;kind:"CONTEXT"|"REUSE";runId:string;taskId:string|null;attemptId:string;
 sourceTurn:string|null;sourceThread:string|null;targetThread:string|null;windowOrigin:string|null;
 status:string;reason:string;occurredAt:number|null;parameters:Record<string,unknown>;
 receiptKey:string|null;reportedUsd:number|null;estimatedUsd:number|null;settlement:string;
 baselineUsd:number|null;forecastDeltaUsd:number|null;measuredSavingUsd:number|null;evidenceDigest:string;
}

export interface AccountingReceipt {
  key:string; origin:string; runId:string|null; turnId:string|null; taskId:string|null;
  provider:string; model:string; modelBasis:string; phase:string; status:string;
  observedAt:number|null; reportedUsd:number|null; estimatedUsd:number|null;
  estimateBasis:string; source:string; evidenceDigest:string; duplicateSources:string[];
  attributedUsage?:AccountingReceipt["usage"]; attributionBasis?:string; baselineTurn?:string|null;
  priceBasis?: Record<string,unknown>|null;
  usage: {inputTokens:number;cacheReadTokens:number;cacheWriteTokens:number;outputTokens:number;credits?:number|null;premiumRequests?:number|null}|null;
}

export interface DashboardAccounting {
  totals:AccountingTotals; phases:Record<string,AccountingTotals>; receipts:AccountingReceipt[];
  contextActions?:ContextAuditAction[];
  unknownDateReceipts:number; legacyUnkeyedReceipts:number; comparableCount:number; capturedAt:number;
  comparisons:{id:number;kind:string;reference:string|null;sessionId:string|null;planId:number|null;status:string;baselineUsd:number;actualUsd:number|null;deltaUsd:number|null;detailJson:string}[];
  humanEffort:{runId:string;taskId:string|null;attemptId:string;commandId:string;reportedSeconds:number|null;recordedAt:number|null}[];
  knownHumanSeconds:number; unknownHumanEffort:number;
}

export interface DashboardModelUsage {
  modelId: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number | null;
  equivCostUsd: number | null;
  calls: number;
}

export interface DailyModelUsagePoint {
  modelId: string;
  provider: string;
  totalTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number | null;
  equivCostUsd: number | null;
}

export interface DailyUsagePoint {
  date: string;
  totalTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number | null;
  equivCostUsd: number | null;
  models?: DailyModelUsagePoint[];
}

export interface DashboardProviderInfo {
  provider: ProviderId;
  billing: "SUBSCRIPTION" | "PAY_AS_YOU_GO" | "UNKNOWN";
  isGateway?: boolean;
  customEndpoint?: string | null;
  usagePct?: number;
  usagePctSource?: "SNAPSHOT" | "ESTIMATED" | "CLI_OUTPUT";
  resetAt?: string;
  spentUsd?: number | null;
  equivCostUsd?: number | null;
  cacheHitRate: number;
  status: ProviderStatus;
  meltReason?: MeltReason;
  models?: DashboardModelUsage[];
}

export interface QualityMatrixEntry {
  model: string;
  domain: string;
  tasks: number;
  firstPassRate: number;
}

export interface QualityObservation {
  key: string; runId: string; taskId: string; revision: number; runState: string;
  provider: string; model: string; modelBasis: string; domain: string; difficulty: number;
  outcome: string; learningEligible: boolean; attemptIds: string[]; observedAt: number | null; evidenceDigest: string;
}

export interface DashboardQuality {
  firstPassRate: number | null;
  samples: number;
  legacyUnverifiedSamples: number;
  unknownTimeSamples: number;
  observations: QualityObservation[];
  matrix: QualityMatrixEntry[];
}

export interface DashboardSavings {
  totalUsd: number | null;
  byKind: Record<"ASSIGNMENT" | "CONTEXT" | "DIRECT", number | null>;
  referenceModel: string;
}

export interface DashboardCostSplit {
  planningUsd: number | null;
  executionUsd: number | null;
  repairUsd: number | null;
}

export interface DashboardTokenSeriesPoint {
  bucket: string;
  provider: ProviderId;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export interface UsageDashboard {
  accounting?: DashboardAccounting | null;
  range: "today" | "7d" | "30d";
  providers: DashboardProviderInfo[];
  quality: DashboardQuality;
  savings: DashboardSavings;
  costSplit: DashboardCostSplit;
  tokenSeries: DashboardTokenSeriesPoint[];
  dailyUsage: DailyUsagePoint[];
}

export interface SavingsEventRow {
  id?: number;
  mainSessionId?: string | null;
  planId?: number | null;
  kind: "ASSIGNMENT" | "CONTEXT" | "DIRECT";
  refId?: string | null;
  baselineUsd: number;
  actualUsd?: number | null;
  settled: boolean;
  detailJson: string;
  createdAt?: string | null;
}

// ---------------------------------------------------------------------------------------
// P8.m5 Data Retention & FTS Logs IPC

export interface ChatLogRow {
  id: number;
  messageId: string;
  mainSessionId: string;
  attemptId: string;
  seq: number;
  turnIndex: number;
  role: string;
  content: string;
  contentTruncated: boolean;
  metaJson: string;
  createdAt: string;
}

export interface ProjectExportData {
  project: {
    id: string;
    name: string;
    localPath: string;
    position: number;
    expanded: boolean;
    trusted?: boolean;
    createdAt?: string;
  };
  sessions: Array<{
    id: string;
    title: string;
    status: string;
    position: number;
    archived: boolean;
    forkedFrom?: string | null;
    worktree?: any;
    createdAt: string;
    updatedAt: string;
  }>;
  chatLogs: Array<{
    id: number;
    messageId: string;
    mainSessionId: string;
    seq: number;
    turnIndex: number;
    role: string;
    content: string;
    contentTruncated: boolean;
    meta: any;
    createdAt: string;
  }>;
  exportedAt: string;
}

export interface ContextActionHistoryRow {
  id:number;attemptId:string;newAttemptId:string|null;kind:string;status:string;trigger:string;
  createdAt:string|null;method:string|null;actualSavingUsd:number|null;
}

export interface CalibrationStatus {source:string;capacityLimited?:boolean;eligibleSamples:number;ignoredReasons:Record<string,number>;groups:{priceKey:string;provider:string;model:string;samples:number;minimumSamples:number;factor:number|null;status:string}[];overrides:unknown[]}
