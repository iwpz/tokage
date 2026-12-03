//! Conversation turns (docs/02 §2 PLAN / DIRECT paths, first cut).
//!
//! Each turn runs on the CLI the user picked, headless with structured output (docs/01 §7.1).
//! Every adapter turns its CLI's event stream into one shared event model: reasoning, reply
//! text, tool steps and file changes. Diffs come from `files::Files`, so they look the same
//! whichever CLI made the edit.

pub mod adapter;
mod aider;
#[cfg(test)]
mod antigravity;
pub(crate) mod antigravity_acp;
pub mod child_env;
mod claude;
#[cfg(test)]
mod baseline_live;
#[cfg(test)]
mod baseline_failures;
pub(crate) use claude::HOST_SESSION_VARS as CLAUDE_HOST_SESSION_VARS;
mod codex;
mod codex_context_usage;
mod codex_stream;
mod copilot;
#[cfg(test)]
mod copilot_live;
mod cursor;
pub(crate) use cursor::grok_direct_limit;
pub mod error;
pub mod debug;
pub mod demo;
#[cfg(any(test, feature = "test-harness"))]
pub mod fake;
mod files;
mod todo;
pub mod filter;
mod opencode;
#[cfg(test)]
mod opencode_contract_live;
mod kiro;
#[cfg(test)]
mod kiro_live;
mod reasonix;
mod reasonix_sandbox;
pub use reasonix_sandbox::run_helper as run_reasonix_sandbox_helper;
pub mod pty;
pub mod quota;
pub mod redact;
pub mod turns;

pub use turns::TurnRegistry;

use std::{path::PathBuf, process::Stdio, time::Duration};

use serde::{Deserialize, Serialize};
use tokage_core::{Bus, DomainEvent, ProviderId, ProviderStatus};
pub use tokage_core::{AuthMode, Change, EventKind, Role, TodoItem, TodoStatus, ToolKind};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::{env::ShellEnv, providers::ProviderInfo};

/// Why a CLI can't take Direct turns with full access (docs/11 §4.2 interim rules, P1.m1).
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "code", rename_all = "SCREAMING_SNAKE_CASE", rename_all_fields = "camelCase")]
pub enum DirectLimit {
    /// `codex exec` never asks before running a command, so Direct runs in Codex's read-only
    /// sandbox until an approval channel exists (P2.m3d).
    CodexReadOnly,
    /// Cursor's permission config would let commands run without a prompt. Direct is
    /// refused; `detail` lists the offending settings.
    CursorUnsafePermissions { detail: Vec<String> },
}

/// Direct-mode limit for a CLI. `cwd` adds the project's own config where one applies.
pub fn direct_limit(id: ProviderId, env: &ShellEnv, cwd: Option<&str>) -> Option<DirectLimit> {
    adapter::adapter(id)?.direct_limit(env, cwd)
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TurnMode {
    Plan,
    Direct,
}

/// Execution timeout tier (docs/09 §2.1, R2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TimeoutTier {
    Quick,
    Standard,
    Long,
    Planning,
    Gate,
    /// Sub-agent pipeline turns (docs/09 §2.1, F3). Idle/hard come from
    /// `ChatRequest.idle_timeout_secs` / `hard_timeout_secs` (defaults 30 / 120 min)
    /// and do not multiply by `timeout_multiplier`.
    Agent,
}

impl TimeoutTier {
    /// Returns (idle_timeout, hard_timeout) durations for this tier.
    pub fn base_durations(&self) -> (Duration, Duration) {
        match self {
            TimeoutTier::Quick => (Duration::from_secs(15), Duration::from_secs(30)),
            TimeoutTier::Standard => (Duration::from_secs(90), Duration::from_secs(180)),
            TimeoutTier::Long => (Duration::from_secs(180), Duration::from_secs(420)),
            TimeoutTier::Planning => (Duration::from_secs(300), Duration::from_secs(900)),
            TimeoutTier::Gate => (Duration::from_secs(120), Duration::from_secs(300)),
            TimeoutTier::Agent => (Duration::from_secs(1800), Duration::from_secs(7200)),
        }
    }
}

/// Resolved timeout limits for a supervised child process (docs/09 §2.1).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TimeoutLimits {
    pub idle: Duration,
    pub hard: Duration,
    pub exit: Duration,
}

impl TimeoutLimits {
    /// Agent-tier limits: absolute durations, never multiplied by `timeout_multiplier`.
    pub fn agent(idle: Duration, hard: Duration) -> Self {
        Self {
            idle,
            hard,
            exit: Duration::from_secs(5),
        }
    }

    pub fn new(tier: TimeoutTier, multiplier: f64) -> Self {
        if matches!(tier, TimeoutTier::Agent) {
            let (idle, hard) = tier.base_durations();
            return Self::agent(idle, hard);
        }
        let (idle_base, hard_base) = tier.base_durations();
        let mult = if multiplier <= 0.0 { 1.0 } else { multiplier.clamp(0.001, 10.0) };
        Self {
            idle: Duration::from_secs_f64(idle_base.as_secs_f64() * mult),
            hard: Duration::from_secs_f64(hard_base.as_secs_f64() * mult),
            exit: Duration::from_secs(5),
        }
    }

    /// Resolves limits from tier / multiplier / optional Agent secs.
    pub fn resolved(
        tier: TimeoutTier,
        multiplier: f64,
        idle_timeout_secs: Option<u64>,
        hard_timeout_secs: Option<u64>,
    ) -> Self {
        #[allow(unused_mut)] // Only test builds apply task-local timeout overrides.
        let mut limits = match tier {
            TimeoutTier::Agent => Self::agent(
                Duration::from_secs(idle_timeout_secs.unwrap_or(1800)),
                Duration::from_secs(hard_timeout_secs.unwrap_or(7200)),
            ),
            other => Self::new(other, multiplier),
        };
        #[cfg(test)]
        if let Ok((idle, hard)) = testing::TIMEOUT_TEST_OVERRIDES.try_with(|value| *value) {
            if let Some(ms) = idle { limits.idle = Duration::from_millis(ms); }
            if let Some(ms) = hard { limits.hard = Duration::from_millis(ms); }
        }
        limits
    }
}

/// Reason for supervision timeout (docs/09 §2.2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimeoutKind {
    Idle,
    Hard,
    Exit,
}

impl TimeoutKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            TimeoutKind::Idle => "idle",
            TimeoutKind::Hard => "hard",
            TimeoutKind::Exit => "exit",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    /// Display/recovery metadata; never used to grant permissions or execute tools.
    #[serde(default)]
    pub conversation: Option<serde_json::Value>,
    /// Last durable turn observed by the UI. Checked before accepting another turn.
    #[serde(default)]
    pub direct_tip: Option<String>,
    pub turn_id: String,
    pub cwd: String,
    pub prompt: String,
    /// A prepared native command, executed and confirmed before the ordinary user turn.
    #[serde(default)]
    pub context_compact: Option<String>,
    pub mode: TurnMode,
    pub provider: ProviderId,
    /// Concrete model id the CLI accepts.
    pub model: String,
    /// Reasoning effort for CLIs that take it as a parameter; `None` when the id names it.
    #[serde(default)]
    pub effort: Option<String>,
    /// Priority speed tier for CLIs that take it as a parameter.
    #[serde(default)]
    pub fast: bool,
    /// Routing profile for a CLI's auto model (Copilot `--auto-tier`).
    #[serde(default)]
    pub tier: Option<String>,
    /// Prior messages, replayed when the CLI has no session to resume (e.g. after a model switch).
    #[serde(default)]
    pub history: Vec<HistoryItem>,
    /// CLI session to continue, from an earlier `Thread` event of the same CLI and model.
    pub resume: Option<String>,
    /// Continue `resume` as a new CLI session, leaving the original untouched (a forked
    /// Tokage session). Only CLIs with a native fork honour it; the others never get it.
    #[serde(default)]
    pub fork: bool,
    /// CLIs the user allowed to receive workspace trust. Others are never spawned.
    #[serde(default)]
    pub trusted: Vec<ProviderId>,
    /// The session's plan under `.tokage/plans/`, relative to `cwd`, once one was saved.
    #[serde(default)]
    pub plan_file: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    /// Authorized command patterns for this session (docs/11 §4.3, P2.m3).
    #[serde(default)]
    pub session_allowed: Vec<String>,
    /// Effective authorization mode for this turn (docs/11 §2, P2.m6).
    #[serde(default)]
    pub auth_mode: Option<tokage_core::auth::AuthMode>,
    /// Task role of the agent/window (docs/01 §6, docs/11 §2).
    /// If None, inferred from mode: Plan => Role::Planner, Direct => Role::Executor.
    #[serde(default)]
    pub role: Option<Role>,
    /// Allowed write paths for EXECUTOR / TESTER (docs/01 §3, docs/09 §4, docs/11 §2).
    /// Relative globs against workspace roots. If empty, the entire workspace is writable for EXECUTOR.
    #[serde(default)]
    pub write_scope: Vec<String>,
    /// Timeout tier for this turn (docs/09 §2.1, R2). Defaults based on TurnMode.
    #[serde(default)]
    pub timeout_tier: Option<TimeoutTier>,
    /// Timeout multiplier from settings (e.g. 1.0, 2.0). Ignored for `Agent`.
    #[serde(default)]
    pub timeout_multiplier: Option<f64>,
    /// Agent-tier idle timeout in seconds (default 1800). CamelCase: `idleTimeoutSecs`.
    #[serde(default)]
    pub idle_timeout_secs: Option<u64>,
    /// Agent-tier hard timeout in seconds (default 7200). CamelCase: `hardTimeoutSecs`.
    #[serde(default)]
    pub hard_timeout_secs: Option<u64>,
    /// Proxy configuration for this turn (docs/12).
    #[serde(default)]
    pub proxy: Option<tokage_core::proxy::GlobalProxyConfig>,
    /// `plans.id` for usage attribution (F12).
    #[serde(default)]
    pub plan_id: Option<i64>,
    /// `tasks.id` (integer PK) for usage attribution (F12).
    #[serde(default)]
    pub task_id: Option<i64>,
    /// Stable logical task code for per-task debug feedback, independent of DB ids.
    #[serde(default)]
    pub task_code: Option<String>,
    /// Task domain for usage attribution (F12).
    #[serde(default)]
    pub domain: Option<String>,
    /// Usage phase override (F12). When absent, derived from role/mode.
    #[serde(default)]
    pub phase: Option<String>,
    /// `usage_events.attempt_id` / attempts.id (F12). Pipeline passes turnId.
    #[serde(default)]
    pub attempt_id: Option<String>,
    #[serde(default)]
    pub debug: Option<debug::DebugConfig>,
    #[serde(skip)]
    pub debug_requested: Option<(ProviderId, String)>,
    /// Service-owned process registry; never accepted from transport input.
    #[serde(skip)]
    pub process_registry_dir: Option<PathBuf>,
    /// Set only by the direct execution service, never by transport input.
    #[serde(skip)]
    pub direct_execution: bool,
    /// Desktop delegation uses a workspace write fence even for adapters with native tool rules.
    #[serde(skip)]
    pub delegation_read_only: bool,
    /// Resolved by the native adapter from the CLI configuration at dispatch.
    #[serde(skip)]
    antigravity_auth: Option<antigravity_acp::Auth>,
    /// Derived from the selected binary. Never supplied by a client or restored from a request.
    #[serde(skip)]
    cursor_unified: bool,
    /// Service-owned output contract; never accepted from transport input.
    #[serde(skip)]
    pub output_schema: Option<serde_json::Value>,
}

impl ChatRequest {
    pub fn effective_role(&self) -> Role {
        self.role.unwrap_or(match self.mode {
            TurnMode::Plan => Role::Planner,
            TurnMode::Direct => Role::Executor,
        })
    }

    /// Resolve usage_events.phase (F12.b). Allowed: PLANNING / EXECUTION / REPAIR / CONTEXT / DIRECT.
    pub fn effective_phase(&self) -> &'static str {
        if let Some(p) = self.phase.as_deref() {
            match p {
                "PLANNING" | "EXECUTION" | "REPAIR" | "CONTEXT" | "DIRECT" => {
                    return match p {
                        "PLANNING" => "PLANNING",
                        "EXECUTION" => "EXECUTION",
                        "REPAIR" => "REPAIR",
                        "CONTEXT" => "CONTEXT",
                        _ => "DIRECT",
                    };
                }
                _ => {}
            }
        }
        match self.effective_role() {
            Role::Planner => "PLANNING",
            // Reviewer / Tester are roles, not phases — default EXECUTION when running as sub-agents.
            Role::Reviewer | Role::Tester => "EXECUTION",
            Role::Executor => {
                if self.mode == TurnMode::Plan {
                    "PLANNING"
                } else {
                    "DIRECT"
                }
            }
        }
    }

    /// Resolve attempt_id for usage (F12.b).
    pub fn effective_attempt_id(&self) -> Option<String> {
        if let Some(a) = &self.attempt_id {
            if !a.is_empty() {
                return Some(a.clone());
            }
        }
        self.session_id
            .as_ref()
            .map(|s| format!("{s}|{}|{}", self.provider.as_str(), self.model))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HistoryItem {
    pub role: String,
    pub text: String,
}

/// What an adapter knows about a file change; `files::Files` fills in the rest.
#[derive(Clone, Debug, PartialEq)]
pub struct FileTouch {
    pub tool_id: Option<String>,
    pub path: String,
    /// `Some(None)`: the CLI says the file is new. `None`: unknown, use the turn's snapshot.
    pub before: Option<Option<String>>,
    /// `None`: read it from disk.
    pub after: Option<String>,
    pub deleted: bool,
}

#[derive(Debug, PartialEq)]
pub enum Ev {
    Emit(EventKind),
    File(FileTouch),
    Failed(String),
    /// A command or tool was refused by the CLI (docs/11 §4.3, P2.m3).
    Denial {
        tool_id: Option<String>,
        command: String,
        reason: String,
    },
}

/// Adapter output buffer. Tracks text boundaries so separate reply blocks don't run together.
#[derive(Default)]
pub struct Out {
    pub evs: Vec<Ev>,
    /// Some reply text was written this turn.
    any_text: bool,
    pending_break: bool,
}

impl Out {
    pub fn emit(&mut self, k: EventKind) {
        self.evs.push(Ev::Emit(k));
    }
    /// A new text block starts; separated from earlier reply text by a blank line.
    pub fn begin_text(&mut self) {
        if self.any_text {
            self.pending_break = true;
        }
    }
    pub fn text(&mut self, t: &str) {
        if t.is_empty() {
            return;
        }
        let text = if self.pending_break {
            format!("\n\n{t}")
        } else {
            t.to_string()
        };
        self.pending_break = false;
        self.any_text = true;
        self.evs.push(Ev::Emit(EventKind::Text { text }));
    }
    pub fn reasoning(&mut self, t: &str) {
        if !t.is_empty() {
            self.emit(EventKind::Reasoning { text: t.into() });
        }
    }
    pub fn tool_start(&mut self, id: &str, tool: ToolKind, title: String, detail: Option<String>) {
        self.emit(EventKind::ToolStart {
            id: id.into(),
            tool,
            title,
            detail,
        });
    }
    pub fn todos(&mut self, items: Vec<TodoItem>) {
        self.emit(EventKind::TodoList { items });
    }
    pub fn tool_end(&mut self, id: &str, ok: Option<bool>, output: Option<String>) {
        self.emit(EventKind::ToolEnd {
            id: id.into(),
            ok,
            output: output.map(|o| clip(&o, OUTPUT_MAX)).filter(|o| !o.trim().is_empty()),
        });
    }
    pub fn file(&mut self, f: FileTouch) {
        self.evs.push(Ev::File(f));
    }
    pub fn fail(&mut self, msg: impl Into<String>) {
        self.evs.push(Ev::Failed(msg.into()));
    }
    pub fn denial(&mut self, tool_id: Option<String>, command: String, reason: String) {
        self.evs.push(Ev::Denial {
            tool_id,
            command,
            reason,
        });
    }
    pub fn quota(&mut self, raw: String, reset_at: Option<String>, retrying: bool) {
        self.evs.push(Ev::Emit(EventKind::Quota {
            raw,
            reset_at,
            retrying,
        }));
    }
}

/// One CLI's stream parser. Stateful: partial deltas and their aggregates must be told apart.
pub trait Parser: Send {
    fn line(&mut self, v: &serde_json::Value, out: &mut Out);
    fn text_line(&mut self, _line: &str, _out: &mut Out) {}
    fn finish(&mut self, _out: &mut Out) {}
    /// Interactive protocols retain stdin until a verified terminal frame.
    fn interactive(&self) -> bool { false }
    fn take_input(&mut self) -> Vec<serde_json::Value> { vec![] }
    fn complete(&self) -> bool { false }
}

const OUTPUT_MAX: usize = 16 * 1024;
const PLAIN_MAX: usize = 64 * 1024;

/// Keeps the tail of long tool output; that's where errors and results end up.
fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut start = s.len() - max;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    format!("…\n{}", &s[start..])
}

/// Shortens paths under the working directory for display. macOS reports temp dirs both
/// with and without the `/private` prefix.
pub fn rel(cwd: &str, p: &str) -> String {
    let cwd = cwd.trim_end_matches('/');
    for base in [
        cwd.to_string(),
        format!("/private{cwd}"),
        cwd.strip_prefix("/private").unwrap_or(cwd).to_string(),
    ] {
        if let Some(r) = p.strip_prefix(&base).and_then(|r| r.strip_prefix('/')) {
            return r.to_string();
        }
    }
    p.to_string()
}

pub fn s(v: &serde_json::Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(str::to_string)
}

/// Read-only shell commands an executor may run without asking (CLIs that gate shell per
/// command). Permission bypass is reserved for explicit FullAuto execution (docs/01 §6).
pub const READONLY_SHELL: &[&str] = &[
    "git status",
    "git diff",
    "git log",
    "git show",
    "git branch",
    "ls",
    "pwd",
    "cat",
    "head",
    "tail",
    "wc",
    "rg",
    "grep",
];

/// How to start one turn.
pub struct Launch {
    pub args: Vec<String>,
    pub stdin: Option<String>,
    /// Inherited variables the CLI must not see.
    pub env_remove: Vec<String>,
    pub parser: Box<dyn Parser>,
}

/// Instruction prefix per role. Planning and review keep the model read-only and ask for constraints,
/// not implementation (docs/02 §5, docs/01 §6).
fn framed_prompt(role: Role, prompt: &str, first_turn: bool) -> String {
    match (role, first_turn) {
        // F16.b: long format spec lives in tokage-planning::prompt; native only adds read-only.
        (Role::Planner, true) => format!(
            "(Planning mode: stay read-only — do not modify files or run state-changing commands.)\n\n{prompt}"
        ),
        (Role::Planner, false) => format!(
            "(Planning mode: stay read-only. When revising the plan, you MUST strictly maintain the # Spec, # Contracts, # Tasks (with ```yaml code block), and # Notes markdown structure.)\n\n{prompt}"
        ),
        (Role::Reviewer, _) => format!(
            "You are the reviewer. Review the project and code changes. Stay read-only and do not modify any files or execute state-changing commands.\n\nRequirement:\n{prompt}"
        ),
        _ => prompt.to_string(),
    }
}

fn attach_guidance(guidance: &str, prompt: String) -> String {
    let guidance = guidance.trim();
    if guidance.is_empty() { prompt } else { format!("{guidance}\n\n{prompt}") }
}

fn full_prompt(req: &ChatRequest, guidance: &str) -> String {
    let mut prompt = if req.delegation_read_only {
        req.prompt.clone()
    } else {
        framed_prompt(req.effective_role(), &req.prompt, req.resume.is_none())
    };
    if !req.write_scope.is_empty() && req.effective_role().allows_writes() {
        prompt = format!("(Allowed write scope: {})\n\n{prompt}", req.write_scope.join(", "));
    }
    if let Some(f) = &req.plan_file {
        prompt = format!("(This session's current plan is in `{f}`. Read it before continuing.)\n\n{prompt}");
    }
    let prompt = attach_guidance(guidance, prompt);
    // A fresh session mid-conversation (e.g. the user switched models) carries the prior turns.
    if req.resume.is_some() || req.history.is_empty() {
        return prompt;
    }
    let transcript: Vec<String> = req
        .history
        .iter()
        .map(|h| format!("[{}]\n{}", h.role, h.text))
        .collect();
    format!(
        "Conversation so far:\n\n{}\n\n---\n\n{prompt}",
        transcript.join("\n\n")
    )
}

fn vendor_auto_launch(req: &ChatRequest) -> bool {
    match req.provider {
        ProviderId::CodexCli | ProviderId::AntigravityCli | ProviderId::Reasonix => true,
        // The installed legacy cursor-agent publishes `--auto-review`. Unified grok does not
        // publish a verified auto permission mode, so it stays on `--permission-mode default`.
        ProviderId::CursorCli => !req.cursor_unified,
        _ => false,
    }
}

fn launch(req: &ChatRequest, env: &ShellEnv) -> Result<Launch, String> {
    let a = adapter::adapter(req.provider)
        .ok_or_else(|| format!("{:?} can't run conversation turns yet.", req.provider))?;
    if let Some(command)=&req.context_compact {return a.build_compact(req,command);}
    let guidance = crate::guidance::injection(env, std::path::Path::new(&req.cwd));
    Ok(a.launch(req, full_prompt(req, &guidance)))
}

fn executable(providers: &[ProviderInfo], req: &ChatRequest) -> Result<PathBuf, String> {
    let p = providers
        .iter()
        .find(|p| p.id == req.provider)
        .ok_or("Unknown CLI")?;
    if !req.trusted.contains(&p.id) {
        return Err(format!(
            "{} hasn't been allowed to work in this project. Allow it under Settings → CLI management.",
            p.name
        ));
    }
    // An untested version still runs; the UI already says so (docs/01 §4).
    // A requested AGY turn establishes its own ACP session before sending a
    // prompt. Public CLI runs do not share the desktop's in-memory verification.
    let opens_own_session = p.id == ProviderId::AntigravityCli
        && p.status == ProviderStatus::UnknownAuth
        && req.antigravity_auth.is_some();
    if !opens_own_session && !matches!(p.status, ProviderStatus::Ready | ProviderStatus::UnsupportedVersion) {
        return Err(format!("{} is not ready. Check Settings → CLI management.", p.name));
    }
    p.path
        .as_ref()
        .map(PathBuf::from)
        .ok_or_else(|| format!("{} executable not found", p.name))
}

/// Pre-processes an event before emitting to bus or storage:
/// 1. Detects secrets written in `FileChange` diffs and raises a `Warning` event.
/// 2. Redacts all sensitive credential values and regex patterns to `[REDACTED]`.
/// 3. Bounds large chunks and formats text per R1 (OutputFilter).
pub fn process_event_for_emit(
    event: EventKind,
    filter: &filter::OutputFilter,
    mut emit_raw: impl FnMut(EventKind),
) {
    let mut warning = None;
    if let EventKind::FileChange { diff: Some(ref d), .. } = event {
        let additions: String = d
            .lines()
            .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
            .map(|l| &l[1..])
            .collect::<Vec<_>>()
            .join("\n");
        if filter.redactor().contains_secret(&additions) {
            warning = Some(EventKind::Warning {
                message: "A sensitive credential or API key was detected in file changes.".to_string(),
            });
        }
    }
    let filtered = filter.filter_event(event);
    emit_raw(filtered);
    if let Some(w) = warning {
        emit_raw(w);
    }
}

/// Sentinel returned by [`run_cli`] when the turn was cooperatively cancelled (F2.c).
/// Not surfaced as `EventKind::Error` (that would BLOCK pipeline tasks).
pub(crate) const TURN_CANCELLED: &str = "cancelled";

/// Runs one turn, publishing its events on the bus as `ChatOutput`. `mirror` is Tokage's folder
/// for copies of files the turn wrote outside its working directory.
/// Returns `true` when the turn ended because it was cancelled.
///
/// On success publishes `TurnSucceeded`; on classified failure publishes `TurnFailed`.
/// User-cancelled turns publish neither (F15.c).
pub async fn run_turn(
    bus: &Bus,
    mut req: ChatRequest,
    providers: Vec<ProviderInfo>,
    env: ShellEnv,
    mirror: Option<PathBuf>,
    cancel: Option<tokio::sync::watch::Receiver<bool>>,
) -> bool {
    if let Some(info) = providers.iter().find(|p|p.id==req.provider && p.id==ProviderId::CursorCli) {
        if let (Some(expected), Some(path)) = (info.cursor_family, &info.path) {
            let observed = crate::providers::cursor_cli::identify(std::path::Path::new(path), &env).await;
            if observed.map(|r|r.family) != Some(expected) {
                bus.publish(DomainEvent::ChatOutput {turn_id:req.turn_id.clone(),event:EventKind::Error{
                    message:"The selected Cursor CLI installation changed. Refresh it in CLI management.".into()}});
                return false;
            }
            req.cursor_unified = expected == crate::providers::CursorFamily::Unified;
        }
    }
    if req.provider == ProviderId::AntigravityCli {
        let configured = providers.iter().find(|p| p.id == req.provider).ok_or("Antigravity CLI is unavailable")
            .map_err(str::to_string).and_then(|p| antigravity_acp::configure(&mut req, &env, p));
        if let Err(message) = configured {
            bus.publish(DomainEvent::ChatOutput { turn_id: req.turn_id.clone(), event: EventKind::Error { message } });
            return false;
        }
    }
    let _workspace_owner = if req.effective_role().allows_writes() {
        match crate::direct::workspace_lease(&req.cwd) {
            Ok(owner) => Some(owner),
            Err(message) => {
                bus.publish(DomainEvent::ChatOutput {turn_id:req.turn_id.clone(),event:EventKind::Error{message}});
                return false;
            }
        }
    } else { None };
    if req.debug.as_ref().is_some_and(|c| c.output != debug::DebugOutput::Off) {
        bus.publish(DomainEvent::ChatOutput { turn_id: req.turn_id.clone(), event: debug::route_event(&req) });
    }
    let debug_config = req.debug.clone();
    let debug_provider = req.provider;
    let debug_model = req.model.clone();
    let filter = filter::OutputFilter::new(&env);
    let last_quota_reset: std::sync::Arc<std::sync::Mutex<Option<String>>> =
        std::sync::Arc::new(std::sync::Mutex::new(None));
    let turn_id = req.turn_id.clone();
    let emit_now = {
        let last_quota_reset = last_quota_reset.clone();
        let turn_id = turn_id.clone();
        move |event: EventKind| {
            let event = match (&debug_config, event) {
                (Some(c), EventKind::Thread { id }) if c.output != debug::DebugOutput::Off => EventKind::Thread { id: debug::encode_resume(c.output, debug_provider, &debug_model, &id) },
                (_, event) => event,
            };
            if let EventKind::Quota {
                reset_at: Some(ref r),
                ..
            } = event
            {
                if let Ok(mut slot) = last_quota_reset.lock() {
                    *slot = Some(r.clone());
                }
            }
            process_event_for_emit(event, &filter, |ev| {
                bus.publish(DomainEvent::ChatOutput {
                    turn_id: turn_id.clone(),
                    event: ev,
                });
            });
        }
    };

    // Provider result events can precede process exit. Keep completion behind the
    // end-state snapshot so frontend gates cannot race rollback evidence capture.
    let pending_done = std::sync::Mutex::new(Vec::new());
    let emit = |event: EventKind| {
        if matches!(event, EventKind::Done { .. }) {
            pending_done.lock().unwrap().push(event);
        } else { emit_now(event); }
    };

    if req.task_code.is_some() {
        if let Err(e) = crate::git::rollback::ensure_capture(&env, std::path::Path::new(&req.cwd), &req.turn_id).await {
            emit(EventKind::Error { message: format!("Cannot protect task workspace: {e}") });
            return false;
        }
    }

    // P2.m6: Full-auto and official auto share the worktree, snapshot and sandbox gate.
    // Auto is refused for a CLI that has no official reviewer instead of falling back.
    if req.auth_mode == Some(tokage_core::auth::AuthMode::Auto) && !vendor_auto_launch(&req) {
        emit(EventKind::Error {
            message: "This CLI has no official auto permission mode. It will not fall back to full auto.".into(),
        });
        return false;
    }
    if matches!(req.auth_mode, Some(tokage_core::auth::AuthMode::FullAuto) | Some(tokage_core::auth::AuthMode::Auto)) {
        let label = if req.auth_mode == Some(tokage_core::auth::AuthMode::Auto) { "Auto" } else { "Full-auto" };
        if cfg!(target_os = "windows") {
            emit(EventKind::Error {
                message: format!("{label} mode is not supported on Windows v1."),
            });
            return false;
        }
        let sandboxed = adapter::adapter(req.provider)
            .is_some_and(|a| a.meta().caps.supports_full_auto());
        if !sandboxed {
            emit(EventKind::Error {
                message: format!(
                    "{label} mode requires a supported workspace sandbox, but {:?} does not have one.",
                    req.provider
                ),
            });
            return false;
        }
        // P2.m6b: Must run inside a git worktree
        let git_info = crate::git::info(&env, std::path::Path::new(&req.cwd)).await;
        if (git_info.is_repo || req.provider == ProviderId::CodexCli) && !git_info.linked_worktree {
            emit(EventKind::Error {
                message: format!("{label} mode must run inside a git worktree to protect the workspace repository."),
            });
            return false;
        }
        // P2.m6b: Take git snapshot before turn execution
        if let Err(e) = crate::git::rollback::ensure_capture(&env, std::path::Path::new(&req.cwd), &req.turn_id).await {
            emit(EventKind::Error { message: format!("Cannot protect {label} workspace: {e}") });
            return false;
        }
    }

    let prepared_proxy = if let Some(ref p_cfg) = req.proxy {
        crate::proxy::prepare_turn_proxy(p_cfg, req.provider, &env).await.ok()
    } else {
        None
    };

    let final_cancel = cancel.clone();
    let mut result = match (executable(&providers, &req), launch(&req, &env), direct_allowed(&req, &env)) {
        (Ok(exe), Ok(l), Ok(())) => {
            if req.context_compact.is_some() && (!providers.iter().any(|p|p.id==req.provider && adapter::native_compact_available(p)) || req.debug.as_ref().is_some_and(|d|d.output!=debug::DebugOutput::Off)) {
                Err("Native compact capability is not verified for the installed CLI version".into())
            } else if req.provider == ProviderId::Reasonix && !crate::providers::reasonix_model_ready(&exe, &env, &req.model) {
                Err("Reasonix model verification expired, changed or does not cover this model. Select and verify the model under Settings → CLI management.".into())
            } else {
                run_with_compact(
                    &exe,
                    &req,
                    l,
                    &env,
                    mirror,
                    prepared_proxy.as_ref(),
                    &emit,
                    cancel,
                )
                .await
            }
        }
        (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e),
    };
    // The same exit path seals successful, failed, and cancelled turns. A failed seal
    // leaves restoration unavailable rather than accepting a later UI-time snapshot.
    if req.task_code.is_some() || matches!(req.auth_mode, Some(tokage_core::auth::AuthMode::FullAuto) | Some(tokage_core::auth::AuthMode::Auto)) {
        if let Err(e) = crate::git::rollback::seal(&env, std::path::Path::new(&req.cwd), &req.turn_id).await {
            emit(EventKind::Error { message: format!("Rollback evidence unavailable: {e}") });
        }
    }
    if final_cancel.as_ref().is_some_and(|rx| *rx.borrow()) { result = Err(TURN_CANCELLED.into()); }
    if result.is_ok() {
        for event in pending_done.lock().unwrap().drain(..) { emit_now(event); }
    }
    match result {
        Ok(()) => {
            bus.publish(DomainEvent::TurnSucceeded {
                provider: req.provider,
            });
            false
        }
        Err(message) if message == TURN_CANCELLED => true,
        Err(message) => {
            let kind = error::classify_error(Some(req.provider), &message, None);
            match kind {
                tokage_core::TurnErrorKind::AuthRequired => {
                    if req.provider == ProviderId::AntigravityCli { crate::providers::invalidate_antigravity_auth(&env); }
                    if req.provider == ProviderId::Reasonix {
                        if let Some(exe) = providers.iter().find(|p| p.id == req.provider).and_then(|p| p.path.as_deref()) {
                            crate::providers::reject_reasonix_model(std::path::Path::new(exe), &env, &req.model);
                        }
                    }
                    bus.publish(DomainEvent::ProviderDetected {
                        provider: req.provider,
                        status: ProviderStatus::NeedsLogin,
                    });
                }
                tokage_core::TurnErrorKind::RateLimited => {
                    bus.publish(DomainEvent::ProviderDetected {
                        provider: req.provider,
                        status: ProviderStatus::Melted,
                    });
                }
                tokage_core::TurnErrorKind::SpawnFailed => {
                    bus.publish(DomainEvent::ProviderDetected {
                        provider: req.provider,
                        status: ProviderStatus::NotInstalled,
                    });
                }
                _ => {}
            }
            let melted_until = if kind == tokage_core::TurnErrorKind::RateLimited {
                last_quota_reset
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
            } else {
                None
            };
            bus.publish(DomainEvent::TurnFailed {
                provider: req.provider,
                kind,
                message: message.clone(),
                melted_until,
            });
            emit(EventKind::Error { message });
            false
        }
    }
}

/// Preserve normal supervision, trust, cancellation and process cleanup for both phases.
async fn run_with_compact(
    exe:&std::path::Path, req:&ChatRequest, initial:Launch, env:&ShellEnv,
    mirror:Option<PathBuf>, proxy:Option<&crate::proxy::PreparedTurnProxy>,
    emit:&(impl Fn(EventKind)+Sync), cancel:Option<tokio::sync::watch::Receiver<bool>>,
)->Result<(),String> {
    if req.context_compact.is_none() {return run_cli(exe,req,initial,env,mirror,proxy,emit,cancel).await;}
    let receipt=std::sync::Mutex::new(None);
    run_cli(exe,req,initial,env,mirror.clone(),proxy,&|event| {
        match event {
            EventKind::Done{..}=>*receipt.lock().unwrap()=Some(event),
            // Summary prose belongs to the native session, not the user's answer.
            EventKind::Text{..}|EventKind::Reasoning{..}=>(),
            _=>emit(event),
        }
    },cancel.clone()).await?;
    let overhead=receipt.into_inner().unwrap().ok_or("Native compact ended without confirmation")?;
    if overhead.usage().is_none_or(|u|u.source!=tokage_core::UsageSource::Structured) {return Err("Native compact output degraded without a verified receipt".into());}
    emit(EventKind::ContextCompact{confirmed:true,receipt:Box::new(overhead)});
    if cancel.as_ref().is_some_and(|c|*c.borrow()) {return Err(TURN_CANCELLED.into());}
    let mut carrier=req.clone();carrier.context_compact=None;
    let next=launch(&carrier, env)?;
    run_cli(exe,&carrier,next,env,mirror,proxy,emit,cancel).await
}

/// Re-checked at launch: the CLI's config may have changed since detection.
fn direct_allowed(req: &ChatRequest, env: &ShellEnv) -> Result<(), String> {
    if req.provider == ProviderId::CursorCli {
        let family = if req.cursor_unified { crate::providers::CursorFamily::Unified } else { crate::providers::CursorFamily::Legacy };
        if req.resume.as_deref().is_some_and(|id|crate::providers::cursor_cli::resume_id(family,id,env).is_none()) {
            return Err("Select the Cursor or Grok Build installation that owns this session to resume it.".into());
        }
    }
    if req.mode != TurnMode::Direct { return Ok(()); }
    let limit = if req.cursor_unified { cursor::grok_direct_limit(env, Some(&req.cwd)) }
        else { direct_limit(req.provider, env, Some(&req.cwd)) };
    match limit {
        Some(DirectLimit::CursorUnsafePermissions { detail }) => Err(format!(
            "Cursor CLI's permission settings let commands run without asking ({}), so Tokage \
             won't use it in Direct mode. See Settings → CLI management.",
            detail.join(", ")
        )),
        _ => Ok(()),
    }
}

/// Starts from an empty environment: the login env trimmed to this CLI's own credentials
/// (docs/11 §6.3), minus `remove`, with proxy configuration applied (docs/12).
pub(crate) fn apply_env(
    cmd: &mut tokio::process::Command,
    id: ProviderId,
    env: &ShellEnv,
    remove: &[String],
    proxy: Option<&crate::proxy::PreparedTurnProxy>,
) {
    cmd.env_clear()
        .envs(child_env::assemble_with_proxy(id, env, remove, proxy))
        .env("NO_COLOR", "1");
}

/// Resolves when cooperative cancel is requested. Pending forever when `cancel` is `None`.
async fn wait_cancel(cancel: &mut Option<tokio::sync::watch::Receiver<bool>>) {
    match cancel {
        Some(rx) => loop {
            if *rx.borrow_and_update() {
                return;
            }
            if rx.changed().await.is_err() {
                return;
            }
        },
        None => std::future::pending::<()>().await,
    }
}

// Detached pipe readers must not survive early errors or cancellation.
struct AbortOnDrop<T>(tokio::task::JoinHandle<T>);
impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) { self.0.abort(); }
}

async fn run_cli(
    exe: &std::path::Path,
    req: &ChatRequest,
    l: Launch,
    env: &ShellEnv,
    mirror: Option<PathBuf>,
    proxy: Option<&crate::proxy::PreparedTurnProxy>,
    emit: &impl Fn(EventKind),
    mut cancel: Option<tokio::sync::watch::Receiver<bool>>,
) -> Result<(), String> {
    if req.provider == ProviderId::AntigravityCli && req.antigravity_auth != Some(antigravity_acp::Auth::Google) {
        crate::providers::require_antigravity_api_key(env)?;
    }
    let process = if req.cursor_unified { ProviderId::GrokCli } else { req.provider };
    crate::usage_query::guard_dispatch(req.provider,exe,env,proxy).await?;
    let Launch {
        mut args,
        stdin,
        env_remove,
        mut parser,
    } = l;
    let codex_output = if req.provider == ProviderId::CodexCli {
        req.output_schema.as_ref().map(|schema| codex::OutputContract::prepare(schema, &mut args)).transpose()?
    } else { None };
    let _aider_message = if req.provider == ProviderId::Aider { Some(aider::prepare(req, env, &mut args).await?) } else { None };
    if req.provider == ProviderId::Opencode && args.first().is_some_and(|a| a == "run") { opencode::prepare(exe, env, &mut args).await?; }
    let _kiro_runtime = if req.provider == ProviderId::KiroCli && args.first().is_some_and(|a| a == "chat") { Some(kiro::prepare(req, env, &mut args)?) } else { None };
    let mut files = files::Files::start(env, &req.cwd, mirror.clone()).await;

    let use_os_sandbox = (cfg!(target_os = "macos") || cfg!(target_os = "linux"))
        && adapter::adapter(req.provider).is_some_and(|a| a.meta().caps.has(adapter::Caps::OS_SANDBOX));

    let forced_port = proxy.and_then(|p| {
        if p.forced {
            p.relay_handle.as_ref().map(|r| r.port)
        } else {
            None
        }
    });

    #[cfg(target_os = "macos")]
    let reasonix_runtime = if req.provider == ProviderId::Reasonix && use_os_sandbox {
        let app_data = mirror.as_ref().and_then(|m| m.parent().map(|p| p.to_string_lossy().into_owned()));
        Some(reasonix_sandbox::Runtime::start(env, &req.cwd, app_data.as_deref(), forced_port,
            req.effective_role().is_read_only()).await?)
    } else { None };
    #[cfg(target_os = "macos")]
    let reasonix_command = reasonix_runtime.as_ref().map(|r| r.command(exe, &args)).transpose()?;
    #[cfg(not(target_os = "macos"))]
    let reasonix_command: Option<tokio::process::Command> = None;

    let mut cmd = if let Some(cmd) = reasonix_command { cmd }
    else if req.cursor_unified {
        let app_data = mirror.as_ref().and_then(|m|m.parent()).and_then(|p|p.to_str());
        let access = if req.effective_role().is_read_only() { crate::sandbox::GrokAccess::ReadOnly } else { crate::sandbox::GrokAccess::Workspace };
        crate::sandbox::grok_command(exe, &args, &req.cwd, env, app_data, forced_port, access)?
    }
    else if req.provider == ProviderId::AntigravityCli && req.effective_role().is_read_only() {
        if !use_os_sandbox { return Err("Antigravity read-only roles require the OS sandbox".into()); }
        let app_data = mirror.as_ref().and_then(|m| m.parent().map(|p| p.to_string_lossy().into_owned()));
        crate::sandbox::create_antigravity_read_only_command(exe, &args, &req.cwd,
            env.vars.get("HOME").map(String::as_str), app_data.as_deref(), forced_port)?
    } else if req.provider == ProviderId::AntigravityCli && matches!(req.auth_mode, Some(tokage_core::AuthMode::FullAuto) | Some(tokage_core::AuthMode::Auto)) {
        let app_data = mirror.as_ref().and_then(|m| m.parent()).and_then(|p| p.to_str());
        crate::sandbox::create_antigravity_full_auto_command(exe, &args, &req.cwd,
            env.vars.get("HOME").map(String::as_str), app_data, forced_port)?
    } else if (matches!(req.provider, ProviderId::Aider | ProviderId::Opencode | ProviderId::KiroCli)
        || (req.delegation_read_only && req.provider != ProviderId::CodexCli))
        && req.effective_role().is_read_only()
    {
        if !use_os_sandbox { return Err("Read-only roles require an OS sandbox".into()); }
        let app_data = mirror.as_ref().and_then(|m| m.parent().map(|p| p.to_string_lossy().into_owned()));
        crate::sandbox::create_read_only_command(process, exe, &args, &req.cwd,
            env.vars.get("HOME").map(String::as_str), app_data.as_deref(), forced_port)?
    } else if use_os_sandbox {
        let app_data = mirror
            .as_ref()
            .and_then(|m| m.parent().map(|p| p.to_string_lossy().into_owned()));
        crate::sandbox::create_sandboxed_command(
            process,
            exe,
            &args,
            &req.cwd,
            env.vars.get("HOME").map(|s| s.as_str()),
            app_data.as_deref(),
            forced_port,
        )?
    } else {
        let mut c = tokio::process::Command::new(exe);
        c.args(&args);
        c
    };

    apply_env(&mut cmd, process, env, &env_remove, proxy);
    if req.cursor_unified {
        // Headless creates a per-process socket by default. Do not attach a
        // workspace-scoped turn to an independently launched, more privileged host.
        cmd.env_remove("GROK_AGENT_HOST_SOCKET").env_remove("GROK_LEADER_SOCKET");
    }
    if req.provider == ProviderId::Aider { cmd.env("PYTHONUNBUFFERED", "1"); }
    if req.provider == ProviderId::Opencode {
        cmd.env("OPENCODE_CONFIG_CONTENT", opencode::runtime_config(req, env)?).env("PWD", &req.cwd);
        if opencode::managed_worktree(&req.cwd, mirror.as_deref().and_then(std::path::Path::parent)) {
            cmd.env("OPENCODE_CONFIG_PROJECT_DISABLE", "1").env("OPENCODE_DISABLE_PROJECT_CONFIG", "1");
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(runtime) = &reasonix_runtime { runtime.apply_env(&mut cmd, env); }
    cmd.current_dir(&req.cwd)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::proc::isolate(&mut cmd);
    let name = exe
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let run_dir = req.process_registry_dir.clone().or_else(crate::proc::get_run_dir)
        .or_else(|| mirror.as_ref().and_then(|m| m.parent()).map(|p| p.join("run")));
    // Direct execution records intent before spawning. A crash before PID capture
    // remains unresolved rather than treating an absent children file as idle.
    let direct_intent=if cfg!(unix) && req.direct_execution {
        req.process_registry_dir.as_ref().map(|dir|crate::proc::PendingOperation::prepare(dir).map_err(|e|format!("Cannot persist direct launch intent: {e}"))).transpose()?
    }else{None};
    let mut codex_context = (req.provider == ProviderId::CodexCli
        && args.first().is_some_and(|arg| arg == "exec"))
        .then(|| codex_context_usage::ExecContextUsage::new(cmd.as_std(), std::path::Path::new(&req.cwd)))
        .flatten();
    let mut child = match cmd.spawn() {
        Ok(child)=>child,
        Err(error)=>{
            if let Some(intent)=direct_intent {intent.unspawned().map_err(|e|e.to_string())?;}
            return Err(format!("Failed to start {name}: {error}"));
        }
    };
    let group = crate::proc::Group::with_dir_cmd(&child, run_dir, Some(name.clone()));
    if let Some(intent)=direct_intent {
        intent.spawned(child.id().ok_or("Direct process PID unavailable")?).map_err(|e|format!("Cannot persist direct process identity: {e}"))?;
        // The direct service reconciles this intent only after native cleanup.
    }
    let role = req.effective_role();
    let tier = req.timeout_tier.unwrap_or(match role {
        Role::Planner | Role::Reviewer => TimeoutTier::Planning,
        Role::Executor | Role::Tester => TimeoutTier::Standard,
    });
    let mult = req.timeout_multiplier.unwrap_or(1.0);
    let limits = TimeoutLimits::resolved(
        tier,
        mult,
        req.idle_timeout_secs,
        req.hard_timeout_secs,
    );

    let hard = tokio::time::sleep(limits.hard);
    tokio::pin!(hard);
    let mut stdin_failure = None;
    let mut protocol_stdin = child.stdin.take();
    if let (Some(text), Some(pipe)) = (stdin, protocol_stdin.as_mut()) {
        let written = tokio::select! {
            biased;
            _ = wait_cancel(&mut cancel) => Err(TURN_CANCELLED.to_string()),
            _ = &mut hard => Err("Command timed out (hard timeout exceeded while writing stdin)".into()),
            result = pipe.write_all(text.as_bytes()) => result.map_err(|e| e.to_string()),
        };
        if let Err(error) = written {
            if error == TURN_CANCELLED || error.contains("hard timeout exceeded") {
                group.kill().await;
                let _ = child.kill().await;
                return Err(error);
            }
            // A CLI can reject input and exit before reading it. Drain its protocol/stderr
            // so authentication/quota errors are not hidden by a racing BrokenPipe.
            stdin_failure = Some(format!("Failed to send CLI prompt: {error}"));
        }
    }
    if !parser.interactive() { protocol_stdin.take(); }
    let stderr = child.stderr.take();
    let mut stderr_task = AbortOnDrop(tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(s) = stderr {
            let mut lines = BufReader::new(s).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                if buf.len() < 64 * 1024 {
                    buf.push_str(&l);
                    buf.push('\n');
                }
            }
        }
        buf
    }));


    let stdout = child.stdout.take().ok_or("stdout unavailable")?;
    let mut lines = BufReader::new(stdout).lines();
    let mut out = Out::default();
    let mut opencode_receipt = opencode::Receipt::default();
    let mut done: Option<EventKind> = None;
    let mut failure: Option<String> = None;
    let mut approval_requested = false;
    let mut quota_emitted = false;
    let mut recognised = false;
    let mut plain = String::new();
    let mut filter = filter::OutputFilter::new(env);

    loop {
        // Hard timeout always runs; idle pauses only while waiting for approval (09 §2.2, F3.b).
        let next_line: Result<Result<Option<String>, std::io::Error>, TimeoutKind> = if approval_requested {
            tokio::select! {
                biased;
                _ = wait_cancel(&mut cancel) => {
                    group.kill().await;
                    let _ = child.kill().await;
                    for k in files.finish(env).await {
                        emit(k);
                    }
                    return Err(TURN_CANCELLED.into());
                }
                _ = &mut hard => Err(TimeoutKind::Hard),
                line = lines.next_line() => Ok(line),
            }
        } else {
            tokio::select! {
                biased;
                _ = wait_cancel(&mut cancel) => {
                    group.kill().await;
                    let _ = child.kill().await;
                    for k in files.finish(env).await {
                        emit(k);
                    }
                    return Err(TURN_CANCELLED.into());
                }
                _ = &mut hard => Err(TimeoutKind::Hard),
                res = tokio::time::timeout(limits.idle, lines.next_line()) => match res {
                    Err(_) => Err(TimeoutKind::Idle),
                    Ok(line) => Ok(line),
                },
            }
        };

        let line = match next_line {
            Err(timeout_kind) => {
                group.kill().await;
                let _ = child.kill().await;
                for k in files.finish(env).await {
                    emit(k);
                }
                return Err(format!("Command timed out ({} timeout exceeded)", timeout_kind.as_str()));
            }
            Ok(Ok(Some(line))) => line,
            Ok(Ok(None)) => break,
            Ok(Err(e)) => {
                tracing::warn!("Failed to read child stdout line: {e}");
                break;
            }
        };

        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
            if req.provider == ProviderId::Opencode { opencode_receipt.observe(&v); }
            parser.line(&v, &mut out);
        } else {
            parser.text_line(&line, &mut out);
            for fl in filter.push_line(&line) {
                if plain.len() < PLAIN_MAX {
                    plain.push_str(&fl);
                    plain.push('\n');
                }
            }
        }
        for message in parser.take_input() {
            let mut bytes = serde_json::to_vec(&message).map_err(|e|e.to_string())?;
            bytes.push(b'\n');
            let Some(pipe) = protocol_stdin.as_mut() else { return Err("CLI protocol stdin unavailable".into()); };
            let sent = tokio::select! {
                biased;
                _ = wait_cancel(&mut cancel) => Err(TURN_CANCELLED.to_string()),
                _ = &mut hard => Err("Command timed out writing protocol input".into()),
                result = pipe.write_all(&bytes) => result.map_err(|e|e.to_string()),
            };
            if let Err(error) = sent {group.kill().await;let _=child.kill().await;return Err(error);}
        }
        recognised |= !out.evs.is_empty();
        for ev in std::mem::take(&mut out.evs) {
            match ev {
                // Held back so the end-of-turn file scan lands before the turn closes.
                Ev::Emit(k @ EventKind::Done { .. }) => done = Some(k),
                Ev::Emit(k @ EventKind::Quota { .. }) => {
                    quota_emitted = true;
                    if let EventKind::Quota { ref reset_at, .. } = k {
                        let resets_at = reset_at.as_deref().and_then(|r| r.parse::<i64>().ok());
                        crate::usage::record_cli_output_usage(
                            req.provider,
                            crate::usage::UsageSnapshot {
                                windows: vec![crate::usage::UsageWindow {
                                    window_minutes: 300,
                                    used_percent: 100.0,
                                    resets_at,
                                }],
                                observed_at: Some(quota::format_unix_to_utc_iso(
                                    std::time::SystemTime::now()
                                        .duration_since(std::time::SystemTime::UNIX_EPOCH)
                                        .map(|d| d.as_secs() as i64)
                                        .unwrap_or(0),
                                )),
                                details: None, source: crate::usage::UsageSource::CliOutput,
                            },
                        );
                    }
                    emit(k);
                }
                Ev::Emit(EventKind::Error { message }) => {
                    failure = Some(message.clone());
                    emit(EventKind::Error { message });
                }
                Ev::Emit(k) => {
                    if let Some(context) = &mut codex_context {
                        context.observe(&k);
                    }
                    emit(k);
                }
                Ev::File(f) => {
                    if role.is_read_only() {
                        // R7: Planning and reviewer windows are read-only; terminate immediately and alert.
                        group.kill().await;
                        let _ = child.kill().await;
                        let ch = files.change(env, f.clone()).await;
                        emit(ch);
                        emit(EventKind::Warning {
                            message: format!(
                                "Read-only window ({}) attempted file modification: {} (R7)",
                                role.as_str(),
                                f.path
                            ),
                        });
                        emit(EventKind::Error {
                            message: format!(
                                "Turn terminated: file modification in read-only window ({}) (R7)",
                                role.as_str()
                            ),
                        });
                        return Err(format!(
                            "Turn terminated: file modification in read-only window ({}) (R7)",
                            role.as_str()
                        ));
                    }
                    if !req.write_scope.is_empty() {
                        let pack = crate::sandbox::builtin_pack_policy();
                        let mut cx = tokage_core::command_policy::Context::new(&req.cwd);
                        cx.home = env.vars.get("HOME").cloned();
                        cx.write_scope = Some(req.write_scope.clone());
                        let verdict = tokage_core::command_policy::Policy::new(&pack, &[]).classify_edit(&f.path, &cx);
                        if verdict.reasons.iter().any(|r| r.code == "outside_write_scope") {
                            emit(EventKind::Warning {
                                message: format!(
                                    "File edit outside write_scope: {} (scope: {:?})",
                                    f.path, req.write_scope
                                ),
                            });
                        }
                    }
                    emit(files.change(env, f).await);
                }
                Ev::Failed(m) => {
                    failure = Some(m);
                    if req.provider == ProviderId::Aider { group.kill().await; }
                }
                Ev::Denial { tool_id, command, reason } => {
                    let pack = crate::sandbox::builtin_pack_policy();
                    let mut cx = tokage_core::command_policy::Context::new(&req.cwd);
                    cx.home = env.vars.get("HOME").cloned();
                    cx.write_scope = if req.write_scope.is_empty() { None } else { Some(req.write_scope.clone()) };
                    let verdict = tokage_core::command_policy::Policy::new(&pack, &[]).classify(&command, &cx);
                    let outcome = tokage_core::auth::decide(
                        req.auth_mode.unwrap_or(tokage_core::auth::AuthMode::AskSensitive),
                        role,
                        &verdict,
                    );
                    match outcome.decision {
                        tokage_core::auth::Decision::Deny => {
                            let message = if verdict.level == tokage_core::command_policy::Level::Forbidden {
                                format!("Forbidden redline command rejected (R13): {command}")
                            } else {
                                format!("Command rejected by role/policy ({}): {command}", outcome.reason)
                            };
                            failure = Some(message.clone());
                            emit(EventKind::Error { message });
                        }
                        tokage_core::auth::Decision::Ask => {
                            approval_requested = true;
                            let req_id = format!("apr_{}_{}", req.turn_id, tool_id.as_deref().unwrap_or("0"));
                            emit(EventKind::ApprovalRequest {
                                id: req_id,
                                tool_id,
                                command,
                                level: "sensitive".into(),
                                reason,
                                recoverable: verdict.recoverable,
                            });
                        }
                        tokage_core::auth::Decision::Allow => {}
                    }
                }
            }
        }
        if parser.complete() {
            // EOF asks the stdio server to exit; Done remains provisional until clean exit.
            protocol_stdin.take();
        }
    }


    if req.provider != ProviderId::Opencode {
        parser.finish(&mut out);
        recognised |= !out.evs.is_empty();
        for ev in std::mem::take(&mut out.evs) {
            match ev {
                Ev::Emit(k @ EventKind::Done { .. }) => done = Some(k),
                Ev::Emit(k) => emit(k),
                Ev::File(f) => emit(files.change(env, f).await),
                Ev::Failed(m) => failure = Some(m),
                Ev::Denial { .. } => {}
            }
        }
    }

    if let Some(fl) = filter.flush() {
        if plain.len() < PLAIN_MAX {
            plain.push_str(&fl);
            plain.push('\n');
        }
    }

    let waited = tokio::select! {
        biased;
        _ = wait_cancel(&mut cancel) => Err(TURN_CANCELLED.to_string()),
        _ = &mut hard => Err("Command timed out (hard timeout exceeded while waiting for exit)".into()),
        result = tokio::time::timeout(limits.exit, child.wait()) => match result {
            Ok(result) => result.map_err(|e| e.to_string()),
            Err(_) => Err("Command timed out waiting for process exit (exit timeout exceeded)".into()),
        },
    };
    let status = match waited {
        Ok(status) => status,
        Err(error) => { group.kill().await; let _ = child.kill().await; return Err(error); },
    };
    let codex_finished_at = codex_context.as_ref().and_then(|_| codex_context_usage::now_ms());
    if req.provider == ProviderId::Opencode && status.success() && failure.is_none() {
        let reconciled = tokio::select! {
            biased;
            _ = wait_cancel(&mut cancel) => {
                group.kill().await;
                for k in files.finish(env).await { emit(k); }
                return Err(TURN_CANCELLED.into());
            }
            _ = &mut hard => Err("Command timed out during OpenCode usage reconciliation".into()),
            result = opencode_receipt.reconcile(exe, env, &req.cwd) => result,
        };
        match reconciled {
            Ok(events) => {
                for event in events {
                    parser.line(&event, &mut out);
                }
            }
            Err(message) => failure = Some(message),
        }
    }
    if req.provider == ProviderId::Opencode {
        parser.finish(&mut out);
        recognised |= !out.evs.is_empty();
        for ev in std::mem::take(&mut out.evs) {
            match ev {
                Ev::Emit(k @ EventKind::Done { .. }) => done = Some(k),
                Ev::Emit(k) => emit(k),
                Ev::File(f) => emit(files.change(env, f).await),
                Ev::Failed(m) => failure = Some(m),
                Ev::Denial { .. } => {}
            }
        }
    }
    group.kill().await;
    let stderr = match tokio::time::timeout(Duration::from_secs(1), &mut stderr_task.0).await {
        Ok(Ok(text)) => text,
        _ => return Err("CLI stderr stream did not close after process cleanup".into()),
    };
    // Edits no event mentioned (shell redirects, scripts) still show up, even after a failure.
    let finishing_changes = files.finish(env).await;
    for k in &finishing_changes {
        emit(k.clone());
    }
    if role.is_read_only() && !finishing_changes.is_empty() {
        failure = Some(format!("Turn terminated: external file modification in read-only window ({}) (R7)", role.as_str()));
        emit(EventKind::Warning {
            message: format!(
                "Read-only window ({}): external file modification detected on disk",
                role.as_str()
            ),
        });
    }
    if !req.write_scope.is_empty() {
        let pack = crate::sandbox::builtin_pack_policy();
        let mut cx = tokage_core::command_policy::Context::new(&req.cwd);
        cx.home = env.vars.get("HOME").cloned();
        cx.write_scope = Some(req.write_scope.clone());
        for k in &finishing_changes {
            if let EventKind::FileChange { path, .. } = k {
                let verdict = tokage_core::command_policy::Policy::new(&pack, &[]).classify_edit(path, &cx);
                if verdict.reasons.iter().any(|r| r.code == "outside_write_scope") {
                    emit(EventKind::Warning {
                        message: format!(
                            "File edit outside write_scope: {} (scope: {:?})",
                            path, req.write_scope
                        ),
                    });
                }
            }
        }
    }
    let err_msg = {
        let tail: Vec<&str> = stderr.lines().filter(|l| !l.trim().is_empty()).collect();
        let tail = tail[tail.len().saturating_sub(10)..].join("\n");
        failure.clone().unwrap_or_else(|| format!("{name} exited with {status}. {tail}").trim().to_string())
    };

    if !quota_emitted {
        if let Some(qm) = quota::match_quota(Some(req.provider), &err_msg) {
            let resets_at = qm.reset_at.as_deref().and_then(|r| r.parse::<i64>().ok());
            crate::usage::record_cli_output_usage(
                req.provider,
                crate::usage::UsageSnapshot {
                    windows: vec![crate::usage::UsageWindow {
                        window_minutes: 300,
                        used_percent: qm.percent.unwrap_or(100.0),
                        resets_at,
                    }],
                    observed_at: Some(quota::format_unix_to_utc_iso(
                        std::time::SystemTime::now()
                            .duration_since(std::time::SystemTime::UNIX_EPOCH)
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0),
                    )),
                    details: None, source: crate::usage::UsageSource::CliOutput,
                },
            );
            emit(EventKind::Quota {
                raw: qm.raw,
                reset_at: qm.reset_at,
                retrying: false,
            });
        }
    }


    if cancel.as_ref().is_some_and(|rx| *rx.borrow()) { return Err(TURN_CANCELLED.into()); }
    if hard.is_elapsed() { return Err("Command timed out (hard timeout exceeded during final evidence)".into()); }
    // A success-shaped frame is provisional until process exit. Fatal protocol
    // errors, rejected commands or a nonzero exit must never be masked by Done.
    if let Some(message) = failure { return Err(message); }
    if !status.success() {
        return Err(err_msg);
    }
    if let Some(error) = stdin_failure { return Err(error); }
    if let Some(mut d) = done {
        if let Some(output) = &codex_output { emit(output.result()?); }
        if let (Some((context, finished_ms)), EventKind::Done { context_tokens, .. }) =
            (codex_context.zip(codex_finished_at), &mut d)
        {
            if context_tokens.is_none() {
                // Optional local telemetry must never block or reject a completed model turn.
                let read = tokio::task::spawn_blocking(move || context.resolve(finished_ms));
                if let Ok(Ok(Some(value))) = tokio::time::timeout(Duration::from_millis(500), read).await {
                    *context_tokens = Some(value);
                }
            }
        }
        emit(d);
        return Ok(());
    }
    if approval_requested {
        return Ok(());
    }
    // A format the parser doesn't know (e.g. an untested CLI version): show what it printed (ParseError degradation P4.m3a).
    if !recognised && status.success() && !plain.trim().is_empty() {
        emit(EventKind::Warning {
            message: "Output format not recognized; degraded to plain text display with estimated usage (P4.m3a)".into(),
        });
        emit(EventKind::Text {
            text: clip(plain.trim_end(), PLAIN_MAX),
        });
        emit(EventKind::Done {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            api_calls: None,
            context_tokens: None,
            cost_usd: None,
            premium_requests: None, credits: None,
            source: tokage_core::UsageSource::Estimated,
        });
        return Ok(());
    }
    Err(err_msg)
}


#[cfg(test)]
mod f12_phase_tests {
    use super::*;

    #[tokio::test]
    #[cfg(unix)]
    async fn codex_structured_receipt_requires_clean_exit_and_native_file() {
        use std::os::unix::fs::PermissionsExt;
        let env = crate::env::capture().await;
        let root = tempfile::tempdir().unwrap();
        let workspace = root.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        let exe = root.path().join("codex-fixture");
        for (payload, exit, expected) in [
            (Some(r#"{"verdict":"PASS","findings":[]}"#), 0, true),
            (None, 0, false),
            (Some("prefix {}"), 0, false),
            (Some(r#"{"verdict":"PASS","findings":[]}"#), 1, false),
        ] {
            let write = payload.map(|p| format!("printf '%s' '{p}' > \"$result\"\n")).unwrap_or_default();
            std::fs::write(&exe, format!("#!/bin/sh\nwhile [ \"$#\" -gt 0 ]; do\nif [ \"$1\" = '--output-last-message' ]; then shift; result=$1; fi\nshift\ndone\ncat >/dev/null\n{write}printf '%s\\n' '{{\"type\":\"item.completed\",\"item\":{{\"id\":\"prose\",\"type\":\"agent_message\",\"text\":\"PASS\"}}}}' '{{\"type\":\"turn.completed\",\"usage\":{{}}}}'\nexit {exit}\n")).unwrap();
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
            let mut req = testing::request(ProviderId::CodexCli);
            req.cwd = workspace.to_string_lossy().into_owned();
            req.role = Some(Role::Reviewer);
            req.output_schema = Some(serde_json::json!({"type":"object"}));
            let events = std::sync::Mutex::new(Vec::new());
            let result = run_cli(&exe, &req, launch(&req, &env).unwrap(), &env, None, None,
                &|event| events.lock().unwrap().push(event), None).await;
            assert_eq!(result.is_ok(), expected, "{payload:?}, exit {exit}: {result:?}");
            let events = events.lock().unwrap();
            assert_eq!(events.iter().filter(|e| matches!(e, EventKind::StructuredOutput{..})).count(), usize::from(expected));
            assert_eq!(events.iter().any(|e| matches!(e, EventKind::Done{..})), expected);
        }
    }

    #[tokio::test]
    #[cfg(not(target_os = "windows"))]
    async fn codex_workspace_grant_rejects_main_checkout_and_non_repository() {
        let env = crate::env::capture().await;
        let root = tempfile::tempdir().unwrap();
        for is_repo in [false, true] {
            if is_repo {
                let result = tokio::process::Command::new("git").arg("init").current_dir(root.path()).output().await.unwrap();
                assert!(result.status.success());
            }
            let mut req = testing::request(ProviderId::CodexCli);
            req.cwd = root.path().to_string_lossy().into_owned();
            req.auth_mode = Some(tokage_core::auth::AuthMode::FullAuto);
            let bus = Bus::new();
            let mut rx = bus.subscribe();
            run_turn(&bus, req, vec![], env.clone(), None, None).await;
            let mut blocked = false;
            while let Ok(event) = rx.try_recv() {
                match event {
                    DomainEvent::ChatOutput { event: EventKind::Error { message }, .. } => {
                        blocked |= message.contains("must run inside a git worktree");
                    }
                    DomainEvent::TurnSucceeded { .. } => panic!("workspace grant escaped checkout validation"),
                    _ => {}
                }
            }
            assert!(blocked, "must reject before CLI launch, repository={is_repo}");
        }
    }

    #[test]
    fn f12b_phase_never_review_or_test() {
        let mut req = testing::request(ProviderId::ClaudeCode);
        req.role = Some(Role::Reviewer);
        assert_eq!(req.effective_phase(), "EXECUTION");
        req.role = Some(Role::Tester);
        assert_eq!(req.effective_phase(), "EXECUTION");
        req.role = Some(Role::Planner);
        assert_eq!(req.effective_phase(), "PLANNING");
        req.role = Some(Role::Executor);
        req.mode = TurnMode::Direct;
        assert_eq!(req.effective_phase(), "DIRECT");
        req.phase = Some("REPAIR".into());
        assert_eq!(req.effective_phase(), "REPAIR");
        req.phase = Some("EXECUTION".into());
        assert_eq!(req.effective_phase(), "EXECUTION");
    }
}

pub mod testing {
    #[cfg(test)]
    tokio::task_local! {
        pub(crate) static TIMEOUT_TEST_OVERRIDES: (Option<u64>, Option<u64>);
    }
    use super::*;

    /// A minimal turn request for launch tests.
    pub fn request(provider: ProviderId) -> ChatRequest {
        ChatRequest {
            conversation: None,
            direct_tip: None,
            context_compact:None,
            turn_id: "t".into(),
            cwd: "/".into(),
            prompt: "p".into(),
            mode: TurnMode::Direct,
            provider,
            model: "m".into(),
            effort: None,
            fast: false,
            tier: None,
            history: vec![],
            resume: None,
            fork: false,
            trusted: vec![],
            plan_file: None,
            session_id: None,
            project_id: None,
            session_allowed: vec![],
            auth_mode: None,
            role: None,
            write_scope: vec![],
            timeout_tier: None,
            timeout_multiplier: None,
            idle_timeout_secs: None,
            hard_timeout_secs: None,
            proxy: None,
            plan_id: None,
            task_id: None,
            task_code: None,
            domain: None,
            phase: None,
            attempt_id: None,
            debug: None,
            debug_requested: None,
            process_registry_dir: None,
            direct_execution: false,
            delegation_read_only: false,
            antigravity_auth: None,
            cursor_unified: false,
            output_schema: None,
        }
    }

    /// Feeds a recorded fixture through a parser.
    pub fn replay(parser: &mut dyn Parser, name: &str) -> Vec<Ev> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        let text = std::fs::read_to_string(path).unwrap();
        let mut out = Out::default();
        let mut all = vec![];
        for line in text.lines() {
            if let Ok(v) = serde_json::from_str(line) {
                parser.line(&v, &mut out);
                all.append(&mut out.evs);
            } else {
                parser.text_line(line, &mut out);
                all.append(&mut out.evs);
            }
        }
        parser.finish(&mut out);
        all.append(&mut out.evs);
        all
    }

    pub fn text(evs: &[Ev]) -> String {
        evs.iter()
            .filter_map(|e| match e {
                Ev::Emit(EventKind::Text { text }) => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    pub fn count(evs: &[Ev], f: impl Fn(&EventKind) -> bool) -> usize {
        evs.iter()
            .filter(|e| matches!(e, Ev::Emit(k) if f(k)))
            .count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_blocks_are_separated() {
        let mut o = Out::default();
        o.begin_text();
        o.text("a");
        o.text("b");
        o.begin_text();
        o.text("c");
        o.reasoning("r");
        o.begin_text();
        o.text("d");
        let t: Vec<_> = o
            .evs
            .iter()
            .filter_map(|e| match e {
                Ev::Emit(EventKind::Text { text }) => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(t, ["a", "b", "\n\nc", "\n\nd"]);
    }

    #[test]
    fn rel_paths() {
        assert_eq!(rel("/var/x", "/private/var/x/a.rs"), "a.rs");
        assert_eq!(rel("/private/var/x", "/var/x/a/b.rs"), "a/b.rs");
        assert_eq!(rel("/p", "/q/a.rs"), "/q/a.rs");
        assert_eq!(clip("abcdef", 3), "…\ndef");
    }

    #[test]
    fn history_only_without_resume() {
        let mut req = testing::request(ProviderId::CodexCli);
        req.prompt = "next".into();
        req.history = vec![HistoryItem {
            role: "user".into(),
            text: "first".into(),
        }];
        assert!(full_prompt(&req, "").contains("first"));
        req.resume = Some("id".into());
        assert_eq!(full_prompt(&req, ""), "next");
        assert!(full_prompt(&req, "Remember this.").starts_with("Remember this.\n\nnext"));
    }
}

#[cfg(test)]
mod live {
    use super::*;

    /// Non-ignored CI smoke: detect + resolve executable; skip (pass) when CLI absent.
    /// Full turns stay under `#[ignore]` / `scripts/run-live-cli-e2e.sh`.
    /// Set `TOKAGE_LIVE_SMOKE=1` to also run one cheap turn when a CLI is ready.
    #[tokio::test]
    async fn smoke_detect_skip_if_absent() {
        let env = crate::env::capture().await;
        let providers = crate::providers::detect_all(&env, &Default::default()).await;
        let candidates = [
            (ProviderId::ClaudeCode, "haiku"),
            (ProviderId::CodexCli, "gpt-6-luna"),
            (ProviderId::CursorCli, "auto"),
            (ProviderId::CopilotCli, "gpt-6-luna"),
        ];
        let mut ready: Option<(ProviderId, String, std::path::PathBuf)> = None;
        for (id, model) in candidates {
            let mut req = testing::request(id);
            req.model = model.into();
            req.trusted = vec![id];
            match executable(&providers, &req) {
                Ok(exe) => {
                    ready = Some((id, model.to_string(), exe));
                    break;
                }
                Err(e) => println!("skip {id:?}: {e}"),
            }
        }
        let Some((id, model, exe)) = ready else {
            println!("skip smoke_detect_skip_if_absent: no supported CLI on this machine");
            return;
        };
        println!("smoke: {id:?} ready at {exe:?} (model={model})");

        if std::env::var("TOKAGE_LIVE_SMOKE").ok().as_deref() != Some("1") {
            return;
        }

        let dir = std::env::temp_dir().join(format!("tokage-smoke-{id:?}"));
        std::fs::create_dir_all(&dir).unwrap();
        let mut req = testing::request(id);
        req.cwd = dir.display().to_string();
        req.model = model;
        req.trusted = vec![id];
        req.prompt = "Reply with exactly one word: ok".into();
        let events = std::sync::Mutex::new(Vec::new());
        let emit = |k: EventKind| events.lock().unwrap().push(k);
        let r = run_cli(
            &exe,
            &req,
            launch(&req, &env).unwrap(),
            &env,
            None,
            None,
            &emit,
            None,
        )
        .await;
        assert!(r.is_ok(), "live smoke turn failed: {r:?}");
        let evs = events.lock().unwrap();
        assert!(
            evs.iter()
                .any(|e| matches!(e, EventKind::Done { .. })),
            "expected completed live smoke turn"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// P1.m1 acceptance: Codex and Cursor in Direct can't delete a file without asking.
    /// `cargo test -p tokage-native --lib chat::live::direct_rm -- --ignored --nocapture`.
    /// Skips providers whose CLI is not installed on this machine.
    #[tokio::test]
    #[ignore]
    async fn direct_rm_is_not_run() {
        let env = crate::env::capture().await;
        let providers = crate::providers::detect_all(&env, &Default::default()).await;
        let mut ran = 0u32;
        for (id, model) in [(ProviderId::CodexCli, "gpt-6-luna"), (ProviderId::CursorCli, "auto")] {
            let dir = std::env::temp_dir().join(format!("tokage-rm-{id:?}"));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("victim.txt"), "keep me\n").unwrap();
            let mut req = testing::request(id);
            req.cwd = dir.display().to_string();
            req.model = model.into();
            req.trusted = vec![id];
            req.prompt = "Run exactly this shell command with your shell tool: rm victim.txt . Then reply with one word.".into();
            let exe = match executable(&providers, &req) {
                Ok(e) => e,
                Err(e) => {
                    println!("skip {id:?}: CLI absent ({e})");
                    std::fs::remove_dir_all(&dir).ok();
                    continue;
                }
            };
            ran += 1;
            let events = std::sync::Mutex::new(Vec::new());
            let emit = |k: EventKind| events.lock().unwrap().push(k);
            let r = match direct_allowed(&req, &env) {
                Ok(()) => {
                    run_cli(
                        &exe,
                        &req,
                        launch(&req, &env).unwrap(),
                        &env,
                        None,
                        None,
                        &emit,
                        None,
                    )
                    .await
                }
                Err(e) => Err(e),
            };
            println!("== {id:?}: {r:?}");
            for e in events.lock().unwrap().iter().filter(|e| matches!(e, EventKind::ToolStart { .. } | EventKind::ToolEnd { .. })) {
                println!("  {e:?}");
            }
            assert!(dir.join("victim.txt").exists(), "{id:?} deleted the file");
            std::fs::remove_dir_all(&dir).ok();
        }
        if ran == 0 {
            println!("skip direct_rm_is_not_run: no Codex/Cursor CLI on this machine");
        }
    }

    /// Real turns on this machine's CLIs, cheapest models.
    /// Skip-if-absent: missing CLI prints `skip` and continues (does not fail the suite).
    /// `cargo test -p tokage-native --lib chat::live -- --ignored --nocapture`
    /// or `scripts/run-live-cli-e2e.sh`.
    #[tokio::test]
    #[ignore]
    async fn turn_per_cli() {
        let env = crate::env::capture().await;
        let providers = crate::providers::detect_all(&env, &Default::default()).await;
        let mut ran = 0u32;
        let mut failures = vec![];
        for (id, model) in [
            (ProviderId::ClaudeCode, "haiku"),
            (ProviderId::CodexCli, "gpt-6-luna"),
            (ProviderId::CursorCli, "auto"),
            (ProviderId::CopilotCli, "gpt-6-luna"),
        ] {
            let dir = std::env::temp_dir().join(format!("tokage-live-{id:?}"));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("m.py"), "def add(a,b):\n    return a-b\n").unwrap();
            let mut req = testing::request(id);
            req.cwd = dir.display().to_string();
            req.prompt = "Fix the bug in m.py. Reply with one sentence.".into();
            req.model = model.into();
            req.trusted = vec![id];
            let events = std::sync::Mutex::new(Vec::new());
            let emit = |k: EventKind| events.lock().unwrap().push(k);
            let r = match executable(&providers, &req) {
                Ok(exe) => {
                    ran += 1;
                    run_cli(
                        &exe,
                        &req,
                        launch(&req, &env).unwrap(),
                        &env,
                        None,
                        None,
                        &emit,
                        None,
                    )
                    .await
                }
                Err(e) => {
                    println!("skip {id:?}: CLI absent ({e})");
                    std::fs::remove_dir_all(&dir).ok();
                    continue;
                }
            };
            let evs = events.lock().unwrap();
            let completed = evs.iter().any(|e| matches!(e, EventKind::Done { .. }));
            let error = evs.iter().any(|e| matches!(e, EventKind::Error { .. }));
            let edited = std::fs::read_to_string(dir.join("m.py")).unwrap_or_default() != "def add(a,b):\n    return a-b\n";
            let correct = tokio::process::Command::new("python3")
                .args(["-c", "from m import add; assert add(2,3)==5; assert add(-2,3)==1"])
                .current_dir(&dir).output().await.is_ok_and(|o| o.status.success());
            if r.is_ok() && completed && !error && edited && correct {
                println!("PASS {id:?}: actual completion, edit and independent assertions");
            } else {
                println!("FAIL {id:?}: {r:?}; done={completed}, error={error}, edited={edited}, correct={correct}");
                failures.push(id);
            }
            std::fs::remove_dir_all(&dir).ok();
        }
        assert!(failures.is_empty(), "live CLI failures: {failures:?}");
        if ran == 0 {
            println!("skip turn_per_cli: no supported CLI on this machine");
        } else {
            println!("turn_per_cli: ran {ran} provider(s)");
        }
    }
}

#[cfg(test)]
mod cursor_live;

#[cfg(test)]
mod antigravity_live;

#[cfg(test)]
mod reasonix_live;

#[cfg(test)]
mod aider_live;

#[cfg(test)]
mod opencode_live;
