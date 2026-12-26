//! Desktop cache for the public Models.dev price feed.
use std::{
    collections::BTreeMap,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tokage_matching::pricing::{PriceTable, Rates, ReferencePrice};
use tokio::sync::{Mutex, RwLock};

const URL: &str = "https://models.dev/api.json";
const CACHE_FILE: &str = "models-dev-prices-v1.json";
const DAILY: u64 = 24 * 60 * 60;
const STATUS_EVENT: &str = "models-dev-pricing-updated";

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PricingStatus {
    last_attempt: Option<u64>,
    last_success: Option<u64>,
    refresh_failed: bool,
}

impl PricingStatus {
    fn due(&self, time: u64) -> bool {
        self.last_attempt
            .is_none_or(|last| time < last || time - last >= DAILY)
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Cache {
    status: PricingStatus,
    catalog: PriceTable,
}

#[derive(Default)]
pub struct PricingState {
    cache: RwLock<Cache>,
    refresh: Mutex<()>,
}

#[derive(Deserialize)]
struct Provider {
    models: BTreeMap<String, serde_json::Value>,
}

#[derive(Deserialize)]
struct Model {
    cost: RawCost,
    limit: Limits,
}

#[derive(Deserialize)]
struct Limits {
    context: u64,
}

#[derive(Deserialize)]
struct RawCost {
    #[serde(flatten)]
    base: Rates,
    #[serde(default)]
    tiers: Vec<RawTier>,
    context_over_200k: Option<Rates>,
}

#[derive(Deserialize)]
struct RawTier {
    tier: Tier,
    #[serde(flatten)]
    rates: Rates,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Tier {
    Context {
        #[serde(deserialize_with = "flexible_u64")]
        size: u64,
    },
}

fn flexible_u64<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Num {
        U64(u64),
        I64(i64),
        F64(f64),
        Str(String),
    }
    match Num::deserialize(deserializer)? {
        Num::U64(v) => Ok(v),
        Num::I64(v) if v >= 0 => Ok(v as u64),
        Num::F64(v) if v.is_finite() && v >= 0.0 => Ok(v.round() as u64),
        Num::Str(v) => v.parse().map_err(serde::de::Error::custom),
        Num::I64(_) | Num::F64(_) => Err(serde::de::Error::custom(
            "expected non-negative integer for context tier size",
        )),
    }
}

fn parse_catalog(body: &str) -> Result<PriceTable, String> {
    let providers: BTreeMap<String, Provider> =
        serde_json::from_str(body).map_err(|e| format!("Invalid Models.dev response: {e}"))?;
    if !providers.contains_key("openai") || !providers.contains_key("anthropic") {
        return Err("Models.dev response is missing providers".into());
    }
    let mut catalog = PriceTable::new();
    for (provider, entry) in providers {
        let prices: BTreeMap<_, _> = entry
            .models
            .into_iter()
            .filter_map(|(id, value)| {
                let model: Model = serde_json::from_value(value).ok()?;
                let RawCost {
                    base,
                    tiers,
                    context_over_200k,
                } = model.cost;
                let mut context_tiers = BTreeMap::new();
                for RawTier {
                    tier: Tier::Context { size },
                    rates,
                } in tiers
                {
                    if context_tiers.insert(size, rates).is_some() {
                        return None;
                    }
                }
                if context_tiers.is_empty() {
                    context_tiers.extend(context_over_200k.map(|rates| (200_000, rates)));
                }
                let price = ReferencePrice {
                    rates: base,
                    context_tiers,
                    context_window: model.limit.context,
                };
                price.valid().then_some((id, price))
            })
            .collect();
        if !prices.is_empty() {
            catalog.insert(provider, prices);
        }
    }
    if !catalog.contains_key("openai") || !catalog.contains_key("anthropic") {
        return Err("Models.dev response is missing usable prices".into());
    }
    Ok(catalog)
}

fn lookup<'a>(catalog: &'a PriceTable, provider: &str, model: &str) -> Option<&'a ReferencePrice> {
    let (source, id) = match provider {
        "CODEX_CLI" => ("openai", model),
        "CLAUDE_CODE" => ("anthropic", model),
        "COPILOT_CLI" => ("github-copilot", model),
        "ANTIGRAVITY_CLI" => ("google", model),
        "GROK_CLI" => ("xai", model),
        "MUSE_CODE" => ("meta", model),
        // These CLIs can use arbitrary backends. Only an explicit backend/model pair is priced.
        "OPENCODE" | "AIDER" | "REASONIX" => model.split_once('/')?,
        _ => return None,
    };
    catalog.get(source)?.get(id)
}

impl PricingState {
    pub fn open(directory: &Path) -> Self {
        let cached = std::fs::read(directory.join(CACHE_FILE))
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self {
            cache: RwLock::new(cached),
            refresh: Mutex::new(()),
        }
    }

    pub async fn for_models<'a>(
        &self,
        models: impl Iterator<Item = (&'a str, &'a str)>,
    ) -> PriceTable {
        let cache = self.cache.read().await;
        let mut table = PriceTable::new();
        for (provider, model) in models {
            if let Some(price) = lookup(&cache.catalog, provider, model) {
                table
                    .entry(provider.to_string())
                    .or_default()
                    .insert(model.to_string(), price.clone());
            }
        }
        table
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn save(directory: &Path, cache: &Cache) -> Result<(), String> {
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut file, cache).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(directory.join(CACHE_FILE))
        .map_err(|e| e.to_string())?;
    Ok(())
}

impl Cache {
    fn record_refresh(
        &mut self,
        directory: &Path,
        attempted_at: u64,
        completed_at: u64,
        result: Result<PriceTable, String>,
    ) -> Result<(), String> {
        let mut status = self.status.clone();
        status.last_attempt = Some(attempted_at);
        status.refresh_failed = result.is_err();
        let saved = match result {
            Ok(catalog) => {
                status.last_success = Some(completed_at);
                let next = Cache { status, catalog };
                save(directory, &next).map(|()| *self = next)
            }
            Err(error) => {
                tracing::warn!("{error}");
                self.status = status;
                save(directory, self)
            }
        };
        if saved.is_err() {
            self.status.last_attempt = Some(attempted_at);
            self.status.refresh_failed = true;
        }
        saved
    }
}

async fn update(app: &impl crate::HostRef, manual: bool) -> Result<PricingStatus, String> {
    let state = app.state::<PricingState>();
    let _guard = state.refresh.lock().await;
    let attempted_at = now();
    if !manual {
        let cache = state.cache.read().await;
        if !cache.status.due(attempted_at) {
            return Ok(cache.status.clone());
        }
    }
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let native = app.state::<crate::AppState>();
    let env = native.env().await;
    let proxy = native.proxy_config.read().await.clone();
    let downloaded =
        crate::knowledge::fetch_bounded(&env, URL, proxy.as_ref(), 24 * 1024 * 1024, true)
            .await
            .map_err(|_| "Models.dev download failed".to_string());
    let result =
        tokio::task::spawn_blocking(move || downloaded.and_then(|body| parse_catalog(&body)))
            .await
            .map_err(|e| e.to_string())?;
    let mut cache = state.cache.write().await;
    let saved = cache.record_refresh(&directory, attempted_at, now(), result);
    let status = cache.status.clone();
    drop(cache);
    let _ = app.emit(STATUS_EVENT, &status);
    saved.map(|()| status)
}

command! {
    pub async fn get_models_dev_pricing(host) -> Result<PricingStatus, String> {
        let state = host.state::<PricingState>();
    let status = state.cache.read().await.status.clone();
    Ok(status)
}
}


command! {
    pub async fn refresh_models_dev_pricing(host) -> Result<PricingStatus, String> {
        let app = std::sync::Arc::clone(&host);
    update(&app, true).await
}
}


pub fn start(app: std::sync::Arc<crate::Host>) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut checks = tokio::time::interval(Duration::from_secs(3600));
        checks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            checks.tick().await;
            if let Err(error) = update(&app, false).await {
                tracing::warn!("Models.dev cache: {error}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const CATALOG: &str = r#"{
        "openai":{"models":{
            "gpt-6.2-astra":{"cost":{"input":8,"output":40,"cache_read":0.4,"cache_write":10,
                "tiers":[{"input":16,"output":60,"cache_read":0.8,"cache_write":20,
                    "tier":{"type":"context","size":"272000"}}]},
                "limit":{"context":1000000}},
            "no-price":{"limit":{"context":1000000}},
            "invalid":{"cost":{"input":-1,"output":0},"limit":{"context":1000000}}
        }},
        "anthropic":{"models":{"claude-model":{"cost":{"input":5,"output":25},"limit":{"context":200000}}}},
        "github-copilot":{"models":{"copilot-model":{"cost":{"input":2,"output":10},"limit":{"context":200000}}}}
    }"#;

    #[test]
    fn resolves_exact_routes_and_keeps_unavailable_costs_unknown() {
        let catalog = parse_catalog(CATALOG).unwrap();
        let price = lookup(&catalog, "CODEX_CLI", "gpt-6.2-astra").unwrap();
        assert_eq!(price.rates.input, 8.0);
        assert_eq!(price.forecast().input, 16.0);
        assert_eq!(
            price.rates_for_turn(Some(1), Some(272_000)).unwrap().input,
            8.0
        );
        assert_eq!(
            price.rates_for_turn(Some(1), Some(272_001)).unwrap().input,
            16.0
        );
        assert!(price.rates_for_turn(Some(2), Some(272_001)).is_none());
        assert!(price.rates_for_turn(Some(1), None).is_none());
        assert_eq!(price.rates.cost(1_000_000, 1_000_000, 0, 0), Some(48.0));
        assert!(lookup(&catalog, "CODEX_CLI", "gpt-6.2-astra-fast").is_none());
        assert!(lookup(&catalog, "CODEX_CLI", "no-price").is_none());
        assert!(lookup(&catalog, "CODEX_CLI", "invalid").is_none());
        assert!(lookup(&catalog, "COPILOT_CLI", "gpt-6.2-astra").is_none());
        assert_eq!(
            lookup(&catalog, "COPILOT_CLI", "copilot-model")
                .unwrap()
                .rates
                .input,
            2.0
        );
        assert!(lookup(&catalog, "OPENCODE", "openai/gpt-6.2-astra").is_some());
        let claude = lookup(&catalog, "CLAUDE_CODE", "claude-model").unwrap();
        assert!(claude.rates.cost(100, 100, 1, 0).is_none());
    }

    #[tokio::test]
    async fn failed_refresh_keeps_the_last_success_after_reopen_and_retry() {
        let dir = tempfile::tempdir().unwrap();
        let mut cache = Cache::default();
        assert!(cache.status.due(100));
        cache
            .record_refresh(dir.path(), 100, 105, parse_catalog(CATALOG))
            .unwrap();
        assert!(!cache.status.due(100 + DAILY - 1));
        assert!(cache.status.due(100 + DAILY));
        cache
            .record_refresh(dir.path(), 100 + DAILY, 110 + DAILY, parse_catalog("{}"))
            .unwrap();
        let reopened = PricingState::open(dir.path());
        let stored = reopened.cache.read().await;
        assert_eq!(stored.status.last_success, Some(105));
        assert!(stored.status.refresh_failed);
        assert!(!stored.status.due(101 + DAILY));
        assert_eq!(stored.catalog, parse_catalog(CATALOG).unwrap());
        let new_catalog = CATALOG.replace("\"input\":8", "\"input\":9");
        cache
            .record_refresh(
                dir.path(),
                110 + DAILY,
                111 + DAILY,
                parse_catalog(&new_catalog),
            )
            .unwrap();
        assert_eq!(cache.status.last_success, Some(111 + DAILY));
        assert!(!cache.status.refresh_failed);
        assert_eq!(
            lookup(&cache.catalog, "CODEX_CLI", "gpt-6.2-astra")
                .unwrap()
                .rates
                .input,
            9.0
        );
    }
}
