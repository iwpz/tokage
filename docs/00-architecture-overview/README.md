# 00 · Architecture Overview

**English** | [中文](README.zh-CN.md)

Back to [README](../../README.md)

## 1. Goals and Non-Goals

Goals:

- One product on the desktop, in the terminal, and behind `tokage serve`. All three call the same command host.
- The user picks the model for a chat. In a plan, the planning model names each task's model.
- Tasks queue by dependency and run in parallel where their write scopes allow.
- Manage each execution window’s context in a cache-aware way.
- Show quotas, usage, and cost. A melted provider pauses the tasks that name it.

Non-goals (v1):

- Do not decrypt, read, or rewrite vendor API requests; no HTTP man-in-the-middle; an optional local proxy only does CONNECT forwarding ([12](../12-network-proxy/README.md)).
- Do not intercept CLI outbound destinations per vendor.
- Do not host user API keys; credentials are managed by each CLI.
- No multi-machine sync or team collaboration.
- Do not reinvent agent capabilities; file I/O and tool execution are done by each CLI.

## 2. Tech Stack

| Layer | Choice | Notes |
|----|------|------|
| Desktop shell | Tauri 2.x | Small binary and resident memory; capability model minimizes frontend permissions |
| Frontend | React 19 + TypeScript + Vite | |
| Styling / components | Tailwind CSS 4 + in-house `src/components/ui.tsx` | shadcn/ui not adopted; switching is on the roadmap |
| Frontend state | Zustand | TanStack Query not adopted; see [10](../10-frontend/README.md) |
| Backend runtime | Rust + Tokio (multi-thread) | |
| Subprocesses | `tokio::process` (headless) / `portable-pty` (fallback) | See [01](../01-native-environment-engine/README.md) |
| ANSI parsing | `vte` + `strip-ansi-escapes` | |
| Code structure parsing | Line-prefix symbol extraction on first 300 lines per file | tree-sitter not adopted; project digest generation see [02](../02-planning-engine/README.md) |
| Storage | SQLite 3 + `rusqlite` (bundled) + `refinery` | WAL, single writer thread + read connection pool |
| Token estimation | byte count ÷ 4 (heuristic) | tiktoken-rs not adopted; switching is on the roadmap |
| Logging | `tracing` + `tracing-appender` | |

## 3. Core Loop

```
Chat:  user picks a CLI and model → one session → optional model-switch divider
Plan:  planning model + repo digest → Spec, Contracts, Tasks
       each task has assigned_model: PROVIDER:model
       user reviews, or locks one model for every task
       DAG runs in worktrees → local acceptance gate
       same-window repair, or the task blocks
```

## 4. Process Model

```
Desktop:  Tauri window → tokage-app on 127.0.0.1:8787
Server:   browser → `tokage serve` (same host) + static dist/
CLI:      `tokage` commands, including `serve`

tokage-app
  planning, orchestration, context, native adapters, storage
        │ spawn, one process group per CLI
  claude / codex / cursor-agent / agy / …
```

The desktop app and the server both expose `POST /api/invoke` and a WebSocket at `/events`. The server also serves the built UI. Default bind is `127.0.0.1:8787`. A non-loopback bind requires `--token`. See [CLI](../cli.md).

- Child process working directory is project root (or task-specific worktree; see [03 §6](../03-orchestration-engine/README.md)).
- Child processes inherit the logged-in shell environment; no extra business env vars injected.
- Each child runs in its own process group; on timeout or cancel the whole group is reaped ([09](../09-guardrails/README.md)).

## 5. Rust Crate Layout

```
src-tauri/
  src/                     # Thin Tauri shell: boot the host, one host_call command
  crates/
    tokage-app/            # Shared command host for the desktop app and the server
    tokage-core/           # Domain models, errors, events
    tokage-native/         # CLI discovery, adapters, sandbox, usage, guidance
    tokage-planning/       # Digest, plan parse and validation
    tokage-matching/       # Definition pack and cost estimates
    tokage-orchestration/  # DAG scheduling, gates, repair
    tokage-context/        # Task brief and window actions
    tokage-storage/        # SQLite
cli/                       # Separate workspace. Binary name: tokage
```

`cli/` links `tokage-app` and does not link Tauri. `tokage serve` is that binary.

## 6. Internal Event Bus

```rust
// tokage_core::DomainEvent — source of truth in code (2026-10-08)
pub enum DomainEvent {
    ProviderDetected { provider: ProviderId, status: ProviderStatus },
    ProviderMelted { provider: ProviderId, reason: String },
    ChatOutput { turn_id: String, event: EventKind },
    ChatEnded { turn_id: String, cancelled: bool },          // F2: cancelled == true on cancel
    TurnFailed {                                             // F15
        provider: ProviderId,
        kind: TurnErrorKind,
        message: String,
        melted_until: Option<String>,
    },
    TurnSucceeded { provider: ProviderId },                  // F15
    TriageDone { main_id: Option<i64>, route: TriageRoute },
    TaskStateChanged {
        plan_id: String,
        task_id: String,
        old_state: String,
        new_state: String,
        reason: Option<String>,
    },
    KnowledgePackUpdateAvailable { pack_version: String, pending_path: String },
}
```

> Current state (2026-10-08, F18): `tokage_core::Bus` guarantees each subscriber receives all events in publish order; dropped subscribers are removed on the next publish. App-layer forwarding: `ChatOutput` → `chat-event`; `ChatEnded` → `chat-ended` (`{ turnId, cancelled }`); `TurnFailed` / `ProviderMelted` / recovery → `provider-melted` / `provider-recovered` (F15). Design events such as `PlanDrafted` / `AttemptStarted` listed in older docs are **not** implemented as `DomainEvent` variants yet.

## 7. Commands

Parameters and return values are `serde`-serialized; TypeScript types are hand-written in `src/lib/ipc.ts`, one-to-one with Rust definitions. `specta` / `tauri-specta` not used for now: Tauri 2.0 has been RC since 2023-07 with breaking changes between RCs and must stay in sync with specta versions Tauri depends on; `u64` / `i64` fields and `serde_json::Value` need per-field annotations or remapping; `tauri-specta` wraps returns as `{ status, data | error }`, requiring changes at every call site. Re-evaluate after 2.0 stable release.

Desktop and server both call `tokage_app::invoke`. The Tauri shell exposes that through `host_call`. HTTP sends `{command, args}` to `POST /api/invoke`. The table lists representative commands.

| Command | Purpose |
|---------|------|
| `refresh_providers` / `refresh_provider` / `reload_shell_env` | Provider detection & environment |
| `start_chat_turn` / `cancel_chat_turn` | Chat turns (events via `chat-event` / `chat-ended`) |
| `triage_request` / `render_planning_prompt` / `get_repo_digest` / `validate_plan` / `persist_plan` / `load_plan` | Planning |
| `assemble_replan_prompt` / `compute_plan_diff` / `apply_plan_diff` / `generate_adaptation_tasks` | Incremental replanning |
| `allocate_plan_models` / `assign_direct_task` / `reassign_task` | Cost estimates. A plan uses the planner's `assigned_model` |
| `pick_dispatchable_tasks` / `execute_gate_command` / `cancel_gate_command` | Scheduling & acceptance |
| `decide_repair_action_cmd` / `generate_implementation_fix_task_cmd` | Repair ladder |
| `plan_in_window_context_cmd` / `apply_context_action_cmd` / `build_compact_cmd` / `triage_main_session_message_cmd` | Context |
| `trip_provider_melt_cmd` / `recover_provider_health_cmd` / `list_provider_health_cmd` | Melting |
| `get_usage_dashboard` / `settle_plan_savings_cmd` / `record_savings_event_cmd` | Usage & savings |
| `list_native_sessions` / `cleanup_retention_records_cmd` | External sessions / retention cleanup |
| `authorize_command` / `resolve_approval` / `get_command_policy` | Command authorization |
| `get_all_provider_proxy_statuses` / `test_proxy_connection` | Network proxy |
| `build_info` | Version & build fingerprint |

## 8. Security and Privacy

- Tauri capabilities expose only Tokage’s own commands, not blanket `shell` / `fs` plugin permissions to the frontend.
- Subprocess commands are built only by backend Adapters; user input goes via `Command::arg` or stdin, never through `sh -c`.
- Acceptance commands in plans are visible when the user reviews the plan and must match the allowlist ([09 §5](../09-guardrails/README.md)).
- The display layer receives sanitized config, identity sources and usage; CLI credentials needed for online queries stay in native memory, never persisted or sent to the frontend (R11, [11 §7](../11-command-authorization/README.md)).
- Model-initiated commands go through authorization mode and command lists; execution-role CLIs run in OS-level sandbox without credential paths or other vendors’ keys ([11](../11-command-authorization/README.md)).
- Dedicated online quota queries are off by default. Installation-local permission enables non-inference CLI management commands or fixed read-only vendor endpoints. Revocation cancels scheduling; CLI tools still manage accounts and refresh. Pack downloads and update checks are separate infrastructure.

## 9. Memory and skills

Project memory is `<checkout>/.tokage/memory/<id>.md`. Project skills are `<checkout>/.tokage/skills/<id>/SKILL.md`. Global memory and skills are under `~/.tokage` (`%USERPROFILE%\.tokage` on Windows). Global text is added to each turn prompt, up to 16,000 characters, with each entry clipped at 4,000. Project files stay on disk for the CLI to read. Compact turns do not receive the global text. Settings → Memory & skills edits both scopes.

## 10. Cross-Platform

| Item | macOS / Linux | Windows |
|----|---------------|---------|
| Login shell environment | One-shot `$SHELL -ilc 'env -0'` | Inherit process env + registry PATH |
| Process group cleanup | `setsid` + `killpg(SIGTERM → SIGKILL)` | Job Object `KILL_ON_JOB_CLOSE` |
| OS-level sandbox | macOS `sandbox-exec`; Linux Landlock / bubblewrap | Not in v1 |
| System proxy read | SystemConfiguration; desktop settings / env vars | Registry / WinHTTP |
| PTY | `portable-pty` (openpty) | ConPTY (Win10 1809+) |
| CLI executables | `which` crate | Also match `.cmd` / `.exe` |
