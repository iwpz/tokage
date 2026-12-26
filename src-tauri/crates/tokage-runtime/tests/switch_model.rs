mod common;
use common::*;
use tokage_orchestration::TaskState;
use tokage_runtime::*;

fn started() -> Snapshot {
    let mut req = create();
    if let Command::CreateRun { config, .. } = &mut req.command {
        config.concurrency = 1;
        let mut alternate = config.models["executor"].clone();
        alternate.model_params = Some(tokage_core::planning::ModelParams {
            effort: Some("high".into()),
            ..Default::default()
        });
        config.models.insert("alternate".into(), alternate);
        config.budget_usd = Some(10.0);
        config.block_unknown_cost = false;
        config.target_reference = Some("refs/heads/main".into());
        config.models.insert(
            "CURSOR_CLI:composer".into(),
            ModelAssignment {
                provider: "CURSOR_CLI".into(),
                requested_model: "composer".into(),
                provider_path: None,
                capabilities: vec![],
                user_locked: false,
                model_params: None,
            },
        );
    }
    let (s, _) = transition(None, &req).unwrap();
    let text = format!(
        "{}\n{}",
        PLAN,
        PLAN.split("```yaml\n")
            .nth(1)
            .unwrap()
            .split("```\n")
            .next()
            .unwrap()
            .replace("T1", "T2")
            .replace("src/feature/**", "src/other/**")
    );
    let text = text.replace("```\n\n- id: T2", "- id: T2");
    let text = if text.ends_with("```\n") {
        text
    } else {
        format!("{text}\n```\n")
    };
    let (s, _) = transition(
        Some(&s),
        &command(&s, "import", Command::ImportPlan { text }),
    )
    .unwrap();
    let digest = s.plan.as_ref().unwrap().confirmation_digest.clone();
    let (s, _) = transition(
        Some(&s),
        &command(
            &s,
            "approve",
            Command::ApprovePlan {
                confirmation_digest: digest.clone(),
            },
        ),
    )
    .unwrap();
    transition(
        Some(&s),
        &command(
            &s,
            "execute",
            Command::StartExecution {
                confirmation_digest: digest,
            },
        ),
    )
    .unwrap()
    .0
}

fn blocked() -> (Snapshot, String, String) {
    let mut s = started();
    let reserved = execution::reserve_ready(&mut s, 100).unwrap();
    assert_eq!(reserved.len(), 1);
    let task_id = reserved[0].task_id.clone();
    let attempt = reserved[0].attempt_id.clone();
    execution::fail_task(&mut s, &task_id, "quota exceeded".into(), 100).unwrap();
    s.state = RunState::Blocked;
    s.run_error = Some("quota exceeded".into());
    s.work.as_mut().unwrap().attempts.insert(
        attempt.clone(),
        artifacts::AttemptEvidence {
            baseline: Some(tokage_native::git::scope::ScopeSnapshot {
                root: "/wt".into(), workdir: "/wt".into(), prefix: String::new(),
                head: "base".into(), clean: true, files: Default::default(),
            }),
            workspace: Some(artifacts::Workspace {
                root: "/wt".into(),
                cwd: "/wt".into(),
                branch: "tokage/rt-t".into(),
            }),
            ..Default::default()
        },
    );
    s.execution.as_mut().unwrap().health.insert(
        "CODEX_CLI".into(),
        execution::ProviderHealth {
            failures: 1,
            melted_until: Some(10_000),
            reason: Some("quota exceeded".into()),
        },
    );
    (s, task_id, attempt)
}

#[test]
fn switch_keeps_the_workspace_and_authorizes_only_that_task() {
    let (s, task_id, attempt) = blocked();
    let other = if task_id == "T1" { "T2" } else { "T1" };
    let other_assignment = s.plan.as_ref().unwrap().assignments[other].clone();
    let previous_digest = s.approved_digest.clone();
    let (next, event) = transition(
        Some(&s),
        &command(
            &s,
            "switch",
            Command::SwitchTaskModel {
                task_id: task_id.clone(),
                model_key: "CURSOR_CLI:composer".into(),
                confirmation_digest: s.plan.as_ref().unwrap().confirmation_digest.clone(),
            },
        ),
    )
    .unwrap();
    next.validate().unwrap();
    assert_eq!(event.kind, EventKind::ExecutionRequested);
    assert_eq!(next.state, RunState::Executing);
    assert_eq!(
        next.approved_digest.as_ref(),
        Some(&next.plan.as_ref().unwrap().confirmation_digest)
    );
    assert_ne!(next.approved_digest, previous_digest);
    let switched = &next.execution.as_ref().unwrap().tasks[&task_id];
    assert_eq!(switched.state, TaskState::Pending);
    assert_eq!(switched.assignment.provider, "CURSOR_CLI");
    assert_eq!(switched.assignment.requested_model, "composer");
    assert!(switched.assignment.user_locked);
    assert_eq!(switched.error, None);
    assert_eq!(
        switched
            .model_switch
            .as_ref()
            .unwrap()
            .workspace_attempt
            .as_deref(),
        Some(attempt.as_str())
    );
    assert_eq!(
        switched.model_switch.as_ref().unwrap().reason.as_deref(),
        Some("quota exceeded")
    );
    assert_eq!(
        next.plan.as_ref().unwrap().assignments[other],
        other_assignment
    );
    assert_eq!(
        next.execution.as_ref().unwrap().tasks[other].assignment,
        other_assignment
    );
    assert_eq!(
        next.execution.as_ref().unwrap().health["CODEX_CLI"].melted_until,
        Some(10_000)
    );
    assert!(next.config.models["executor"].user_locked);

    let mut reserved_from = next.clone();
    reserved_from.config.concurrency = 2;
    let again = execution::reserve_ready(&mut reserved_from, 100).unwrap();
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].task_id, task_id);
    assert!(again[0].resume_turn.is_none());
    assert_eq!(
        again[0]
            .model_switch
            .as_ref()
            .unwrap()
            .workspace_attempt
            .as_deref(),
        Some(attempt.as_str())
    );
    assert!(reserved_from.execution.as_ref().unwrap().tasks[&task_id]
        .model_switch
        .is_some());
    assert!(!reserved_from.execution.as_ref().unwrap().tasks[&task_id]
        .context.as_ref().unwrap().reuse);
}

#[test]
fn switch_rejects_the_same_model_and_unconfirmed_cleanup() {
    let (s, task_id, _) = blocked();
    let same = transition(
        Some(&s),
        &command(
            &s,
            "same",
            Command::SwitchTaskModel {
                task_id: task_id.clone(),
                model_key: "executor".into(),
                confirmation_digest: s.plan.as_ref().unwrap().confirmation_digest.clone(),
            },
        ),
    );
    assert!(same.unwrap_err().to_string().contains("already assigned"));
    let mut dirty = s.clone();
    dirty.turns.insert(
        "open".into(),
        turn::TurnRecord::prepared(
            "open".into(),
            "executor",
            Some(task_id.clone()),
            s.plan.as_ref().unwrap().assignments[&task_id].clone(),
        ),
    );
    assert!(transition(
        Some(&dirty),
        &command(
            &dirty,
            "unclean",
            Command::SwitchTaskModel {
                task_id,
                model_key: "CURSOR_CLI:composer".into(),
                confirmation_digest: s.plan.as_ref().unwrap().confirmation_digest.clone(),
            },
        ),
    )
    .is_err());
}

#[test]
fn exact_config_survives_serialization_and_a_prelaunch_failure() {
    let (mut s, task_id, attempt) = blocked();
    s.execution.as_mut().unwrap().tasks.get_mut(&task_id).unwrap()
        .session_allowed.push("old command".into());
    let request = command(&s, "variant", Command::SwitchTaskModel {
        task_id: task_id.clone(),
        model_key: "alternate".into(),
        confirmation_digest: s.plan.as_ref().unwrap().confirmation_digest.clone(),
    });
    let (mut next, _) = transition(Some(&s), &request).unwrap();
    let task = &next.execution.as_ref().unwrap().tasks[&task_id];
    assert_eq!(task.assignment, s.config.models["alternate"]);
    assert!(task.session_allowed.is_empty());
    assert_eq!(next.plan.as_ref().unwrap().assignments[&task_id], task.assignment);
    next.validate().unwrap();
    // A switch within a melted provider cannot clear its cooldown.
    assert!(execution::reserve_ready(&mut next, 100).unwrap().is_empty());
    next.execution.as_mut().unwrap().health.clear();
    for (id, task) in &mut next.execution.as_mut().unwrap().tasks {
        if id != &task_id {
            task.state = TaskState::Blocked;
        }
    }
    let mut restored: Snapshot = serde_json::from_slice(&serde_json::to_vec(&next).unwrap()).unwrap();
    let reservations = execution::reserve_ready(&mut restored, 20_000).unwrap();
    let r = reservations.iter().find(|r| r.task_id == task_id).unwrap();
    assert!(r.resume_turn.is_none());
    assert_eq!(r.model_switch.as_ref().unwrap().workspace_attempt.as_deref(), Some(attempt.as_str()));
    execution::fail_task(&mut restored, &task_id, "workspace unavailable".into(), 20_001).unwrap();
    assert!(restored.execution.as_ref().unwrap().tasks[&task_id].model_switch.is_some());
}

#[test]
fn switch_rejects_stale_confirmation_unknown_key_and_missing_baseline() {
    let (mut s, task_id, attempt) = blocked();
    let digest = s.plan.as_ref().unwrap().confirmation_digest.clone();
    let switch = |s: &Snapshot, key: &str, confirmation: &str| {
        transition(Some(s), &command(s, "change", Command::SwitchTaskModel {
            task_id: task_id.clone(),
            model_key: key.into(),
            confirmation_digest: confirmation.into(),
        }))
    };
    assert!(switch(&s, "alternate", "stale").is_err());
    assert!(switch(&s, "unknown", &digest).is_err());
    s.work.as_mut().unwrap().attempts.get_mut(&attempt).unwrap().baseline = None;
    assert!(switch(&s, "alternate", &digest).is_err());
    s.work.as_mut().unwrap().attempts.remove(&attempt);
    assert!(switch(&s, "alternate", &digest).is_err());
}
