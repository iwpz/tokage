# Tokage

**English** | [中文](README.zh-CN.md)

**Tokage** is a vendor-neutral desktop app, headless CLI, and server for the official AI coding CLIs on the machine—including **Claude Code**, **Codex CLI**, **Cursor CLI**, **GitHub Copilot CLI**, **Antigravity CLI**, **OpenCode**, **Kiro CLI**, **Aider**, and **Reasonix**. Work with one agent, or run a plan whose tasks name their own models.

The desktop shell is **Tauri 2**. The interface is **React**. The desktop app, `tokage` CLI, and `tokage serve` share one **Rust** command host. Tokage does not replace those CLIs or proxy prompts through another cloud.

<p align="center">
  <img src="docs/images/chat-generated-plan.png" alt="Tokage workspace with a generated multi-task orchestration plan" width="840" />
</p>

---

## Mission

Integrate what you already have so the **smallest spend produces the largest useful effect**.

Spend includes more than money:

- **Money** — API bills and subscription quota burn
- **Tokens** — every prompt, retry, and completion that did not need to be sent
- **Energy** — the inference compute behind those tokens
- **Environment** — less wasted compute across everyone who builds software with AI

A strong model writes the plan and names the model for each task. Tokage checks that name, then runs the task.

---

## Chat mode and orchestration mode

Choose a mode from the menu below your message.

### Chat mode

New sessions start in **Chat mode**. One agent follows your conversation as you code, debug, or ask questions about the repository.

- **Your model** — Pick a ready CLI and model, including reasoning effort and context-window variants. Follow-up turns stay on that session.
- **To-do list** — Claude, Codex, Antigravity, and Cursor checklists render as one list, with not started, in progress, and done.
- **Model switch** — Switching models inserts a divider in the transcript. Send the existing conversation on, or review an editable handoff brief first.
- **Session list** — A chat shows the provider icon. An orchestration session shows the Tokage icon.
- **Switch to orchestration** — Review a handoff and open a linked orchestration session. The original conversation stays available.

### Orchestration mode

In **Orchestration mode**, review a plan before executing its tasks. Open the mode menu to assign models per task or use one fixed model.

- **Planner assigns each task** — A strong planner produces the specification, shared contracts, and task DAG, and names the model on each task. Tokage checks that the name is in the installed catalog.
- **Single model** — Keep the full structured workflow (Specification, Shared Contracts, isolated Git worktrees, and zero-token local acceptance gates) while pinning a single model across all tasks.
- **Markdown Plan Import** — Import an existing `# Spec` / `# Contracts` / `# Tasks` Markdown document directly into the visual review and execution pipeline.

---

## How Orchestration Works

Tokage does not "try a cheap model first and escalate on failure"—a failed cheap run is already wasted tokens and context. Instead, it **plans once with a strong reasoning model, enforces strict interface contracts, executes independent tasks in parallel Git worktrees, and verifies locally at zero token cost**.

```text
You describe a goal
        │
        ▼
┌───────────────────────────────┐
│  1. CLI & Health Management   │  Discover official CLIs, sync model catalogs,
│                               │  track quotas, and trip circuit breakers on faults
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  2. Installed model catalog   │  The planner names each task's model from
│                               │  installed, enabled models; Tokage checks it
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  3. Strong-Model Planning     │  Read-only repo digest → Spec, Shared Contracts,
│                               │  and conflict-checked Task DAG
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  4. Parallel Worktree Runs    │  Each task runs in an isolated Git worktree
│                               │  under OS sandboxing and write-scope guardrails
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  5. Zero-Token Local Gates    │  Local build / typecheck / test acceptance gates
│     & Repair Ladder           │  before merging back to your target branch
└───────────────────────────────┘
```

### Interactive Plan Review

Before any code is written, Tokage opens an interactive **Plan Review** workspace where you can inspect, edit, or request targeted replanning:

1. **Specification (`Spec`)** — Structured **Goal**, **In Scope / Out of Scope** boundaries, and **Key Architectural Decisions**, with side-by-side structured and raw Markdown editing.
2. **Shared Contracts (`Contracts`)** — Explicit TypeScript/interface definitions and invariants (`C1`, `C2`, …) injected into every dependent task prompt so parallel agents never drift on types or signatures.
3. **Tasks (`Tasks`)** — Domain, size, write scope, dependencies, acceptance commands, and the model named on each task. A locked model replaces that name for every task.
4. **Confirm & Run** — Pre-flight summary grouping tasks into immediate parallel waves versus dependency-queued waves, with total estimated cost.

| Specification (`Spec`) | Shared Contracts (`Contracts`) |
|:----------------------:|:------------------------------:|
| <img src="docs/images/plan-spec.png" alt="Specification review: goal, scope, and key decisions" width="420" /> | <img src="docs/images/plan-contracts.png" alt="Shared contracts that all tasks must satisfy" width="420" /> |

| Tasks & Model Assignment (`Tasks`) | Confirm Parallel Execution |
|:----------------------------------:|:--------------------------:|
| <img src="docs/images/plan-tasks-models.png" alt="Tasks with the model named on each task" width="420" /> | <img src="docs/images/confirm-execution.png" alt="Confirm parallel pipeline execution with dependency waves" width="420" /> |

During or after execution, you can also trigger **Incremental Replanning** (computing a structural diff across specs, contracts, and affected tasks) or **Supplement Tasks** into an active pipeline.

---

## Core Design Pillars

### Model definition pack

The definition pack supplies command policy, prices, context limits, cache behavior, and the domain names a plan may use. It does not choose the executor.

The planner writes `assigned_model: PROVIDER:model` on every task. `depends_on` is the only ordering control. Tokage accepts the name when it is in the installed catalog, the write scope stays inside the run, and the acceptance commands pass policy. A user-locked model replaces the planner's name. A melted provider pauses the task. A failure does not select another model.

### Isolated Execution, Verification Gates & Repair Ladder

- **Git Worktree Isolation** — Every orchestrated task executes in its own dedicated Git worktree (`git worktree`). Tasks with overlapping `write_scope` globs are automatically serialized during plan validation so parallel agents never clobber each other's files.
- **Zero-Token Local Verification** — Completion of a CLI turn does not mark a task `DONE`. Tokage runs the task's acceptance commands (`build`, `typecheck`, `test`, `lint`) locally on your machine using zero model tokens, and verifies that modified files stay within the declared `write_scope`.
- **Repair and takeover** — A failed gate can return the diagnostics to the same window. If that window cannot continue, the task blocks. You can replan, take over the worktree, or skip.

### Cache-Aware Context Lifecycle

Long sessions degrade both model accuracy and token economics. Tokage's **Context Lifecycle Engine** monitors real-time window occupancy and prompt-cache warmth (`ContextBar`):

- **Cache-TTL Awareness** — Avoids premature compaction while an `ephemeral` cache window is still warm and cheaper to reuse.
- **Configurable Modes (`off` / `suggest` / `auto`)** — Supports native CLI compaction commands (`COMPACT`) or structured state extraction into a fresh window (`FRESH`) with cooldown protection.
- **Cross-Task Window Reuse (`REUSE`)** — When a downstream task in the DAG shares the same model and domain context as a completed upstream task with a warm cache, Tokage can reuse the verified session window to save cold-start input tokens.

### CLI Health, Quota Awareness & Circuit Breaking

- **Provider health** — Each provider is `READY`, `MELTED`, or `HALF_OPEN`. Rate limits, quota exhaustion, and authentication errors start a cooldown. Tasks already named for that provider wait.
- **One command host** — The desktop app and `tokage serve` call the same Rust commands. The headless `tokage` binary also runs plans and direct turns from the terminal.
- **Built-in Offline Demo Mode** — Explore the entire planning, contract review, parallel DAG execution, repair ladder, and branch delivery workflow offline at zero token cost via **Settings → Planning & models → Demo mode**.
- **Antigravity CLI** uses the official ACP subprocess for chat, planning, and delegated tasks. Sign in with `agy acp --login`, then verify the Google sign-in in CLI management. To use Gemini API billing, set `modelProvider` to `gemini` in `~/.gemini/antigravity-cli/settings.json`, export `GEMINI_API_KEY`, and verify the key in CLI management.

---

## Security & Privacy Commitments

Tokage is a **local orchestrator**, not a cloud proxy or man-in-the-middle for vendor APIs.

- **Native Credential Isolation** — Each official CLI manages its own authentication. Local login status and local usage history are read by default. When you explicitly opt into *"Allow online usage queries"*, Tokage invokes verified non-inference CLI commands or fixed vendor read-only quota endpoints in native Rust memory; credentials never enter prompts, frontend state, logs, or external servers.
- **OS sandbox and command modes** — Task processes run under an OS sandbox (`sandbox-exec` on macOS, Landlock / `bwrap` on Linux). Modes are **Ask every time**, **Ask sensitive** (default), **Full auto**, and **Auto**. Auto lets the CLI's own reviewer decide ordinary calls; Tokage still asks for sensitive commands and denies red lines. Settings store the first two modes. Full auto and Auto are session grants, and only where that CLI can run them.
- **Memory and skills** — Project notes live in `<checkout>/.tokage/memory/` and `<checkout>/.tokage/skills/`. Global notes live in `~/.tokage` (`%USERPROFILE%\.tokage` on Windows) and are added to each turn prompt. Manage both in **Settings → Memory & skills**.
- **Verifiable Builds** — Always run official signed releases or compile directly from this repository.

---

## Documentation

- **Headless CLI Guide**: [CLI Commands & Workflows](docs/cli.md)
- **Chat mode** · [Single-agent architecture and boundaries](docs/single-agent.md)
- **CLI Compliance**: [CLI Compliance Statement](docs/cli-compliance.md)
- **Usage & Quota Support Matrix**: [CLI Usage Support Audit](docs/cli-usage-support-audit.md)

### Architecture & Engine Design Docs

*(English by default; switch to Chinese at the top of each document)*

| Module | Topic |
|--------|-------|
| [00 — Architecture Overview](docs/00-architecture-overview/README.md) | End-to-end system topology, data flow, and design principles |
| [01 — Native Environment Engine](docs/01-native-environment-engine/README.md) | CLI discovery, capability probing, process trees, and OS sandboxing |
| [02 — Planning Engine](docs/02-planning-engine/README.md) | Repo digest generation, structured Spec/Contracts/Tasks parsing, and DAG validation |
| [03 — Orchestration Engine](docs/03-orchestration-engine/README.md) | Worktree scheduling, zero-token acceptance gates, repair ladder, and incremental replanning |
| [04 — Model definition pack](docs/04-model-matching-engine/README.md) | Command policy, prices, and model facts. The planner names each orchestration model |
| [05 — Context Lifecycle Engine](docs/05-context-lifecycle-engine/README.md) | Cache-aware occupancy tracking, `COMPACT` / `FRESH` / `REUSE` decision policies |
| [06 — Usage & Melting Engine](docs/06-usage-melting-engine/README.md) | Token accounting, quota tracking, and provider circuit-breaker state machine |
| [07 — Session Aggregation Engine](docs/07-session-aggregation-engine/README.md) | Cross-CLI stream normalization, event logs, and session recovery |
| [08 — Storage](docs/08-storage/README.md) · [09 — Guardrails](docs/09-guardrails/README.md) | SQLite persistence schema, secret redaction, and write-scope enforcement |
| [10 — Frontend](docs/10-frontend/README.md) · [11 — Command Authorization](docs/11-command-authorization/README.md) | Workspace UI architecture and command risk classification |
| [12 — Network Proxy](docs/12-network-proxy/README.md) · [13 — Debug Provider](docs/13-debug-provider/README.md) · [14 — Demo Mode](docs/14-demo-mode/README.md) | Proxy propagation, diagnostic harnesses, and offline interactive demo |

---

## Installation

Download prebuilt builds from [GitHub Releases](../../releases).

Desktop installers use the `v<version>` release:

- **macOS (Apple Silicon / ARM64)**: `Tokage_<version>_aarch64.dmg`
- **Windows (x86_64)**: `Tokage_<version>_x64-setup.exe` or `.msi`

The server release is `server-v<version>`. Each archive contains the `tokage` binary and `dist/`:

- **macOS (Apple Silicon)**: `tokage-server_<version>_aarch64-apple-darwin.tar.gz`
- **Linux x64** (Ubuntu 22.04 or newer): `tokage-server_<version>_x86_64-unknown-linux-gnu.tar.gz`
- **Windows x64**: `tokage-server_<version>_x86_64-pc-windows-msvc.zip`

Extract an archive, enter that directory, and run `./tokage serve` (`tokage.exe serve` on Windows). The page is at <http://127.0.0.1:8787> and uses `./dist`. A bind other than loopback requires `--token`. Repeat `--root` to keep project paths inside those directories. `--data-dir` chooses the state directory.

### macOS Gatekeeper Notice on First Launch

If a preview build does not carry an Apple notarization ticket, macOS Gatekeeper may block the app when downloaded through a browser. After dragging `Tokage.app` into `/Applications`, clear the quarantine attribute in Terminal before launching:

```bash
xattr -cr /Applications/Tokage.app
```

*(Alternatively, open **System Settings → Privacy & Security** and click **Open Anyway**.)*

---

## Build from Source

```bash
npm ci
npm run typecheck
npm test
cd src-tauri && cargo test --workspace --locked
```

To launch the desktop app in development mode:

```bash
npm run tauri dev
```

To run the server against a built UI:

```bash
npm run build
cargo build --manifest-path cli/Cargo.toml
./cli/target/debug/tokage serve --web dist
```

*(Install one or more official AI coding CLIs on your machine to run live sessions, or enable **Demo mode** in Settings to explore Tokage offline.)*

## License

Tokage is licensed under the [MIT License](LICENSE).
