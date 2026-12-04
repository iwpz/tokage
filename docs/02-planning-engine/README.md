# 02 · Planning Engine

**English** | [中文](README.zh-CN.md)

Back to [README](../../README.md)

## 1. Responsibilities

1. The user chooses chat or orchestration. Chat keeps the selected model.
2. Generate a project digest (local, zero token) as the main input to the planning model.
3. Call the user-selected planning model, read-only. It returns a plan: design, contracts, task graph, and one model name per task.
4. Validate plan structure, persist as project spec files, hand off for user review.
5. Support incremental replanning: when requirements change, tasks fail repeatedly, or the user edits, update only affected parts.

## 2. Mode

The composer starts in chat. Chat sends the selected model and does not call the planner. Orchestration plans first. Fixed-model orchestration uses one locked model for every task.

## 3. Project Digest (RepoDigest)

The planning model’s largest token cost is usually “exploring the codebase”. Tokage pre-generates a digest locally so the planner barely needs to open files:

| Content | How generated |
|------|---------|
| Directory tree (respect `.gitignore`, fold large dirs, annotate file counts) | Walk |
| Languages & frameworks, package manager, main deps and versions | Parse `package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, etc. |
| Build / typecheck / test / lint commands | From manifest scripts, Makefile, CI config |
| Public symbols: exported types, function signatures, routes, DB models | Line-prefix symbol extraction (first 300 lines per file), signatures only |
| Existing specs: project docs (`CLAUDE.md`, `AGENTS.md`, `README`) summary | Headings and bullet points |
| Recent change hotspots | `git log --stat` last 50 commits |

- Digest cached per project; incremental update on `notify` changes.
- Default size cap 8K tokens, trimmed by “relevance to request”: modules mentioned in the request keep full signatures; rest keep directory levels only.
- Digest content is stable and placed at the front of planning input so repeated planning on the same project hits cache.
- **Wiring (F16)**: Plan mode first turn uses frontend `getRepoDigest` + `renderPlanningPrompt({ userRequest, repoDigest, domains })`; `framed_prompt` keeps only the read-only constraint line. Single source for plan format spec: `tokage-planning::PLAN_FORMAT_SPEC`; format repair via `render_plan_repair_prompt`. `validatePlan` passes `allowedCommands = digest.commands` union.

## 4. Planning model

The user selects the planning model. The planner role is read-only.

## 5. Planning Invocation

- Role `PLANNER`: read-only; file read and search allowed; no write or command execution.
- Input: fixed planning instructions + project digest + user request + available domains + the installed model catalog. Every task must copy one catalog entry into `assigned_model`.
- Read budget: allow reading a few key files on demand; instructions require preferring the digest.
- Output cap: default 6K tokens; write “constraints” only, not implementation code; contracts as signatures, types, table schemas.
- Timeout class `PLANNING` (see [09 §2](../09-guardrails/README.md)).

Full output format and planning prompt template: [plan-format.md](plan-format.md).

## 6. Plan Structure

```
Plan
 ├─ Design (spec): goals, scope, key decisions, non-goals (concise Markdown)
 ├─ Contracts: API definitions, data structures, component props, directory & naming conventions
 └─ Task graph (tasks):
      T1 [backend-api]  depends: —      write: src/server/**   acceptance: cargo test -p server
      T2 [frontend-ui]  depends: —      write: web/src/**      acceptance: pnpm typecheck
      T3 [integration]  depends: T1,T2  write: web/src/api/**  acceptance: pnpm test api
      T4 [testing]      depends: T3     write: tests/**        acceptance: pnpm test && cargo test
```

Each task includes: `assigned_model` (`PROVIDER:model`), domain, title, goal, dependencies, referenced contracts, write scope, deliverables, acceptance commands and criteria, size (`S` / `M` / `L`), and difficulty (1–3).

Persistence:

- Current implementation: each session’s plan written to `.tokage/plans/<session-id>.md` with history; directory layout and boundaries see [08 §1.1](../08-storage/README.md).
- After structured plan (P5): `.tokage/plans/<plan_id>/` with `spec.md`, `contracts/*`, `tasks.yaml`.
- Execution models read contracts from files, not full contract text in every task brief; contracts are single source of truth for all parallel tasks.
- User can disable on-disk persistence in settings (contracts inlined in briefs, higher token cost).

## 7. Plan Validation

Planner output is validated locally before review:

| Check | On failure |
|------|---------|
| Parseable structure (YAML / Markdown sections complete) | Local tolerant repair (default missing fields); still fail → ask planner to resend task graph only |
| Task graph acyclic, dependency refs exist | Same |
| `assigned_model` is one installed `PROVIDER:model` | Reject the plan |
| Domain is in the definition pack's domain list | Reject the plan |
| Parallel tasks (no dependency) write scopes do not overlap | Auto-add dependency to serialize, or prompt user |
| Each task has at least one acceptance criterion | Fill from digest default build/test commands |
| Acceptance commands match allowlist | Non-matching commands highlighted; user must confirm ([09 §5](../09-guardrails/README.md)) |
| Task count ≤ 20 | Prompt to split into phases |

## 8. User Review

Plan shown as: design, contracts, and the task graph with the model named on each task. User can:

- Confirm and execute.
- Edit tasks (merge, split, change deps, write scope), edit contracts.
- Assign models per task.
- Request changes, triggering incremental replanning.

On confirm, keep each `assigned_model` as `PROVIDER:model`. A locked model replaces every task's name. A name outside the installed catalog is rejected. There is no silent fallback to another model.

Settings `requireReview` / `planningAutoApproveBelowUsd`: when validation passes with no Error, if forced review is off or total cost below threshold, review UI auto-confirms (undo before it takes effect). The plan turn uses the selected model, or the pinned `plannerModel` when that setting is not `auto`.

## 9. Incremental Replanning

The user asks for a replan from the plan page. A blocked task can be sent back to the planner ([03 §8](../03-orchestration-engine/README.md)).

- Input: current design and contracts (usually still cache-hit) + reports of completed tasks affected by this change + change description. Unaffected tasks only id, title, status. Assembled by `assembleReplanPrompt`.
- Total input bounded by `planning.replan_input_max_tokens`; when over, trim reports to “what was completed” first, then drop reports by relevance to the change.
- Output: full proposal parsed from Plan turn, then `computePlanDiff`; UI shows `PlanDiffView`; on confirm `applyPlanDiff` (version +1) and `generateAdaptationTasks`.
- Completed unaffected tasks unchanged; completed tasks affected by contract changes get “adaptation tasks”.
- After applying diff, design and contracts are rewritten wholesale to latest version, not appended revision notes. Each replan creates a new plan version; old versions archived only, not fed into later replan input. Replanning only when pipeline not started or paused.

## 10. Configuration

| Key | Default | Description |
|----|------|------|
| `requestMode` | `direct` | `direct` is chat. `plan` lets the planner name each task. `fixed` locks one model for every task |
| `plannerModel` | `auto` | `auto` uses the model selected for the plan turn. Any other value pins the planning model |
| `planning.digest_max_tokens` | `8000` | Project digest cap |
| `planning.output_max_tokens` | `6000` | Planning output cap |
| `planning.replan_input_max_tokens` | `16000` | Incremental replan input cap (excludes project digest) |
| `planning.max_tasks` | `20` | |
| `planning.write_to_project` | `true` | Persist plan and contracts under `.tokage/` |
| `planning.auto_approve_below_usd` | off | |
