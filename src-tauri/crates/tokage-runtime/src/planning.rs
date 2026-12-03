//! Shared plan normalization, model selection and authorization. No entrypoint policy.
use crate::*;
use std::collections::{HashMap, HashSet};
use tokage_core::planning::Plan;
use tokage_matching::{learning::LearnedIndex, merge, pack};
use tokage_planning::{
    parse_plan, validate_plan, PlanParseOptions, PlanValidationOptions, ValidationIssue,
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanningPolicy {
    #[serde(default, skip_serializing_if = "tokage_matching::pricing::PriceTable::is_empty")]
    pub reference_prices: tokage_matching::pricing::PriceTable,
    #[serde(default,skip_serializing_if="Vec::is_empty")]
    pub calibration: Vec<crate::calibration::LocalFactor>,
    pub official: Option<pack::KnowledgePack>,
    pub customs: Vec<(String, pack::KnowledgePack)>,
    pub overrides: Vec<merge::ModelOverride>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub learned: Vec<LearnedObservation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learned_usage_profiles: Option<HashMap<String, HashMap<String, pack::UsageProfileEntry>>>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanRecord {
    pub plan: Plan,
    pub assignments: BTreeMap<String, ModelAssignment>,
    pub issues: Vec<ValidationIssue>,
    pub confirmation_digest: String,
}
pub fn effective_pack(config: &EffectiveRunConfig) -> Result<merge::EffectiveKnowledgePack> {
    let policy = config.planning_policy.clone().unwrap_or_default();
    learned_index(config)?;
    let hashes = policy
        .customs
        .iter()
        .map(|(_, p)| digest(p))
        .collect::<Result<Vec<_>>>()?;
    if hashes != config.custom_pack_hashes {
        return Err(Error::Invalid(
            "custom pack hashes do not match frozen layers".into(),
        ));
    }
    let mut pack=merge::merge_layers(&merge::LayeredPacks {
        builtin: pack::builtin_knowledge_pack().clone(),
        official: policy.official,
        customs: policy.customs,
        overrides: policy.overrides,
        learned_usage_profiles: policy.learned_usage_profiles,
    })
    .map_err(|e| Error::Invalid(e.to_string()))?;
    let minimum=config.context_options.as_ref().and_then(|o|o.tuning.as_ref()).cloned().unwrap_or_default().calibration_min_samples;
    crate::calibration::apply(&mut pack,&policy.calibration,minimum)?;
    tokage_matching::pricing::apply(&mut pack, &policy.reference_prices);
    Ok(pack)
}
pub fn editable(state: RunState) -> bool {
    matches!(
        state,
        RunState::Draft | RunState::AwaitingApproval | RunState::Approved
    )
}
fn invalid(message: impl Into<String>) -> Error {
    Error::Invalid(message.into())
}
/// Conservative containment proof for globs: equal globs or a literal directory prefix.
/// Arbitrary glob-language inclusion is deliberately not guessed from overlap.
fn within(child: &str, parent: &str) -> bool {
    use tokage_core::command_policy::scope::normalize_scope;
    let c = normalize_scope(child);
    let p = normalize_scope(parent);
    p == "**"
        || c == p
        || p.strip_suffix("/**").is_some_and(|base| {
            !base.contains(['*', '?', '[']) && c.starts_with(&format!("{base}/"))
        })
}
fn safe_scope(scope: &str) -> bool {
    let s = scope.replace('\\', "/");
    !s.trim().is_empty()
        && !s.starts_with('/')
        && !s.contains(':')
        && !s
            .split('/')
            .any(|p| p == ".." || p.eq_ignore_ascii_case(".git"))
}
fn named_catalog_model(
    config: &EffectiveRunConfig,
    task_id: &str,
    raw: Option<&str>,
) -> Result<ModelAssignment> {
    let raw = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid(format!("task {task_id} has no assigned_model")))?;
    let Some((provider, requested)) = raw.split_once(':') else {
        return Err(invalid(format!(
            "task {task_id} assigned_model must be PROVIDER:model"
        )));
    };
    if provider.is_empty() || requested.is_empty() {
        return Err(invalid(format!(
            "task {task_id} assigned_model must be PROVIDER:model"
        )));
    }
    let Some(mut model) = config
        .models
        .values()
        .find(|m| m.provider == provider && m.requested_model == requested)
        .cloned()
    else {
        return Err(invalid(format!(
            "task {task_id} assigned_model {raw} is not in the installed catalog"
        )));
    };
    model.user_locked = false;
    model.model_params = None;
    Ok(model)
}
pub fn normalize(text: &str, config: &EffectiveRunConfig) -> Result<PlanRecord> {
    let pack = effective_pack(config)?;
    let mut plan =
        parse_plan(text, &PlanParseOptions::default()).map_err(|e| invalid(e.to_string()))?;
    // Config confirms commands and may lock one model. The planner names each task's
    // model; it must be one of the frozen installed entries.
    for t in &mut plan.tasks {
        t.acceptance.confirmed_commands = t
            .acceptance
            .commands
            .iter()
            .filter(|c| config.confirmed_commands.contains(c))
            .cloned()
            .collect();
        t.model_params = None;
        if t.id.trim().is_empty()
            || t.title.trim().is_empty()
            || t.goal.trim().is_empty()
            || t.write_scope.is_empty()
            || t.acceptance.commands.is_empty()
            || t.write_scope.iter().any(|p| {
                !safe_scope(p) || !config.scope.iter().any(|s| safe_scope(s) && within(p, s))
            })
        {
            return Err(invalid(format!(
                "task {} requires identity, goal, bounded scope and acceptance commands",
                t.id
            )));
        }
    }
    // Sort before validation/automatic serialization: HashMap traversal order is not authority.
    plan.tasks.sort_by(|a, b| a.id.cmp(&b.id));
    let validated = validate_plan(
        plan,
        &PlanValidationOptions {
            valid_domains: pack.domains.clone(),
            gate_allowlist: pack.gate_allowlist.clone(),
            ..Default::default()
        },
    );
    // Unconfirmed commands are editable findings, not permission granted by the model.
    if validated.issues.iter().any(|i| {
        i.severity == tokage_planning::ValidationSeverity::Error
            && i.rule != "unconfirmed_acceptance_command"
    }) {
        return Err(invalid(
            serde_json::to_string(&validated.issues).unwrap_or_default(),
        ));
    }
    let mut plan = validated.plan;
    let mut assignments = BTreeMap::new();
    for task in &mut plan.tasks {
        let locked = config
            .models
            .get(&task.id)
            .or_else(|| config.models.get("executor"))
            .filter(|m| m.user_locked)
            .cloned();
        // A locked entry keeps its identity, including an unpriced model. Unknown price stays
        // unknown in scheduling and is never inferred as zero.
        let model = if let Some(model) = locked {
            model
        } else {
            named_catalog_model(config, &task.id, task.assigned_model.as_deref())?
        };
        task.assigned_model = Some(format!("{}:{}", model.provider, model.requested_model));
        task.model_params = model.model_params.clone();
        assignments.insert(task.id.clone(), model);
    }
    let confirmation_digest = digest(&(SCHEMA_VERSION, &plan, &assignments, digest(config)?))?;
    Ok(PlanRecord {
        plan,
        assignments,
        issues: validated.issues,
        confirmation_digest,
    })
}
pub fn approve(s: &Snapshot, confirmation: &str) -> Result<()> {
    let p = s.plan.as_ref().ok_or(Error::Transition)?;
    if confirmation != p.confirmation_digest {
        return Err(invalid("stale plan confirmation"));
    }
    if !s.config.trust_workspace || s.config.permission_mode == "read-only" {
        return Err(invalid(
            "explicit workspace trust and write permission required",
        ));
    }
    let pack = effective_pack(&s.config)?;
    let mut policy: tokage_core::command_policy::PackPolicy = serde_json::from_value(
        pack::builtin_knowledge_pack()
            .command_policy
            .clone()
            .ok_or_else(|| invalid("missing command policy"))?,
    )
    .map_err(|e| invalid(e.to_string()))?;
    policy
        .forbidden
        .extend(pack.command_policy_forbidden.clone());
    policy.forbidden_paths.extend(pack.forbidden_paths.clone());
    let mut context = tokage_core::command_policy::Context::new(s.config.workspace.clone());
    context.workspace_roots = vec![s.config.workspace.clone()];
    for task in &p.plan.tasks {
        for command in &task.acceptance.commands {
            if tokage_core::command_policy::Policy::new(&policy, &[])
                .classify(command, &context)
                .level
                == tokage_core::command_policy::Level::Forbidden
            {
                return Err(invalid("command forbidden by shared policy"));
            }
            if let tokage_orchestration::GateCommandPermission::Denied(reason) =
                tokage_orchestration::check_gate_command_safety(
                    command,
                    s.config.confirmed_commands.contains(command),
                    &pack.gate_allowlist,
                )
            {
                return Err(invalid(reason));
            }
        }
    }
    Ok(())
}
pub fn validate_snapshot(s: &Snapshot) -> Result<()> {
    if s.state == RunState::Planning && s.planning_attempt.is_none() {
        return Err(invalid("missing planning intent"));
    }
    if let Some(p) = &s.plan {
        let expected = digest(&(SCHEMA_VERSION, &p.plan, &p.assignments, digest(&s.config)?))?;
        let ids = p
            .plan
            .tasks
            .iter()
            .map(|t| t.id.as_str())
            .collect::<std::collections::BTreeSet<_>>();
        if expected != p.confirmation_digest
            || ids.len() != p.plan.tasks.len()
            || ids.iter().copied().collect::<Vec<_>>()
                != p.assignments.keys().map(String::as_str).collect::<Vec<_>>()
        {
            return Err(invalid("plan normalization/hash mismatch"));
        }
    }
    if let Some(d) = &s.approved_digest {
        if s.plan.as_ref().is_none_or(|p| &p.confirmation_digest != d)
            || !s.config.trust_workspace
            || s.config.permission_mode == "read-only"
        {
            return Err(invalid("approval evidence mismatch"));
        }
    }
    if matches!(s.state, RunState::AwaitingApproval | RunState::Approved) && s.plan.is_none()
        || s.state == RunState::Approved && s.approved_digest.is_none()
    {
        return Err(invalid("missing plan/approval evidence"));
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanningAttempt {
    pub id: String,
    pub claimed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continuation_of: Option<String>,
    pub error: Option<String>,
}
pub(crate) fn guard_approval_command(config: &EffectiveRunConfig, command: &str) -> Result<()> {
    let pack = effective_pack(config)?;
    let mut policy: tokage_core::command_policy::PackPolicy = serde_json::from_value(
        pack::builtin_knowledge_pack()
            .command_policy
            .clone()
            .ok_or_else(|| invalid("missing command policy"))?,
    )
    .map_err(|e| invalid(e.to_string()))?;
    policy.forbidden.extend(pack.command_policy_forbidden);
    policy.forbidden_paths.extend(pack.forbidden_paths);
    let mut context = tokage_core::command_policy::Context::new(config.workspace.clone());
    context.workspace_roots = vec![config.workspace.clone()];
    if tokage_core::command_policy::Policy::new(&policy, &[])
        .classify(command, &context)
        .level
        == tokage_core::command_policy::Level::Forbidden
    {
        return Err(invalid("approval cannot authorize a forbidden command"));
    }
    Ok(())
}

pub(crate) fn editable_snapshot(s: &Snapshot) -> bool {
    (s.execution.is_none() && editable(s.state))
        || s.state == RunState::Blocked
            && s.execution.is_none()
            && s.turns.values().all(|t| t.ended && t.cleanup_confirmed)
            && s.planning_attempt
                .as_ref()
                .is_none_or(|a| !a.claimed || s.turns.contains_key(&a.id))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearnedObservation {
    pub provider: String,
    pub model: String,
    pub domain: String,
    pub bucket: String,
    pub alpha: f64,
    pub beta: f64,
    pub samples: u32,
    pub fix_rate: Option<f64>,
}
pub fn learned_index(config: &EffectiveRunConfig) -> Result<LearnedIndex> {
    let mut index = LearnedIndex::empty();
    let mut keys = HashSet::new();
    if let Some(policy) = &config.planning_policy {
        for row in &policy.learned {
            if !row.alpha.is_finite()
                || row.alpha < 0.0
                || !row.beta.is_finite()
                || row.beta < 0.0
                || row
                    .fix_rate
                    .is_some_and(|n| !n.is_finite() || !(0.0..=1.0).contains(&n))
                || [&row.provider, &row.model, &row.domain, &row.bucket]
                    .iter()
                    .any(|s| s.trim().is_empty())
                || !keys.insert((&row.provider, &row.model, &row.domain, &row.bucket))
            {
                return Err(invalid("invalid or duplicate learned observation"));
            }
            index.insert_success(
                &row.provider,
                &row.model,
                &row.domain,
                &row.bucket,
                row.alpha,
                row.beta,
                row.samples,
            );
            if let Some(rate) = row.fix_rate {
                index.insert_fix_rate(&row.provider, &row.model, &row.domain, &row.bucket, rate);
            }
        }
    }
    Ok(index)
}
