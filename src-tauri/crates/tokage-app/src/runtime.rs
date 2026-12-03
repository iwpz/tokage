//! The runtime map belongs to the application, never a WebView listener.
use std::{collections::HashMap, path::PathBuf};
use tokage_runtime::{
    host::{self, NativeRuntime},
    repository::Reader,
    turn::TranscriptEvent,
    Event, Receipt, Request, Snapshot,
};
#[derive(Default)]
pub struct RuntimeState {
    owners: tokio::sync::Mutex<HashMap<String, NativeRuntime>>,
}
fn directory(app: &impl crate::HostRef) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("runtime-v1"))
}
command! {
    pub async fn runtime_submit(
        host,
        request: Request,
    ) -> Result<Receipt, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<RuntimeState>();
        let native = host.state::<crate::AppState>();
    let dir = directory(&app)?;
    // Admission occurs under the same OS lease as legacy writes, before retaining an owner.
    let runtime = {
        let mut owners = state.owners.lock().await;
        if let Some(rt) = owners.get(&request.run_id) {
            rt.clone()
        } else {
            if !matches!(request.command, tokage_runtime::Command::CreateRun { .. }) {
                if !dir.join("tokage.db").exists()
                    || Reader::open(&dir)
                        .and_then(|mut r| r.snapshot(&request.run_id))
                        .map_err(|e| e.to_string())?
                        .is_none()
                {
                    return Err("Run not found".into());
                }
            }
            let rt =
                host::open(&dir, &request.run_id, native.env().await).map_err(|e| e.to_string())?;
            rt.admit_request(&request)
                .await
                .map_err(|e| e.to_string())?;
            owners.insert(request.run_id.clone(), rt.clone());
            rt
        }
    };
    runtime.submit(&request).await.map_err(|e| e.to_string())
}
}

command! {
    pub async fn runtime_snapshot(
        host,
        run_id: String,
    ) -> Result<Option<Snapshot>, String> {
        let app = std::sync::Arc::clone(&host);
    let dir = directory(&app)?;
    if !dir.join("tokage.db").exists() {
        return Ok(None);
    }
    Reader::open(&dir)
        .and_then(|mut r| r.snapshot(&run_id))
        .map_err(|e| e.to_string())
}
}

command! {
    pub async fn runtime_list(
        host,
        #[serde(default)]
        workspace: Option<String>,
    ) -> Result<Vec<Snapshot>, String> {
        let app = std::sync::Arc::clone(&host);
    let dir = directory(&app)?;
    if !dir.join("tokage.db").exists() {
        return Ok(vec![]);
    }
    let mut rows = Reader::open(&dir)
        .and_then(|mut r| r.list())
        .map_err(|e| e.to_string())?;
    if let Some(workspace) = workspace {
        let path = std::path::Path::new(&workspace)
            .canonicalize()
            .map_err(|e| e.to_string())?;
        rows.retain(|s| {
            std::path::Path::new(&s.config.workspace)
                .canonicalize()
                .ok()
                .as_ref()
                == Some(&path)
        });
    }
    Ok(rows)
}
}

command! {
    pub async fn runtime_events(
        host,
        run_id: String,
        after: u64,
        limit: u32,
    ) -> Result<Vec<Event>, String> {
        let app = std::sync::Arc::clone(&host);
    Reader::open(&directory(&app)?)
        .and_then(|mut r| r.events(&run_id, after, limit))
        .map_err(|e| e.to_string())
}
}

command! {
    pub async fn runtime_transcript(
        host,
        run_id: String,
        turn_id: String,
        after: u64,
        limit: u32,
    ) -> Result<Vec<TranscriptEvent>, String> {
        let app = std::sync::Arc::clone(&host);
    Reader::open(&directory(&app)?)
        .and_then(|mut r| r.transcript(&run_id, &turn_id, after, limit))
        .map_err(|e| e.to_string())
}
}


#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftOptions {
    workspace: String,
    models: std::collections::BTreeMap<String, tokage_runtime::ModelAssignment>,
    trust_workspace: bool,
    permission_mode: String,
    concurrency: u32,
    provider_concurrency: std::collections::BTreeMap<String, u32>,
    budget_usd: Option<f64>,
    block_unknown_cost: bool,
    timeout_seconds: u64,
    repair_policy: String,
    context_policy: String,
    #[serde(default)]
    context_options: Option<tokage_runtime::ContextOptions>,
    co_author: bool,
    gate_env_allow: Vec<String>,
}
command! {
    /// Snapshot normal desktop settings and knowledge inputs. This is a query, never consent.
    pub async fn runtime_config(
        host,
        options: DraftOptions,
    ) -> Result<tokage_runtime::EffectiveRunConfig, String> {
        let app = std::sync::Arc::clone(&host);
        let native = host.state::<crate::AppState>();
        let db = host.state::<tokage_storage::StorageState>();
    use tokage_runtime::{
        digest,
        planning::{LearnedObservation, PlanningPolicy},
    };
    let cwd = PathBuf::from(&options.workspace)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let target = tokage_native::git::checkout_identity(&native.env().await, &cwd).await?;
    let reference_prices = app.state::<crate::pricing::PricingState>().for_models(
        options.models.values().map(|m| (m.provider.as_str(), m.requested_model.as_str())),
    ).await;
    let policy = {
        let conn = db.get()?.read_conn()?;
        let overrides = tokage_storage::knowledge::list_overrides(&conn)
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|r| {
                Ok(tokage_matching::ModelOverride {
                    provider_name: r.provider_name,
                    model_id: r.model_id,
                    patch: serde_json::from_str(&r.patch_json).map_err(|e| e.to_string())?,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let customs = tokage_storage::knowledge::list_custom_packs(&conn)
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|r| r.enabled)
            .map(|r| {
                Ok((
                    r.name,
                    tokage_matching::parse_knowledge_pack(&r.pack_json)
                        .map_err(|e| e.to_string())?,
                ))
            })
            .collect::<Result<Vec<_>, String>>()?;
        let mut learned: std::collections::BTreeMap<
            (String, String, String, String),
            LearnedObservation,
        > = Default::default();
        for r in crate::quality::learned_rows(
            db.get()?,
            &app.path().app_data_dir().map_err(|e| e.to_string())?,
        )? {
            let row = learned
                .entry((
                    r.provider_name.clone(),
                    r.model_id.clone(),
                    r.domain.clone(),
                    r.bucket.clone(),
                ))
                .or_insert(LearnedObservation {
                    provider: r.provider_name,
                    model: r.model_id,
                    domain: r.domain,
                    bucket: r.bucket,
                    alpha: 0.0,
                    beta: 0.0,
                    samples: 0,
                    fix_rate: None,
                });
            match r.metric.as_str() {
                "success_alpha" => row.alpha = r.value,
                "success_beta" => row.beta = r.value,
                "fix_rate" => row.fix_rate = Some(r.value),
                _ => {}
            }
            row.samples = row.samples.max(r.samples);
        }
        PlanningPolicy {
            reference_prices,
            calibration:tokage_runtime::calibration::read(&directory(&app)?,options.context_options.as_ref().and_then(|o|o.tuning.as_ref()).cloned().unwrap_or_default().calibration_min_samples).map_err(|e|e.to_string())?.overrides,
            official: None,
            customs,
            overrides,
            learned: learned.into_values().collect(),
            learned_usage_profiles: None,
        }
    };
    let config = tokage_runtime::EffectiveRunConfig {
        source: "app-settings-v1".into(),
        policy_version: "runtime-v1".into(),
        workspace: cwd.to_string_lossy().into(),
        target_identity: target.head,
        target_reference: Some(target.reference),
        scope: vec!["**".into()],
        models: options.models,
        command_policy_hash: digest(&(
            &tokage_matching::builtin_knowledge_pack().command_policy,
            &policy,
        ))
        .map_err(|e| e.to_string())?,
        trust_workspace: options.trust_workspace,
        permission_mode: options.permission_mode,
        concurrency: options.concurrency,
        provider_concurrency: options.provider_concurrency,
        budget_usd: options.budget_usd,
        block_unknown_cost: options.block_unknown_cost,
        timeout_seconds: options.timeout_seconds,
        repair_policy: options.repair_policy,
        context_policy: options.context_policy,
        context_options: options.context_options,
        gate_env_allow: options.gate_env_allow,
        confirmed_commands: vec![],
        custom_pack_hashes: policy
            .customs
            .iter()
            .map(|(_, p)| digest(p))
            .collect::<tokage_runtime::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?,
        co_author: options.co_author,
        planning_policy: Some(policy),
    };
    config.validate().map_err(|e| e.to_string())?;
    Ok(config)
}
}


pub fn monitor(app: std::sync::Arc<crate::Host>) {
    tokio::spawn(async move {
        loop {
            let dir = match directory(&app) {
                Ok(d) => d,
                Err(_) => return,
            };
            let owners: Vec<_> = app
                .state::<RuntimeState>()
                .owners
                .lock()
                .await
                .values()
                .cloned()
                .collect();
            for runtime in owners {
                let _ = host::poll_cancellation(&runtime, &dir).await;
            }
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        }
    });
}
command! {
    pub async fn runtime_worker_error(
        host,
        run_id: String,
    ) -> Result<Option<String>, String> {
        let state = host.state::<RuntimeState>();
    let error = state
        .owners
        .lock()
        .await
        .get(&run_id)
        .and_then(|r| r.worker_error())
        .map(|e| e.to_string());
    Ok(error)
}
}

command! {
    pub async fn runtime_inspect_task(
        host,
        run_id: String,
        task_id: String,
    ) -> Result<tokage_runtime::manual::Inspection, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<RuntimeState>();
        let native = host.state::<crate::AppState>();
    let dir = directory(&app)?;
    if !dir.join("tokage.db").exists()
        || Reader::open(&dir)
            .and_then(|mut r| r.snapshot(&run_id))
            .map_err(|e| e.to_string())?
            .is_none()
    {
        return Err("Run not found".into());
    }
    let runtime = {
        let mut owners = state.owners.lock().await;
        if let Some(r) = owners.get(&run_id) {
            r.clone()
        } else {
            let r = host::open(&directory(&app)?, &run_id, native.env().await)
                .map_err(|e| e.to_string())?;
            owners.insert(run_id.clone(), r.clone());
            r
        }
    };
    runtime
        .inspect_task(&task_id)
        .await
        .map_err(|e| e.to_string())
}
}

command! {
    pub fn runtime_render_plan(
        host,
        plan: tokage_core::planning::Plan,
    ) -> String {
    tokage_planning::storage::render_full_plan_markdown(&plan)
}
}


command! {
    pub async fn runtime_task_context(
        host,
        run_id: String,
        task_id: String,
        source_turn: String,
    ) -> Result<tokage_context::inputs::ResolvedInputs, String> {
        let app = std::sync::Arc::clone(&host);
    let s = runtime_snapshot(app, run_id)
        .await?
        .ok_or("Run not found")?;
    tokage_runtime::task_context::preview(&s, &task_id, &source_turn).map_err(|e| e.to_string())
}
}


command! {
    pub async fn runtime_route_task_message(
        host,
        run_id: String,
        message: String,
        #[serde(default)]
        explicit_task_id: Option<String>,
    ) -> Result<tokage_runtime::task_message::Preview, String> {
        let app = std::sync::Arc::clone(&host);
    let s = runtime_snapshot(app, run_id)
        .await?
        .ok_or("Run not found")?;
    tokage_runtime::task_message::preview(&s, &message, explicit_task_id.as_deref())
        .map_err(|e| e.to_string())
}
}


command! {
    pub fn runtime_calibration_status(
        host,
        minimum_samples: u32,
    ) ->Result<tokage_runtime::calibration::Status,String> {
        let app = std::sync::Arc::clone(&host);
 tokage_runtime::calibration::read(&directory(&app)?,minimum_samples).map_err(|e|e.to_string())
}
}

