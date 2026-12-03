#[macro_use]
mod dispatch;
mod host;
mod serve;

pub use dispatch::invoke;
pub use host::{boot, default_dirs, Host, HostRef};
pub use serve::{serve_cli, serve_local};

mod dashboard;
mod quality;
mod accounting;
mod debug_provider;
mod health_sub;
mod knowledge;
mod pricing;
mod open_in;
mod policy;
mod retention_sub;
mod runtime;
mod legacy_guard;
mod direct_delegation;

use std::{collections::HashMap, path::PathBuf};

use tokage_core::{Bus, ChatEvent, DomainEvent};
use tokage_native::{
    chat, context, env, git, guidance, proc,
    providers::{self, ProviderId, ProviderInfo},
};
use tokage_planning::digest::{self as planning_digest, DigestCache, RepoDigest};
use tokage_storage as storage;
use tokio::sync::RwLock;

fn legacy_data_directory(app: &impl crate::HostRef) -> Result<PathBuf,String>{app.path().app_data_dir().map_err(|e|e.to_string())}

fn cursor_session_family(providers: &[ProviderInfo]) -> Option<tokage_native::session::CursorSessionFamily> {
    match providers.iter().find(|p| p.id == ProviderId::CursorCli).and_then(|p| p.cursor_family) {
        Some(providers::CursorFamily::Legacy) => Some(tokage_native::session::CursorSessionFamily::Legacy),
        Some(providers::CursorFamily::Unified) => Some(tokage_native::session::CursorSessionFamily::Unified),
        _ => None,
    }
}

fn native_sessions_for(
    env: &env::ShellEnv,
    id: ProviderId,
    cwd: Option<&std::path::Path>,
    family: Option<tokage_native::session::CursorSessionFamily>,
) -> Vec<tokage_core::NativeSession> {
    match id {
        ProviderId::CursorCli => tokage_native::session::cursor_sessions_for(env, cwd, family),
        ProviderId::CodexCli => tokage_native::session::codex_sessions_in(env, cwd),
        ProviderId::AntigravityCli => tokage_native::session::antigravity_sessions_in(env, cwd),
        other => tokage_native::session::read_native_sessions(other, cwd),
    }
}

/// Frontend event carrying one turn's output (`ChatEvent`).
const CHAT_EVENT: &str = "chat-event";
/// Frontend event when a turn ends (normal, failed, or cancelled).
const CHAT_ENDED: &str = "chat-ended";

/// F12.b: `equiv_cost_usd = (input·p_in + cache_read·p_in·r + cache_write·p_in·w + output·p_out) / 1e6`.
/// Returns the amount and whether it belongs in the token-equivalent column.
fn compute_token_cost_usd(
    pack: &tokage_matching::EffectiveKnowledgePack,
    provider: &str,
    model: &str,
    usage: &tokage_core::TurnUsage,
) -> Option<(f64, bool)> {
    if usage.input_tokens == 0 && usage.output_tokens == 0
        && usage.cache_read_tokens == 0 && usage.cache_write_tokens == 0
    {
        return None;
    }
    let cand = pack.candidates.iter().filter(|c| {
        c.provider.eq_ignore_ascii_case(provider)
            && (c.model_id == model || c.cli_model_arg == model)
    }).min_by_key(|c| c.cli_model_arg != model)?;
    if let Some(price) = &cand.reference_price {
        if cand.cli_model_arg != model {
            return None;
        }
        return price.rates_for_turn(usage.api_calls, usage.context_tokens)?
            .cost(usage.input_tokens, usage.output_tokens, usage.cache_read_tokens, usage.cache_write_tokens)
            .map(|cost| (cost, true));
    }
    let p_in = cand.price_per_mtok.input;
    let p_out = cand.price_per_mtok.output;
    let (r, w) = pack
        .models
        .get(&cand.model_id)
        .and_then(|m| m.cache_rates.as_ref())
        .map(|cr| (cr.read_multiplier, cr.write_multiplier))
        .unwrap_or((1.0, 1.0));
    let cost = (usage.input_tokens as f64 * p_in
        + usage.cache_read_tokens as f64 * p_in * r
        + usage.cache_write_tokens as f64 * p_in * w
        + usage.output_tokens as f64 * p_out)
        / 1_000_000.0;
    let is_sub = cand.billing.eq_ignore_ascii_case("SUBSCRIPTION");
    Some((cost, is_sub))
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatEndedPayload {
    turn_id: String,
    cancelled: bool,
}

#[derive(Default)]
pub struct AppState {
    shell_env: RwLock<Option<env::ShellEnv>>,
    providers: RwLock<Vec<ProviderInfo>>,
    proxy_config: RwLock<Option<tokage_core::proxy::GlobalProxyConfig>>,
    digest_cache: DigestCache,
    /// Held for the duration of a scan so concurrent callers wait instead of re-scanning.
    scan: tokio::sync::Mutex<()>,
}

async fn capture_shell_env() -> env::ShellEnv {
    env::capture().await
}

impl AppState {
    async fn env(&self) -> env::ShellEnv {
        if let Some(e) = self.shell_env.read().await.clone() {
            return e;
        }
        let e = capture_shell_env().await;
        *self.shell_env.write().await = Some(e.clone());
        e
    }

    /// Detection results, waiting for an in-flight scan (or running one) if none exist yet.
    async fn providers_or_scan(&self) -> Vec<ProviderInfo> {
        if !self.providers.read().await.is_empty() {
            return self.providers.read().await.clone();
        }
        let _guard = self.scan.lock().await;
        if self.providers.read().await.is_empty() {
            let env = self.env().await;
            *self.providers.write().await = providers::detect_all(&env, &HashMap::new()).await;
        }
        self.providers.read().await.clone()
    }
}

command! {
    /// Returns simulated catalog entries without calling any vendor CLI.
    async fn get_debug_provider_catalog(host) -> Result<Vec<serde_json::Value>, String> {
        let db = host.state::<storage::StorageState>();
    let conn = db.get()?.read_conn()?;
    Ok(debug_provider::catalog(&dashboard::get_effective_pack(&conn)))
}
}


command! {
    async fn prepare_debug_workspace(
        host,
        path: String,
    ) -> Result<String, String> {
        let app = std::sync::Arc::clone(&host);
        let debug = host.state::<debug_provider::DebugState>();
    let _guard = debug.workspace_lock.lock().await;
    let base = debug_provider::workspace_base(&app)?;
    tokio::task::spawn_blocking(move || debug_provider::prepare_workspace(&base, &path)).await.map_err(|e| e.to_string())?
}
}


/// One provider's fresh detection result, emitted as soon as it finishes.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderDetected<'a> {
    scan_id: &'a str,
    provider: &'a ProviderInfo,
}

command! {
    /// Full rescan. Each provider is pushed as a `provider-detected` event when its probe
    /// finishes; the complete list is also returned once all are done.
    async fn refresh_providers(
        host,
        scan_id: String,
        custom_paths: HashMap<ProviderId, String>,
    ) -> Result<Vec<ProviderInfo>, String> {
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    let _guard = state.scan.lock().await;
    // Rescan always re-captures the login shell env so newly installed CLIs
    // and freshly exported API keys are picked up without a manual reload.
    let env = capture_shell_env().await;
    *state.shell_env.write().await = Some(env.clone());
    let bus = app.state::<Bus>();
    let mut list = providers::detect_each(&env, &custom_paths, |provider| {
        bus.publish(DomainEvent::ProviderDetected {
            provider: provider.id,
            status: provider.status,
        });
        let _ = app.emit(
            "provider-detected",
            ProviderDetected {
                scan_id: &scan_id,
                provider,
            },
        );
    })
    .await;
    service.reconcile_sources(&mut list, &env).await;
    *state.providers.write().await = list.clone();
    Ok(list)
}
}


command! {
    /// Rescans one CLI only (the per-card refresh button) and patches it into the cached list.
    async fn refresh_provider(
        host,
        id: ProviderId,
        #[serde(default)]
        custom_path: Option<String>,
    ) -> Result<ProviderInfo, String> {
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
        let state = host.state::<AppState>();
    // Re-capture the shell env so a CLI installed since the last scan is found.
    let env = capture_shell_env().await;
    *state.shell_env.write().await = Some(env.clone());
    let mut info = providers::detect_one(&env, id, custom_path.as_deref())
        .await
        .ok_or_else(|| format!("Unknown provider: {id:?}"))?;
    service.reconcile_source(id, info.path.as_deref().map(std::path::Path::new), &env).await;
    service.apply_source_login(&mut info);
    service.acknowledge_scanned_source(id,info.status==providers::ProviderStatus::Ready);
    if let Some(slot) = state
        .providers
        .write()
        .await
        .iter_mut()
        .find(|p| p.id == id)
    {
        *slot = info.clone();
    }
    Ok(info)
}
}


command! {
    /// Verify the selected AGY source. Only the explicitly configured API key needs a model turn.
    async fn verify_antigravity_api_key(host) -> Result<providers::ProviderInfo, String> {
        let state = host.state::<AppState>();
    let env = capture_shell_env().await;
    *state.shell_env.write().await = Some(env.clone());
    let providers = state.providers_or_scan().await;
    let exe = providers.iter().find(|p| p.id == ProviderId::AntigravityCli)
        .and_then(|p| p.path.as_deref()).ok_or("Antigravity CLI is not installed")?;
    providers::verify_antigravity_auth(std::path::Path::new(exe), &env).await?;
    let info = providers::detect_one(&env, ProviderId::AntigravityCli, Some(exe)).await.ok_or("Provider not found")?;
    if let Some(slot) = state.providers.write().await.iter_mut().find(|p| p.id == ProviderId::AntigravityCli) { *slot = info.clone(); }
    Ok(info)
}
}


command! {
    async fn verify_reasonix_api_key(
        host,
        #[serde(default)]
        model: Option<String>,
    ) -> Result<providers::ProviderInfo, String> {
        let state = host.state::<AppState>();
    let env = capture_shell_env().await;
    *state.shell_env.write().await = Some(env.clone());
    let providers = state.providers_or_scan().await;
    let exe = providers.iter().find(|p| p.id == ProviderId::Reasonix)
        .and_then(|p| p.path.as_deref()).ok_or("Reasonix CLI is not installed")?;
    providers::verify_reasonix_model(std::path::Path::new(exe), &env, model.as_deref()).await?;
    let info = providers::detect_one(&env, ProviderId::Reasonix, Some(exe)).await.ok_or("Provider not found")?;
    if let Some(slot) = state.providers.write().await.iter_mut().find(|p| p.id == ProviderId::Reasonix) { *slot = info.clone(); }
    Ok(info)
}
}


command! {
    /// Permission is stored outside the importable application database.
    fn get_online_usage_permission(host) -> Result<tokage_native::online_usage::PermissionState, String> {
        let permission = host.state::<std::sync::Arc<tokage_native::online_usage::OnlineUsagePermission>>();
    permission.state()
}
}

command! {
    fn set_online_usage_permission(
        host,
        allowed: bool,
    ) -> Result<tokage_native::online_usage::PermissionState, String> {
        let app = std::sync::Arc::clone(&host);
        let permission = host.state::<std::sync::Arc<tokage_native::online_usage::OnlineUsagePermission>>();
    let result = permission.set(allowed);
    if let Ok(state) = permission.state() { let _ = app.emit("online-usage-permission-changed", state); }
    result
}
}


command! {
    fn get_provider_usage_state(
        host,
        provider: ProviderId,
    ) -> tokage_native::usage_query::contract::QueryResult {
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
    service.inspect(provider)
}
}


command! {
    async fn query_provider_quota(
        host,
        provider: ProviderId,
        #[serde(default)]
        automatic: Option<bool>,
    ) -> Result<tokage_native::usage_query::contract::QueryResult, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
        let permission = host.state::<std::sync::Arc<tokage_native::online_usage::OnlineUsagePermission>>();
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
    let permit = permission.permit()?;
    permit
        .run(async {
            // Capture current normal environment and detect only the requested provider.
            // Generic scans never fetch quotas, and no frontend account ID selects credentials.
            // Cursor verifies status before and after its (at most 30s) usage UI.
            // Its budget must cover all three steps, rather than truncating them at 30s.
            // Kiro’s built-in /usage can take up to 120s to start and report usage.
            // OpenCode rechecks version/provider/credential before and after the request;
            // cover those bounded 8s management calls plus the 20s wallet request.
            let seconds = match provider { ProviderId::KiroCli => 150, ProviderId::Opencode => 120, ProviderId::CursorCli => 60, ProviderId::ClaudeCode => 75, _ => 30 };
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
            let revision = service.revision(provider);
            let env = capture_shell_env().await;
            let custom = {
                let conn = db.get()?.read_conn()?;
                use rusqlite::OptionalExtension;
                let read = |key: &str| -> Result<Option<serde_json::Value>, String> {
                    let raw: Option<String> = conn
                        .query_row("SELECT value_json FROM settings WHERE key=?1", [key], |r| {
                            r.get(0)
                        })
                        .optional()
                        .map_err(|_| "Cannot read CLI settings")?;
                    raw.map(|s| serde_json::from_str(&s).map_err(|_| "Invalid CLI settings".into()))
                        .transpose()
                };
                if !service.enabled(
                    provider,
                    read("settings.providerEnabled")?
                        .as_ref()
                        .and_then(|v| v.get(provider.as_str()))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(true),
                ) {
                    service.invalidate(Some(provider));
                    return Err("CLI is disabled".into());
                }
                let paths = read("settings.providerPaths")?;
                paths
                    .as_ref()
                    .and_then(|v| v.get(provider.as_str()))
                    .and_then(|v| v.as_str())
                    .map(String::from)
            };
            let custom = service.path(provider, custom);
            let exe = providers::usage_executable(provider, &env, custom.as_deref()).await
                .ok_or("CLI not installed")?;
            let proxy = get_proxy_config(app.clone()).await?;
            let cli_version = state.providers.read().await.iter().find(|p| p.id == provider && p.path.as_deref() == exe.to_str()).and_then(|p| p.version.clone());
            let before = service.expected_identity_key(provider);
            let result = service
                .refresh(tokage_native::usage_query::QueryRequest {
                    provider,
                    exe,
                    cli_version,
                    env,
                    proxy,
                    automatic: automatic.unwrap_or(false),
                    revision,
                    deadline,
                })
                .await;
            if revision != service.revision(provider) {
                return Ok(service.invalidated_result(
                    provider,
                    tokage_native::usage_query::contract::QueryStatus::IdentityChanged,
                ));
            }
            if let Some(info) = state.providers.write().await.iter_mut().find(|p| p.id == provider) {
                service.apply_source_login(info);
            }
            let changed = (result.status
                == tokage_native::usage_query::contract::QueryStatus::IdentityChanged
                && result.identity_key.is_some())
                || before
                    .as_ref()
                    .zip(result.identity_key.as_ref())
                    .is_some_and(|(a, b)| a != b);
            if changed && tokage_native::usage_query::contract::binds_dispatch(provider) {
                let storage = app.state::<storage::StorageState>();
                let storage = storage.get()?;
                // An account switch may lift only an old account-quota soft melt, never network/auth/budget failures.
                if storage
                    .recover_quota_soft_only(provider.as_str().into())
                    .await?
                {
                    let _ = app.emit(
                        "provider-recovered",
                        health_sub::ProviderRecoveredPayload {
                            provider: provider.as_str().into(),
                            reason: Some("QUOTA_SOFT".into()),
                            until: None,
                        },
                    );
                }
            }
            Ok(result)
        })
        .await
}
}


command! {
    /// Generates or retrieves cached RepoDigest for the planning engine.
    async fn get_repo_digest(
        host,
        path: String,
        #[serde(default)]
        max_tokens: Option<usize>,
    ) -> Result<RepoDigest, String> {
        let state = host.state::<AppState>();
    let p = std::path::PathBuf::from(path);
    if !p.exists() {
        return Err("Path does not exist".to_string());
    }
    let builder = planning_digest::RepoDigestBuilder::new(&p)
        .with_max_tokens(max_tokens.unwrap_or(planning_digest::DEFAULT_DIGEST_MAX_TOKENS))
        .with_cache(state.digest_cache.clone());
    Ok(builder.build().await)
}
}


command! {
    /// Renders complete planning prompt combining system template, digest, user request and format spec (P5.m2a).
    async fn render_planning_prompt(
        host,
        user_request: String,
        repo_digest: String,
        #[serde(default)]
        domains: Option<Vec<String>>,
        #[serde(default)]
        output_max_tokens: Option<usize>,
        #[serde(default)]
        custom_format_spec: Option<String>,
        #[serde(default)]
        models: Option<Vec<String>>,
    ) -> Result<String, String> {
    let rendered = tokage_planning::render_planning_prompt(tokage_planning::PlanningPromptArgs {
        user_request: &user_request,
        repo_digest: &repo_digest,
        domains: domains.as_deref(),
        output_max_tokens,
        custom_format_spec: custom_format_spec.as_deref(),
        models: models.as_deref(),
    });
    Ok(rendered)
}
}


command! {
    /// F16.b: format-repair prompt from `PLAN_FORMAT_SPEC` (single source of truth).
    async fn render_plan_repair_prompt(
        host,
        raw_text: String,
    ) -> Result<String, String> {
    Ok(tokage_planning::render_plan_repair_prompt(&raw_text))
}
}


command! {
    /// Parses raw markdown output from planning model into structured Plan with tolerant repair (P5.m2b).
    async fn parse_planning_output(
        host,
        markdown: String,
        #[serde(default)]
        default_test_commands: Option<Vec<String>>,
        #[serde(default)]
        default_domain: Option<String>,
    ) -> Result<tokage_core::planning::Plan, String> {
    let opts = tokage_planning::PlanParseOptions {
        default_test_commands: default_test_commands.unwrap_or_default(),
        default_domain: default_domain.unwrap_or_else(|| "general".to_string()),
    };
    tokage_planning::parse_plan(&markdown, &opts).map_err(|e| e.to_string())
}
}


command! {
    /// Validates structured plan and checks DAG cycles, domain mapping, write scope conflicts (P5.m3a).
    async fn validate_plan(
        host,
        plan: tokage_core::planning::Plan,
        #[serde(default)]
        max_tasks: Option<usize>,
        #[serde(default)]
        valid_domains: Option<Vec<String>>,
        #[serde(default)]
        allowed_commands: Option<Vec<String>>,
        #[serde(default)]
        auto_serialize_conflicts: Option<bool>,
    ) -> Result<tokage_planning::ValidationResult, String> {
        let db = host.state::<storage::StorageState>();
    let mut opts = tokage_planning::PlanValidationOptions::default();
    if let Some(m) = max_tasks {
        opts.max_tasks = m;
    }
    if let Some(d) = valid_domains {
        opts.valid_domains = d;
    }
    if let Some(c) = allowed_commands {
        opts.allowed_commands = c;
    }
    if let Some(a) = auto_serialize_conflicts {
        opts.auto_serialize_conflicts = a;
    }
    // F5.c: load gate_allowlist from effective pack (frontend need not pass it).
    opts.gate_allowlist = db
        .get()
        .ok()
        .and_then(|storage| storage.get_conn().ok())
        .map(|conn| dashboard::get_effective_pack(&conn).gate_allowlist)
        .unwrap_or_else(|| {
            tokage_matching::pack::builtin_knowledge_pack()
                .gate_allowlist
                .clone()
        });
    Ok(tokage_planning::validate_plan(plan, &opts))
}
}


command! {
    /// Persists structured plan into `<cwd>/.tokage/plans/<plan_id>/` and updates `.git/info/exclude` (P5.m3b).
    async fn persist_plan(
        host,
        cwd: String,
        plan_id: String,
        plan: tokage_core::planning::Plan,
    ) -> Result<tokage_planning::PersistPlanResult, String> {
        let app = std::sync::Arc::clone(&host);
    let _engine=legacy_guard::legacy_write_lease(&legacy_data_directory(&app)?,std::path::Path::new(&cwd),&plan_id).await?;

    let p = std::path::PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || tokage_planning::persist_plan(&p, &plan_id, &plan))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
}


command! {
    /// Persists user-edited plan into `<cwd>/.tokage/plans/<plan_id>/user_edited/`.
    async fn persist_plan_user_edited(
        host,
        cwd: String,
        plan_id: String,
        plan: tokage_core::planning::Plan,
    ) -> Result<tokage_planning::PersistPlanResult, String> {
        let app = std::sync::Arc::clone(&host);
    let _engine=legacy_guard::legacy_write_lease(&legacy_data_directory(&app)?,std::path::Path::new(&cwd),&plan_id).await?;

    let p = std::path::PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || tokage_planning::persist_plan_user_edited(&p, &plan_id, &plan))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
}


command! {
    /// Resets plan by deleting `<cwd>/.tokage/plans/<plan_id>/user_edited/` and returns original plan.
    async fn reset_plan_to_default(
        host,
        cwd: String,
        plan_id: String,
    ) -> Result<tokage_core::planning::Plan, String> {
    let p = std::path::PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || tokage_planning::reset_plan_to_default(&p, &plan_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
}


command! {
    /// Loads structured plan from `<cwd>/.tokage/plans/<plan_id>/` (P5.m3b).
    async fn load_plan(
        host,
        cwd: String,
        plan_id: String,
        #[serde(default)]
        version: Option<u32>,
    ) -> Result<tokage_core::planning::Plan, String> {
    let p = std::path::PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || tokage_planning::load_persisted_plan_version(&p, &plan_id, version))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
}


command! {
    /// Persists the execution pipeline state to `<cwd>/.tokage/execution/<sessionId>.json` (m2b).
    async fn save_pipeline_state_cmd(
        host,
        cwd: String,
        state: tokage_planning::PipelineState,
        #[serde(default)]
        expected_revision: Option<u64>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
    let _engine=legacy_guard::legacy_write_lease(&legacy_data_directory(&app)?,std::path::Path::new(&cwd),&state.session_id).await?;

    let p = std::path::PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || tokage_planning::storage::save_pipeline_state_cas(&p, &state, expected_revision))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
}


command! {
    /// Process and native-session evidence is separate from the persisted UI state.
    async fn task_recovery_evidence(
        host,
        turn_id: String,
        cwd: String,
        #[serde(default)]
        provider: Option<String>,
        #[serde(default)]
        thread_id: Option<String>,
    ) -> Result<serde_json::Value, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let turns = host.state::<chat::TurnRegistry>();
        let db = host.state::<storage::StorageState>();
    let runtime_idle = !turns.has_active() && tokage_native::recovery::runtime_idle(proc::get_run_dir().as_deref()).map_err(|e| e.to_string())?;
    let receipts = app.path().app_data_dir().map_err(|e| e.to_string())?.join("turn-receipts");
    let launch_recorded = tokage_native::recovery::verify_launch(&receipts, &turn_id, &cwd).map_err(|e| e.to_string())?;
    if runtime_idle && launch_recorded { db.get()?.record_recovery_usage_gap(turn_id.clone()).await?; }
    let env = state.env().await;
    let family = cursor_session_family(&state.providers.read().await);
    let native = provider.as_deref().and_then(|id| serde_json::from_value::<ProviderId>(serde_json::Value::String(id.to_string())).ok())
        .filter(|id| matches!(id, ProviderId::ClaudeCode | ProviderId::CodexCli | ProviderId::CursorCli | ProviderId::CopilotCli | ProviderId::Reasonix | ProviderId::AntigravityCli | ProviderId::KiroCli))
        .map(|id| native_sessions_for(&env, id, Some(std::path::Path::new(&cwd)), family))
        .map(|rows| rows
            .iter().any(|session| Some(&session.id) == thread_id.as_ref()));
    Ok(serde_json::json!({ "runtimeIdle": runtime_idle, "launchRecorded": launch_recorded, "nativeSessionPresent": native }))
}
}


command! {
    /// Loads the execution pipeline state from `<cwd>/.tokage/execution/<sessionId>.json` (m2b/m2c).
    async fn load_pipeline_state_cmd(
        host,
        cwd: String,
        session_id: String,
    ) -> Result<Option<tokage_planning::PipelineState>, String> {
        let app = std::sync::Arc::clone(&host);
        let turns = host.state::<chat::TurnRegistry>();
    let data=legacy_data_directory(&app)?;
    if legacy_guard::shared_run(&data,&session_id)? {return Ok(None);}
    if legacy_guard::raw_pipeline(std::path::Path::new(&cwd),&session_id)?.is_none(){return Ok(None);}
    let _engine=legacy_guard::legacy_lease(&data,&session_id).await?;

    if turns.has_active() || !tokage_native::recovery::runtime_idle(proc::get_run_dir().as_deref()).map_err(|e| e.to_string())? {
        return Err("Native processes are active; refusing to rewrite a live pipeline as interrupted".into());
    }
    let p = std::path::PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || tokage_planning::load_pipeline_state(&p, &session_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
}


command! {
    /// Computes the semantic diff between two plans (P5.m6a).
    async fn compute_plan_diff(
        host,
        current_plan: tokage_core::planning::Plan,
        proposed_plan: tokage_core::planning::Plan,
    ) -> Result<tokage_planning::PlanDiff, String> {
    Ok(tokage_planning::compute_plan_diff(&current_plan, &proposed_plan))
}
}


command! {
    /// Applies a plan diff and returns the new consolidated plan (P5.m6a).
    async fn apply_plan_diff(
        host,
        current_plan: tokage_core::planning::Plan,
        diff: tokage_planning::PlanDiff,
        proposed_plan: tokage_core::planning::Plan,
        #[serde(default)]
        parent_plan_id: Option<String>,
    ) -> Result<tokage_core::planning::Plan, String> {
    Ok(tokage_planning::apply_plan_diff(&current_plan, &diff, &proposed_plan, parent_plan_id))
}
}


command! {
    /// Assembles the prompt input for incremental replanning with budget trimming (docs/02 §9, P5.m6c).
    async fn assemble_replan_prompt(
        host,
        current_plan: tokage_core::planning::Plan,
        change_description: String,
        task_reports: Vec<tokage_planning::TaskExecutionReport>,
        #[serde(default)]
        affected_contract_ids: Option<Vec<String>>,
        #[serde(default)]
        domains: Option<Vec<String>>,
        #[serde(default)]
        replan_input_max_tokens: Option<usize>,
    ) -> Result<String, String> {
    let affected_slice = affected_contract_ids.as_deref();
    let domains_slice = domains.as_deref();
    Ok(tokage_planning::assemble_replan_prompt(tokage_planning::ReplanInputArgs {
        current_plan: &current_plan,
        change_description: &change_description,
        task_reports: &task_reports,
        affected_contract_ids: affected_slice,
        domains: domains_slice,
        replan_input_max_tokens,
    }))
}
}


command! {
    /// Generates adaptation tasks for completed tasks affected by contract modifications (docs/02 §9, P5.m6b).
    async fn generate_adaptation_tasks(
        host,
        current_plan: tokage_core::planning::Plan,
        changed_contract_ids: Vec<String>,
        task_reports: Vec<tokage_planning::TaskExecutionReport>,
    ) -> Result<Vec<tokage_core::planning::TaskItem>, String> {
    Ok(tokage_planning::generate_adaptation_tasks(
        &current_plan,
        &changed_contract_ids,
        &task_reports,
    ))
}
}


command! {
    /// Evaluates prompt and project context with zero-token local triage (docs/02 §2, P5.m4).
    async fn triage_request(
        host,
        prompt: String,
        #[serde(default)]
        project_path: Option<String>,
    ) -> Result<tokage_core::planning::TriageResult, String> {
        let state = host.state::<AppState>();
        let bus = host.state::<Bus>();
    let digest = if let Some(path) = project_path {
        let p = std::path::PathBuf::from(path);
        if p.exists() {
            let builder = planning_digest::RepoDigestBuilder::new(&p)
                .with_max_tokens(planning_digest::DEFAULT_DIGEST_MAX_TOKENS)
                .with_cache(state.digest_cache.clone());
            Some(builder.build().await)
        } else {
            None
        }
    } else {
        None
    };

    let result = tokage_planning::triage(&prompt, digest.as_ref());
    bus.publish(DomainEvent::TriageDone {
        main_id: None,
        route: result.route,
    });
    Ok(result)
}
}


command! {
    /// Allocates optimal models for all tasks in a Plan with cumulative scarcity tracking and circuit breaker awareness (docs/04 §7, docs/06 §6, P8.m2c).
    async fn allocate_plan_models(
        host,
        plan: tokage_core::planning::Plan,
        #[serde(default)]
        manual_overrides: Option<std::collections::HashMap<String, String>>,
        #[serde(default)]
        initial_provider_utils: Option<std::collections::HashMap<String, f64>>,
        #[serde(default)]
        available_models: Option<Vec<tokage_matching::AvailableModel>>,
    ) -> Result<tokage_matching::PlanAllocationResult, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let layers = load_layers(&storage)?;
    let pack = tokage_matching::merge_layers(&layers).map_err(|e| e.to_string())?;
    let learned = build_learned_index(&storage, &app.path().app_data_dir().map_err(|e|e.to_string())?)?;
    let confidence = settings_confidence_threshold(&storage);

    // MELTED is excluded from allocation; HALF_OPEN stays eligible for a probe slot (F15.d).
    let mut melted_providers = std::collections::HashSet::new();
    if let Ok(health_list) = storage.list_provider_health() {
        for h in health_list {
            if h.status == "MELTED" {
                melted_providers.insert(h.provider_name);
            }
        }
    }
    // Only what can run right now (live catalog, enabled, trusted, not blocked) and not melted
    // is a candidate, on every path including manual overrides.
    let pack = tokage_matching::restrict_pack(&pack, available_models.as_deref(), &melted_providers);

    if let Some(overrides) = manual_overrides {
        tokage_matching::recompute_plan_allocation_with_overrides(
            &plan,
            &pack,
            &learned,
            &overrides,
            initial_provider_utils.as_ref(),
            confidence,
        )
    } else {
        Ok(tokage_matching::allocate_plan_models(
            &plan,
            &pack,
            &learned,
            initial_provider_utils.as_ref(),
            confidence,
        ))
    }
}
}


command! {
    /// Assigns a model for a single DIRECT task (docs/04 §8, P6.m5c).
    async fn assign_direct_task(
        host,
        domain: String,
        difficulty: u8,
        #[serde(default)]
        size: Option<tokage_core::planning::TaskSize>,
        #[serde(default)]
        initial_provider_utils: Option<std::collections::HashMap<String, f64>>,
        #[serde(default)]
        available_models: Option<Vec<tokage_matching::AvailableModel>>,
    ) -> Result<Option<tokage_matching::TaskAssignment>, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let layers = load_layers(&storage)?;
    let pack = tokage_matching::merge_layers(&layers).map_err(|e| e.to_string())?;
    let pack = tokage_matching::restrict_pack(&pack, available_models.as_deref(), &Default::default());
    let learned = build_learned_index(&storage, &app.path().app_data_dir().map_err(|e|e.to_string())?)?;
    let confidence = settings_confidence_threshold(&storage);

    Ok(tokage_matching::assign_direct_task(
        &domain,
        difficulty,
        size,
        &pack,
        &learned,
        initial_provider_utils.as_ref(),
        confidence,
    ))
}
}


command! {
    /// F16.d: counterfactual baseline cost for a DIRECT turn vs a reference model.
    async fn calculate_direct_counterfactual_cost(
        host,
        domain: String,
        difficulty: u8,
        #[serde(default)]
        size: Option<tokage_core::planning::TaskSize>,
        #[serde(default)]
        reference_model: Option<String>,
    ) -> Result<f64, String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let layers = load_layers(&storage)?;
    let pack = tokage_matching::merge_layers(&layers).map_err(|e| e.to_string())?;
    let task = tokage_core::planning::TaskItem {
        id: "DIRECT".into(),
        domain,
        title: "Direct dispatch".into(),
        goal: String::new(),
        depends_on: vec![],
        contracts: vec![],
        write_scope: vec![],
        deliverables: vec![],
        acceptance: tokage_core::planning::TaskAcceptance::default(),
        size: size.unwrap_or(tokage_core::planning::TaskSize::M),
        difficulty,
        assigned_model: None,
        model_params: None,
    };
    let ref_id = reference_model.unwrap_or_else(|| {
        tokage_matching::determine_reference_model(&pack, None)
    });
    Ok(tokage_matching::calculate_task_counterfactual_cost(
        &task, &ref_id, &pack,
    ))
}
}


command! {
    /// Pick dispatchable / promotable tasks from current pipeline snapshot (docs/03 §3, F9 / D1-A).
    /// Provider concurrency limits come from the effective pack's `concurrency_hint` (default 2).
    async fn pick_dispatchable_tasks(
        host,
        input: tokage_orchestration::PickDispatchInput,
    ) -> Result<tokage_orchestration::PickDispatchOutput, String> {
        let db = host.state::<storage::StorageState>();
    let mut provider_overrides = std::collections::HashMap::new();
    if let Ok(storage) = db.get() {
        if let Ok(conn) = storage.get_conn() {
            let pack = dashboard::get_effective_pack(&conn);
            for (id, def) in &pack.providers {
                if let Some(hint) = def.concurrency_hint {
                    provider_overrides.insert(id.clone(), hint as usize);
                }
            }
        }
        // HALF_OPEN providers are limited to a single probe concurrent (F15.d / 06 §6.3).
        if let Ok(health_list) = storage.list_provider_health() {
            for h in health_list {
                if h.status == "HALF_OPEN" {
                    provider_overrides.insert(h.provider_name, 1);
                }
            }
        }
    }
    let limits = tokage_orchestration::ConcurrencyLimits {
        max_global_concurrent: input.max_global_concurrent.max(1),
        default_provider_concurrent: 2,
        provider_overrides,
    };
    let scheduler = tokage_orchestration::DagScheduler::from_states(
        &input.tasks,
        &input.task_states,
        &input.assignments,
        limits,
        &input.deviation_sources,
    );
    Ok(scheduler.pick())
}
}


command! {
    /// Assembles a task brief with fixed execution rules and upstream artifacts (docs/05, P7.m2a).
    async fn assemble_task_brief_cmd(
        host,
        input: tokage_orchestration::TaskBriefInput,
    ) -> Result<String, String> {
    let brief = tokage_orchestration::assemble_task_brief(&input);
    // R10 choke point: reject drifted fixed headers before they leave the app.
    tokage_context::validate_task_brief_header(&brief).map_err(|e| e.to_string())?;
    Ok(brief)
}
}


command! {
    /// Parses or generates a task report locally (docs/03 §4.2, P7.m2b, P7.m2d).
    async fn parse_or_generate_task_report_cmd(
        host,
        task: tokage_core::planning::TaskItem,
        raw_output: String,
        model: String,
        attempt_id: String,
        first_pass: bool,
        changed_files_stat: String,
        changed_files_list: Vec<String>,
        gate_results_summary: String,
        #[serde(default)]
        cost_usd: Option<f64>,
    ) -> Result<tokage_orchestration::TaskReport, String> {
    Ok(tokage_orchestration::parse_or_generate_task_report(
        &task,
        &raw_output,
        &model,
        &attempt_id,
        first_pass,
        &changed_files_stat,
        changed_files_list,
        &gate_results_summary,
        cost_usd,
    ))
}
}


command! {
    /// Records a task report into SQLite (docs/08 schema.md §4, P7.m2b).
    async fn record_task_report(
        host,
        report: storage::TaskReportRow,
    ) -> Result<i64, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let _engine=legacy_guard::legacy_lease(&legacy_data_directory(&app)?,&report.session_id).await?;
    { let conn = db.get()?.read_conn()?; legacy_guard::legacy_session(&legacy_data_directory(&app)?, &conn, &report.session_id, None)?; }

    db.get()?.record_task_report(report).await
}
}


command! {
    async fn ensure_execution_task(
        host,
        session_id: String,
        plan_id: i64,
        task: tokage_core::planning::TaskItem,
    ) -> Result<i64, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let _engine=legacy_guard::legacy_lease(&legacy_data_directory(&app)?,&session_id).await?;
    { let conn = db.get()?.read_conn()?; legacy_guard::legacy_session(&legacy_data_directory(&app)?, &conn, &session_id, None)?; }

    db.get()?.ensure_execution_task(session_id, plan_id, task).await
}
}


command! {
    /// Retrieves all task reports for a task (docs/08 schema.md §4, P7.m2b).
    async fn get_task_reports(
        host,
        session_id: String,
        plan_record_id: i64,
        task_id: String,
    ) -> Result<Vec<storage::TaskReportRow>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.get_task_reports(&session_id, plan_record_id, &task_id)
}
}


command! {
    /// Executes an automated acceptance gate command locally (docs/03 §5, P7.m3a).
    async fn execute_gate_command_cmd(
        host,
        command: String,
        workdir: String,
        #[serde(default)]
        timeout_secs: Option<u64>,
        confirmed: bool,
        #[serde(default)]
        env_allow: Option<Vec<String>>,
        #[serde(default)]
        run_id: Option<String>,
        #[serde(default)]
        debug_config: Option<chat::debug::DebugConfig>,
    ) -> Result<tokage_orchestration::GateCommandResult, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
        let debug = host.state::<debug_provider::DebugState>();
    legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&workdir))?;

    let path = std::path::PathBuf::from(&workdir);
    let allowlist = db
        .get()
        .ok()
        .and_then(|storage| storage.get_conn().ok())
        .map(|conn| dashboard::get_effective_pack(&conn).gate_allowlist)
        .unwrap_or_else(|| {
            tokage_matching::pack::builtin_knowledge_pack()
                .gate_allowlist
                .clone()
        });
    if chat::debug::is_mock_workspace(&path) {
        if let tokage_orchestration::GateCommandPermission::Denied(reason) = tokage_orchestration::check_gate_command_safety(&command, confirmed, &allowlist) {
            return Ok(tokage_orchestration::GateCommandResult { command, passed: false, exit_code: None, duration_ms: 0, output_tail: format!("Security rejection: {reason}"), error_message: Some(reason) });
        }
    }
    if let Some(result) = debug.gate(command.clone(), &workdir, run_id.as_deref(), debug_config) { return Ok(result); }
    let env = state.env().await;
    let env_allow = env_allow.unwrap_or_default();
    Ok(tokage_orchestration::execute_gate_command(
        tokage_orchestration::GateRequest {
            command: &command,
            workdir: &path,
            env: &env,
            timeout_secs,
            confirmed,
            allowlist: &allowlist,
            env_allow: &env_allow,
            run_id: run_id.as_deref(),
        },
    )
    .await)
}
}


command! {
    /// Cancels an in-flight gate command by run id (F5.e).
    async fn cancel_gate_command_cmd(
        host,
        run_id: String,
    ) -> Result<bool, String> {
    tokage_orchestration::gate::cancel_gate_command_and_wait(&run_id).await
}
}


command! {
    /// Validates whether changed files fall within declared write_scope (docs/09 §4, P7.m3c).
    async fn validate_write_scope_cmd(
        host,
        declared_scopes: Vec<String>,
        changed_files: Vec<String>,
    ) -> Result<tokage_orchestration::ScopeValidationResult, String> {
    Ok(tokage_orchestration::validate_write_scope(
        &declared_scopes,
        &changed_files,
    ))
}
}


command! {
    /// Restores selected files from an immutable turn content backup.
    async fn revert_out_of_scope_files_cmd(
        host,
        workdir: String,
        files: Vec<String>,
        turn_id: String,
    ) -> Result<String, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let path = std::path::PathBuf::from(&workdir);
    tokage_orchestration::revert_out_of_scope_files(&path, &env, &files, &turn_id).await
}
}


command! {
    /// Pasteable terminal resume one-liner for takeover (docs/03 §8, F10 / A.15).
    /// Returns `null` when thread id is missing or the CLI cannot resume by id (e.g. Aider).
    async fn terminal_resume_command(
        host,
        provider: ProviderId,
        #[serde(default)]
        thread_id: Option<String>,
        cwd: String,
    ) -> Result<Option<String>, String> {
        let state = host.state::<AppState>();
    let (target, id) = match thread_id {
        Some(id) if id.starts_with("tokage-debug:") => match chat::debug::terminal_target(&id) {
            Some(pair) => pair, None => return Ok(None),
        },
        Some(id) => (provider,id),
        None => return Ok(None),
    };
    if target == ProviderId::CursorCli {
        let rows = state.providers_or_scan().await;
        let Some(info) = rows.iter().find(|p|p.id==target) else { return Ok(None); };
        return Ok(chat::adapter::cursor_terminal_resume(info, &id, &cwd, &state.env().await));
    }
    Ok(chat::adapter::terminal_resume_command_line(target, Some(&id), &cwd))
}
}


command! {
    /// Computes repair action according to 3-step ladder (docs/03 §8, P7.m4a / F13.c).
    async fn decide_repair_action_cmd(
        host,
        task: tokage_core::planning::TaskItem,
        current_step: tokage_orchestration::RepairStep,
        current_attempt_id: String,
        current_model: String,
        provider: String,
        evidence: tokage_orchestration::FailureEvidence,
        #[serde(default)]
        is_provider_melted: Option<bool>,
    ) -> Result<(tokage_orchestration::RepairStep, tokage_orchestration::RepairDecision), String> {
    if is_provider_melted.unwrap_or(false) {
        Ok(tokage_orchestration::decide_repair_action_with_melted(
            &task,
            current_step,
            &current_attempt_id,
            &current_model,
            &provider,
            true,
            &evidence,
        ))
    } else {
        Ok(tokage_orchestration::decide_repair_action(
            &task,
            current_step,
            &current_attempt_id,
            &current_model,
            &provider,
            &evidence,
        ))
    }
}
}


command! {
    /// Generates implementation fix task from testing defects (docs/03 §7, P7.m4b).
    async fn generate_implementation_fix_task_cmd(
        host,
        test_task: tokage_core::planning::TaskItem,
        implementation_task: tokage_core::planning::TaskItem,
        defect_description: String,
        test_failure_evidence: String,
    ) -> Result<tokage_core::planning::TaskItem, String> {
    Ok(tokage_orchestration::generate_implementation_fix_task(
        &test_task,
        &implementation_task,
        &defect_description,
        &test_failure_evidence,
    ))
}
}


command! {
    /// Records a gate execution run in database (docs/08 schema.md §4, P7.m3a).
    async fn record_gate_run(
        host,
        run: storage::GateRunRow,
    ) -> Result<i64, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let _engine=legacy_guard::legacy_lease(&legacy_data_directory(&app)?,&run.session_id).await?;
    { let conn = db.get()?.read_conn()?; legacy_guard::legacy_session(&legacy_data_directory(&app)?, &conn, &run.session_id, None)?; }

    db.get()?.record_gate_run(run).await
}
}


command! {
    /// Lists gate execution runs from database.
    async fn list_gate_runs(
        host,
        #[serde(default)]
        task_id: Option<String>,
        session_id: String,
        plan_record_id: i64,
    ) -> Result<Vec<storage::GateRunRow>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.list_gate_runs(&session_id, plan_record_id, task_id.as_deref())
}
}


command! {
    /// Generates completed delivery summary with optional review task (docs/03 §9, P7.m5a).
    async fn generate_delivery_summary_cmd(
        host,
        plan: tokage_core::planning::Plan,
        reports: Vec<tokage_orchestration::TaskReport>,
        #[serde(default)]
        full_gate_result: Option<tokage_orchestration::GateCommandResult>,
        estimated_cost: f64,
        create_review_task: bool,
        #[serde(default)]
        plan_id: Option<String>,
    ) -> Result<tokage_orchestration::DeliverySummary, String> {
    Ok(tokage_orchestration::generate_delivery_summary(
        &plan,
        &reports,
        full_gate_result,
        estimated_cost,
        create_review_task,
        plan_id.as_deref(),
    ))
}
}


/// F12.c: write plans/contracts/tasks/edges on plan approval (idempotent).
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordPlanApprovedInput {
    session_id: String,
    plan: tokage_core::planning::Plan,
    assignments: Vec<tokage_matching::TaskAssignment>,
    est_cost_usd: f64,
}

command! {
    async fn record_plan_approved(
        host,
        input: RecordPlanApprovedInput,
    ) -> Result<storage::RecordPlanApprovedResult, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let _engine=legacy_guard::legacy_lease(&legacy_data_directory(&app)?,&input.session_id).await?;
    { let conn = db.get()?.read_conn()?; legacy_guard::legacy_session(&legacy_data_directory(&app)?, &conn, &input.session_id, None)?; }

    let pairs: Vec<(String, f64)> = input
        .assignments
        .iter()
        .map(|a| (a.task_id.clone(), a.est_cost_usd))
        .collect();
    db.get()?
        .record_plan_approved(input.session_id, input.plan, pairs, input.est_cost_usd)
        .await
}
}


command! {
    /// Derives a clean main session title from PlanSpec (docs/07 §6, P7.m6g).
    async fn derive_session_title_from_spec_cmd(
        host,
        spec: tokage_core::planning::PlanSpec,
    ) -> Result<String, String> {
    Ok(tokage_orchestration::derive_session_title_from_spec(&spec))
}
}


command! {
    /// Records or updates an execution attempt node (docs/07 §2, P7.m6a).
    async fn upsert_attempt_cmd(
        host,
        att: storage::AttemptRow,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.upsert_attempt(att).await
}
}


command! {
    /// Lists attempts for a session or project (docs/07 §2, P7.m6a).
    async fn list_attempts_cmd(
        host,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        project_id: Option<String>,
    ) -> Result<Vec<storage::AttemptRow>, String> {
        let db = host.state::<storage::StorageState>();
    if let Some(pid) = project_id.filter(|p| !p.is_empty()) {
        db.get()?.list_project_attempts(&pid)
    } else {
        let sid = session_id.unwrap_or_default();
        db.get()?.list_attempts(&sid)
    }
}
}


/// Build `LearnedIndex` from all learned_stats rows (F14).
fn build_learned_index(storage: &storage::Storage, data: &std::path::Path) -> Result<tokage_matching::LearnedIndex, String> {
    let mut idx = tokage_matching::LearnedIndex::empty();
    let rows = quality::learned_rows(storage, data)?;
    // Pair alpha/beta by key; also collect fix_rate.
    let mut alphas: std::collections::HashMap<(String, String, String, String), (f64, u32)> =
        std::collections::HashMap::new();
    let mut betas: std::collections::HashMap<(String, String, String, String), f64> =
        std::collections::HashMap::new();
    for r in rows {
        let key = (
            r.provider_name.clone(),
            r.model_id.clone(),
            r.domain.clone(),
            r.bucket.clone(),
        );
        match r.metric.as_str() {
            "success_alpha" => {
                alphas.insert(key, (r.value, r.samples));
            }
            "success_beta" => {
                betas.insert(key, r.value);
            }
            "fix_rate" => {
                idx.insert_fix_rate(&r.provider_name, &r.model_id, &r.domain, &r.bucket, r.value);
            }
            _ => {}
        }
    }
    for (key, (alpha, samples)) in alphas {
        let beta = betas.get(&key).copied().unwrap_or(0.0);
        idx.insert_success(&key.0, &key.1, &key.2, &key.3, alpha, beta, samples);
    }
    Ok(idx)
}

/// Shared layered pack loader (F14.d): builtin + enabled customs + overrides + learned usage profiles.
fn load_layers(storage: &storage::Storage) -> Result<tokage_matching::LayeredPacks, String> {
    let builtin = tokage_matching::builtin_knowledge_pack().clone();
    let conn = storage.read_conn()?;

    let mut customs = Vec::new();
    if let Ok(rows) = tokage_storage::knowledge::list_custom_packs(&conn) {
        for row in rows.into_iter().filter(|r| r.enabled) {
            match tokage_matching::parse_knowledge_pack(&row.pack_json) {
                Ok(pack) => customs.push((row.name, pack)),
                Err(e) => {
                    tracing::warn!(
                        name = %row.name,
                        error = %e,
                        "skipping custom pack that failed to parse"
                    );
                }
            }
        }
    }

    let overrides = tokage_storage::knowledge::list_overrides(&conn)
        .unwrap_or_default()
        .into_iter()
        .map(|r| tokage_matching::ModelOverride {
            provider_name: r.provider_name,
            model_id: r.model_id,
            patch: serde_json::from_str(&r.patch_json).unwrap_or_default(),
        })
        .collect();

    // Legacy metric rows have no settled receipt/scope proof; retain them on disk, never train from them.
    let learned_usage = std::collections::HashMap::<String,std::collections::HashMap<String,tokage_matching::UsageProfileEntry>>::new();

    Ok(tokage_matching::LayeredPacks {
        builtin,
        official: None,
        customs,
        overrides,
        learned_usage_profiles: if learned_usage.is_empty() {
            None
        } else {
            Some(learned_usage)
        },
    })
}

fn settings_confidence_threshold(storage: &storage::Storage) -> Option<f64> {
    let Ok(conn) = storage.read_conn() else {
        return None;
    };
    let raw: String = conn
        .query_row(
            "SELECT value_json FROM settings WHERE key = 'settings.confidenceThreshold'",
            [],
            |r| r.get(0),
        )
        .ok()?;
    serde_json::from_str::<f64>(&raw)
        .ok()
        .or_else(|| serde_json::from_str::<serde_json::Value>(&raw).ok().and_then(|v| v.as_f64()))
}

command! {
    /// Records a completed task execution outcome and updates learning accumulators (docs/04 §9, F14.b).
    /// Observation weights start at 0; dual rows (provider-level + model-level `*`).
    /// Legacy outcomes stay historical; cost calibration requires shared-runtime settled receipt proof.
    async fn record_task_outcome(
        host,
        outcome: storage::TaskOutcomeRow,
        #[serde(default)]
        attempt_id: Option<String>,
    ) -> Result<i64, String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    if let Some(aid) = attempt_id.as_deref() {
        let conn = storage.read_conn()?;
        let is_debug = conn.query_row("SELECT debug_output IS NOT NULL FROM attempts WHERE id = ?1", [aid], |r| r.get::<_, bool>(0)).unwrap_or(false);
        if is_debug { return Ok(0); }
    }
    let id = storage.record_task_outcome(outcome.clone()).await?;

    // Usage/cost learning is owned by the versioned shared-runtime settled-receipt ledger.

    if let Some(res) = tokage_matching::TaskOutcomeResult::from_str(&outcome.result) {
        let bucket = format!("d{}", outcome.difficulty);
        let providers = [
            outcome.provider_name.as_str(),
            "*", // model-level aggregate
        ];
        for provider in providers {
            let alpha0 = storage
                .get_learned_stat(
                    provider,
                    &outcome.model_id,
                    &outcome.domain,
                    &bucket,
                    "success_alpha",
                )?
                .map(|s| s.value)
                .unwrap_or(0.0);
            let beta0 = storage
                .get_learned_stat(
                    provider,
                    &outcome.model_id,
                    &outcome.domain,
                    &bucket,
                    "success_beta",
                )?
                .map(|s| s.value)
                .unwrap_or(0.0);
            let samples0 = storage
                .get_learned_stat(
                    provider,
                    &outcome.model_id,
                    &outcome.domain,
                    &bucket,
                    "success_alpha",
                )?
                .map(|s| s.samples)
                .unwrap_or(0);

            let mut acc = tokage_matching::BetaAccumulator {
                alpha: alpha0,
                beta: beta0,
                samples: samples0,
            };
            acc.update(res);

            let _ = storage
                .update_learned_stat(storage::LearnedStatRow {
                    provider_name: provider.to_string(),
                    model_id: outcome.model_id.clone(),
                    domain: outcome.domain.clone(),
                    bucket: bucket.clone(),
                    metric: "success_alpha".into(),
                    value: acc.alpha,
                    samples: acc.samples,
                    updated_at: None,
                })
                .await;
            let _ = storage
                .update_learned_stat(storage::LearnedStatRow {
                    provider_name: provider.to_string(),
                    model_id: outcome.model_id.clone(),
                    domain: outcome.domain.clone(),
                    bucket: bucket.clone(),
                    metric: "success_beta".into(),
                    value: acc.beta,
                    samples: acc.samples,
                    updated_at: None,
                })
                .await;

            // fix_rate q: FIXED_IN_WINDOW → toward 1; REASSIGNED → toward 0
            let fix_sample = match res {
                tokage_matching::TaskOutcomeResult::FixedInWindow => Some(1.0),
                tokage_matching::TaskOutcomeResult::Reassigned => Some(0.0),
                _ => None,
            };
            if let Some(sample) = fix_sample {
                let prev = storage
                    .get_learned_stat(
                        provider,
                        &outcome.model_id,
                        &outcome.domain,
                        &bucket,
                        "fix_rate",
                    )?
                    .map(|s| (s.value, s.samples))
                    .unwrap_or((0.5, 0));
                let next_samples = prev.1 + 1;
                let next_q =
                    tokage_matching::update_metric_ema(prev.0, sample, next_samples).clamp(0.0, 1.0);
                let _ = storage
                    .update_learned_stat(storage::LearnedStatRow {
                        provider_name: provider.to_string(),
                        model_id: outcome.model_id.clone(),
                        domain: outcome.domain.clone(),
                        bucket: bucket.clone(),
                        metric: "fix_rate".into(),
                        value: next_q,
                        samples: next_samples,
                        updated_at: None,
                    })
                    .await;
            }
        }
    }

    Ok(id)
}
}


command! {
    /// Lists recorded task outcomes for dashboard and metrics (P6.m6).
    async fn list_task_outcomes(
        host,
        #[serde(default)]
        model_id: Option<String>,
        #[serde(default)]
        domain: Option<String>,
        #[serde(default)]
        limit: Option<u32>,
    ) -> Result<Vec<storage::TaskOutcomeRow>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?
        .list_task_outcomes(model_id.as_deref(), domain.as_deref(), limit.unwrap_or(50))
}
}


command! {
    /// Lists learned model statistics across domains (P6.m6).
    async fn list_learned_stats(
        host,
        model_id: String,
    ) -> Result<Vec<storage::LearnedStatRow>, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    Ok(quality::learned_rows(db.get()?, &app.path().app_data_dir().map_err(|e|e.to_string())?)?.into_iter().filter(|r|r.model_id==model_id).collect())
}
}


command! {
    /// F14.f: upsert a user model override.
    async fn upsert_model_override(
        host,
        provider_name: String,
        model_id: String,
        patch_json: String,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?
        .upsert_model_override(provider_name, model_id, patch_json)
        .await
}
}


command! {
    /// F14.f: list all model overrides.
    async fn list_model_overrides(host) -> Result<Vec<storage::ModelOverrideRow>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.list_model_overrides()
}
}


command! {
    /// F14.f: delete a model override.
    async fn delete_model_override(
        host,
        provider_name: String,
        model_id: String,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?
        .delete_model_override(provider_name, model_id)
        .await
}
}


command! {
    /// F14.f: replace all custom packs (ordered).
    async fn replace_custom_packs_cmd(
        host,
        packs: Vec<serde_json::Value>,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let parsed: Vec<(String, Option<String>, String, String, bool)> = packs
        .into_iter()
        .map(|v| {
            let name = v
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or("custom")
                .to_string();
            let url = v
                .get("url")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string());
            let pack_json = v
                .get("pack")
                .map(|p| p.to_string())
                .unwrap_or_else(|| "{}".into());
            let warnings = v
                .get("warnings")
                .cloned()
                .unwrap_or_else(|| serde_json::json!([]))
                .to_string();
            let enabled = v
                .get("enabled")
                .and_then(|x| x.as_bool())
                .unwrap_or(true);
            (name, url, pack_json, warnings, enabled)
        })
        .collect();
    storage.replace_custom_packs(parsed).await
}
}


command! {
    /// F14.f: list custom packs from DB.
    async fn list_custom_packs_cmd(host) -> Result<Vec<serde_json::Value>, String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let conn = storage.read_conn()?;
    let rows = tokage_storage::knowledge::list_custom_packs(&conn).map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "name": r.name,
                "pack": serde_json::from_str::<serde_json::Value>(&r.pack_json).unwrap_or_default(),
                "position": r.position,
                "enabled": r.enabled,
            })
        })
        .collect())
}
}




command! {
    async fn reload_shell_env(host) -> Result<(), String> {
        let state = host.state::<AppState>();
    *state.shell_env.write().await = Some(capture_shell_env().await);
    Ok(())
}
}


command! {
    async fn git_info(
        host,
        path: String,
    ) -> Result<git::GitInfo, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    Ok(git::info(&env, std::path::Path::new(&path)).await)
}
}


command! {
    async fn git_list_branches(
        host,
        path: String,
    ) -> Result<Vec<git::GitBranchInfo>, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::list_local_branches(&env, std::path::Path::new(&path)).await
}
}


command! {
    async fn git_checkout_branch(
        host,
        path: String,
        branch: String,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::checkout_branch(&env, std::path::Path::new(&path), &branch).await
}
}


command! {
    async fn git_create_branch(
        host,
        path: String,
        branch: String,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::create_branch(&env, std::path::Path::new(&path), &branch).await
}
}


command! {
    async fn git_status_files(
        host,
        path: String,
    ) -> Result<Vec<git::GitStatusFile>, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::status_files(&env, std::path::Path::new(&path)).await
}
}


command! {
    async fn git_file_diff(
        host,
        path: String,
        file: String,
    ) -> Result<git::GitFileDiff, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::file_diff(&env, std::path::Path::new(&path), &file).await
}
}


command! {
    /// Creates a linked worktree on a new `tokage/<name>` branch under the app data folder.
    /// `base_ref` defaults to HEAD (F11: pass the integration branch for task worktrees).
    async fn create_session_worktree(
        host,
        path: String,
        name: String,
        #[serde(default)]
        base_ref: Option<String>,
    ) -> Result<git::Worktree, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let env = state.env().await;
    git::create_worktree(
        &env,
        std::path::Path::new(&path),
        &base,
        &name,
        base_ref.as_deref(),
    )
    .await
}
}


command! {
    /// Removes a session's worktree. Errors with `DIRTY` when it has uncommitted changes and
    /// `force` is false. `keep_branch` retains the `tokage/` branch (F11 task cleanup).
    async fn remove_session_worktree(
        host,
        root: String,
        branch: String,
        force: bool,
        #[serde(default)]
        keep_branch: Option<bool>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&root))?;

    let env = state.env().await;
    git::remove_worktree(
        &env,
        std::path::Path::new(&root),
        &branch,
        force,
        keep_branch.unwrap_or(false),
    )
    .await
}
}


command! {
    /// Stage + commit in a task worktree under the original author's identity (F11). Returns false if nothing to commit.
    async fn commit_task_worktree(
        host,
        expected_scope: git::scope::ScopeSnapshot,
        root: String,
        message: String,
        #[serde(default)]
        co_author: Option<bool>,
    ) -> Result<bool, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&root))?;

    let env = state.env().await;
    git::scope::commit_verified_with_options(
        &env,
        std::path::Path::new(&root),
        &message,
        &expected_scope,
        co_author.unwrap_or(false),
    )
    .await
}
}


command! {
    /// Merge a task branch into the integration worktree (F11). Refuses paths outside app worktrees/.
    async fn merge_task_worktree_cmd(
        host,
        integration_root: String,
        integration_branch: String,
        task_branch: String,
        expected_commit: String,
        task: tokage_core::planning::TaskItem,
        #[serde(default)]
        co_author: Option<bool>,
    ) -> Result<tokage_orchestration::WorktreeMergeOutcome, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    let data=legacy_data_directory(&app)?;
    legacy_guard::refuse_shared_path(&data,std::path::Path::new(&integration_root))?;
    legacy_guard::refuse_shared_reference(&task_branch)?;
    legacy_guard::refuse_shared_reference(&integration_branch)?;

    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let integ = std::path::PathBuf::from(&integration_root);
    if !git::is_under_worktrees_dir(&integ, &app_data) {
        return Err(
            "merge_task_worktree_cmd refuses paths outside the app worktrees directory".into(),
        );
    }
    let env = state.env().await;
    tokage_orchestration::merge_task_worktree_with_options(
        &env,
        &integ,
        &integration_branch,
        &task_branch,
        &task,
        Some(&expected_commit),
        co_author.unwrap_or(false),
    )
    .await
}
}


command! {
    /// Prepare an integration-task worktree: create from integration branch, then
    /// A confirmed content conflict becomes a private marker baseline; other failures propagate.
    async fn prepare_integration_worktree(
        host,
        project_path: String,
        name: String,
        integration_branch: String,
        task_branch: String,
        expected_commit: String,
        expected_conflicts: Vec<String>,
        #[serde(default)]
        existing_worktree: Option<git::Worktree>,
    ) -> Result<git::Worktree, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    legacy_guard::refuse_shared_reference(&task_branch)?;
    legacy_guard::refuse_shared_reference(&integration_branch)?;
    if let Some(tree)=&existing_worktree{legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&tree.root))?;}

    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let env = state.env().await;
    let wt = if let Some(wt) = existing_worktree {
        if !git::is_under_worktrees_dir(std::path::Path::new(&wt.root), &base) {
            return Err("Conflict worktree is outside the managed worktree directory".into());
        }
        let branch = git::run(
            &env, std::path::Path::new(&wt.root),
            &["symbolic-ref", "--short", "HEAD"], &[], 10,
        ).await?;
        if branch.trim() != wt.branch {
            return Err("Conflict worktree branch mismatch".into());
        }
        wt
    } else {
        git::create_worktree(
            &env, std::path::Path::new(&project_path), &base, &name, Some(&integration_branch),
        ).await?
    };
    tokage_orchestration::prepare_conflict_worktree(
        &env, std::path::Path::new(&wt.root), &task_branch,
        Some(&expected_commit), &expected_conflicts,
    )
    .await.map_err(|e| format!("{e}; retained worktree: {} ({})", wt.root, wt.branch))?;
    Ok(wt)
}
}


command! {
    /// Remove a task worktree; `keep_branch` defaults to true for F11 task cleanup.
    async fn remove_task_worktree(
        host,
        root: String,
        branch: String,
        #[serde(default)]
        keep_branch: Option<bool>,
        #[serde(default)]
        force: Option<bool>,
        #[serde(default)]
        expected_commit: Option<String>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&root))?;

    let env = state.env().await;
    git::remove_worktree_if_head(
        &env,
        std::path::Path::new(&root),
        &branch,
        force.unwrap_or(false),
        keep_branch.unwrap_or(true),
        expected_commit.as_deref(),
    )
    .await
}
}


command! {
    async fn git_checkout_identity(
        host,
        path: String,
    ) -> Result<git::CheckoutIdentity, String> {
        let state = host.state::<AppState>();
    git::checkout_identity(&state.env().await, std::path::Path::new(&path)).await
}
}


command! {
    /// Resolve HEAD (or any rev) in a worktree to a full SHA (F11 baseCommit).
    async fn git_rev_parse(
        host,
        path: String,
        #[serde(default)]
        rev: Option<String>,
    ) -> Result<String, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::rev_parse(
        &env,
        std::path::Path::new(&path),
        rev.as_deref().unwrap_or("HEAD"),
    )
    .await
}
}


command! {
    async fn git_capture_rollback(
        host,
        workdir: String,
        turn_id: String,
        expected: git::scope::ScopeSnapshot,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    git::rollback::capture(&state.env().await, std::path::Path::new(&workdir), &turn_id, &expected).await
}
}


command! {
    async fn git_rollback_changes(
        host,
        workdir: String,
        turn_id: String,
    ) -> Result<Vec<String>, String> {
        let state = host.state::<AppState>();
    git::rollback::changes(&state.env().await, std::path::Path::new(&workdir), &turn_id).await
}
}


command! {
    async fn git_scope_snapshot(
        host,
        workdir: String,
    ) -> Result<git::scope::ScopeSnapshot, String> {
        let state = host.state::<AppState>();
    git::scope::snapshot(&state.env().await, std::path::Path::new(&workdir)).await
}
}


command! {
    /// F11.f: merge integration branch into the user's main checkout (DIRTY / CONFLICT codes).
    async fn merge_integration_to_checkout(
        host,
        project_path: String,
        branch: String,
        expected: git::scope::ScopeSnapshot,
        #[serde(default)]
        target: Option<git::CheckoutIdentity>,
        #[serde(default)]
        co_author: Option<bool>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&expected.workdir))?;
    legacy_guard::refuse_shared_reference(&branch)?;

    let env = state.env().await;
    git::merge_accepted_into_checkout_with_options(
        &env,
        std::path::Path::new(&project_path),
        &branch,
        &expected,
        target.as_ref(),
        co_author.unwrap_or(false),
    )
    .await
}
}


command! {
    /// F11.f: write `git diff <fromRef>..<toRef>` to `outPath`.
    async fn git_contains_commit(
        host,
        path: String,
        branch: String,
        source: String,
    ) -> Result<bool, String> {
        let state = host.state::<AppState>();
    git::contains_commit(&state.env().await, std::path::Path::new(&path), &branch, &source).await
}
}


command! {
    async fn reconcile_integration_delivery(
        host,
        path: String,
        source: String,
        target: git::CheckoutIdentity,
    ) -> Result<bool, String> {
        let state = host.state::<AppState>();
    git::reconcile_delivery_merge(&state.env().await, std::path::Path::new(&path), &source, &target).await
}
}


command! {
    async fn export_integration_patch(
        host,
        project_path: String,
        from_ref: String,
        to_ref: String,
        out_path: String,
        #[serde(default)]
        allow_identical: Option<bool>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    legacy_guard::refuse_shared_path(&legacy_data_directory(&app)?,std::path::Path::new(&project_path))?;
    legacy_guard::refuse_shared_reference(&from_ref)?;
    legacy_guard::refuse_shared_reference(&to_ref)?;

    let env = state.env().await;
    git::export_patch_file_retry(
        &env,
        std::path::Path::new(&project_path),
        &from_ref,
        &to_ref,
        std::path::Path::new(&out_path),
        allow_identical.unwrap_or(false),
    )
    .await
}
}


command! {
    /// F11.g: `git worktree prune` for a project checkout.
    async fn prune_project_worktrees(
        host,
        project_path: String,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    git::prune_worktrees(&env, std::path::Path::new(&project_path)).await
}
}


command! {
    /// F11.g: list directories under `{app_data}/worktrees/` that look like checkouts.
    async fn list_orphan_worktrees(host) -> Result<Vec<git::OrphanWorktreeEntry>, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    let env = state.env().await;
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    git::list_orphan_worktrees(&env, &app_data).await
}
}


command! {
    /// F11.g: on startup, prune stale worktree registrations for known main checkouts.
    async fn reconcile_worktrees_on_startup(host) -> Result<usize, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    let env = state.env().await;
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    git::prune_registered_worktrees(&env, &app_data).await
}
}


command! {
    /// F11.g: force-remove an orphan Tokage worktree (must be under app worktrees/).
    async fn remove_orphan_worktree(
        host,
        root: String,
        #[serde(default)]
        branch: Option<String>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    let env = state.env().await;
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = std::path::PathBuf::from(&root);
    if !git::is_under_worktrees_dir(&path, &app_data) {
        return Err("remove_orphan_worktree refuses paths outside the app worktrees directory".into());
    }
    let br = match branch {
        Some(b) if !b.is_empty() => b,
        _ => {
            git::run(
                &env,
                &path,
                &["rev-parse", "--abbrev-ref", "HEAD"],
                &[],
                10,
            )
            .await
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
        }
    };
    if br.starts_with("tokage/") {
        git::remove_worktree(&env, &path, &br, true, false).await
    } else {
        // Unknown / detached: prune after best-effort remove.
        let _ = git::run(
            &env,
            &path,
            &["worktree", "remove", "--force", &root],
            &[],
            60,
        )
        .await;
        if path.exists() {
            tokio::fs::remove_dir_all(&path)
                .await
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
}


command! {
    /// Reads a text file inside a project (or session worktree) for the preview pane, or a
    /// copy Tokage keeps of a file a turn wrote outside the project.
    async fn read_project_file(
        host,
        root: String,
        path: String,
    ) -> Result<git::FileText, String> {
        let app = std::sync::Arc::clone(&host);
    let root = match mirror_dir(&app) {
        Some(m) if std::path::Path::new(&path).starts_with(&m) => m,
        _ => std::path::PathBuf::from(root),
    };
    tokio::task::spawn_blocking(move || git::read_text(&root, &path))
        .await
        .map_err(|e| e.to_string())?
}
}


command! {
    async fn list_open_targets(host) -> Result<Vec<open_in::OpenTarget>, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    Ok(open_in::available(&env))
}
}


command! {
    async fn open_path_in(
        host,
        path: String,
        target: open_in::OpenTarget,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    open_in::open(&env, std::path::Path::new(&path), target).await
}
}


command! {
    async fn open_external_url(
        host,
        url: String,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    open_in::open_url(&env, &url).await
}
}


const REPO_URL: &str = "https://github.com/iwpz/tokage";

/// Build provenance for Settings → About (docs/11 §7.1, P8.m6e). Values are fixed at compile time
/// by build.rs; a modified copy can fake them, which the About page says.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BuildInfo {
    version: &'static str,
    /// Full commit hash, or None when built outside a git checkout.
    commit: Option<&'static str>,
    /// "official" (release pipeline) or "local".
    kind: &'static str,
    repo_url: &'static str,
    /// Tree URL for this exact source: the release tag, else the commit.
    source_url: String,
    /// SHA-256 release digest or reference (P8.m6e).
    release_sha256: &'static str,
    /// macOS notarization Apple Developer Team ID (P8.m6e).
    macos_team_id: &'static str,
    /// Windows Authenticode certificate subject (P8.m6e).
    windows_signer: &'static str,
    /// Whether the official knowledge-pack update channel is enabled (F8 / D6).
    knowledge_update_enabled: bool,
}

command! {
    fn build_info(host) -> BuildInfo {
    let version = env!("CARGO_PKG_VERSION");
    let commit = Some(env!("TOKAGE_COMMIT")).filter(|c| !c.is_empty());
    let kind = env!("TOKAGE_BUILD_KIND");
    let rev = match (kind, commit) {
        ("official", _) => format!("v{version}"),
        (_, Some(c)) => c.to_string(),
        _ => "master".to_string(),
    };
    BuildInfo {
        version,
        commit,
        kind,
        repo_url: REPO_URL,
        source_url: format!("{REPO_URL}/tree/{rev}"),
        release_sha256: "https://github.com/iwpz/tokage/releases/latest/download/SHA256SUMS",
        macos_team_id: "Developer ID Application: Tokage OpenSource Project (TEAM_ID_TOKAGE_PROD)",
        windows_signer: "CN=Tokage OpenSource Project, O=Tokage Team, L=Tokyo, C=JP",
        knowledge_update_enabled: knowledge::OFFICIAL_MINISIGN_PUBKEY.is_some(),
    }
}
}


command! {
    /// Downloads a knowledge pack from a user-supplied URL; the frontend parses and shows it.
    async fn fetch_knowledge_pack(
        host,
        url: String,
    ) -> Result<String, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let proxy_cfg = state.proxy_config.read().await.clone();
    knowledge::fetch(&env, url.trim(), proxy_cfg.as_ref()).await
}
}


command! {
    /// Checks the official release server for an updated knowledge pack, verifies minisign signature & checksum,
    /// and stages to `pending.json` if available (docs/04 §10, P8.m4a, P8.m4b).
    /// `metadata_url` is required; there is no default remote (F8 / D6).
    async fn check_knowledge_pack_update(
        host,
        #[serde(default)]
        metadata_url: Option<String>,
        current_pack_version: String,
    ) -> Result<Option<knowledge::StagedUpdateInfo>, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
    if knowledge::OFFICIAL_MINISIGN_PUBKEY.is_none() {
        return Err(knowledge::ERR_UPDATE_KEY_UNSET.to_string());
    }
    let meta_url = metadata_url
        .filter(|u| !u.trim().is_empty())
        .ok_or_else(|| "metadata_url is required".to_string())?;

    let env = state.env().await;
    let proxy_cfg = state.proxy_config.read().await.clone();
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {e}"))?;

    let res = knowledge::check_and_stage_update(
        &env,
        &meta_url,
        &current_pack_version,
        &app_data_dir,
        proxy_cfg.as_ref(),
        None,
    )
    .await?;

    if let Some(ref update) = res {
        let bus = app.state::<Bus>();
        bus.publish(tokage_core::DomainEvent::KnowledgePackUpdateAvailable {
            pack_version: update.pack_version.clone(),
            pending_path: update.pending_path.clone(),
        });
        let _ = app.emit("knowledge-pack-update-available", update);
    }

    Ok(res)
}
}


command! {
    /// Gets currently staged pending knowledge pack update info if pending.json exists.
    fn get_pending_knowledge_update(host) -> Result<Option<knowledge::StagedUpdateInfo>, String> {
        let app = std::sync::Arc::clone(&host);
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {e}"))?;
    let pending_path = app_data_dir.join("knowledge").join("pending.json");
    if !pending_path.exists() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(&pending_path)
        .map_err(|e| format!("Failed to read pending.json: {e}"))?;
    let pack = tokage_matching::parse_knowledge_pack(&content)
        .map_err(|e| format!("Invalid pending pack: {e}"))?;

    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let hash_hex = format!("{:x}", hasher.finalize());

    Ok(Some(knowledge::StagedUpdateInfo {
        pack_version: pack.pack_version,
        pending_path: pending_path.to_string_lossy().to_string(),
        sha256: hash_hex,
    }))
}
}


command! {
    /// Atomically applies the staged pending knowledge pack into SQLite (P8.m4a).
    async fn apply_knowledge_pack_update(host) -> Result<tokage_matching::KnowledgePack, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {e}"))?;

    let pack = knowledge::apply_staged_update(storage, &app_data_dir).await?;
    let _ = app.emit("knowledge-pack-applied", &pack.pack_version);
    Ok(pack)
}
}


/// Tokage's folder for copies of files a turn wrote outside its working directory.
fn mirror_dir(app: &impl crate::HostRef) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("files"))
}

command! {
    /// Saves a Plan turn's reply under `<cwd>/.tokage/plans/` (P1.m6b).
    /// M7b: if structured `plans/<id>/plan.md` already exists, returns that path and does not write `<id>.md`.
    /// Kept registered for older callers / debug; the Plan-turn path uses `ensure_project_context` instead.
    async fn save_session_plan(
        host,
        cwd: String,
        session_id: String,
        title: String,
        text: String,
    ) -> Result<context::SavedPlan, String> {
    tokio::task::spawn_blocking(move || context::save_plan(std::path::Path::new(&cwd), &session_id, &title, &text))
        .await
        .map_err(|e| e.to_string())?
}
}


fn guidance_cwd(cwd: Option<String>) -> Option<PathBuf> {
    cwd.map(PathBuf::from).filter(|path| path.is_dir())
}

command! {
    async fn guidance_home(host) -> Result<String, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    guidance::profile_dir(&env).map(|path| path.display().to_string())
}
}


command! {
    async fn list_guidance(
        host,
        scope: String,
        #[serde(default)]
        cwd: Option<String>,
        kind: String,
    ) -> Result<Vec<guidance::GuidanceEntry>, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let scope = guidance::parse_scope(&scope)?;
    let kind = guidance::parse_kind(&kind)?;
    let cwd = guidance_cwd(cwd);
    tokio::task::spawn_blocking(move || guidance::list(&env, scope, cwd.as_deref(), kind))
        .await
        .map_err(|e| e.to_string())?
}
}


command! {
    async fn save_guidance(
        host,
        scope: String,
        #[serde(default)]
        cwd: Option<String>,
        kind: String,
        #[serde(default)]
        id: Option<String>,
        title: String,
        description: String,
        body: String,
    ) -> Result<guidance::GuidanceEntry, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let scope = guidance::parse_scope(&scope)?;
    let kind = guidance::parse_kind(&kind)?;
    let cwd = guidance_cwd(cwd);
    tokio::task::spawn_blocking(move || {
        guidance::save(&env, scope, cwd.as_deref(), kind, id.as_deref(), &title, &description, &body)
    })
    .await
    .map_err(|e| e.to_string())?
}
}


command! {
    async fn delete_guidance(
        host,
        scope: String,
        #[serde(default)]
        cwd: Option<String>,
        kind: String,
        id: String,
    ) -> Result<(), String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let scope = guidance::parse_scope(&scope)?;
    let kind = guidance::parse_kind(&kind)?;
    let cwd = guidance_cwd(cwd);
    tokio::task::spawn_blocking(move || guidance::delete(&env, scope, cwd.as_deref(), kind, &id))
        .await
        .map_err(|e| e.to_string())?
}
}


command! {
    /// Bootstraps `.tokage/context.md` and managed guidance links without writing a plan file.
    async fn ensure_project_context(
        host,
        cwd: String,
    ) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        context::ensure_context(std::path::Path::new(&cwd)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
}


command! {
    /// Relative plan path for later turns: structured storage when present, else legacy `.md`.
    fn resolve_session_plan_file(
        host,
        cwd: String,
        session_id: String,
    ) -> Option<String> {
    context::resolve_plan_pointer(std::path::Path::new(&cwd), &session_id)
}
}


command! {
    /// Whether `.tokage/` exists yet in a folder.
    fn tokage_dir_exists(
        host,
        cwd: String,
    ) -> bool {
    context::exists(std::path::Path::new(&cwd))
}
}


command! {
    /// Whether a path is an existing directory (resume checks a task's saved cwd).
    fn path_is_dir(
        host,
        path: String,
    ) -> bool {
    std::path::Path::new(&path).is_dir()
}
}


command! {
    /// Adds `.tokage/` to the project's `.gitignore`, after the user agreed (P1.m6e).
    fn ignore_tokage_dir(
        host,
        path: String,
    ) -> Result<(), String> {
    context::add_to_gitignore(std::path::Path::new(&path)).map_err(|e| e.to_string())
}
}


command! {
    /// Removes `.tokage/` directory inside a project path when removing a project (P8.m5b).
    fn remove_tokage_dir(
        host,
        path: String,
    ) -> Result<(), String> {
    let dir = std::path::Path::new(&path).join(".tokage");
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("Failed to remove .tokage directory: {e}"))?;
    }
    Ok(())
}
}


command! {
    /// Starts one conversation turn; output streams as `chat-event` events keyed by `turn_id`.
    /// Usage recording is an independent bus subscriber that ends on `ChatEnded` (F2.a).
    async fn start_chat_turn(
        host,
        request: chat::ChatRequest,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let turns = host.state::<chat::TurnRegistry>();
        let bus = host.state::<Bus>();
        let debug_state = host.state::<debug_provider::DebugState>();
    let data=legacy_data_directory(&app)?;
    legacy_guard::refuse_shared_path(&data,std::path::Path::new(&request.cwd))?;
    let pipeline_request=request.mode==chat::TurnMode::Plan||request.plan_id.is_some()||request.task_code.is_some();
    let _engine=if let Some(id)=request.session_id.as_deref(){
        legacy_guard::refuse_shared_run(&data,id)?;
        if pipeline_request {let lease=legacy_guard::legacy_lease(&data,id).await?;{let conn=db.get()?.read_conn()?;legacy_guard::legacy_session(&data,&conn,id,Some(std::path::Path::new(&request.cwd)))?;}Some(lease)}else{None}
    }else{if pipeline_request{return Err("Pipeline turns require an existing legacy session or shared runtime".into());}None};

    if !std::path::Path::new(&request.cwd).is_dir() {
        return Err(format!("Project folder not found: {}", request.cwd));
    }
    let _pending = turns.reserve(&request.turn_id)?;
    let receipts = app.path().app_data_dir().map_err(|e| e.to_string())?.join("turn-receipts");
    tokage_native::recovery::claim_launch(&receipts, &request.turn_id, &serde_json::json!({
        "turnId": request.turn_id, "sessionId": request.session_id, "taskCode": request.task_code,
        "provider": request.provider, "model": request.model, "cwd": request.cwd,
    })).map_err(|e| e.to_string())?;
    let mut request = request;
    chat::demo::enforce_route(&mut request)?;
    if let Some(config) = request.debug.clone().filter(|c| c.output == chat::debug::DebugOutput::Mock) {
        if !chat::debug::is_mock_workspace(std::path::Path::new(&request.cwd)) { return Err("Debug Provider: use the isolated mock workspace".into()); }
        debug_state.remember_request(&request, config);
        if !turns.spawn_mock(bus.inner().clone(), request) { return Err("Turn launch was cancelled".into()); }
        return Ok(());
    }
    // Strict surrogate routing occurs before usage attribution and normal CLI execution.
    let providers = state.providers_or_scan().await;
    chat::debug::route(&mut request, &providers)?;
    if request.debug.as_ref().is_some_and(|c| c.output != chat::debug::DebugOutput::Off) {
        if app.state::<storage::StorageState>().get().ok().and_then(|db| db.get_provider_health(request.provider.as_str()).ok().flatten()).is_some_and(|row| row.status == "MELTED") {
            return Err(format!("Debug Provider: configured target {} is unavailable; recover its health in CLI management.", request.provider));
        }
    }
    if request.proxy.is_none() {
        request.proxy = state.proxy_config.read().await.clone();
    }
    let env = state.env().await;
    let bus = bus.inner().clone();
    let mirror = mirror_dir(&app);

    let direct_execution = if request.mode == chat::TurnMode::Direct && !pipeline_request {
        Some(tokage_native::direct::Execution::prepare(&data.join("direct-v1"), &request)?)
    } else { None };

    if _pending.cancelled() { return Err("Turn cancelled before native launch".into()); }

    // Usage listener: independent of the turn task so cancel can later target the CLI owner.
    let mut rx = bus.subscribe();
    let req = request.clone();
    let reference_prices = if req.fast || req.tier.is_some() {
        Default::default()
    } else {
        app.state::<pricing::PricingState>()
            .for_models(std::iter::once((req.provider.as_str(), req.model.as_str())))
            .await
    };
    let usage_listener = tokio::spawn(async move {
        let mut observed_model = None;
        while let Some(bus_ev) = rx.recv().await {
            match bus_ev {
                DomainEvent::ChatOutput { turn_id, event } if turn_id == req.turn_id => {
                    if let chat::EventKind::Model { name } = &event {
                        observed_model = Some(name.clone());
                    }
                    if let Some(usage) = event.usage() {
                        let attempt_id = req.effective_attempt_id();
                        let role = req.effective_role().as_str();
                        let compact_receipt=matches!(event,chat::EventKind::ContextCompact{..});
                        let phase = if compact_receipt {"CONTEXT"} else {req.effective_phase()};
                        let mut cost_usd = usage.cost_usd;
                        let mut equiv_cost_usd = None;
                        if let Ok(storage) = app.state::<storage::StorageState>().get() {
                            // Ensure attempt stub so usage_events.attempt_id FK sticks (F12).
                            if let (Some(aid), Some(sid)) = (&attempt_id, &req.session_id) {
                                let stub = storage::AttemptRow {
                                    id: aid.clone(),
                                    main_session_id: sid.clone(),
                                    task_id: req.task_id,
                                    role: role.to_string(),
                                    provider_name: req.provider.as_str().to_string(),
                                    model_id: req.model.clone(),
                                    cli_window_identity: None,
                                    reused_from_id: None,
                                    predecessor_id: None,
                                    exec_mode: "HEADLESS".into(),
                                    debug_output: req.debug.as_ref().filter(|c| c.output != chat::debug::DebugOutput::Off).map(|c| c.output.name().to_string()),
                                    requested_provider: req.debug_requested.as_ref().map(|(p, _)| p.as_str().to_string()),
                                    requested_model: req.debug_requested.as_ref().map(|(_, m)| m.clone()),
                                    workdir: req.cwd.clone(),
                                    status: "RUNNING".into(),
                                    baseline_tokens: 0,
                                    context_tokens: 0,
                                    token_source: "ESTIMATED".into(),
                                    turn_count: 0,
                                    last_turn_ended_at: None,
                                    touched_files_json: "[]".into(),
                                    created_at: None,
                                    ended_at: None,
                                };
                                if let Err(e) = storage.upsert_attempt(stub).await {
                                    tracing::warn!(
                                        turn_id = %req.turn_id,
                                        error = %e,
                                        "upsert attempt stub for usage failed"
                                    );
                                }
                            }
                            let price_matches = reference_prices.is_empty()
                                || observed_model.as_deref().is_none_or(|name| name == req.model);
                            if usage.credits.is_none() && price_matches {
                                if let Ok(conn) = storage.read_conn() {
                                    let mut pack = dashboard::get_effective_pack(&conn);
                                    tokage_matching::pricing::apply(&mut pack, &reference_prices);
                                    if let Some((computed, equivalent)) = compute_token_cost_usd(
                                        &pack,
                                        req.provider.as_str(),
                                        &req.model,
                                        &usage,
                                    ) {
                                        if equivalent {
                                            equiv_cost_usd = Some(computed);
                                        } else if cost_usd.is_none() {
                                            cost_usd = Some(computed);
                                        }
                                    }
                                }
                            }
                        }
                        let row = storage::UsageEventRow {
                            id: None,
                            attempt_id,
                            task_id: req.task_id,
                            plan_id: req.plan_id,
                            provider_name: req.provider.as_str().to_string(),
                            model_id: Some(req.model.clone()),
                            role: Some(role.to_string()),
                            domain: req.domain.clone(),
                            turn_index: None,
                            input_tokens: usage.input_tokens as i64,
                            cache_read_tokens: usage.cache_read_tokens as i64,
                            cache_write_tokens: usage.cache_write_tokens as i64,
                            output_tokens: usage.output_tokens as i64,
                            api_calls: usage.api_calls.map(|n| n as i64),
                            context_tokens: usage.context_tokens.map(|n| n as i64),
                            gap_seconds: None,
                            cost_usd,
                            equiv_cost_usd,
                            credits: usage.credits,
                            phase: phase.to_string(),
                            source: usage.source.as_str().to_string(),
                            created_at: None,
                        };
                        if let Ok(storage) = app.state::<storage::StorageState>().get() {
                            if let Err(e) = storage.record_turn_usage(if compact_receipt {format!("{}:compact",req.turn_id)} else {req.turn_id.clone()}, row).await {
                                tracing::warn!(
                                    turn_id = %req.turn_id,
                                    error = %e,
                                    "record_usage failed"
                                );
                            }
                        }
                    }
                }
                DomainEvent::ChatEnded { turn_id, .. } if turn_id == req.turn_id => break,
                _ => {}
            }
        }
    });

    let launched = if let Some(execution) = direct_execution {
        turns.spawn_direct(bus, request, providers, env, mirror, execution)
    } else { turns.spawn(bus, request, providers, env, mirror) };
    if !launched {
        usage_listener.abort();
        return Err("Turn cancelled or already active during native launch".into());
    }
    Ok(())
}
}


command! {
    fn direct_history(
        host,
        session_id: String,
    ) -> Result<Vec<tokage_native::direct::Record>, String> {
        let app = std::sync::Arc::clone(&host);
    tokage_native::direct::list(&legacy_data_directory(&app)?.join("direct-v1"),Some(&session_id))
}
}


command! {
    fn direct_events(
        host,
        turn_id: String,
    ) -> Result<Vec<chat::EventKind>, String> {
        let app = std::sync::Arc::clone(&host);
    tokage_native::direct::events(&legacy_data_directory(&app)?.join("direct-v1"),&turn_id)
}
}


command! {
    fn direct_reconcile(
        host,
        turn_id: String,
    ) -> Result<tokage_native::direct::Record, String> {
        let app = std::sync::Arc::clone(&host);
    tokage_native::direct::reconcile(&legacy_data_directory(&app)?.join("direct-v1"),&turn_id)
}
}


#[derive(serde::Serialize)]
#[serde(rename_all="camelCase")]
struct DirectRecovery {
    #[serde(flatten)]
    snapshot: tokage_native::direct::RecoverySession,
    approvals: Vec<storage::approvals::ApprovalRecord>,
    canonical_project_path: Option<String>,
    canonical_expected_cwd: Option<String>,
}

command! {
    fn direct_recovery(
        host,
        session_id: String,
        #[serde(default)]
        project_id: Option<String>,
        #[serde(default)]
        project_path: Option<String>,
        #[serde(default)]
        expected_cwd: Option<String>,
    ) ->Result<DirectRecovery,String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let snapshot=tokage_native::direct::recovery(&legacy_data_directory(&app)?.join("direct-v1"),&session_id)?;
    let canonical=|raw:&str|{let path=std::path::Path::new(raw);path.canonicalize().unwrap_or_else(|_|path.to_path_buf()).to_string_lossy().into_owned()};
    let canonical_project_path=project_path.as_deref().map(canonical);
    let canonical_expected_cwd=expected_cwd.as_deref().map(canonical);
    if let Some(path)=canonical_project_path.as_deref(){
        for turn in &snapshot.turns {
            let record=&turn.record;
            if !(project_id.as_deref().is_some_and(|id|record.request.get("projectId").and_then(|v|v.as_str())==Some(id)) ||
                record.request.pointer("/conversation/projectPath").and_then(|v|v.as_str()).is_some_and(|p|canonical(p)==path) ||
                record.cwd==path || canonical_expected_cwd.as_deref()==Some(record.cwd.as_str())) {
                return Err("Direct recovery session belongs to a different project or workspace".into());
            }
        }
    }
    let ids:std::collections::HashSet<_>=snapshot.turns.iter().map(|t|t.record.turn_id.as_str()).collect();
    let needs_audit=snapshot.turns.iter().any(|t|t.events.iter().any(|e|matches!(e,tokage_core::EventKind::ApprovalRequest{..})));
    let approvals=if needs_audit {
        let conn=db.get()?.read_conn()?;
        storage::approvals::list(&conn,None).map_err(|e|e.to_string())?.into_iter().filter(|a|a.turn_id.as_deref().is_some_and(|id|ids.contains(id))).collect()
    }else{vec![]};
    Ok(DirectRecovery{snapshot,approvals,canonical_project_path,canonical_expected_cwd})
}
}


command! {
    fn direct_sessions(
        host,
        project_id: String,
        project_path: String,
    ) ->Result<Vec<tokage_native::direct::Record>,String> {
        let app = std::sync::Arc::clone(&host);
    let same_path=|candidate:&str|{
        let path=std::path::Path::new(candidate);
        path.canonicalize().unwrap_or_else(|_|path.to_path_buf())==std::path::Path::new(&project_path).canonicalize().unwrap_or_else(|_|std::path::PathBuf::from(&project_path))
    };
    Ok(tokage_native::direct::list(&legacy_data_directory(&app)?.join("direct-v1"),None)?.into_iter().filter(|r|
        r.request.get("projectId").and_then(|v|v.as_str())==Some(project_id.as_str()) ||
        r.request.pointer("/conversation/projectPath").and_then(|v|v.as_str()).is_some_and(same_path) || same_path(&r.cwd)
    ).collect())
}
}


command! {
    async fn cancel_chat_turn(
        host,
        turn_id: String,
    ) -> Result<(), String> {
        let turns = host.state::<chat::TurnRegistry>();
    let _ = turns.cancel(&turn_id).await;
    Ok(())
}
}


/// Forwards bus events the frontend listens to. Runs for the app's lifetime.
pub(crate) fn forward_to_frontend(app: std::sync::Arc<crate::Host>, bus: &Bus) {
    let mut rx = bus.subscribe();
    tokio::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                DomainEvent::ChatOutput { turn_id, event } => {
                    let _ = app.emit(CHAT_EVENT, ChatEvent { turn_id, kind: event });
                }
                DomainEvent::ChatEnded {
                    turn_id,
                    cancelled,
                } => {
                    let _ = app.emit(
                        CHAT_ENDED,
                        ChatEndedPayload {
                            turn_id,
                            cancelled,
                        },
                    );
                }
                _ => {}
            }
        }
    });
}

command! {
    /// Everything the stores restore at startup.
    async fn storage_load(host) -> Result<storage::Snapshot, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.load()
}
}


command! {
    /// Queues ordinary store changes, or waits for the complete batch to commit.
    async fn storage_write(
        host,
        batch: storage::WriteBatch,
        #[serde(default)]
        wait_for_commit: Option<bool>,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
    for setting in &batch.settings { service.update_routing(&setting.key,&setting.value)?; }
    let storage = db.get()?;
    if wait_for_commit.unwrap_or(false) {
        storage.write_committed(batch).await
    } else {
        storage.write(batch)
    }
}
}


command! {
    /// One-time import of the localStorage data (P1.m3d). Resolves once committed.
    async fn storage_import(
        host,
        batch: storage::WriteBatch,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
    for setting in &batch.settings { service.update_routing(&setting.key,&setting.value)?; }
    service.invalidate(None);
    db.get()?.import(batch).await
}
}


command! {
    /// Retrieves chat logs for an execution window after an ID (P8.m5a).
    async fn get_chat_logs_cmd(
        host,
        attempt_id: String,
        #[serde(default)]
        after_id: Option<i64>,
        #[serde(default)]
        limit: Option<i64>,
    ) -> Result<Vec<storage::ChatLogRow>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.get_chat_logs(&attempt_id, after_id, limit)
}
}


command! {
    /// Full-text searches chat logs with FTS5 trigram (P8.m5a).
    async fn search_chat_logs_cmd(
        host,
        query: String,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        limit: Option<i64>,
    ) -> Result<Vec<storage::ChatLogRow>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.search_chat_logs(&query, session_id.as_deref(), limit)
}
}


command! {
    /// Triggers idle retention cleanup (chat logs > 90d, events > 365d) + incremental vacuum (P8.m5a).
    async fn cleanup_retention_records_cmd(host) -> Result<(usize, usize), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.cleanup_retention_records().await
}
}


command! {
    /// Exports all sessions and chat logs for a project to JSON (P8.m5b).
    async fn export_project_data_cmd(
        host,
        project_id: String,
    ) -> Result<serde_json::Value, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.export_project_data(&project_id)
}
}


command! {
    /// Clears database records for a project (P8.m5b).
    async fn clear_project_records_cmd(
        host,
        project_id: String,
    ) -> Result<(usize, usize), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.clear_project_records(project_id).await
}
}


command! {
    /// The effective command lists (pack plus custom pack) and local rules (docs/11 §3).
    async fn get_command_policy(host) -> Result<policy::CommandPolicyOut, String> {
        let db = host.state::<storage::StorageState>();
    policy::get(db.get()?)
}
}


command! {
    /// Adds, changes or deletes one local rule; returns all rules. Rules that would allow
    /// something the pack forbids are refused.
    async fn update_command_rules(
        host,
        change: policy::RuleChange,
    ) -> Result<Vec<tokage_core::command_policy::Rule>, String> {
        let db = host.state::<storage::StorageState>();
    policy::update(db.get()?, change).await
}
}


command! {
    /// What the authorization mode does with a command or edit (settings preview; approvals later).
    /// `full_auto` requires a supported outer or native workspace sandbox.
    async fn authorize_command(
        host,
        request: policy::AuthorizeRequest,
    ) -> Result<policy::Authorization, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
    let home = state.env().await.vars.get("HOME").cloned();
    let app_data = app.path().app_data_dir().ok().map(|p| p.to_string_lossy().into_owned());
    let provider = request
        .target
        .provider
        .as_deref()
        .and_then(|p| serde_json::from_value::<ProviderId>(serde_json::Value::String(p.into())).ok());
    let sandboxed = provider
        .and_then(chat::adapter::adapter)
        .is_some_and(|a| a.meta().caps.supports_full_auto());
    let auto_allowed = sandboxed && provider.is_some_and(|id| id.vendor_auto());
    policy::authorize(db.get()?, request, sandboxed, auto_allowed, home, app_data)
}
}


command! {
    async fn list_approvals(
        host,
        #[serde(default)]
        session_id: Option<String>,
    ) -> Result<Vec<storage::approvals::ApprovalRecord>, String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.approvals(session_id.as_deref())
}
}


#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveApprovalRequest {
    id: String,
    session_id: Option<String>,
    turn_id: Option<String>,
    attempt_id: Option<String>,
    /// Frontend sends `toolId` (`ResolveApprovalRequest` in `src/lib/ipc.ts`).
    /// `approvals` / `ApprovalRecord` have no tool_id column (`V3__approvals.sql`),
    /// so the value is accepted for wire compatibility and is not persisted.
    #[serde(rename = "toolId")]
    _tool_id: Option<String>,
    command: String,
    decision: tokage_core::auth::UserDecision,
    pattern: Option<String>,
    project_id: Option<String>,
    mode: Option<String>,
}

command! {
    async fn resolve_approval(
        host,
        request: ResolveApprovalRequest,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
        let bus = host.state::<Bus>();
    let rec = storage::approvals::ApprovalRecord {
        id: None,
        attempt_id: request.attempt_id.clone(),
        session_id: request.session_id.clone(),
        turn_id: request.turn_id.clone(),
        command: request.command.clone(),
        level: "sensitive".into(),
        reason: None,
        decision: request.decision.as_str().to_string(),
        mode: request.mode.clone().unwrap_or_else(|| "ask_sensitive".into()),
        decided_at: None,
    };
    db.get()?.record_approval(rec).await?;

    if request.decision == tokage_core::auth::UserDecision::AllowProject {
        let pattern = request.pattern.clone().unwrap_or_else(|| request.command.clone());
        let _ = policy::update(
            db.get()?,
            policy::RuleChange::Upsert {
                project_id: request.project_id.clone(),
                provider: None,
                pattern,
                level: tokage_core::command_policy::Level::Project,
            },
        )
        .await?;
    }

    bus.publish(DomainEvent::ChatOutput {
        turn_id: request.turn_id.clone().unwrap_or_default(),
        event: tokage_core::EventKind::ApprovalResolved {
            id: request.id.clone(),
            decision: request.decision.as_str().to_string(),
        },
    });

    Ok(())
}
}


command! {
    async fn get_proxy_config(host) -> Result<tokage_core::proxy::GlobalProxyConfig, String> {
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
    if let Some(cfg) = state.proxy_config.read().await.clone() {
        return Ok(cfg);
    }
    if let Ok(storage) = db.get() {
        if let Ok(snapshot) = storage.load() {
            if let Some(val) = snapshot
                .settings
                .get("settings.proxy_config")
                .or_else(|| snapshot.settings.get("proxy_config"))
            {
                if let Ok(cfg) = serde_json::from_value::<tokage_core::proxy::GlobalProxyConfig>(val.clone()) {
                    *state.proxy_config.write().await = Some(cfg.clone());
                    return Ok(cfg);
                }
            }
        }
    }
    let default_cfg = tokage_core::proxy::GlobalProxyConfig::default();
    *state.proxy_config.write().await = Some(default_cfg.clone());
    Ok(default_cfg)
}
}


command! {
    async fn save_proxy_config(
        host,
        config: tokage_core::proxy::GlobalProxyConfig,
    ) -> Result<(), String> {
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
    if let Some(ref up) = config.upstream {
        if let (Some(ref u), Some(ref p)) = (&up.username, &up.password) {
            let _ = tokage_native::proxy::store_proxy_credential(u, p);
        }
    }
    for (_, cli_cfg) in &config.per_cli {
        if let Some(ref up) = cli_cfg.upstream {
            if let (Some(ref u), Some(ref p)) = (&up.username, &up.password) {
                let _ = tokage_native::proxy::store_proxy_credential(u, p);
            }
        }
    }

    service.invalidate(None);
    *state.proxy_config.write().await = Some(config.clone());

    if let Ok(storage) = db.get() {
        if let Ok(val) = serde_json::to_value(&config) {
            let batch = storage::WriteBatch {
                settings: vec![storage::SettingRow {
                    key: "settings.proxy_config".into(),
                    value: val,
                }],
                ..Default::default()
            };
            let _ = storage.write(batch);
        }
    }
    Ok(())
}
}


#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemProxyResponse {
    upstream: Option<tokage_core::proxy::ProxyUpstream>,
    no_proxy: Option<String>,
}

command! {
    async fn get_system_proxy(host) -> Result<SystemProxyResponse, String> {
    let upstream = tokage_native::proxy::detect_system_proxy();
    let no_proxy = tokage_native::proxy::detect_system_no_proxy();
    Ok(SystemProxyResponse { upstream, no_proxy })
}
}


command! {
    async fn test_proxy_connection(
        host,
        #[serde(default)]
        provider: Option<ProviderId>,
        #[serde(default)]
        endpoint: Option<String>,
        #[serde(default)]
        config: Option<tokage_core::proxy::GlobalProxyConfig>,
    ) -> Result<tokage_core::proxy::ProxyTestResult, String> {
    let target = endpoint
        .as_deref()
        .or_else(|| provider.map(tokage_native::proxy::default_endpoint_for));
    let upstream = config.as_ref().and_then(|c| {
        provider
            .and_then(|p| c.resolved_upstream_for(p))
            .or_else(|| c.upstream.as_ref())
    });
    let no_proxy = config.as_ref().map(|c| c.no_proxy.as_str());
    let ca_file = config.as_ref().and_then(|c| c.ca_file.as_deref());

    let res = tokage_native::proxy::test_proxy_connection(target, upstream, no_proxy, ca_file).await;
    Ok(res)
}
}


command! {
    async fn get_all_provider_proxy_statuses(host) -> Result<Vec<tokage_core::proxy::ProviderProxyStatus>, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let featured_ids = [
        ProviderId::ClaudeCode,
        ProviderId::CodexCli,
        ProviderId::CursorCli,
        ProviderId::CopilotCli,
        ProviderId::AntigravityCli,
        ProviderId::Aider,
        ProviderId::Opencode,
    ];
    let mut statuses = Vec::new();
    for id in featured_ids {
        statuses.push(tokage_native::proxy::inspect_provider_proxy(id, &env));
    }
    Ok(statuses)
}
}


command! {
    async fn list_native_sessions(
        host,
        #[serde(default)]
        provider: Option<ProviderId>,
        #[serde(default)]
        project_path: Option<String>,
    ) -> Result<Vec<tokage_core::NativeSession>, String> {
        let state = host.state::<AppState>();
    let env = state.env().await;
    let family = cursor_session_family(&state.providers.read().await);
    let p_path = project_path.map(std::path::PathBuf::from);
    tokio::task::spawn_blocking(move || {
        let p_ref = p_path.as_deref();
        match provider {
            Some(pid) => native_sessions_for(&env, pid, p_ref, family),
            None => tokage_native::session::all_sessions_in(&env, p_ref, family),
        }
    })
    .await
    .map_err(|e| e.to_string())
}
}


command! {
    /// R10: task brief fixed header must be byte-stable (docs/05 §8).
    fn validate_task_brief_header_cmd(
        host,
        brief: String,
    ) -> Result<(), String> {
    tokage_context::validate_task_brief_header(&brief).map_err(|e| e.to_string())
}
}


command! {
    /// R9: same window must not change model / role / startup args (docs/05 §8).
    fn validate_window_continuity_cmd(
        host,
        initial: tokage_context::WindowConfig,
        current: tokage_context::WindowConfig,
    ) -> Result<(), String> {
    tokage_context::validate_window_continuity(&initial, &current).map_err(|e| e.to_string())
}
}


command! {
    /// R10: user message transmitted verbatim (docs/05 §8).
    fn validate_user_message_integrity_cmd(
        host,
        raw_user_input: String,
        transmitted_message: String,
    ) -> Result<(), String> {
    tokage_context::validate_user_message_integrity(&raw_user_input, &transmitted_message)
        .map_err(|e| e.to_string())
}
}


command! {
    /// Routes an appended user message in the main session or composer (docs/05 §6, P8.m1e).
    async fn triage_main_session_message_cmd(
        host,
        params: tokage_context::TriageMessageParams,
    ) -> Result<tokage_context::AppendMessageRoute, String> {
    Ok(tokage_context::triage_main_session_message(&params))
}
}


command! {
    /// Read-only M1.b inputs using the same effective layered pack as model matching.
    async fn resolve_context_inputs_cmd(
        host,
        request: tokage_context::inputs::InputRequest,
    ) -> Result<tokage_context::inputs::ResolvedInputs, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
    let native_ready=state.providers.read().await.iter().any(|p|p.id.as_str()==request.provider && tokage_native::chat::adapter::native_compact_available(p));
    let storage = db.get()?;
    let conn = storage.get_conn()?;
    let mut pack = dashboard::get_effective_pack(&conn);
    let minimum=request.tuning.clone().unwrap_or_default().calibration_min_samples;
    let status=tokage_runtime::calibration::read(&app.path().app_data_dir().map_err(|e|e.to_string())?.join("runtime-v1"),minimum).map_err(|e|e.to_string())?;
    tokage_runtime::calibration::apply(&mut pack,&status.overrides,minimum).map_err(|e|e.to_string())?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    let ids: Vec<_> = request.observations.iter().filter(|o|o.window==request.window && o.provider==request.provider && o.model==request.model && o.ended_at<=now).map(|o|o.id.clone()).collect();
    let receipts=storage::context::list_context_reset_actions(&conn,&ids).map_err(|_|"Context action history unavailable")?;
    let resets=receipts.into_iter().map(|r| Ok(tokage_context::cooldown::ResetAction {action_id:r.action_id,attempt_id:r.attempt_id,new_attempt_id:r.new_attempt_id,applied_at_ms:r.applied_at_ms.and_then(|v|u64::try_from(v).ok()).ok_or("Context action timestamp unavailable")?})).collect::<Result<Vec<_>,&str>>()?;
    let mut resolved=tokage_context::inputs::resolve_inputs_with_history(&pack, &request, now,&resets)?;
    if let Some(intent)=resolved.compact_intent.as_mut() {
        tokage_context::compact::select_native_transport(intent,native_ready);
        resolved.automatic_queue_suppressed=storage::context::queued_compact_is_dismissed(&conn,&intent.scope.turn_id,&intent.scope.session_id)
            .map_err(|_|"Context dismissal history unavailable")?;
    }
    Ok(resolved)
}
}


#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PreparedCompactTurn {
    #[serde(flatten)]
    draft: tokage_context::compact::CompactTurnDraft,
    action_id: i64,
}

command! {
    /// Persist an unsent suggestion. Auto mode calls the same path as explicit acceptance;
    /// neither path launches a CLI or applies a cooldown anchor before a user turn.
    async fn queue_compact_turn_cmd(
        host,
        request: tokage_context::inputs::InputRequest,
        expected: tokage_context::compact::CompactIntent,
        automatic: bool,
    ) -> Result<i64, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
    let resolved = resolve_context_inputs_cmd(app.clone(), request).await?;
    tokage_context::compact::prepare_accepted_main_turn(&resolved, &expected, "")?;
    if automatic && resolved.automatic_queue_suppressed { return Err("Automatic action was dismissed for this source turn".into()); }
    let current = resolved.compact_intent.as_ref().ok_or("Current compact material unavailable")?;
    if serde_json::to_value(current).map_err(|e| e.to_string())? != serde_json::to_value(&expected).map_err(|e| e.to_string())? {
        return Err("Suggestion changed before queueing".into());
    }
    let action = storage::ContextActionRow {
        id: None, attempt_id: current.scope.turn_id.clone(), kind: resolved.preview.recommended_action.to_string(),
        trigger: if automatic {"PLANNER"} else {"USER"}.into(), status: "SUGGESTED".into(),
        est_costs_json: serde_json::json!({"queuedIntent":current,"preview":resolved.preview}).to_string(),
        est_saving_pct: resolved.preview.estimated_saving_percentage, actual_saving_usd: None,
        new_attempt_id: None, created_at: None, applied_at: None,
    };
    db.get()?.atomic(move |conn| storage::context::insert_context_action(conn, &action)).await
}
}


command! {
    async fn undo_queued_compact_cmd(
        host,
        action_id: i64,
        session_id: String,
    ) -> Result<(),String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.atomic(move |conn| storage::context::undo_queued_compact(conn,action_id,&session_id)).await
}
}


command! {
    /// Re-resolve accepted material before an ordinary main-session send. Never runs a CLI.
    async fn prepare_compact_turn_cmd(
        host,
        request: tokage_context::inputs::InputRequest,
        expected: tokage_context::compact::CompactIntent,
        user_message: String,
        target_id: String,
        #[serde(default)]
        queued_action_id: Option<i64>,
    ) -> Result<PreparedCompactTurn, String> {
        let app = std::sync::Arc::clone(&host);
        let state = host.state::<AppState>();
        let db = host.state::<storage::StorageState>();
    if request.task_id.is_some() || request.revision.is_some() || !matches!(request.role.as_str(), "direct" | "plan") || target_id.is_empty() {
        return Err("Only ordinary main-session turns support pending compaction".into());
    }
    let resolved = resolve_context_inputs_cmd(app.clone(), request).await?;
    let draft = tokage_context::compact::prepare_accepted_main_turn(&resolved, &expected, &user_message)?;
    let current = resolved.compact_intent.as_ref().ok_or("Current compact material unavailable")?;
    let storage = db.get()?;
    let generated = if draft.require_new_window {current.retained.progress.as_ref().and_then(|p|p.generated_report.as_ref())} else {None};
    let mut first_turn = match generated {
        Some(report)=>serde_json::from_value(report.baseline_params.clone()).map_err(|e|e.to_string())?,
        None=>resolved.params.clone(),
    };
    first_turn.remaining_turns = 1;
    let baseline = tokage_context::plan_context_action(&first_turn).continue_cost_usd;
    let action = storage::ContextActionRow {
        id: None, attempt_id: current.scope.turn_id.clone(), kind: resolved.preview.recommended_action.to_string(), trigger: "USER".into(), status: "SUGGESTED".into(),
        est_costs_json: serde_json::json!({"preview":resolved.preview,"settlementV1":{"method":if draft.native_command.is_some() {"native"} else if draft.require_new_window {"fresh"} else {"instruction"},"horizonTurns":1,"continueEstimateUsd":baseline,"generatedReport":generated.is_some(),"reportCostUsd":generated.and_then(|r|r.cost_usd.as_ref()),"reportTurnId":generated.map(|r|&r.report_turn_id),"params":first_turn,"sessionId":current.scope.session_id,"provider":current.scope.provider_name,"model":resolved.model_id,"packVersion":resolved.pack_version,"sources":resolved.sources}}).to_string(),
        est_saving_pct: resolved.preview.estimated_saving_percentage, actual_saving_usd: None,
        new_attempt_id: None, created_at: None, applied_at: None,
    };
    let queued_intent = serde_json::to_value(current).map_err(|e|e.to_string())?;
    let action_id = storage.atomic(move |conn| match queued_action_id {
        Some(id) => storage::context::prepare_queued_compact(conn,id,&queued_intent,&action,&target_id),
        None => storage::context::accept_compact_carrier(conn,&action,&target_id),
    }).await?;
    Ok(PreparedCompactTurn {draft, action_id})
}
}


command! {
    /// Record a completed carrier's first-turn counterfactual; absent cost stays unknown.
    async fn settle_context_savings_cmd(
        host,
        action_id: i64,
        target_id: String,
        #[serde(default)]
        cost_usd: Option<f64>,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.atomic(move |conn| storage::context::settle_compact_carrier(conn, action_id, &target_id, cost_usd)).await
}
}


command! {
    /// Mark an accepted carrier that was never sent or failed. This does not alter its cooldown anchor.
    async fn fail_compact_turn_cmd(
        host,
        action_id: i64,
        target_id: String,
        cancelled_before_send: bool,
    ) -> Result<(), String> {
        let db = host.state::<storage::StorageState>();
    db.get()?.atomic(move |conn| storage::context::fail_compact_carrier(conn, action_id, &target_id, cancelled_before_send)).await

}
}


command! {
    /// Lists context actions for an attempt.
    async fn list_context_actions_cmd(
        host,
        attempt_id: String,
    ) -> Result<Vec<storage::ContextActionRow>, String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    storage.list_context_actions(&attempt_id)
}
}


command! {
    /// Bounded read-only history for the UI's current session/window source ids.
    fn list_context_action_history_cmd(
        host,
        session_id: String,
        source_turn_ids: Vec<String>,
    ) ->Result<Vec<storage::context::ContextActionHistoryRow>,String> {
        let db = host.state::<storage::StorageState>();
    let storage=db.get()?;
    let conn=storage.read_conn()?;
    storage::context::list_context_action_history(&conn,&session_id,&source_turn_ids).map_err(|e|e.to_string())
}
}


command! {
    /// Recovers a melted provider back to HEALTHY / READY (docs/06 §6.3, P8.m2c).
    async fn recover_provider_health_cmd(
        host,
        provider_name: String,
        #[serde(default)]
        new_status: Option<String>,
    ) -> Result<(), String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    storage
        .recover_provider_health(provider_name.clone(), new_status)
        .await?;
    let _ = app.emit(
        "provider-recovered",
        health_sub::ProviderRecoveredPayload {
            provider: provider_name,
            reason: None,
            until: None,
        },
    );
    Ok(())
}
}


command! {
    /// Lists all provider health rows (P8.m2c).
    async fn list_provider_health_cmd(host) -> Result<Vec<storage::ProviderHealthRow>, String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    storage.list_provider_health()
}
}


command! {
    /// Computes local projected utilization u_now and calibrates quota equivalent cost (docs/06 §4.2, P8.m2a).
    async fn get_provider_utilization_now_cmd(
        host,
        provider: ProviderId,
        equiv_cost_since_last: f64,
    ) -> Result<serde_json::Value,String> {
        let service = host.state::<std::sync::Arc<tokage_native::usage_query::UsageQueryService>>();
    let _=equiv_cost_since_last; // Account quota is not inferred from monetary task cost.
    Ok(serde_json::json!({"provider":provider.as_str(),"utilizationPct":service.utilization(provider).map(|u|u*100.0),
        "source":"IDENTITY_BOUND", "quotaEquivCostUsd":serde_json::Value::Null}))
}
}


command! {
    /// Reassigns unstarted tasks in a plan when a provider melts (docs/06 §6.2, P8.m2c).
    async fn reassign_unstarted_tasks_cmd(
        host,
        plan: tokage_core::planning::Plan,
        current_assignments: Vec<tokage_matching::TaskAssignment>,
        completed_or_running_task_ids: Vec<String>,
        melted_providers: Vec<String>,
        #[serde(default)]
        available_models: Option<Vec<tokage_matching::AvailableModel>>,
    ) -> Result<tokage_matching::PlanAllocationResult, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let layers = load_layers(&storage)?;
    let pack = tokage_matching::merge_layers(&layers).map_err(|e| e.to_string())?;
    let pack = tokage_matching::restrict_pack(&pack, available_models.as_deref(), &Default::default());
    let learned = build_learned_index(&storage, &app.path().app_data_dir().map_err(|e|e.to_string())?)?;
    let confidence = settings_confidence_threshold(&storage);

    let completed_set: std::collections::HashSet<String> =
        completed_or_running_task_ids.into_iter().collect();
    let melted_set: std::collections::HashSet<String> = melted_providers.into_iter().collect();

    Ok(tokage_matching::reassign_unstarted_tasks(
        &plan,
        &current_assignments,
        &completed_set,
        &melted_set,
        &pack,
        &learned,
        None,
        confidence,
    ))
}
}


command! {
    /// F13.d: reassign one task excluding listed models (no silent fallback to first candidate).
    async fn reassign_task(
        host,
        plan: tokage_core::planning::Plan,
        task_id: String,
        exclude_models: Vec<String>,
        #[serde(default)]
        available_models: Option<Vec<tokage_matching::AvailableModel>>,
    ) -> Result<tokage_matching::TaskAssignment, String> {
        let app = std::sync::Arc::clone(&host);
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let layers = load_layers(&storage)?;
    let pack = tokage_matching::merge_layers(&layers).map_err(|e| e.to_string())?;
    let pack = tokage_matching::restrict_pack(&pack, available_models.as_deref(), &Default::default());
    let learned = build_learned_index(&storage, &app.path().app_data_dir().map_err(|e|e.to_string())?)?;
    let confidence = settings_confidence_threshold(&storage);
    tokage_matching::reassign_task_excluding(
        &plan,
        &task_id,
        &exclude_models,
        &pack,
        &learned,
        None,
        confidence,
    )
}
}


command! {
    /// F13.f: sum usage by phase for a plan (`COALESCE(cost_usd, equiv_cost_usd)`).
    async fn plan_cost_summary(
        host,
        plan_id: i64,
    ) -> Result<serde_json::Value, String> {
        let db = host.state::<storage::StorageState>();
    let storage = db.get()?;
    let conn = storage.read_conn()?;
    storage::budget::plan_cost_summary(&conn, plan_id)
        .map_err(|e| e.to_string())
}
}


command! {
    /// Checks plan budget redlines (docs/06 §5.1, docs/09 R12, F13.f).
    /// Hard budget always pauses; 50% overrun / repair>30% of estimate pause only when `pause_on_overrun`.
    async fn check_plan_budget_overrun_cmd(
        host,
        est_cost_usd: f64,
        current_actual_cost_usd: f64,
        #[serde(default)]
        plan_budget_usd: Option<f64>,
        #[serde(default)]
        repair_cost_usd: Option<f64>,
        #[serde(default)]
        pause_on_overrun: Option<bool>,
    ) -> Result<serde_json::Value, String> {
    let pause_soft = pause_on_overrun.unwrap_or(true);
    let repair = repair_cost_usd.unwrap_or(0.0);
    let overrun_ratio = if est_cost_usd > 0.0 {
        (current_actual_cost_usd - est_cost_usd) / est_cost_usd
    } else {
        0.0
    };

    let is_50pct_overrun = est_cost_usd > 0.0 && current_actual_cost_usd > (est_cost_usd * 1.50);
    let is_repair_overrun = est_cost_usd > 0.0 && repair > (est_cost_usd * 0.30);
    let is_redline_exceeded = match plan_budget_usd {
        Some(b) if b > 0.0 => current_actual_cost_usd >= b,
        _ => false,
    };

    let should_pause = is_redline_exceeded
        || (pause_soft && (is_50pct_overrun || is_repair_overrun));

    Ok(serde_json::json!({
        "estCostUsd": est_cost_usd,
        "actualCostUsd": current_actual_cost_usd,
        "repairCostUsd": repair,
        "overrunRatio": overrun_ratio,
        "is50PctOverrun": is_50pct_overrun,
        "isRepairOverrun": is_repair_overrun,
        "isRedlineExceeded": is_redline_exceeded,
        "shouldPauseQueue": should_pause,
        "message": if is_redline_exceeded {
            format!("Budget hard limit (R12) hit: actual spend ${:.2} exceeds the budget cap ${:.2}; the orchestration queue is paused automatically.", current_actual_cost_usd, plan_budget_usd.unwrap_or(0.0))
        } else if is_repair_overrun {
            format!("Repair cost ${:.2} exceeds 30% of the estimate ${:.2}.", repair, est_cost_usd)
        } else if is_50pct_overrun {
            format!("Actual spend ${:.2} exceeds the plan estimate ${:.2} by 50%.", current_actual_cost_usd, est_cost_usd)
        } else {
            "Budget is within the normal range.".to_string()
        }
    }))
}
}


command! {
    /// Queries the complete usage and quality dashboard data (docs/06 §7, P8.m3b).
    async fn get_usage_dashboard(
        host,
        #[serde(default)]
        range: Option<String>,
    ) -> Result<dashboard::UsageDashboard, String> {
        let app = std::sync::Arc::clone(&host);
        let storage_state = host.state::<storage::StorageState>();
    let db = storage_state.get()?;
    let conn = db.get_conn()?;
    quality::usage_dashboard(&conn, &app.path().app_data_dir().map_err(|e|e.to_string())?, range.as_deref())
}
}


command! {
    /// Settles plan savings upon completion against reference model baseline (docs/06 §5.2, P8.m3a).
    async fn settle_plan_savings_cmd(
        host,
        plan_id: i64,
        #[serde(default)]
        user_override: Option<String>,
    ) -> Result<Option<i64>, String> {
        let storage_state = host.state::<storage::StorageState>();
    let db = storage_state.get()?;
    let conn = db.get_conn()?;
    let is_debug = conn.query_row("SELECT EXISTS(SELECT 1 FROM attempts a JOIN tasks t ON t.id = a.task_id WHERE t.plan_id = ?1 AND a.debug_output IS NOT NULL)", [plan_id], |r| r.get::<_, bool>(0)).map_err(|e| e.to_string())?;
    if is_debug { return Ok(None); }
    dashboard::settle_plan_savings(&conn, plan_id, user_override.as_deref()).map_err(|e| e.to_string())
}
}


command! {
    /// Manually records a savings event.
    async fn record_savings_event_cmd(
        host,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        plan_id: Option<i64>,
        kind: String,
        #[serde(default)]
        ref_id: Option<String>,
        baseline_usd: f64,
        #[serde(default)]
        actual_usd: Option<f64>,
        #[serde(default)]
        detail_json: Option<String>,
    ) -> Result<i64, String> {
        let storage_state = host.state::<storage::StorageState>();
    let db = storage_state.get()?;
    let event = storage::SavingsEventRow {
        id: None,
        main_session_id: session_id,
        plan_id,
        kind,
        ref_id,
        baseline_usd,
        actual_usd,
        settled: actual_usd.is_some(),
        detail_json: detail_json.unwrap_or_else(|| "{}".to_string()),
        created_at: None,
    };
    db.record_savings_event(event).await
}
}
