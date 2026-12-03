//! Cursor Agent: `cursor-agent -p --output-format stream-json --stream-partial-output`.
//! Sample: tests/fixtures/cursor.jsonl (cursor-agent 2026.10.01).
//!
//! Text arrives as partial `assistant` messages, then once more as the whole block; thinking
//! arrives as `thinking` deltas. Tool calls carry one `<name>ToolCall` object whose result
//! holds the file's full content before and after an edit.

use std::path::{Path, PathBuf};

use super::{rel, s, ChatRequest, EventKind, FileTouch, Launch, Out, Parser, ToolKind, READONLY_SHELL};
use crate::{
    env::ShellEnv,
    providers::{trust_args, ProviderId},
};

/// Settings that would let `-p` run shell commands without asking (docs/11 §4.2).
///
/// Measured on cursor-agent 2026.10.01: in `-p` mode with the default `approvalMode:
/// "allowlist"`, a shell command outside `permissions.allow` is not run and not asked about;
/// it comes back as a `rejected` tool result. So Direct is safe exactly when the approval mode
/// is the allowlist and the allowlist holds read-only commands only. Tokage never passes
/// `--force` / `--yolo`. Only `approvalMode` and `permissions.allow` are read.
pub fn direct_risks(env: &ShellEnv, cwd: Option<&str>) -> Vec<String> {
    let home = env.vars.get("HOME").map(PathBuf::from);
    let mut files: Vec<PathBuf> = home.iter().map(|h| h.join(".cursor/cli-config.json")).collect();
    if let Some(c) = cwd {
        files.push(Path::new(c).join(".cursor/cli.json"));
    }
    files.iter().flat_map(|f| config_risks(f)).collect()
}

fn config_risks(path: &Path) -> Vec<String> {
    let content = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return vec![],
        Err(_) => return vec![format!("Unreadable permission config: {}", path.display())],
    };
    let v = match serde_json::from_str::<serde_json::Value>(&content) {
        Ok(v) if v.is_object() => v,
        _ => return vec![format!("Invalid permission config: {}", path.display())],
    };
    let mut risks = vec![];
    if v.get("approvalMode").is_some_and(|m| !m.is_string()) {
        risks.push("invalid approvalMode".into());
    }
    if let Some(permissions) = v.get("permissions") {
        if !permissions.is_object() {
            risks.push("invalid permissions".into());
        } else if let Some(allow) = permissions.get("allow") {
            if !allow.is_array() || allow.as_array().is_some_and(|a| a.iter().any(|r| !r.is_string())) {
                risks.push("invalid permissions.allow".into());
            }
        }
    }
    if let Some(mode) = v["approvalMode"].as_str().filter(|m| *m != "allowlist") {
        risks.push(format!("approvalMode: {mode}"));
    }
    for rule in v["permissions"]["allow"].as_array().into_iter().flatten() {
        if let Some(r) = rule.as_str().filter(|r| !safe_allow(r)) {
            risks.push(format!("allow {r}"));
        }
    }
    risks
}

/// `Shell(cmd)` rules are safe when `cmd` is a read-only command; other tool kinds (Read,
/// Write) don't run commands.
fn safe_allow(rule: &str) -> bool {
    let Some(cmd) = rule.strip_prefix("Shell(").and_then(|r| r.strip_suffix(')')) else {
        return !rule.starts_with("Shell");
    };
    let cmd = cmd.trim();
    let cmd = cmd.strip_suffix(":*").or_else(|| cmd.strip_suffix(" *")).unwrap_or(cmd).trim();
    !cmd.contains(['*', ';', '&', '|', '`', '$', '>', '<']) && READONLY_SHELL.contains(&cmd)
}

pub fn launch(req: &ChatRequest, prompt: String) -> Launch {
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--stream-partial-output",
        "--model",
    ]
    .iter()
    .map(|a| a.to_string())
    .collect();
    args.push(req.model.clone());
    let role = req.effective_role();
    if role.is_read_only() {
        // Native plan mode can finish with CreatePlan instead of assistant text and
        // persist a CLI plan. Tokage owns its plan/report format; ask keeps read-only
        // roles in a reply-only mode without Cursor's plan workflow.
        args.extend(["--mode".into(), "ask".into()]);
    } else if !req.cursor_unified
        && role == super::Role::Executor
        && req.auth_mode == Some(tokage_core::auth::AuthMode::Auto)
    {
        // Legacy cursor-agent: the server classifier runs safe calls and asks for the rest.
        // `--force` / `--yolo` skip that review and are never the auto tier.
        args.push("--auto-review".into());
    }
    if req.cursor_unified {
        args.extend(["--permission-mode".into(), "default".into()]);
        if role.is_read_only() || (req.mode == super::TurnMode::Direct && req.task_code.is_none()) {
            args.extend(["--no-subagents".into(), "--deny".into(), "Bash".into(), "--deny".into(), "MCPTool(*)".into()]);
            let tools = if role.is_read_only() { "Read,Glob,Grep" } else { "Read,Glob,Grep,Write,StrReplace,Delete,Shell" };
            args.extend(["--tools".into(), tools.into()]);
        }
    }
    if let Some(id) = &req.resume {
        args.extend(["--resume".into(), id.strip_prefix("grok:").unwrap_or(id).into()]);
        if req.cursor_unified && req.fork { args.push("--fork-session".into()); }
    }
    args.extend(trust_args(ProviderId::CursorCli, &req.cwd));
    // Cursor takes the prompt as an argument; `--` keeps a leading dash from reading as a flag.
    args.extend(["--".into(), prompt]);
    Launch {
        args,
        stdin: None,
        env_remove: vec![],
        parser: Box::new(Cursor {
            cwd: req.cwd.clone(),
            unified: req.cursor_unified,
            ..Default::default()
        }),
    }
}

use std::collections::HashSet;

use super::TodoItem;

const REJECTED: &str = "Not run: the command isn't on Cursor CLI's allowlist.";

#[derive(Default)]
pub struct Cursor {
    pub cwd: String,
    pub unified: bool,
    /// Text streamed for the current block, to recognise its repeat.
    pub pending: String,
    pub model_calls: HashSet<String>,
    todos: Vec<TodoItem>,
}

impl Parser for Cursor {
    fn line(&mut self, v: &serde_json::Value, out: &mut Out) {
        if let Some(mcid) = s(v, "model_call_id") {
            self.model_calls.insert(mcid);
        }
        match v["type"].as_str().unwrap_or("") {
            "system" if v["subtype"] == "init" => {
                if let Some(id) = s(v, "session_id") {
                    let id = if self.unified { format!("grok:{id}") } else { id };
                    out.emit(EventKind::Thread { id });
                }
                if let Some(name) = s(v, "model") {
                    out.emit(EventKind::Model { name });
                }
            }
            "thinking" => {
                self.pending.clear();
                out.reasoning(v["text"].as_str().unwrap_or(""));
            }
            "assistant" => {
                let text: String = v["message"]["content"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|b| b["text"].as_str()).collect())
                    .unwrap_or_default();
                let partial = v.get("timestamp_ms").is_some() && v.get("model_call_id").is_none();
                if partial {
                    if self.pending.is_empty() {
                        out.begin_text();
                    }
                    out.text(&text);
                    self.pending.push_str(&text);
                } else if self.pending.is_empty() {
                    out.begin_text();
                    out.text(&text);
                } else {
                    // The whole block again; emit only what the partials missed.
                    if let Some(rest) = text.strip_prefix(self.pending.as_str()) {
                        out.text(rest);
                    }
                    self.pending.clear();
                }
                if let Some(qm) = super::quota::match_quota(Some(tokage_core::ProviderId::CursorCli), &text) {
                    out.quota(qm.raw, qm.reset_at, qm.retrying);
                }
            }
            "tool_call" => {
                self.pending.clear();
                self.tool(v, out);
            }
            "error" => {
                let err_text = s(v, "error")
                    .or_else(|| s(v, "message"))
                    .unwrap_or_else(|| "Cursor error".into());
                if let Some(qm) = super::quota::match_quota(Some(tokage_core::ProviderId::CursorCli), &err_text) {
                    out.quota(qm.raw, qm.reset_at, qm.retrying);
                }
                out.fail(err_text);
            }
            "result" => {
                if v["is_error"].as_bool().unwrap_or(false) {
                    let err_text = s(v, "result").unwrap_or_else(|| "Cursor reported an error".into());
                    if let Some(qm) = super::quota::match_quota(Some(tokage_core::ProviderId::CursorCli), &err_text) {
                        out.quota(qm.raw, qm.reset_at, qm.retrying);
                    }
                    out.fail(err_text);
                    return;
                }
                let u = &v["usage"];
                let n = |k: &str| u[k].as_u64().unwrap_or(0);
                let api_calls = (self.model_calls.len() as u32 + 1).max(1);
                let inp = n("inputTokens");
                let cr = n("cacheReadTokens");
                let cw = n("cacheWriteTokens");
                let out_tok = n("outputTokens");
                out.emit(EventKind::Done {
                    input_tokens: inp,
                    output_tokens: out_tok,
                    cache_read_tokens: cr,
                    cache_write_tokens: cw,
                    api_calls: if self.unified {
                        v.get("num_turns").and_then(|n|n.as_u64()).and_then(|n|u32::try_from(n).ok())
                    } else { Some(api_calls) },
                    context_tokens: Some(inp + cr),
                    cost_usd: None,
                    premium_requests: None, credits: None,
                    source: tokage_core::UsageSource::Structured,
                });
            }
            _ => {}
        }
    }
}

impl Cursor {
    fn tool(&mut self, v: &serde_json::Value, out: &mut Out) {
        let id = s(v, "call_id").unwrap_or_default();
        let Some((name, call)) = v["tool_call"]
            .as_object()
            .and_then(|o| o.iter().find(|(k, _)| k.ends_with("ToolCall")))
        else {
            return;
        };
        let a = &call["args"];
        if super::todo::cursor_todo_tool(name) {
            let result = &call["result"];
            let source = if a.get("todos").is_some() || a.get("plan").is_some() { a } else { result };
            if super::todo::apply_cursor_todos(source, &mut self.todos) {
                out.todos(self.todos.clone());
            }
            return;
        }
        let path = |k: &str| s(a, k).map(|p| rel(&self.cwd, &p)).unwrap_or_default();
        if v["subtype"] == "started" {
            let (kind, title) = match name.as_str() {
                "shellToolCall" => (ToolKind::Command, s(a, "command").unwrap_or_default()),
                "readToolCall" => (ToolKind::Read, path("path")),
                "globToolCall" => (ToolKind::Search, s(a, "globPattern").unwrap_or_default()),
                "grepToolCall" => (ToolKind::Search, s(a, "pattern").unwrap_or_default()),
                "editToolCall" | "writeToolCall" | "deleteToolCall" => (ToolKind::Edit, path("path")),
                "webSearchToolCall" => (ToolKind::Web, s(a, "searchTerm").or(s(a, "query")).unwrap_or_default()),
                "webFetchToolCall" => (ToolKind::Web, s(a, "url").unwrap_or_default()),
                other => (ToolKind::Other, other.trim_end_matches("ToolCall").to_string()),
            };
            out.tool_start(&id, kind, title, None);
            return;
        }
        let r = &call["result"];
        let policy_error = r.get("spawnError").filter(|e| e["error"].as_str()
            .is_some_and(|msg| msg.starts_with("Denied by permission policy:")));
        if let Some(rej) = r.get("rejected").or(policy_error) {
            let cmd = s(rej, "command")
                .or_else(|| s(a, "command"))
                .unwrap_or_default();
            let reason = s(rej, "reason").or_else(|| s(rej, "error")).unwrap_or_else(|| "disallowed".into());
            out.tool_end(&id, Some(false), Some(if policy_error.is_some() { reason.clone() } else { REJECTED.into() }));
            out.denial(Some(id), cmd, reason);
            return;
        }
        let (ok, body) = match (r.get("success"), r.get("failure"), r.get("error").or_else(||r.get("spawnError"))) {
            (Some(b), _, _) => (true, b),
            (_, Some(b), _) | (_, _, Some(b)) => (false, b),
            _ => (false, r),
        };
        let output = match name.as_str() {
            "shellToolCall" => s(body, "interleavedOutput").or_else(|| s(body, "stdout")),
            _ => s(body, "message").or_else(|| s(body, "error")),
        };
        let ok = match name.as_str() {
            "shellToolCall" => body["exitCode"].as_i64().map(|c| c == 0).or(Some(ok)),
            _ => Some(ok),
        };
        out.tool_end(&id, ok, output);
        if ok != Some(true) {
            return;
        }
        match name.as_str() {
            "editToolCall" | "writeToolCall" => {
                let new_file = s(body, "diffString").is_some_and(|d| d.starts_with("--- /dev/null"));
                out.file(FileTouch {
                    tool_id: Some(id),
                    path: s(body, "path").or_else(|| s(a, "path")).unwrap_or_default(),
                    before: match s(body, "beforeFullFileContent") {
                        Some(t) => Some(Some(t)),
                        None if new_file => Some(None),
                        None => None,
                    },
                    after: s(body, "afterFullFileContent"),
                    deleted: false,
                });
            }
            "deleteToolCall" => out.file(FileTouch {
                tool_id: Some(id),
                path: s(a, "path").unwrap_or_default(),
                before: None,
                after: None,
                deleted: true,
            }),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{testing::*, Ev};

    #[test]
    fn read_only_roles_use_ask_instead_of_native_plan_workflow() {
        for role in [tokage_core::Role::Planner, tokage_core::Role::Reviewer] {
            let mut req = request(ProviderId::CursorCli);
            req.role = Some(role);
            req.model = "auto".into();
            let launch = launch(&req, "reply only".into());
            assert!(launch.args.windows(2).any(|w| w == ["--mode", "ask"]));
            assert!(launch.args.windows(2).any(|w| w == ["--model", "auto"]));
            assert!(!launch.args.iter().any(|a| matches!(a.as_str(), "--force" | "--yolo" | "--auto-review")));
        }
        let mut executor = request(ProviderId::CursorCli);
        executor.role = Some(tokage_core::Role::Executor);
        executor.auth_mode = Some(tokage_core::auth::AuthMode::Auto);
        let launch = launch(&executor, "edit".into());
        assert!(launch.args.iter().any(|a| a == "--auto-review"));
        assert!(!launch.args.iter().any(|a| matches!(a.as_str(), "--force" | "--yolo")));
    }

    #[test]
    fn allow_rules() {
        for r in ["Shell(ls)", "Shell(git status)", "Shell(rg:*)", "Read(**)", "Write(src/**)"] {
            assert!(safe_allow(r), "{r}");
        }
        for r in ["Shell(*)", "Shell(rm)", "Shell(rm:*)", "Shell(ls; rm -rf /)", "Shell(npm test)", "Shell"] {
            assert!(!safe_allow(r), "{r}");
        }
    }

    #[test]
    fn config_files() {
        let dir = std::env::temp_dir().join(format!("tokage-cursor-cfg-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".cursor")).unwrap();
        let env = ShellEnv {
            vars: [("HOME".to_string(), dir.display().to_string())].into(),
        };
        let user = dir.join(".cursor/cli-config.json");
        // Cursor's own defaults.
        std::fs::write(&user, r#"{"permissions":{"allow":["Shell(ls)"],"deny":[]},"approvalMode":"allowlist"}"#).unwrap();
        assert!(direct_risks(&env, None).is_empty());
        std::fs::write(&user, r#"{"permissions":{"allow":["Shell(ls)","Shell(rm)"]},"approvalMode":"unrestricted"}"#).unwrap();
        assert_eq!(direct_risks(&env, None), ["approvalMode: unrestricted", "allow Shell(rm)"]);
        // A project's .cursor/cli.json counts too.
        std::fs::write(&user, "{}").unwrap();
        let project = dir.join("p");
        std::fs::create_dir_all(project.join(".cursor")).unwrap();
        std::fs::write(project.join(".cursor/cli.json"), r#"{"permissions":{"allow":["Shell(*)"]}}"#).unwrap();
        assert_eq!(direct_risks(&env, project.to_str()), ["allow Shell(*)"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn malformed_project_permissions_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        std::fs::create_dir_all(project.join(".cursor")).unwrap();
        let env = ShellEnv { vars: [("HOME".into(), dir.path().display().to_string())].into() };
        let config = project.join(".cursor/cli.json");
        for content in ["{broken", "[]", r#"{"approvalMode":false}"#,
            r#"{"permissions":[]}"#, r#"{"permissions":{"allow":"Shell(*)"}}"#,
            r#"{"permissions":{"allow":[42]}}"#] {
            std::fs::write(&config, content).unwrap();
            assert!(!direct_risks(&env, project.to_str()).is_empty(), "{content}");
        }
        std::fs::write(&config, r#"{"approvalMode":"allowlist","permissions":{"allow":["Shell(ls)","Read(**)"]}}"#).unwrap();
        assert!(direct_risks(&env, project.to_str()).is_empty());
    }

    #[test]
    fn rejected_call() {
        let mut p = Cursor {
            cwd: "/work".into(),
            ..Default::default()
        };
        let mut out = Out::default();
        let call = |sub: &str, result: serde_json::Value| {
            serde_json::json!({"type":"tool_call","subtype":sub,"call_id":"c1",
                "tool_call":{"shellToolCall":{"args":{"command":"rm victim.txt"},"result":result}}})
        };
        p.line(&call("started", serde_json::Value::Null), &mut out);
        p.line(&call("completed", serde_json::json!({"rejected":{"command":"rm victim.txt","reason":"","isReadonly":false}})), &mut out);
        assert!(matches!(&out.evs[1], Ev::Emit(EventKind::ToolEnd { ok: Some(false), output: Some(o), .. }) if o == REJECTED));
        assert_eq!(
            out.evs[2],
            Ev::Denial {
                tool_id: Some("c1".into()),
                command: "rm victim.txt".into(),
                reason: "".into(),
            }
        );
    }

    #[test]
    fn fixture() {
        let mut p = Cursor {
            cwd: "/work".into(),
            ..Default::default()
        };
        let evs = replay(&mut p, "cursor.jsonl");
        let text = text(&evs);
        assert_eq!(text.matches("I'll inspect `m.py`").count(), 1, "{text}");
        assert!(text.ends_with("`assert add(2, 3) == 5`."), "{text}");
        assert!(text.contains("\n\n## Summary"), "{text}");
        assert!(count(&evs, |k| matches!(k, EventKind::Reasoning { .. })) > 5);
        assert_eq!(count(&evs, |k| matches!(k, EventKind::ToolStart { tool: ToolKind::Command, .. })), 2);
        // `python` isn't installed in the sample environment.
        assert!(evs.iter().any(|e| matches!(e, Ev::Emit(EventKind::ToolEnd { ok: Some(false), .. }))));
        let files: Vec<_> = evs
            .iter()
            .filter_map(|e| match e {
                Ev::File(f) => Some(f),
                _ => None,
            })
            .collect();
        assert_eq!(files.len(), 2);
        let test = files.iter().find(|f| f.path.ends_with("test_m.py")).unwrap();
        assert_eq!(test.before, Some(None));
        let m = files.iter().find(|f| f.path.ends_with("/m.py")).unwrap();
        assert_eq!(m.before.as_ref().unwrap().as_deref(), Some("def add(a,b):\n    return a-b\n"));
        assert!(matches!(evs.last(), Some(Ev::Emit(EventKind::Done { .. }))));
    }
}

/// Grok layers user and project TOML permissions. A malformed layer cannot attest Direct access.
pub(crate) fn grok_direct_limit(env: &ShellEnv, cwd: Option<&str>) -> Option<super::DirectLimit> {
    let mut files = Vec::new();
    if let Some(home) = crate::providers::cursor_cli::grok_home(env) {
        files.push((home.join("config.toml"), true));
        files.push((home.join("requirements.toml"), true));
    }
    if let Some(cwd) = cwd {
        for dir in Path::new(cwd).ancestors() {
            files.push((dir.join(".grok/config.toml"), false));
            if dir.join(".git").exists() {
                break;
            }
        }
    }
    let mut detail = Vec::new();
    for (file, user) in files {
        let config = match std::fs::read_to_string(&file) {
            Ok(text) => text.parse::<toml::Table>().ok(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => None,
        };
        let Some(config) = config else {
            detail.push(format!("Unreadable permission config: {}", file.display()));
            continue;
        };
        if user {
            if let Some(ui) = config.get("ui") {
                let mode = ui
                    .get("permission_mode")
                    .or_else(|| ui.get("approval_mode"));
                if !ui.is_table()
                    || mode.is_some_and(|m| !matches!(m.as_str(), Some("ask" | "default")))
                    || (mode.is_none()
                        && ui.get("yolo").is_some_and(|v| v.as_bool() != Some(false)))
                {
                    detail.push(format!("{} [ui] permission mode", file.display()));
                }
            }
            if config
                .get("sandbox")
                .and_then(|s| s.get("auto_allow_bash"))
                .is_some_and(|v| v.as_bool() != Some(false))
            {
                detail.push("sandbox.auto_allow_bash".into());
            }
        }
        if let Some(perms) = config.get("permission") {
            let simple = perms.get("allow").is_none_or(|v| {
                v.as_array().is_some_and(|a| {
                    a.iter()
                        .all(|rule| rule.as_str().is_some_and(grok_safe_rule))
                })
            });
            let verbose = perms.get("rules").is_none_or(|v| {
                v.as_array().is_some_and(|a| {
                    a.iter()
                        .all(|r| match r.get("action").and_then(|v| v.as_str()) {
                            Some("deny" | "ask") => true,
                            Some("allow") => match r.get("tool").and_then(|v| v.as_str()) {
                                Some("read" | "grep" | "edit") => true,
                                Some("bash") => r
                                    .get("pattern")
                                    .and_then(|v| v.as_str())
                                    .is_some_and(|p| safe_allow(&format!("Shell({p})"))),
                                _ => false,
                            },
                            _ => false,
                        })
                })
            });
            if !perms.is_table() || !simple || !verbose {
                detail.push(format!("{} [permission]", file.display()));
            }
        }
    }
    if env
        .vars
        .get("GROK_SANDBOX_AUTO_ALLOW_BASH")
        .is_some_and(|v| matches!(v.as_str(), "1" | "true"))
    {
        detail.push("GROK_SANDBOX_AUTO_ALLOW_BASH".into());
    }
    (!detail.is_empty()).then_some(super::DirectLimit::CursorUnsafePermissions { detail })
}

fn grok_safe_rule(rule: &str) -> bool {
    let (tool, args) = rule.split_once('(').unwrap_or((rule, ""));
    match tool {
        "Bash" | "Shell" => args
            .strip_suffix(')')
            .is_some_and(|s| safe_allow(&format!("Shell({s})"))),
        "Read" | "Grep" | "Glob" | "Edit" | "Write" => true,
        _ => false,
    }
}

#[cfg(test)]
mod grok_tests {
    use super::*;
    use crate::chat::{testing::request, Ev};

    #[test]
    fn unified_uses_explicit_permissions_and_preserves_session_and_denial_events() {
        let mut req = request(ProviderId::CursorCli);
        req.cursor_unified = true;
        req.resume = Some("grok:s1".into());
        req.fork = true;
        let mut launch = launch(&req, "p".into());
        for expected in [
            ["--resume", "s1"],
            ["--deny", "Bash"],
            ["--permission-mode", "default"],
        ] {
            assert!(launch.args.windows(2).any(|w| w == expected));
        }
        assert!(launch.args.iter().any(|a| a == "--fork-session"));
        let mut out = Out::default();
        for v in [
            serde_json::json!({"type":"system","subtype":"init","session_id":"s2"}),
            serde_json::json!({"type":"tool_call","subtype":"completed","call_id":"k","tool_call":{"shellToolCall":{"args":{"command":"touch example"},"result":{"spawnError":{"error":"Denied by permission policy: deny rule on bash"}}}}}),
        ] {
            launch.parser.line(&v, &mut out);
        }
        assert!(matches!(&out.evs[0],Ev::Emit(EventKind::Thread{id}) if id=="grok:s2"));
        assert!(out.evs.iter().any(|e|matches!(e,Ev::Denial{command,reason,..} if command=="touch example" && reason.contains("deny rule"))));
    }

    #[test]
    fn grok_direct_checks_the_effective_home_and_project_layers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(".grok");
        std::fs::create_dir(&root).unwrap();
        let project = dir.path().join("repo");
        std::fs::create_dir_all(project.join(".grok")).unwrap();
        std::fs::create_dir(project.join(".git")).unwrap();
        let env = ShellEnv {
            vars: [("GROK_HOME".into(), root.display().to_string())].into(),
        };
        std::fs::write(
            root.join("config.toml"),
            "[ui]\npermission_mode='ask'\n[permission]\nallow=['Bash(git status)']",
        )
        .unwrap();
        assert!(grok_direct_limit(&env, project.to_str()).is_none());
        for body in [
            "[permission]\nallow=['Bash(*)']",
            "[permission]\nrules=[{action='allow',tool='any'}]",
            "broken [",
        ] {
            std::fs::write(project.join(".grok/config.toml"), body).unwrap();
            assert!(grok_direct_limit(&env, project.to_str()).is_some());
        }
        std::fs::write(root.join("config.toml"), "[ui]\nyolo=true").unwrap();
        assert!(grok_direct_limit(&env, None).is_some());
    }

    #[test]
    fn todo_tool_call_merges_into_one_list() {
        let mut parser = Cursor::default();
        let mut out = Out::default();
        let call = |merge: bool, todos: serde_json::Value| {
            serde_json::json!({
                "type": "tool_call",
                "subtype": "started",
                "call_id": "todo",
                "tool_call": {"todoWriteToolCall": {"args": {"merge": merge, "todos": todos}}}
            })
        };
        parser.line(&call(false, serde_json::json!([
            {"id": "1", "content": "Scaffold", "status": "completed"},
            {"id": "2", "content": "Auth", "status": "pending"}
        ])), &mut out);
        parser.line(&call(true, serde_json::json!([
            {"id": "2", "content": "Auth", "status": "in_progress"}
        ])), &mut out);
        let list = out.evs.iter().rev().find_map(|event| match event {
            Ev::Emit(EventKind::TodoList { items }) => Some(items.clone()),
            _ => None,
        }).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].status, tokage_core::TodoStatus::InProgress);
        assert!(out.evs.iter().all(|event| !matches!(event, Ev::Emit(EventKind::ToolStart { .. }))));
    }
}
