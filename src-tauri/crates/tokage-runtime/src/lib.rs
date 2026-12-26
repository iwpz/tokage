//! Transport-independent application commands and durable orchestration decisions.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub use tokage_context::tuning::ContextTuning;

pub const SCHEMA_VERSION: u32 = 1;
#[derive(Clone, Debug, thiserror::Error, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "code", content = "detail")]
pub enum Error {
    #[error("unsupported schema version")]
    Schema,
    #[error("turn cancelled")]
    Cancelled,
    #[error("turn awaiting scoped approval")]
    AwaitingApproval,
    #[error("native process cleanup is unknown")]
    CleanupUnknown,
    #[error("invalid input: {0}")]
    Invalid(String),
    #[error("revision conflict")]
    RevisionConflict,
    #[error("command ID reused with different input")]
    CommandConflict,
    #[error("run owner conflict")]
    OwnerConflict,
    #[error("command unsupported in this service version")]
    Unsupported,
    #[error("invalid state transition")]
    Transition,
    #[error("repository unavailable or corrupt: {0}")]
    Repository(String),
}
pub type Result<T> = std::result::Result<T, Error>;
pub fn digest<T: Serialize>(value: &T) -> Result<String> {
    // Value maps use sorted keys (serde_json preserve_order is deliberately disabled).
    let value = serde_json::to_value(value).map_err(|e| Error::Invalid(e.to_string()))?;
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&value).map_err(|e| Error::Invalid(e.to_string()))?)
    ))
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelAssignment {
    pub provider: String,
    pub requested_model: String,
    pub provider_path: Option<String>,
    pub capabilities: Vec<String>,
    pub user_locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_params: Option<tokage_core::planning::ModelParams>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EffectiveRunConfig {
    pub source: String,
    pub policy_version: String,
    pub workspace: String,
    pub target_identity: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_reference: Option<String>,
    pub scope: Vec<String>,
    pub models: BTreeMap<String, ModelAssignment>,
    pub command_policy_hash: String,
    pub trust_workspace: bool,
    pub permission_mode: String,
    pub concurrency: u32,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub provider_concurrency: BTreeMap<String, u32>,
    pub budget_usd: Option<f64>,
    pub block_unknown_cost: bool,
    pub timeout_seconds: u64,
    pub repair_policy: String,
    pub context_policy: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_options: Option<ContextOptions>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gate_env_allow: Vec<String>,
    pub confirmed_commands: Vec<String>,
    pub custom_pack_hashes: Vec<String>,
    pub co_author: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planning_policy: Option<planning::PlanningPolicy>,
}
/// Frozen user choices; absent on legacy runs, whose hash must stay unchanged.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContextOptions {
    pub cache_aware: bool,
    pub min_saving: f64,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub tuning: Option<tokage_context::tuning::ContextTuning>,
}
impl Default for ContextOptions {
    fn default() -> Self {
        Self {
            cache_aware: true,
            tuning: None,
            min_saving: tokage_context::reuse::DEFAULT_MIN_SAVING,
        }
    }
}
impl EffectiveRunConfig {
    pub fn validate(&self) -> Result<()> {
        self.validate_shape()?;
        planning::effective_pack(self)?;
        Ok(())
    }
    fn validate_shape(&self) -> Result<()> {
        if [
            self.source.as_str(),
            &self.policy_version,
            &self.workspace,
            &self.target_identity,
        ]
        .iter()
        .any(|s| s.trim().is_empty())
            || self.command_policy_hash.trim().is_empty()
            || self.concurrency == 0
            || self
                .provider_concurrency
                .iter()
                .any(|(k, v)| k.trim().is_empty() || *v == 0)
            || self
                .context_options
                .as_ref()
                .is_some_and(|o| !o.min_saving.is_finite() || !(0.0..=1.0).contains(&o.min_saving) || o.tuning.as_ref().is_some_and(|t|t.validate().is_err()))
            || self.timeout_seconds == 0
            || self.budget_usd.is_some_and(|n| !n.is_finite() || n < 0.0)
            || !["manual", "bounded-ladder"].contains(&self.repair_policy.as_str())
            || !["auto", "suggest", "off"].contains(&self.context_policy.as_str())
            || !["read-only", "workspace-write", "full-auto"]
                .contains(&self.permission_mode.as_str())
            || self.models.is_empty()
            || self.models.iter().any(|(k, v)| {
                k.trim().is_empty()
                    || v.provider.trim().is_empty()
                    || v.requested_model.trim().is_empty()
            })
        {
            return Err(Error::Invalid("effective config".into()));
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum RunState {
    Draft,
    Planning,
    AwaitingApproval,
    AwaitingTurnApproval,
    Approved,
    Executing,
    CancelRequested,
    Stopping,
    Stopped,
    Blocked,
    AwaitingReview,
    Reviewing,
    AwaitingMerge,
    Delivering,
    Delivered,
    Historical,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub schema_version: u32,
    pub run_id: String,
    pub revision: u64,
    pub state: RunState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_error: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub allow_unknown_pricing: bool,
    pub requirement: String,
    pub config: EffectiveRunConfig,
    pub config_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<planning::PlanRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planning_attempt: Option<planning::PlanningAttempt>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub turns: BTreeMap<String, turn::TurnRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<execution::Execution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work: Option<artifacts::Work>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery: Option<delivery::Delivery>,
}
impl Snapshot {
    fn blocks_unknown_pricing(&self) -> bool {
        self.config.block_unknown_cost
            && (!self.allow_unknown_pricing || self.config.budget_usd.is_some())
    }

    fn can_authorize_unknown_pricing(&self, reason: Option<&str>) -> bool {
        self.state == RunState::Blocked
            && self.config.trust_workspace
            && self.config.budget_usd.is_none()
            && self.config.block_unknown_cost
            && !self.allow_unknown_pricing
            && reason.is_some_and(execution::is_unknown_pricing_error)
            && self.turns.values().all(|t| t.ended && t.cleanup_confirmed)
            && self.work.as_ref().is_none_or(|work| {
                work.attempts.values().all(|a| a.gates.iter().all(|g| g.cleanup_confirmed))
            })
    }

    pub fn validate(&self) -> Result<()> {
        if self.schema_version != SCHEMA_VERSION {
            return Err(Error::Schema);
        }
        self.config.validate_shape()?;
        if self.revision == 0
            || self.run_id.trim().is_empty()
            || self.requirement.trim().is_empty()
            || self.config_hash != digest(&self.config)?
        {
            return Err(Error::Invalid("snapshot identity/config hash".into()));
        }
        planning::validate_snapshot(self)?;
        turn::validate_snapshot(self)?;
        task_context::validate_snapshot(self)?;
        execution::validate_snapshot(self)?;
        artifacts::validate_snapshot(self)?;
        delivery::validate_snapshot(self)?;
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum ApprovalDecision {
    AllowOnce,
    AllowSession,
    Deny,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", content = "payload", deny_unknown_fields)]
pub enum Command {
    CreateRun {
        requirement: String,
        config: EffectiveRunConfig,
    },
    GeneratePlan,
    ContinueWithoutPricing,
    UpdateConfig {
        config: EffectiveRunConfig,
    },
    ImportPlan {
        text: String,
    },
    ApprovePlan {
        confirmation_digest: String,
    },
    ConfirmPlan {
        confirmation_digest: String,
        confirmed_commands: Vec<String>,
    },
    AcceptTakeover {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort_seconds: Option<u64>,
        task_id: String,
        source_digest: String,
        confirmation_digest: String,
        report: String,
    },
    AmendRun {
        confirmation_digest: String,
        config: EffectiveRunConfig,
        text: String,
    },
    SupplementTask {
        confirmation_digest: String,
        task_id: String,
        text: String,
    },
    PrepareRetry {
        confirmation_digest: String,
    },
    StartExecution {
        confirmation_digest: String,
    },
    ResolveApproval {
        decision: ApprovalDecision,
        approval_id: String,
        turn_id: String,
        confirmation_digest: String,
    },
    CancelRun,
    QueueTaskContext {
        task_id: String,
        source_turn: String,
        confirmation_digest: String,
        config_hash: String,
        recommended_action: String,
    },
    CancelTaskContext {
        task_id: String,
        source_turn: String,
    },
    AppendRoutedTaskMessage {
        message: String,
        explicit_task_id: Option<String>,
        target_task_id: String,
        source_turn: String,
        config_hash: String,
        confirmation_digest: String,
    },
    AppendTaskMessage {
        task_id: String,
        confirmation_digest: String,
        message: String,
    },
    RetryTask {
        task_id: String,
    },
    /// Move one unfinished task onto another installed model and continue in its workspace.
    SwitchTaskModel {
        task_id: String,
        model_key: String,
        confirmation_digest: String,
    },
    ResumeRun,
    ReviewDelivery,
    MergeDelivery {
        confirmation_digest: String,
    },
    ExportPatch {
        confirmation_digest: String,
        output_path: String,
    },
    KeepBranch {
        confirmation_digest: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub schema_version: u32,
    pub command_id: String,
    pub run_id: String,
    pub expected_revision: u64,
    pub command: Command,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum EventKind {
    RunCreated,
    DraftCancelled,
    PlanImported,
    ConfigUpdated,
    PlanApproved,
    PlanningRequested,
    PlanningClaimed,
    PlanningCompleted,
    PlanningFailed,
    TurnObserved,
    TurnFinished,
    CancelRequested,
    Stopping,
    Stopped,
    ApprovalResolved,
    RecoveryRequested,
    ExecutionRequested,
    ExecutionProgress,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    pub schema_version: u32,
    pub run_id: String,
    pub sequence: u64,
    pub revision: u64,
    pub attempt_id: Option<String>,
    pub turn_id: Option<String>,
    pub kind: EventKind,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Receipt {
    pub run_id: String,
    pub command_id: String,
    pub revision: u64,
}
/// Pure decision: repository must fence revision and persist snapshot/event/receipt atomically.
pub fn transition(current: Option<&Snapshot>, request: &Request) -> Result<(Snapshot, Event)> {
    if request.schema_version != SCHEMA_VERSION {
        return Err(Error::Schema);
    }
    if request.command_id.trim().is_empty() || request.run_id.trim().is_empty() {
        return Err(Error::Invalid("empty identity".into()));
    }
    if let Some(s) = current {
        s.validate()?;
        if s.run_id != request.run_id {
            return Err(Error::Invalid("run identity".into()));
        }
    }
    let current_revision = current.map_or(0, |s| s.revision);
    // Stopping the same run never authorizes new work. Stream observations may
    // advance between a UI snapshot and its stop intent; persist the stop against
    // the current revision while keeping its original idempotency identity.
    let stale_stop = matches!(request.command, Command::CancelRun)
        && request.expected_revision > 0
        && request.expected_revision < current_revision
        && current.is_some_and(|s| {
            matches!(
                s.state,
                RunState::Planning
                    | RunState::Executing
                    | RunState::Reviewing
                    | RunState::CancelRequested
                    | RunState::Stopping
            )
        });
    if current_revision != request.expected_revision && !stale_stop {
        return Err(Error::RevisionConflict);
    }
    let (mut next, kind) = match (&request.command, current) {
        (
            Command::CreateRun {
                requirement,
                config,
            },
            None,
        ) => {
            config.validate()?;
            if requirement.trim().is_empty() {
                return Err(Error::Invalid("empty requirement".into()));
            }
            (
                Snapshot {
                    schema_version: SCHEMA_VERSION,
                    run_id: request.run_id.clone(),
                    revision: 0,
                    state: RunState::Draft,
                    run_error: None,
                    allow_unknown_pricing: false,
                    requirement: requirement.clone(),
                    config: config.clone(),
                    config_hash: digest(config)?,
                    plan: None,
                    approved_digest: None,
                    planning_attempt: None,
                    turns: BTreeMap::new(),
                    execution: None,
                    work: None,
                    delivery: None,
                },
                EventKind::RunCreated,
            )
        }
        (Command::CreateRun { .. }, Some(_)) => return Err(Error::Transition),
        (Command::GeneratePlan | Command::ContinueWithoutPricing, Some(s))
            if planning::editable_snapshot(s)
                && (matches!(request.command, Command::GeneratePlan)
                    || s.can_authorize_unknown_pricing(
                        s.planning_attempt.as_ref().and_then(|a| a.error.as_deref()),
                    )) =>
        {
            if !s.config.trust_workspace {
                return Err(Error::Invalid(
                    "planning requires explicit workspace trust".into(),
                ));
            }
            let mut next = s.clone();
            if matches!(request.command, Command::ContinueWithoutPricing) {
                next.allow_unknown_pricing = true;
            }
            next.plan = None;
            next.approved_digest = None;
            next.planning_attempt = Some(planning::PlanningAttempt {
                id: digest(&(
                    request.run_id.as_str(),
                    request.command_id.as_str(),
                    &s.config_hash,
                ))?,
                claimed: false,
                error: None,
                continuation_of: None,
            });
            next.state = RunState::Planning;
            (next, EventKind::PlanningRequested)
        }
        (Command::GeneratePlan, _) => return Err(Error::Transition),
        (Command::ImportPlan { text }, Some(s)) if planning::editable_snapshot(s) => {
            let mut next = s.clone();
            next.plan = Some(planning::normalize(text, &s.config)?);
            next.planning_attempt = None;
            next.approved_digest = None;
            next.state = RunState::AwaitingApproval;
            (next, EventKind::PlanImported)
        }
        (Command::UpdateConfig { config }, Some(s)) if planning::editable_snapshot(s) => {
            config.validate()?;
            let mut next = s.clone();
            next.config = config.clone();
            next.config_hash = digest(config)?;
            next.approved_digest = None;
            next.plan = s
                .plan
                .as_ref()
                .map(|p| planning::normalize(&p.plan.raw_markdown, config))
                .transpose()?;
            next.state = if next.plan.is_some() {
                RunState::AwaitingApproval
            } else {
                RunState::Draft
            };
            (next, EventKind::ConfigUpdated)
        }
        (
            Command::ApprovePlan {
                confirmation_digest,
            },
            Some(s),
        ) if s.state == RunState::AwaitingApproval => {
            let plan = s.plan.as_ref().ok_or(Error::Transition)?;
            planning::approve(s, confirmation_digest)?;
            let mut next = s.clone();
            next.approved_digest = Some(plan.confirmation_digest.clone());
            next.state = RunState::Approved;
            (next, EventKind::PlanApproved)
        }
        (
            Command::ImportPlan { .. } | Command::UpdateConfig { .. } | Command::ApprovePlan { .. },
            _,
        ) => return Err(Error::Transition),
        (
            Command::ConfirmPlan {
                confirmation_digest,
                confirmed_commands,
            },
            Some(s),
        ) if s.state == RunState::AwaitingApproval => {
            let plan = s.plan.as_ref().ok_or(Error::Transition)?;
            if plan.confirmation_digest != *confirmation_digest {
                return Err(Error::Invalid("stale plan confirmation".into()));
            }
            if confirmed_commands.iter().any(|c| {
                !plan
                    .plan
                    .tasks
                    .iter()
                    .any(|t| t.acceptance.commands.contains(c))
            }) {
                return Err(Error::Invalid("confirmation outside plan commands".into()));
            }
            let mut next = s.clone();
            next.config.trust_workspace = true;
            next.config.permission_mode = "full-auto".into();
            next.config.confirmed_commands = confirmed_commands.clone();
            next.config_hash = digest(&next.config)?;
            next.plan = Some(planning::normalize(&plan.plan.raw_markdown, &next.config)?);
            let sha = next.plan.as_ref().unwrap().confirmation_digest.clone();
            planning::approve(&next, &sha)?;
            next.approved_digest = Some(sha);
            next.state = RunState::Approved;
            (next, EventKind::PlanApproved)
        }
        (
            Command::AcceptTakeover {
                effort_seconds,
                task_id,
                source_digest,
                confirmation_digest,
                report,
            },
            Some(s),
        ) => (
            manual::prepare(
                s,
                &request.command_id,
                task_id,
                source_digest,
                confirmation_digest,
                report,
                *effort_seconds,
            )?,
            EventKind::ExecutionRequested,
        ),
        (
            Command::AmendRun {
                confirmation_digest,
                config,
                text,
            },
            Some(s),
        ) => (
            amend::revise(s, confirmation_digest, config, text)?,
            EventKind::PlanImported,
        ),
        (
            Command::SupplementTask {
                confirmation_digest,
                task_id,
                text,
            },
            Some(s),
        ) => {
            if text.trim().is_empty() {
                return Err(Error::Invalid("supplement is empty".into()));
            }
            if s.execution
                .as_ref()
                .and_then(|e| e.tasks.get(task_id))
                .is_some_and(|t| t.state == tokage_orchestration::TaskState::Done)
            {
                return Err(Error::Invalid("completed task requires a new run".into()));
            }
            let mut plan = s.plan.as_ref().ok_or(Error::Transition)?.plan.clone();
            let task = plan
                .tasks
                .iter_mut()
                .find(|t| t.id == *task_id)
                .ok_or(Error::Transition)?;
            task.goal.push_str("\n\nAdditional user requirement:\n");
            task.goal.push_str(text);
            let markdown = tokage_planning::storage::render_full_plan_markdown(&plan);
            (
                amend::revise(s, confirmation_digest, &s.config, &markdown)?,
                EventKind::PlanImported,
            )
        }
        (
            Command::PrepareRetry {
                confirmation_digest,
            },
            Some(s),
        ) if matches!(s.state, RunState::Blocked | RunState::Stopped) => {
            planning::approve(s, confirmation_digest)?;
            if s.delivery
                .as_ref()
                .and_then(|d| d.intent.as_ref())
                .is_some_and(|i| i.claimed && !i.completed)
            {
                return Err(Error::Invalid(
                    "delivery intent requires reconciliation".into(),
                ));
            }
            if s.turns.values().any(|t| !t.ended || !t.cleanup_confirmed) {
                return Err(Error::CleanupUnknown);
            }
            let mut next = s.clone();
            if let Some(ex) = next.execution.as_mut() {
                for t in ex
                    .tasks
                    .values_mut()
                    .filter(|t| t.state != tokage_orchestration::TaskState::Done)
                {
                    if t.reservation_active
                        || t.deviation
                        || t.attempts
                            .last()
                            .and_then(|id| s.work.as_ref()?.attempts.get(id))
                            .is_some_and(|a| {
                                a.commit_intent || a.gates.iter().any(|g| !g.cleanup_confirmed)
                            })
                    {
                        return Err(Error::Invalid(
                            "retry requires manual reconciliation".into(),
                        ));
                    }
                    t.state = tokage_orchestration::TaskState::Pending;
                    t.repair_step = tokage_orchestration::RepairStep::Initial;
                    t.error = None;
                }
                ex.claimed = false;
            }
            next.delivery = None;
            next.approved_digest = Some(confirmation_digest.clone());
            next.state = RunState::Approved;
            (next, EventKind::PlanApproved)
        }
        (
            Command::StartExecution {
                confirmation_digest,
            },
            Some(s),
        ) if s.state == RunState::Approved => {
            planning::approve(s, confirmation_digest)?;
            if s.approved_digest.as_deref() != Some(confirmation_digest)
                || s.config
                    .target_reference
                    .as_ref()
                    .is_none_or(|r| !r.starts_with("refs/heads/"))
            {
                return Err(Error::Invalid(
                    "approved execution requires exact target branch identity".into(),
                ));
            }
            let mut next = s.clone();
            if next.execution.is_none() {
                next.execution = Some(execution::Execution::new(s)?);
                next.work = Some(artifacts::Work::default());
            }
            next.state = RunState::Executing;
            (next, EventKind::ExecutionRequested)
        }
        (Command::ReviewDelivery | Command::ContinueWithoutPricing, Some(s))
            if (matches!(request.command, Command::ReviewDelivery)
                && matches!(s.state, RunState::AwaitingReview | RunState::Blocked))
                || s.delivery.as_ref().is_some_and(|d| {
                    !d.claimed && s.can_authorize_unknown_pricing(d.error.as_deref())
                }) =>
        {
            let mut next = s.clone();
            if matches!(request.command, Command::ContinueWithoutPricing) {
                next.allow_unknown_pricing = true;
            }
            next.delivery = Some(delivery::new(s, &request.command_id)?);
            next.state = RunState::Reviewing;
            (next, EventKind::ExecutionProgress)
        }
        (Command::ContinueWithoutPricing, Some(s))
            if s.can_authorize_unknown_pricing(s.run_error.as_deref()) =>
        {
            let p = s.plan.as_ref().ok_or(Error::Transition)?;
            if s.approved_digest.as_ref() != Some(&p.confirmation_digest) || s.delivery.is_some() {
                return Err(Error::Transition);
            }
            let mut next = s.clone();
            let execution = next.execution.as_mut().ok_or(Error::Transition)?;
            if execution.tasks.values().any(|t| t.reservation_active) {
                return Err(Error::Transition);
            }
            for task in execution.tasks.values_mut() {
                if task.error == s.run_error {
                    task.error = None;
                }
            }
            execution.claimed = false;
            next.allow_unknown_pricing = true;
            next.state = RunState::Executing;
            (next, EventKind::ExecutionRequested)
        }
        (
            Command::MergeDelivery {
                confirmation_digest,
            },
            Some(s),
        ) => {
            let mut next = s.clone();
            delivery::confirm(
                &mut next,
                &request.command_id,
                confirmation_digest,
                delivery::DeliveryMode::Merge,
            )?;
            (next, EventKind::ExecutionProgress)
        }
        (
            Command::ExportPatch {
                confirmation_digest,
                output_path,
            },
            Some(s),
        ) => {
            let mut next = s.clone();
            delivery::confirm(
                &mut next,
                &request.command_id,
                confirmation_digest,
                delivery::DeliveryMode::Export {
                    path: output_path.clone(),
                },
            )?;
            (next, EventKind::ExecutionProgress)
        }
        (
            Command::KeepBranch {
                confirmation_digest,
            },
            Some(s),
        ) => {
            let mut next = s.clone();
            delivery::confirm(
                &mut next,
                &request.command_id,
                confirmation_digest,
                delivery::DeliveryMode::KeepBranch,
            )?;
            (next, EventKind::ExecutionProgress)
        }
        (
            Command::QueueTaskContext {
                task_id,
                source_turn,
                confirmation_digest,
                config_hash,
                recommended_action,
            },
            Some(s),
        ) => {
            let mut next = s.clone();
            task_context::queue(
                &mut next,
                task_id,
                source_turn,
                confirmation_digest,
                config_hash,
                recommended_action,
            )?;
            (next, EventKind::ExecutionProgress)
        }
        (
            Command::CancelTaskContext {
                task_id,
                source_turn,
            },
            Some(s),
        ) => {
            let mut next = s.clone();
            task_context::cancel(&mut next, task_id, source_turn)?;
            (next, EventKind::ExecutionProgress)
        }
        (
            Command::AppendRoutedTaskMessage {
                message,
                explicit_task_id,
                target_task_id,
                source_turn,
                config_hash,
                confirmation_digest,
            },
            Some(s),
        ) => {
            let preview = task_message::preview(s, message, explicit_task_id.as_deref())?;
            if preview.unavailable_reason.is_some()
                || preview.task_id.as_ref() != Some(target_task_id)
                || preview.source_turn.as_ref() != Some(source_turn)
                || s.config_hash != *config_hash
            {
                return Err(Error::Invalid(
                    "Message target changed or is unavailable; review routing again".into(),
                ));
            }
            let next = task_message::append(s, target_task_id, confirmation_digest, message)?;
            (next, EventKind::ExecutionRequested)
        }
        (
            Command::AppendTaskMessage {
                task_id,
                confirmation_digest,
                message,
            },
            Some(s),
        ) if s.state == RunState::Blocked => {
            let next = task_message::append(s, task_id, confirmation_digest, message)?;
            (next, EventKind::ExecutionRequested)
        }
        (Command::RetryTask { task_id }, Some(s)) if s.state == RunState::Blocked => {
            let p = s.plan.as_ref().ok_or(Error::Transition)?;
            if s.approved_digest.as_ref() != Some(&p.confirmation_digest)
                || s.turns.values().any(|t| !t.ended || !t.cleanup_confirmed)
            {
                return Err(Error::Invalid(
                    "retry requires valid approval and confirmed native cleanup".into(),
                ));
            }
            let mut next = s.clone();
            let ex = next.execution.as_mut().ok_or(Error::Transition)?;
            if ex.tasks.values().any(|t| t.reservation_active) {
                return Err(Error::Transition);
            }
            let task = ex.tasks.get_mut(task_id).ok_or(Error::Transition)?;
            if task.state != tokage_orchestration::TaskState::Blocked || task.deviation {
                return Err(Error::Transition);
            }
            if task
                .attempts
                .last()
                .and_then(|id| s.work.as_ref()?.attempts.get(id))
                .is_some_and(|a| a.commit_intent || a.gates.iter().any(|g| !g.cleanup_confirmed))
            {
                return Err(Error::Invalid(
                    "Git/gate effects require reconciliation before retry".into(),
                ));
            }
            task.state = tokage_orchestration::TaskState::Pending;
            task.repair_step = tokage_orchestration::RepairStep::Initial;
            ex.claimed = false;
            next.state = RunState::Executing;
            (next, EventKind::ExecutionRequested)
        }
        (
            Command::SwitchTaskModel {
                task_id,
                model_key,
                confirmation_digest,
            },
            Some(s),
        ) => {
            let next = switch_model::apply(s, task_id, model_key, confirmation_digest)?;
            (next, EventKind::ExecutionRequested)
        }
        (Command::ResumeRun, Some(s))
            if matches!(
                s.state,
                RunState::Planning
                    | RunState::Executing
                    | RunState::Reviewing
                    | RunState::Delivering
                    | RunState::Blocked
                    | RunState::CancelRequested
                    | RunState::Stopping
            ) =>
        {
            let mut next = s.clone();
            next.state = RunState::Blocked;
            for t in next
                .turns
                .values_mut()
                .filter(|t| !t.ended || !t.cleanup_confirmed)
            {
                t.status = turn::TurnStatus::Unknown;
                t.error=Some("interrupted native effect requires independent reconciliation; no automatic relaunch".into());
            }
            (next, EventKind::RecoveryRequested)
        }
        (
            Command::ResolveApproval {
                decision,
                approval_id,
                turn_id,
                confirmation_digest,
            },
            Some(s),
        ) if s.state == RunState::AwaitingTurnApproval => {
            let mut next = s.clone();
            let turn = next.turns.get_mut(turn_id).ok_or(Error::Transition)?;
            let approval = turn.approval.as_mut().ok_or(Error::Transition)?;
            if !turn.ended
                || !turn.cleanup_confirmed
                || approval.id != *approval_id
                || approval.turn_id != *turn_id
                || approval.decision.is_some()
                || approval.confirmation_digest != *confirmation_digest
            {
                return Err(Error::Invalid("expired approval window".into()));
            }
            if *decision != ApprovalDecision::Deny {
                planning::guard_approval_command(&s.config, &approval.command)?;
            }
            let scoped = *decision == ApprovalDecision::AllowSession
                && approval.recoverable
                && turn.thread_id.is_some()
                && turn.requested.provider == "CLAUDE_CODE"
                && !approval.command.trim().is_empty()
                && !approval
                    .command
                    .contains(['\r', '\n', '*', '?', '(', ')', '[', ']', '\\']);
            approval.decision = Some(decision.clone());
            if !scoped {
                next.state = RunState::Blocked;
                turn.error = Some(
                    if *decision == ApprovalDecision::Deny {
                        "approval denied"
                    } else {
                        "adapter cannot enforce this approval scope; manual intervention required"
                    }
                    .into(),
                );
            } else if turn.role == "reviewer" {
                let mut d = delivery::new(s, &request.command_id)?;
                d.continuation_of = Some(turn_id.clone());
                d.candidate = s.delivery.as_ref().and_then(|d| d.candidate.clone());
                d.session_allowed = s
                    .delivery
                    .as_ref()
                    .map(|d| d.session_allowed.clone())
                    .unwrap_or_default();
                d.session_allowed.push(approval.command.clone());
                next.delivery = Some(d);
                next.state = RunState::Reviewing;
            } else if turn.role == "executor" {
                let id = turn.task_id.clone().ok_or(Error::Transition)?;
                let ex = next.execution.as_mut().ok_or(Error::Transition)?;
                if ex.tasks.values().any(|t| t.reservation_active) {
                    return Err(Error::Transition);
                }
                let task = ex.tasks.get_mut(&id).ok_or(Error::Transition)?;
                task.continuation_of = Some(turn_id.clone());
                task.session_allowed.push(approval.command.clone());
                task.state = tokage_orchestration::TaskState::Pending;
                ex.claimed = false;
                next.state = RunState::Executing;
            } else {
                next.planning_attempt = Some(planning::PlanningAttempt {
                    id: digest(&(
                        request.run_id.as_str(),
                        request.command_id.as_str(),
                        &s.config_hash,
                    ))?,
                    claimed: false,
                    error: None,
                    continuation_of: Some(turn_id.clone()),
                });
                next.state = RunState::Planning;
            }
            (next, EventKind::ApprovalResolved)
        }
        (Command::ResolveApproval { .. }, _) => return Err(Error::Transition),
        (Command::CancelRun, Some(s))
            if s.state == RunState::Blocked
                && s.execution.as_ref().is_some_and(|e| {
                    e.tasks.values().any(|t| {
                        t.pending_followup.is_some()
                            || t.context_actions
                                .last()
                                .is_some_and(|p| p.status == "PREPARED")
                    })
                }) =>
        {
            amend::quiescent(s)?;
            let mut next = s.clone();
            for t in next.execution.as_mut().unwrap().tasks.values_mut() {
                t.pending_followup = None;
            }
            next.approved_digest = None;
            next.state = RunState::Stopped;
            (next, EventKind::Stopped)
        }
        (Command::CancelRun, Some(s)) if planning::editable_snapshot(s) => {
            let mut next = s.clone();
            next.state = RunState::Stopped;
            next.approved_digest = None;
            if let Some(d) = next.delivery.as_mut() {
                d.confirmation_digest = None;
            }
            (next, EventKind::DraftCancelled)
        }
        (Command::CancelRun, Some(s))
            if matches!(
                s.state,
                RunState::Planning
                    | RunState::AwaitingReview
                    | RunState::Reviewing
                    | RunState::AwaitingMerge
                    | RunState::Executing
                    | RunState::AwaitingTurnApproval
                    | RunState::CancelRequested
                    | RunState::Stopping
            ) =>
        {
            let mut next = s.clone();
            next.state = RunState::CancelRequested;
            if let Some(ex) = next.execution.as_mut() {
                for t in ex.tasks.values_mut() {
                    t.pending_followup = None;
                }
            }
            next.approved_digest = None;
            if let Some(d) = next.delivery.as_mut() {
                d.confirmation_digest = None;
            }
            (next, EventKind::CancelRequested)
        }
        (Command::CancelRun, _) => return Err(Error::Transition),
        _ => return Err(Error::Unsupported),
    };
    if matches!(request.command, Command::CancelRun) {
        task_context::cancel_unbound(&mut next);
    }
    if next.state != RunState::Blocked {
        next.run_error = None;
    }
    next.revision = current_revision
        .checked_add(1)
        .filter(|r| *r <= i64::MAX as u64)
        .ok_or(Error::RevisionConflict)?;
    let event = Event {
        schema_version: SCHEMA_VERSION,
        run_id: next.run_id.clone(),
        sequence: next.revision,
        revision: next.revision,
        attempt_id: None,
        turn_id: None,
        kind,
    };
    Ok((next, event))
}
/// Implementations expose commands, not arbitrary snapshot replacement.
pub trait Repository {
    fn submit(
        &mut self,
        request: &Request,
    ) -> impl std::future::Future<Output = Result<Receipt>> + Send;
    fn snapshot(&self, run_id: &str) -> Result<Option<Snapshot>>;
    fn events(&self, run_id: &str, after_sequence: u64, limit: u32) -> Result<Vec<Event>>;
}

pub mod repository;

pub mod planning;

pub mod service;

pub mod turn;

pub mod owned;

pub mod execution;

pub mod accounting;
pub mod usage_attribution;
pub mod context_audit;
pub mod calibration;
pub mod artifacts;
pub mod quality;
mod reuse_inputs;
pub mod window_identity;
pub mod task_context;
pub mod task_message;
mod task_prompt;
mod handoff;
mod switch_model;

mod workflow;

pub mod delivery;

mod recovery;

pub mod host;

mod amend;

pub mod manual;

mod migration;
