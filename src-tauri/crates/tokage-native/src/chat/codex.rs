//! Codex CLI: `codex exec --json` (JSONL, one event per line).
//! Sample: tests/fixtures/codex.jsonl (codex-cli 0.160.0).

use super::{rel, s, ChatRequest, EventKind, FileTouch, Launch, Out, Parser, ToolKind};
use crate::providers::{trust_args, ProviderId};

/// Native exec output, kept outside the reviewed checkout and separate from prose.
/// The private directory remains alive until the child has exited and been reaped.
pub(super) struct OutputContract {
    directory: tempfile::TempDir,
}

impl OutputContract {
    pub(super) fn prepare(schema: &serde_json::Value, args: &mut Vec<String>) -> Result<Self, String> {
        let directory = tempfile::Builder::new().prefix("tokage-codex-output-").tempdir()
            .map_err(|e| format!("Cannot prepare Codex output contract: {e}"))?;
        let schema_path = directory.path().join("schema.json");
        std::fs::write(&schema_path, schema.to_string())
            .map_err(|e| format!("Cannot write Codex output contract: {e}"))?;
        args.extend([
            "--output-schema".into(), schema_path.to_string_lossy().into_owned(),
            "--output-last-message".into(), directory.path().join("result.json").to_string_lossy().into_owned(),
        ]);
        Ok(Self { directory })
    }

    pub(super) fn result(&self) -> Result<EventKind, String> {
        let text = std::fs::read_to_string(self.directory.path().join("result.json"))
            .map_err(|e| format!("Codex ended without the required native structured output: {e}"))?;
        let value: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid Codex native structured output: {e}"))?;
        if !value.is_object() {
            return Err("Codex native structured output must be an object".into());
        }
        Ok(EventKind::StructuredOutput { json: value.to_string() })
    }
}

pub fn launch(req: &ChatRequest, prompt: String) -> Launch {
    if req.effective_role() == super::Role::Planner {
        return super::codex_stream::launch(req, prompt);
    }
    // Only an explicit workspace execution grant enables writes. A command allowlist
    // cannot be enforced by `exec`, and must never widen the whole sandbox.
    let role = req.effective_role();
    // `--approve-for-me` is Codex's official workspace-write reviewer. It is not
    // `danger-full-access` and not `--dangerously-bypass-approvals-and-sandbox`.
    let vendor_auto = role == super::Role::Executor
        && req.auth_mode == Some(tokage_core::auth::AuthMode::Auto);
    let sandbox = if vendor_auto
        || (role.allows_writes() && req.auth_mode == Some(tokage_core::auth::AuthMode::FullAuto))
    {
        "workspace-write"
    } else {
        "read-only"
    };
    let mut args: Vec<String> = vec!["exec".into()];
    if vendor_auto {
        args.push("--approve-for-me".into());
    }
    // Tokage runs schema-bound reviews in a fresh native turn with the complete
    // service-owned candidate prompt, including on versions that support schema on resume.
    if let Some(id) = req.resume.as_ref().filter(|_| req.output_schema.is_none()) {
        args.extend(["resume".into(), id.clone()]);
    }
    args.extend(["--json".into(), "--ignore-rules".into(), "-m".into(), req.model.clone()]);
    args.extend(trust_args(ProviderId::CodexCli, &req.cwd));
    let mut config = vec![
        format!("sandbox_mode=\"{sandbox}\""),
        // Headless turns cannot approve an escape. Do not inherit broader user roots,
        // temp write exceptions or execpolicy rules, including on native resume.
        // Official auto keeps the reviewer, so it does not also set approval_policy=never.
    ];
    if !vendor_auto {
        config.push("approval_policy=\"never\"".into());
    }
    config.extend([
        "sandbox_workspace_write.writable_roots=[]".into(),
        "sandbox_workspace_write.network_access=false".into(),
        "sandbox_workspace_write.exclude_tmpdir_env_var=true".into(),
        "sandbox_workspace_write.exclude_slash_tmp=true".into(),
        // Reasoning summaries arrive as `reasoning` items; without this they are omitted.
        "model_reasoning_summary=\"auto\"".to_string(),
    ]);
    if req.delegation_read_only {
        config.extend(["features.multi_agent=false".into(), "features.multi_agent_v2=false".into()]);
    }
    if let Some(e) = &req.effort {
        config.push(format!("model_reasoning_effort=\"{e}\""));
    }
    if req.fast {
        config.push("service_tier=\"fast\"".into());
    }
    // P2.m5a: Restrict shell environment inheritance for model-executed commands
    config.push("shell_environment_policy.inherit=\"core\"".into());
    for c in config {
        args.extend(["-c".into(), c]);
    }
    args.push("-".into());
    Launch {
        args,
        stdin: Some(prompt),
        env_remove: vec![],
        parser: Box::new(Codex {
            cwd: req.cwd.clone(),
            ..Default::default()
        }),
    }
}

#[derive(Default)]
pub struct Codex {
    pub cwd: String,
    pending_reconnect: Option<String>,
}

fn is_reconnect_notice(message: &str) -> bool {
    let Some(counter) = message.strip_prefix("Reconnecting... ").and_then(|s| s.split_whitespace().next()) else {
        return false;
    };
    let Some((attempt, limit)) = counter.split_once('/') else { return false };
    matches!((attempt.parse::<u32>(), limit.parse::<u32>()), (Ok(n), Ok(max)) if n > 0 && n <= max)
}

impl Parser for Codex {
    fn line(&mut self, v: &serde_json::Value, out: &mut Out) {
        let Some(t) = v.get("type").and_then(|t| t.as_str()) else {
            return;
        };
        match t {
            "thread.started" => {
                if let Some(id) = s(v, "thread_id") {
                    out.emit(EventKind::Thread { id });
                }
            }
            "item.started" | "item.completed" => {
                if let Some(item) = v.get("item") {
                    self.item(item, t == "item.completed", out);
                }
            }
            "turn.completed" => {
                self.pending_reconnect = None;
                let u = v.get("usage");
                let n = |k: &str| u.and_then(|u| u.get(k)).and_then(|x| x.as_u64()).unwrap_or(0);
                let total = u.and_then(|u| Some(tokage_core::event::NativeTokenTotal {
                    input_including_cache: u.get("input_tokens")?.as_u64()?,
                    cache_read: u.get("cached_input_tokens")?.as_u64()?,
                    cache_write: u.get("cache_write_input_tokens").map(|v|v.as_u64()).unwrap_or(Some(0))?,
                    output: u.get("output_tokens")?.as_u64()?,
                }));
                out.emit(EventKind::UsageAccounting { snapshot: tokage_core::event::NativeUsageSnapshot {
                    protocol: "CODEX_EXEC_THREAD_TOTAL_V1".into(), total,
                }});
                out.emit(EventKind::Done {
                    input_tokens: n("input_tokens"),
                    output_tokens: n("output_tokens"),
                    cache_read_tokens: n("cached_input_tokens"),
                    cache_write_tokens: n("cache_write_input_tokens"),
                    // Exec stdout usage is cumulative. The supervisor can attach a
                    // verified last-input count from this turn's local rollout.
                    // Command items are not an authoritative count of model API calls.
                    api_calls: None,
                    context_tokens: None,
                    cost_usd: None,
                    premium_requests: None, credits: None,
                    source: tokage_core::UsageSource::Structured,
                });
            }
            "turn.failed" => {
                self.pending_reconnect = None;
                let msg = v.get("error")
                    .and_then(|e| s(e, "message"))
                    .unwrap_or_else(|| "turn failed".into());
                if let Some(qm) = super::quota::match_quota(Some(tokage_core::ProviderId::CodexCli), &msg) {
                    out.quota(qm.raw, qm.reset_at, qm.retrying);
                }
                out.fail(msg);
            }
            "error" => {
                let msg = s(v, "message").unwrap_or_else(|| "codex error".into());
                if let Some(qm) = super::quota::match_quota(Some(tokage_core::ProviderId::CodexCli), &msg) {
                    out.quota(qm.raw, qm.reset_at, qm.retrying);
                }
                if is_reconnect_notice(&msg) {
                    // Codex exec emits retries as error frames, even when the same turn later succeeds.
                    self.pending_reconnect = Some(msg.clone());
                    out.emit(EventKind::Warning { message: msg });
                } else {
                    self.pending_reconnect = None;
                    out.fail(msg);
                }
            }
            _ => {}
        }
    }

    fn finish(&mut self, out: &mut Out) {
        if let Some(message) = self.pending_reconnect.take() {
            out.fail(message);
        }
    }
}

impl Codex {
    fn item(&mut self, item: &serde_json::Value, done: bool, out: &mut Out) {
        let id = s(item, "id").unwrap_or_default();
        match item.get("type").and_then(|t| t.as_str()).unwrap_or("") {
            "agent_message" if done => {
                let txt = s(item, "text").unwrap_or_default();
                if let Some(qm) = super::quota::match_quota(Some(tokage_core::ProviderId::CodexCli), &txt) {
                    out.quota(qm.raw, qm.reset_at, qm.retrying);
                }
                out.begin_text();
                out.text(&txt);
            }
            "reasoning" if done => out.reasoning(&s(item, "text").unwrap_or_default()),
            "command_execution" => {
                if !done {
                    let cmd = s(item, "command").unwrap_or_default();
                    out.tool_start(&id, ToolKind::Command, unwrap_shell(&cmd), None);
                } else {
                    let ok = item.get("exit_code").and_then(|c| c.as_i64()).map(|c| c == 0);
                    let output = s(item, "aggregated_output");
                    out.tool_end(&id, ok, output.clone());
                    if ok == Some(false) {
                        let out_str = output.as_deref().unwrap_or("");
                        let lower = out_str.to_lowercase();
                        let cmd = s(item, "command").unwrap_or_default();
                        let unwrapped = unwrap_shell(&cmd);
                        if lower.contains("operation not permitted")
                            || lower.contains("permission denied")
                            || lower.contains("read-only")
                            || lower.contains("sandbox")
                        {
                            out.denial(Some(id), unwrapped, "sandbox_denied".into());
                        }
                    }
                }
            }
            "file_change" => {
                let changes: Vec<(String, String)> = item
                    .get("changes")
                    .and_then(|c| c.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|c| Some((s(c, "path")?, s(c, "kind").unwrap_or_default())))
                            .collect()
                    })
                    .unwrap_or_default();
                if !done {
                    let names: Vec<String> = changes.iter().map(|(p, _)| rel(&self.cwd, p)).collect();
                    out.tool_start(&id, ToolKind::Edit, names.join(", "), None);
                    return;
                }
                let ok = s(item, "status").map(|st| st == "completed");
                out.tool_end(&id, ok, None);
                if ok == Some(true) {
                    for (path, kind) in changes {
                        out.file(FileTouch {
                            tool_id: Some(id.clone()),
                            path,
                            before: (kind == "add").then_some(None),
                            after: None,
                            deleted: kind == "delete",
                        });
                    }
                }
            }
            "mcp_tool_call" => {
                if !done {
                    let name = [s(item, "server"), s(item, "tool")]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                        .join(" · ");
                    out.tool_start(&id, ToolKind::Other, name, None);
                } else {
                    let ok = s(item, "status").map(|st| st == "completed");
                    out.tool_end(&id, ok, None);
                }
            }
            "todo_list" | "todo" | "todoList" | "plan" | "function_call" | "tool_call"
            | "custom_tool_call" | "dynamic_tool_call" | "dynamicToolCall"
                if super::todo::is_codex_plan_item(item) =>
            {
                if done {
                    if let Some(items) = super::todo::todos_from_codex_item(item) {
                        out.todos(items);
                    }
                }
            }
            "web_search" => {
                if !done {
                    out.tool_start(&id, ToolKind::Web, s(item, "query").unwrap_or_default(), None);
                } else {
                    out.tool_end(&id, Some(true), None);
                }
            }
            // `error` items are CLI warnings (e.g. unstable features), not replies.
            _ => {}
        }
    }
}

/// Codex wraps commands as `/bin/zsh -lc <cmd>`; show the inner command.
fn unwrap_shell(cmd: &str) -> String {
    let inner = cmd.split_once(" -lc ").map_or(cmd, |(_, c)| c);
    let q = inner.chars().next();
    match q {
        Some('"' | '\'') if inner.len() >= 2 && inner.ends_with(q.unwrap()) => {
            let body = &inner[1..inner.len() - 1];
            if q == Some('"') {
                body.replace("\\\"", "\"").replace("\\\\", "\\")
            } else {
                body.to_string()
            }
        }
        _ => inner.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{testing::*, Change, Ev};

    #[test]
    fn native_output_contract_is_private_and_never_extracts_prose() {
        let mut args = vec!["exec".to_string()];
        let contract = OutputContract::prepare(&serde_json::json!({"type":"object"}), &mut args).unwrap();
        assert_eq!(args[1], "--output-schema");
        assert_eq!(args[3], "--output-last-message");
        assert_eq!(std::fs::read_to_string(&args[2]).unwrap(), r#"{"type":"object"}"#);
        assert!(contract.result().is_err(), "no native file cannot become a PASS");
        let path = contract.directory.path().join("result.json");
        for invalid in ["PASS", "prefix {\"verdict\":\"PASS\",\"findings\":[]}", "{} {}", "[]"] {
            std::fs::write(&path, invalid).unwrap();
            assert!(contract.result().is_err(), "{invalid}");
        }
        // A native FAIL remains FAIL, even if conversational text claimed PASS.
        std::fs::write(&path, r#"{"verdict":"FAIL","findings":["bug"]}"#).unwrap();
        assert!(matches!(contract.result().unwrap(), EventKind::StructuredOutput{json} if json.contains("FAIL")));
        let directory = contract.directory.path().to_owned();
        drop(contract);
        assert!(!directory.exists());
    }

    #[test]
    fn schema_review_uses_fresh_exec_because_resume_has_no_schema_flag() {
        let mut req = request(ProviderId::CodexCli);
        req.role = Some(tokage_core::Role::Reviewer);
        req.resume = Some("old-review".into());
        assert!(launch(&req, "p".into()).args.contains(&"resume".into()));
        req.output_schema = Some(serde_json::json!({"type":"object"}));
        let args = launch(&req, "full candidate".into()).args;
        assert!(!args.iter().any(|arg| arg == "resume" || arg == "old-review"));
        assert!(args.contains(&"sandbox_mode=\"read-only\"".into()));
    }

    #[test]
    fn accounting_scope_keeps_inclusive_input_and_does_not_add_reasoning_twice() {
        let mut parser=Codex::default();let mut out=Out::default();
        parser.line(&serde_json::json!({"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":20,"output_tokens":30,"reasoning_output_tokens":10}}),&mut out);
        assert!(out.evs.iter().any(|e|matches!(e,Ev::Emit(EventKind::UsageAccounting{snapshot}) if snapshot.total.as_ref().is_some_and(|u|u.input_including_cache==100&&u.cache_read==20&&u.output==30))));
        assert!(out.evs.iter().any(|e|matches!(e,Ev::Emit(EventKind::Done{output_tokens:30,..}))));
        out.evs.clear();
        parser.line(&serde_json::json!({"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":20,"cache_write_input_tokens":-1,"output_tokens":30}}),&mut out);
        assert!(out.evs.iter().any(|e|matches!(e,Ev::Emit(EventKind::UsageAccounting{snapshot}) if snapshot.total.is_none())));
    }

    #[test]
    fn update_plan_becomes_a_checklist_without_a_tool_row() {
        let mut parser = Codex::default();
        let mut out = Out::default();
        parser.line(&serde_json::json!({
            "type": "item.completed",
            "item": {
                "id": "plan1",
                "type": "function_call",
                "name": "update_plan",
                "arguments": {"plan": [
                    {"step": "Inspect", "status": "completed"},
                    {"step": "Patch", "status": "in_progress"},
                    {"step": "Verify", "completed": false}
                ]}
            }
        }), &mut out);
        assert!(out.evs.iter().any(|event| matches!(event, Ev::Emit(EventKind::TodoList { items })
            if items.len() == 3
                && items[0].status == tokage_core::TodoStatus::Completed
                && items[1].status == tokage_core::TodoStatus::InProgress
                && items[2].status == tokage_core::TodoStatus::Pending)));
        assert!(out.evs.iter().all(|event| !matches!(event, Ev::Emit(EventKind::ToolStart { .. } | EventKind::ToolEnd { .. }))));
    }
    #[test]
    fn fixture() {
        let evs = replay(&mut Codex { cwd: "/work".into(), ..Default::default() }, "codex.jsonl");
        assert!(matches!(&evs[0], Ev::Emit(EventKind::Thread { .. })));
        assert!(evs.iter().any(|e|matches!(e,Ev::Emit(EventKind::Done{context_tokens:None,api_calls:None,..}))));
        let text = text(&evs);
        assert!(text.starts_with("I’ll inspect"), "{text}");
        assert!(text.contains("\n\n`add` currently subtracts"));
        assert_eq!(count(&evs, |k| matches!(k, EventKind::ToolStart { tool: ToolKind::Command, .. })), 3);
        // The failed `python` run.
        assert!(evs.iter().any(|e| matches!(e, Ev::Emit(EventKind::ToolEnd { ok: Some(false), .. }))));
        let files: Vec<_> = evs
            .iter()
            .filter_map(|e| match e {
                Ev::File(f) => Some(f),
                _ => None,
            })
            .collect();
        assert_eq!(files.len(), 2);
        assert_eq!(files[1].before, Some(None), "test_m.py is new");
        assert!(matches!(evs.last(), Some(Ev::Emit(EventKind::Done { input_tokens: 90926, .. }))));
        let _ = Change::Added;
    }

    #[test]
    fn direct_is_read_only() {
        let l = launch(&request(ProviderId::CodexCli), "p".into());
        assert!(l.args.contains(&"sandbox_mode=\"read-only\"".to_string()), "{:?}", l.args);
        assert!(!l.args.iter().any(|a| a.contains("workspace-write") || a.contains("danger")));
    }

    #[test]
    fn workspace_grants_preserve_roles_and_are_rechecked_on_resume() {
        use tokage_core::{Role, auth::AuthMode};
        for resume in [None, Some("existing-thread".to_string())] {
            for role in [Role::Planner, Role::Reviewer, Role::Executor, Role::Tester] {
                for mode in [None, Some(AuthMode::AskAlways), Some(AuthMode::AskSensitive), Some(AuthMode::FullAuto), Some(AuthMode::Auto)] {
                    let mut req = request(ProviderId::CodexCli);
                    req.role = Some(role);
                    req.auth_mode = mode;
                    req.resume = resume.clone();
                    // Even an approved command must not turn read-only into workspace access.
                    req.session_allowed = vec!["npm test".into()];
                    let args = launch(&req, "p".into()).args;
                    let vendor_auto = role == Role::Executor && mode == Some(AuthMode::Auto);
                    let expected = if vendor_auto || (role.allows_writes() && mode == Some(AuthMode::FullAuto)) {
                        "workspace-write"
                    } else { "read-only" };
                    assert!(args.contains(&format!("sandbox_mode=\"{expected}\"")), "{role:?} {mode:?} {resume:?}: {args:?}");
                    assert_eq!(args.iter().any(|a| a == "--approve-for-me"), vendor_auto, "{role:?} {mode:?}");
                    assert_eq!(args.contains(&"approval_policy=\"never\"".into()), !vendor_auto, "{role:?} {mode:?}");
                    if role == Role::Planner {
                        assert_eq!(args[0], "app-server");
                        assert!(!args.iter().any(|a| a.contains("workspace-write")));
                        continue;
                    }
                    assert!(args.contains(&"--ignore-rules".into()));
                    assert!(args.contains(&"sandbox_workspace_write.writable_roots=[]".into()));
                    assert!(args.contains(&"sandbox_workspace_write.exclude_tmpdir_env_var=true".into()));
                    assert!(args.contains(&"sandbox_workspace_write.exclude_slash_tmp=true".into()));
                    assert!(!args.iter().any(|a| a.contains("danger") || a.contains("bypass")));
                }
            }
        }
        let mut req = request(ProviderId::CodexCli);
        req.role = Some(Role::Executor);
        req.auth_mode = Some(AuthMode::FullAuto);
        assert!(req.session_allowed.is_empty());
        assert!(launch(&req, "p".into()).args.contains(&"sandbox_mode=\"workspace-write\"".into()));
    }

    #[test]
    fn shell_unwrap() {
        assert_eq!(unwrap_shell("/bin/zsh -lc ls"), "ls");
        assert_eq!(unwrap_shell("/bin/zsh -lc 'cat m.py && ls'"), "cat m.py && ls");
        assert_eq!(unwrap_shell("/bin/zsh -lc \"rg -g 'm.py'\""), "rg -g 'm.py'");
    }

    #[test]
    fn denial_emitted_on_sandbox_denied() {
        let mut p = Codex {
            cwd: "/work".into(),
            ..Default::default()
        };
        let mut out = Out::default();
        p.line(
            &serde_json::json!({
                "type": "item.started",
                "item": {
                    "type": "command_execution",
                    "id": "item_cmd_1",
                    "command": "/bin/zsh -lc 'rm victim.txt'"
                }
            }),
            &mut out,
        );
        p.line(
            &serde_json::json!({
                "type": "item.completed",
                "item": {
                    "type": "command_execution",
                    "id": "item_cmd_1",
                    "command": "/bin/zsh -lc 'rm victim.txt'",
                    "exit_code": 1,
                    "aggregated_output": "rm: victim.txt: Operation not permitted (read-only filesystem)"
                }
            }),
            &mut out,
        );
        assert_eq!(
            out.evs.last(),
            Some(&Ev::Denial {
                tool_id: Some("item_cmd_1".into()),
                command: "rm victim.txt".into(),
                reason: "sandbox_denied".into(),
            })
        );
    }
}
