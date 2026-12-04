//! Process-wide application state. The desktop shell and `tokage serve` each own one `Host`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use tokio::sync::broadcast;
use tokage_core::Bus;
use tokage_native::chat::TurnRegistry;
use tokage_native::file_lease::FileLease;
use tokage_storage::StorageState;

use crate::debug_provider::DebugState;
use crate::pricing::PricingState;
use crate::runtime::RuntimeState;
use crate::AppState;

/// Something that points at the shared host. `Arc<Host>` and `&Arc<Host>` both qualify,
/// so helpers that used to take `&AppHandle` keep their call sites.
pub trait HostRef: std::ops::Deref<Target = Host> {}
impl<T> HostRef for T where T: std::ops::Deref<Target = Host> {}

/// Borrowed view of one piece of host state. Deref reaches the value; `inner` matches the
/// old `State::inner()` calls.
#[derive(Clone, Copy)]
pub struct View<'a, T>(&'a T);

impl<T> std::ops::Deref for View<'_, T> {
    type Target = T;
    fn deref(&self) -> &T {
        self.0
    }
}

impl<T> View<'_, T> {
    pub fn inner(&self) -> &T {
        self.0
    }
}

pub trait HostState: Sized {
    fn from_host(host: &Host) -> View<'_, Self>;
}

#[derive(Clone, Debug)]
pub struct HostEvent {
    pub name: String,
    pub payload: Value,
}

pub struct Host {
    data_dir: PathBuf,
    config_dir: PathBuf,
    roots: Vec<PathBuf>,
    session: AppState,
    storage: StorageState,
    pricing: PricingState,
    bus: Bus,
    turns: TurnRegistry,
    debug: DebugState,
    runtime: RuntimeState,
    usage: Arc<tokage_native::usage_query::UsageQueryService>,
    permission: Arc<tokage_native::online_usage::OnlineUsagePermission>,
    events: broadcast::Sender<HostEvent>,
    _lease: FileLease,
}

pub struct HostPaths<'a> {
    data: &'a Path,
    config: &'a Path,
}

impl HostPaths<'_> {
    pub fn app_data_dir(&self) -> Result<PathBuf, String> {
        Ok(self.data.to_path_buf())
    }
    pub fn app_config_dir(&self) -> Result<PathBuf, String> {
        Ok(self.config.to_path_buf())
    }
}

const PATH_KEYS: &[&str] = &[
    "cwd",
    "path",
    "workdir",
    "root",
    "repo",
    "projectPath",
    "project_path",
    "integrationRoot",
    "integration_root",
    "expectedCwd",
    "expected_cwd",
    "canonicalProjectPath",
    "canonicalExpectedCwd",
];

impl Host {
    pub fn open(data_dir: PathBuf, config_dir: PathBuf, roots: Vec<PathBuf>) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&config_dir).map_err(|e| e.to_string())?;
        let mut canonical_roots = Vec::with_capacity(roots.len());
        for root in roots {
            if !root.exists() {
                return Err(format!("Workspace root does not exist: {}", root.display()));
            }
            canonical_roots.push(root.canonicalize().map_err(|e| format!("{}: {e}", root.display()))?);
        }
        let consent = config_dir.join("online-usage-consent.json");
        let permission = Arc::new(tokage_native::online_usage::OnlineUsagePermission::open(&consent));
        let usage = Arc::new(tokage_native::usage_query::UsageQueryService::open(
            &config_dir.join("online-usage"),
            permission.clone(),
        ));
        tokage_native::usage_query::install_dispatch_guard(&usage);
        let run_dir = data_dir.join("run");
        std::fs::create_dir_all(&run_dir).map_err(|e| e.to_string())?;
        let lease = FileLease::acquire(&run_dir.join(".owner.lock")).map_err(|e| e.to_string())?;
        tokage_native::proc::set_run_dir(&run_dir);
        let reaped = tokage_native::proc::cleanup_leftovers(&run_dir);
        if !tokage_native::recovery::runtime_idle(Some(&run_dir)).map_err(|e| e.to_string())? {
            return Err("Startup process cleanup is unconfirmed; inspect the retained registry".into());
        }
        if !reaped.is_empty() {
            tracing::info!("Reaped {} leftover processes from previous session", reaped.len());
        }
        let db = tokage_storage::Storage::open(&data_dir);
        if let Err(e) = &db {
            tracing::error!("database: {e}");
        }
        let pricing = PricingState::open(&data_dir);
        let (events, _) = broadcast::channel(1024);
        Ok(Arc::new(Self {
            data_dir,
            config_dir,
            roots: canonical_roots,
            session: AppState::default(),
            storage: StorageState(db),
            pricing,
            bus: Bus::new(),
            turns: TurnRegistry::default(),
            debug: DebugState::default(),
            runtime: RuntimeState::default(),
            usage,
            permission,
            events,
            _lease: lease,
        }))
    }

    pub fn path(&self) -> HostPaths<'_> {
        HostPaths {
            data: &self.data_dir,
            config: &self.config_dir,
        }
    }

    pub fn emit<S: Serialize>(&self, event: &str, payload: S) {
        match serde_json::to_value(&payload) {
            Ok(payload) => {
                let _ = self.events.send(HostEvent {
                    name: event.to_string(),
                    payload,
                });
            }
            Err(error) => tracing::warn!(%error, event, "dropped an application event"),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<HostEvent> {
        self.events.subscribe()
    }

    pub fn state<T: HostState>(&self) -> View<'_, T> {
        T::from_host(self)
    }

    pub fn try_state<T: HostState>(&self) -> Option<View<'_, T>> {
        Some(self.state())
    }

    pub fn enforce_roots(&self, args: &Value) -> Result<(), String> {
        if self.roots.is_empty() {
            return Ok(());
        }
        walk_paths(args, &self.roots)
    }

    pub fn shutdown(&self) {
        if let Ok(db) = self.storage.get() {
            db.flush_blocking();
        }
        tokage_native::proc::cleanup_leftovers(&self.data_dir.join("run"));
    }
}

/// Enter a Tokio runtime when the caller has none (desktop `setup` without an
/// explicit `async_runtime::handle().enter()`, or a sync helper). Prefer the
/// current handle when one already exists (`tokage serve`, tests, Tauri enter).
pub(crate) fn enter_runtime() -> Option<tokio::runtime::EnterGuard<'static>> {
    if tokio::runtime::Handle::try_current().is_ok() {
        return None;
    }
    Some(background_runtime().enter())
}

fn background_runtime() -> &'static tokio::runtime::Runtime {
    static RT: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("tokage-async")
            .build()
            .expect("failed to create Tokage async runtime")
    })
}

/// Background work that used to live in the Tauri `setup` hook.
pub fn start(host: Arc<Host>) {
    let _runtime = enter_runtime();
    let mut usage_changes = host.usage.subscribe();
    let usage_host = host.clone();
    tokio::spawn(async move {
        while usage_changes.changed().await.is_ok() {
            let revision = usage_changes.borrow_and_update().clone();
            usage_host.emit("usage-binding-invalidated", revision);
        }
    });
    let bus = host.bus.clone();
    crate::forward_to_frontend(host.clone(), &bus);
    crate::pricing::start(host.clone());
    crate::runtime::monitor(host.clone());
    crate::health_sub::spawn_health_subscriber(host.clone(), &bus);
    crate::health_sub::spawn_recovery_loop(host.clone());
    crate::retention_sub::spawn_retention_loop(host.clone());
}

pub fn boot(data_dir: PathBuf, config_dir: PathBuf) -> Result<Arc<Host>, String> {
    let host = Host::open(data_dir, config_dir, Vec::new())?;
    start(host.clone());
    Ok(host)
}

/// Directories the desktop app uses for `dev.tokage.app`, so a server started without
/// `--data-dir` reads the same database as the installed app.
pub fn default_dirs() -> Result<(PathBuf, PathBuf), String> {
    let id = "dev.tokage.app";
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").ok_or("HOME is unset")?;
        let dir = PathBuf::from(home).join("Library/Application Support").join(id);
        return Ok((dir.clone(), dir));
    }
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var_os("APPDATA").ok_or("APPDATA is unset")?;
        let dir = PathBuf::from(appdata).join(id);
        return Ok((dir.clone(), dir));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).ok_or("HOME is unset")?;
        let home = PathBuf::from(home);
        let data = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"))
            .join(id);
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join(id);
        return Ok((data, config));
    }
}

impl HostState for AppState {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.session)
    }
}
impl HostState for StorageState {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.storage)
    }
}
impl HostState for PricingState {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.pricing)
    }
}
impl HostState for Bus {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.bus)
    }
}
impl HostState for TurnRegistry {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.turns)
    }
}
impl HostState for DebugState {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.debug)
    }
}
impl HostState for RuntimeState {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.runtime)
    }
}
impl HostState for Arc<tokage_native::usage_query::UsageQueryService> {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.usage)
    }
}
impl HostState for Arc<tokage_native::online_usage::OnlineUsagePermission> {
    fn from_host(host: &Host) -> View<'_, Self> {
        View(&host.permission)
    }
}

fn walk_paths(value: &Value, roots: &[PathBuf]) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if PATH_KEYS.contains(&key.as_str()) {
                    if let Some(path) = child.as_str() {
                        if !path.is_empty() {
                            within_roots(path, roots)?;
                        }
                    }
                }
                walk_paths(child, roots)?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                walk_paths(item, roots)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn within_roots(raw: &str, roots: &[PathBuf]) -> Result<(), String> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(format!("Path must be absolute when a workspace root is set: {raw}"));
    }
    let canonical = canonicalize_loose(&path)?;
    if roots.iter().any(|root| canonical.starts_with(root)) {
        Ok(())
    } else {
        Err(format!("Path is outside the allowed workspace roots: {raw}"))
    }
}

fn canonicalize_loose(path: &Path) -> Result<PathBuf, String> {
    let mut existing = path.to_path_buf();
    let mut missing = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name().map(|s| s.to_os_string()) else {
            return Err(format!("Path is outside the allowed workspace roots: {}", path.display()));
        };
        if name == "." || name == ".." {
            return Err(format!("Path is outside the allowed workspace roots: {}", path.display()));
        }
        missing.push(name);
        if !existing.pop() {
            return Err(format!("Path is outside the allowed workspace roots: {}", path.display()));
        }
    }
    let mut canonical = existing.canonicalize().map_err(|e| e.to_string())?;
    for part in missing.iter().rev() {
        canonical.push(part);
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roots_keep_paths_inside_the_allowlist() {
        let root = std::env::temp_dir().canonicalize().unwrap();
        let child = root.join("tokage-root-child");
        assert!(within_roots(&child.to_string_lossy(), &[root.clone()]).is_ok());
        assert!(within_roots("relative/path", &[root.clone()]).is_err());
        assert!(within_roots("/etc", &[root]).is_err());
    }

    #[test]
    fn default_dirs_follow_the_desktop_identifier() {
        let (data, config) = default_dirs().unwrap();
        assert!(data.ends_with("dev.tokage.app"));
        assert!(config.ends_with("dev.tokage.app"));
    }

    #[test]
    fn start_without_a_current_tokio_runtime_does_not_panic() {
        // Mirrors the desktop setup path: AppKit main thread, no entered runtime.
        assert!(tokio::runtime::Handle::try_current().is_err());
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let config = dir.path().join("config");
        let host = Host::open(data, config, Vec::new()).unwrap();
        start(host);
    }
}
