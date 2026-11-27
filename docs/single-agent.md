# Single-agent work

Direct work is a first-class work style. A complex request does not implicitly
create a Tokage plan. Planning remains an explicit choice, with either per-task
allocation or a fixed model. Resource choice is independent of the work style.

## Implementation contract

- SA1: default to direct work; separate planning resource strategy; migrate old
  implicit Auto defaults to Direct, preserving explicit Plan/Fixed choices.
- SA2: durable direct-turn execution, one owner per session/workspace, crash-safe
  launch and recovery. Reuse native adapters without inventing a one-task plan.
- SA3: recommend locally for a new session; continue the existing resource on
  follow-ups; no silent failover or paid planning call for routing.
- SA4: explicit resource handoff and linked plan upgrade, preserving the source
  conversation and completed work.

## Boundaries

Direct work retains the existing CLI permissions. Codex ordinary direct turns
are read-only; its write-capable mode still requires explicit Full-auto and a
linked worktree. Cursor configurations that permit unapproved execution remain
excluded. File editing, tool interaction and approval support vary by CLI.
Unknown cost is not zero. Stopping, completion and verified checks are distinct.
No automatic commit, merge, rollback, vendor failover or request replay is added.

## Progress and evidence

- SA1 implemented: two primary composer work styles; fixed-model planning is a
  resource strategy; manual model selection remains explicit even when it equals
  the recommendation. New installs default to direct, and settings v8 migrates
  old Auto defaults. Fixed planning never triages back to Direct.
- SA1 validation: TypeScript check; 19 focused routing/settings tests; i18n and
  test-isolation checks passed. Desktop and real-model acceptance not performed.
- SA2 implemented: transport-independent native direct execution service; durable
  request/event journal; shared session ownership with plan runtime; canonical
  workspace write lease; explicit unknown-outcome reconciliation. Desktop history
  can read saved replies even if a batched UI snapshot was lost. Direct work uses
  the configurable agent timeout tier and preserves pending approvals.
- Public CLI shares the service through `direct send/history/events/reconcile`;
  workspace trust and Full-auto require separate explicit flags.
- SA2 validation: native suite passed 441 tests plus runtime-default regression
  (34 paid/installed-CLI tests ignored); CLI consent, offline protocol journal,
  duplicate refusal and cancellation tests; runtime regressions and desktop
  compilation. No real model or external desktop acceptance has been performed.
- Initial native run: 440 passed, one PTY trust fixture failed; focused rerun also
  failed, while the unchanged committed baseline passed once. The fixture wrote
  its marker even when `read` ended on EOF; it now writes only after a successful
  line read. Initial runtime suite also exposed a Claude protocol fixture relying
  on real local auth; the test-only environment now supplies a fake API key to the
  explicit fixture executable. Initial failures remain recorded in this report.
- SA3 implemented: one local resource selector drives preview and dispatch; the
  active session keeps its previous resource, even after another session changes
  its selection. Unavailable manual/previous resources require an explicit choice.
  Resource preferences persist via ordinary settings rows, including stable Auto.
  Legacy queued Auto messages migrate to Direct. Fixed-model planning does not
  silently replace an unavailable explicit model.
- SA3 validation: local selection/continuity/unavailability/failure tests, direct
  dispatch tests without triage or per-turn assignment, and metadata round-trip
  tests. The exact staged frontend is typechecked and regression-tested separately.
- SA4 implemented: switching to a different resource requires an editable handoff
  review. The next ordinary direct turn uses a fresh window and the reviewed brief
  instead of replaying all history. Stale/active/approval/compaction states reject
  acceptance, and a handoff suppresses automatic report/compaction model turns.
  Pending handoffs and source links persist through ordinary metadata rows.
  Approval receipt failures do not grant or resume; resolving one approval never
  rewrites earlier failed turns. Disabled resource controls retain the actual
  CLI/model label.
- Explicit plan upgrade creates a separate linked session, keeps the original
  conversation and existing work, checks unresolved native execution and ordinary
  clean/attached Git requirements, and invokes planning only. It never starts plan
  execution or commits/discards existing changes. The planning resource is shown
  and selectable in the review dialog.
- SA4 validation: handoff bounds/provenance tests, normal send-path tests with no
  native resume or full-history replay, stale/approval rejection, persistence
  round-trip, and linked upgrade/dirty/unresolved checks. Frontend typecheck,
  complete unit suite, i18n, isolation check and production build passed.
- Final automated results: frontend 597 tests; native 442 unit tests plus the
  runtime-default test, with 34 installed/paid cases ignored; shared runtime 61
  tests plus the added cross-engine ownership regression; public CLI 5 tests
  covering consent, offline output persistence, duplicate refusal, pending
  approval without Done, and cancellation. The final direct-service checks also
  verify immutable prepared input and unknown-PID reconciliation refusal.
  Desktop Rust compilation passed. Build retains existing chunk-size and mixed
  static/dynamic import warnings.

## Remaining acceptance and deliberate limits

### Parallel delegation in Direct work

- In desktop Direct work, select Claude Code or Codex, enter the task in the composer, and choose **Propose subtasks**. Tokage asks that model for up to two structured, read-only tasks using the currently eligible model catalog. This is a separate model request based on the text in the composer.
- Each proposed card shows an editable title, scope, deliverable, and model. Only **Start selected tasks** dispatches workers. Tokage rechecks workspace trust, provider settings, the installed catalog, and authentication eligibility before starting each approved batch. Antigravity workers require Gemini API key mode. The desktop phase supports macOS and Linux.
- Each worker owns a separate native turn and process journal. A task can be stopped independently, or the batch can be stopped together. Failed or stopped tasks can be retried explicitly, with the earlier attempt retained. After an interruption, check the execution outcome before starting another batch. Returning to a chat reads these records without replaying requests.
- Completed workers return a conclusion, evidence, and unconfirmed items. Select the findings to send and choose **Send to main agent** to continue the conversation with the model that proposed the batch. The worker's turn only receives the approved task brief. A worker's output stays available in the chat alongside its model and reported usage when available.
- Validation covers native proposal records and the component flow with offline fixtures. A real paid model and external desktop acceptance have yet to be exercised for this feature.

### Session recovery follow-up

- SR1: native closed-session snapshot, ordered durable turn links, partial-tail
  disclosure, active-owner fencing, approval-audit readback, project discovery,
  and stale-UI tip checks before accepting another request.
- SR2: reconstruct chat messages/tools/files/usage and safe native continuation,
  restore missing sidebar sessions through normal UI, hydrate existing sessions,
  and prevent automatic resend, approval grants or queue drain during recovery.
- SR1 native regression: seven direct-service tests passed, including active
  owner refusal, interrupted partial journals, malformed closed history, same-second
  ordering and stale continuation rejection. Desktop compilation and the
  test-isolation check passed.
- SR2 implemented: launch hydration replays durable records into existing chat
  messages, tools, file changes and usage. The project-level **Recover sessions**
  action explicitly restores missing or archived sidebar entries. Stable message
  identities prevent duplicate replay; legacy ambiguous matches fail visibly.
- Native continuation restores the main thread and concrete startup parameters,
  keeps isolated questions separate, and rejects models no longer available.
  Restoration does not execute a turn, restore historical permission grants,
  create worktrees, or drain queued messages. Active owners block restoration;
  incomplete journals and unfinished turns remain unknown until explicit process
  reconciliation. Approval audit rows are display evidence only.
- Usage: reopening Tokage repairs existing non-archived sessions. For a missing
  sidebar entry, open its project, select **Recover sessions**, and select
  **Restore to chat**. Review unknown results in execution history before sending
  another message. Projects retain their existing trust state.
- SR2 offline validation on the integrated branch: 699 frontend tests passed,
  including recovery projection, orchestration, persistence and frozen-parameter
  cases; seven native direct-service regressions and three public CLI direct
  protocol tests passed. Type checking, production frontend build, bilingual-key
  validation, desktop compilation and the test-isolation check passed. An initial frontend run under
  compilation load timed out in a dashboard test and overlapped a source edit;
  the subsequent complete run on stable source passed all 699 tests.
- External normal desktop restart and real-model recovery acceptance remain
  untested. Offline regression/build results are recorded below.

- Real paid-model execution and external normal desktop UI acceptance have not
  been performed for this feature. Automated and protocol-fixture evidence is
  recorded separately and must not be presented as desktop acceptance.
- The initial local recommendation reuses the existing model catalog and ranking;
  this change does not introduce new subscription/cost/ability preference presets.
- Handoff extracts are local and editable, bounded to recent messages and reported
  changed paths; omissions are explicitly labeled. Hidden native state is not
  transferred. Large existing histories are not silently summarized by another
  paid model.
- Direct CLI transport returns saved events at completion rather than offering an
  interactive terminal tool/approval bridge. Desktop retains its normal event UI.
- Native records preserve intent and output independently of the UI's 300 ms batch
  snapshot; saved replies are inspectable in execution history. An interrupted
  operation still requires explicit reconciliation and workspace inspection.
- On Unix, direct inference records a pre-spawn intent and PID in a per-turn process
  directory; reconciliation refuses the intent-to-PID crash gap. Native error
  frames remain provisional until process exit, preserving Stop during cleanup.
  Automatic reconciliation of interrupted direct turns is unsupported on Windows;
  ordinary completed turns retain the existing process-registry semantics.
- Final frontend validation uses Node 24.12.0. A direct Vitest startup under Node
  22.16.0 in an isolated snapshot failed before tests with a `styleText` argument
  error; no project or global runtime configuration was changed.

Real-model acceptance must use normal desktop UI and external observation under
`docs/testing-isolation.md`. Unit/fixture results do not establish desktop or live
model success.
