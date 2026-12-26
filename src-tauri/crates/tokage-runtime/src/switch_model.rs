//! One unfinished task moves to another installed model.
//! The confirmation is the authorization: the plan digest is replaced and execution continues.
//! Completed tasks, their assignments, and the old provider melt stay as they are.
use crate::*;
use tokage_orchestration::TaskState;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InterruptedWorkspace {
    /// Open the recorded worktree and start a new CLI turn.
    Reuse,
    /// A recorded workspace was required and cannot be opened. Do not create a clean tree.
    Unavailable,
    /// This attempt has no retained workspace.
    Fresh,
}

/// A model switch never resumes the old CLI session. A missing or unusable recorded
/// workspace is not replaced with a clean checkout, because that would drop uncommitted files.
pub(crate) fn interrupted_workspace(
    workspace_attempt: Option<&str>,
    recorded: bool,
    usable: bool,
) -> InterruptedWorkspace {
    match workspace_attempt {
        None => InterruptedWorkspace::Fresh,
        Some(_) if recorded && usable => InterruptedWorkspace::Reuse,
        Some(_) => InterruptedWorkspace::Unavailable,
    }
}

pub(crate) fn apply(
    s: &Snapshot,
    task_id: &str,
    model_key: &str,
    confirmation_digest: &str,
) -> Result<Snapshot> {
    crate::amend::quiescent(s)?;
    if !matches!(s.state, RunState::Blocked | RunState::Stopped) {
        return Err(Error::Transition);
    }
    let plan = s.plan.as_ref().ok_or(Error::Transition)?;
    if plan.confirmation_digest != confirmation_digest || s.delivery.is_some() {
        return Err(Error::Invalid("stale plan or delivery in progress".into()));
    }
    if matches!(task_id, "executor" | "planner" | "reviewer")
        || matches!(model_key, "planner" | "reviewer")
        || model_key == task_id
    {
        return Err(Error::Invalid("invalid task or model key".into()));
    }
    // The approved config includes the exact variant, parameters and executable.
    // Never accept a caller-provided path or pick the first matching model name.
    let mut assignment = s.config.models.get(model_key).cloned()
        .ok_or_else(|| Error::Invalid("unknown model key".into()))?;
    assignment.user_locked = true;
    let execution = s.execution.as_ref().ok_or(Error::Transition)?;
    let task = execution.tasks.get(task_id).ok_or(Error::Transition)?;
    if task.state == TaskState::Done || task.deviation || task.manual.is_some() {
        return Err(Error::Transition);
    }
    if task.assignment.provider == assignment.provider
        && task.assignment.requested_model == assignment.requested_model
        && task.assignment.model_params == assignment.model_params
    {
        return Err(Error::Invalid(
            "task is already assigned to that model".into(),
        ));
    }
    let work = s.work.as_ref().ok_or(Error::Transition)?;
    let mut workspace_attempt = None;
    for id in task.attempts.iter().rev() {
        let attempt = work.attempts.get(id).ok_or_else(|| {
            Error::Invalid("missing attempt record; reconcile before switching".into())
        })?;
        if attempt.commit_intent || attempt.integration_before.is_some() {
            return Err(Error::Invalid("workspace requires Git reconciliation".into()));
        }
        if attempt.workspace.is_some() {
            if attempt.baseline.is_none() {
                return Err(Error::Invalid("missing interrupted workspace baseline".into()));
            }
            workspace_attempt = Some(id.clone());
            break;
        }
        if attempt.native_intent || attempt.baseline.is_some() {
            return Err(Error::Invalid("missing interrupted workspace record".into()));
        }
    }
    let reason = task.error.clone().or_else(|| s.run_error.clone());
    let mut next = s.clone();
    next.config
        .models
        .insert(task_id.to_string(), assignment.clone());
    next.config_hash = digest(&next.config)?;
    {
        let task = next
            .execution
            .as_mut()
            .ok_or(Error::Transition)?
            .tasks
            .get_mut(task_id)
            .ok_or(Error::Transition)?;
        task.assignment = assignment.clone();
        task.state = TaskState::Pending;
        task.repair_step = tokage_orchestration::RepairStep::Initial;
        task.error = None;
        task.context = None;
        task.session_allowed.clear();
        task.continuation_of = None;
        for action in &mut task.context_actions {
            if action.status == "PREPARED" {
                action.status = "CANCELLED".into();
            }
        }
        task.model_switch = Some(execution::ModelSwitch {
            workspace_attempt,
            reason,
        });
    }
    next.execution.as_mut().ok_or(Error::Transition)?.claimed = false;
    let confirmation = {
        let plan = next.plan.as_mut().ok_or(Error::Transition)?;
        let item = plan
            .plan
            .tasks
            .iter_mut()
            .find(|task| task.id == task_id)
            .ok_or(Error::Transition)?;
        item.assigned_model = Some(format!("{}:{}", assignment.provider, assignment.requested_model));
        item.model_params = assignment.model_params.clone();
        plan.assignments.insert(task_id.to_string(), assignment);
        let confirmation = digest(&(
            SCHEMA_VERSION,
            &plan.plan,
            &plan.assignments,
            next.config_hash.clone(),
        ))?;
        plan.confirmation_digest = confirmation.clone();
        confirmation
    };
    let old_plan = &s.plan.as_ref().ok_or(Error::Transition)?.plan;
    let new_plan = &next.plan.as_ref().ok_or(Error::Transition)?.plan;
    for old_task in &old_plan.tasks {
        if old_task.id == task_id {
            continue;
        }
        if new_plan.tasks.iter().find(|task| task.id == old_task.id) != Some(old_task) {
            return Err(Error::Invalid(
                "only the selected unfinished task can change models".into(),
            ));
        }
    }
    for (id, old) in &s.plan.as_ref().unwrap().assignments {
        if id != task_id && next.plan.as_ref().unwrap().assignments.get(id) != Some(old) {
            return Err(Error::Invalid(
                "only the selected unfinished task can change models".into(),
            ));
        }
    }
    for (id, old) in &execution.tasks {
        if old.state == TaskState::Done {
            let current = &next.execution.as_ref().unwrap().tasks[id];
            if current.assignment != old.assignment
                || current.attempts != old.attempts
                || current.state != old.state
            {
                return Err(Error::Invalid(
                    "completed tasks and their allocation are immutable".into(),
                ));
            }
        }
    }
    planning::approve(&next, &confirmation)?;
    next.approved_digest = Some(confirmation);
    next.state = RunState::Executing;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_workspace_does_not_start_clean_when_the_record_is_unusable() {
        assert_eq!(
            interrupted_workspace(None, false, false),
            InterruptedWorkspace::Fresh
        );
        assert_eq!(
            interrupted_workspace(Some("attempt"), true, true),
            InterruptedWorkspace::Reuse
        );
        assert_eq!(
            interrupted_workspace(Some("attempt"), true, false),
            InterruptedWorkspace::Unavailable
        );
        assert_eq!(
            interrupted_workspace(Some("attempt"), false, false),
            InterruptedWorkspace::Unavailable
        );
    }
}
