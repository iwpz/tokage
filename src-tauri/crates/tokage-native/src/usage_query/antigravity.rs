//! Google subscription quota from Antigravity's own non-interactive `/usage` command.
//! The CLI owns login. Tokage does not read OAuth, Keychain, or API keys.
use super::{
    contract::{QueryError, QueryFailure, QueryOutput, QuerySource, QuotaWindow},
    identity::{self, Identity, Observation},
};
use crate::{env::ShellEnv, online_usage::QueryPermit, proxy::PreparedTurnProxy};
use serde_json::Value;
use std::path::Path;
use crate::usage::UsageSource;
use tokage_core::ProviderId;

const USAGE_ARGS: &[&str] = &["--print", "/usage", "--output-format", "json"];
/// Ambient key and ADC settings would make agy leave the Google login this query is for.
const STRIP: &[&str] = &[
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GEMINI_BASE_URL",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "AGY_ADC_AUTH",
];

fn fail(category: QueryError) -> QueryFailure {
    QueryFailure {
        category,
        retry_after: None,
    }
}

fn home(env: &ShellEnv) -> Option<&str> {
    env.vars
        .get("HOME")
        .or_else(|| env.vars.get("USERPROFILE"))
        .map(String::as_str)
        .filter(|s| !s.is_empty())
}

/// Gemini API key mode and a custom gateway bill separately from the Google subscription.
pub(crate) fn google_subscription(env: &ShellEnv) -> Result<&str, QueryFailure> {
    let home = home(env).ok_or_else(|| fail(QueryError::Identity))?;
    if crate::providers::antigravity_api_key_mode(env) {
        return Err(fail(QueryError::Identity));
    }
    Ok(home)
}

pub(crate) fn observe(exe: &Path, env: &ShellEnv, salt: &[u8]) -> Result<Observation, QueryFailure> {
    let home = google_subscription(env)?;
    Ok(Observation {
        identity: Identity {
            key: identity::opaque_key(
                salt,
                &[
                    b"agy-print-usage-v1",
                    exe.as_os_str().as_encoded_bytes(),
                    home.as_bytes(),
                ],
            ),
        },
        source_login: None,
        credential_revision: None,
    })
}

pub(crate) async fn query(
    permit: &QueryPermit,
    exe: &Path,
    env: &ShellEnv,
    proxy: &PreparedTurnProxy,
) -> Result<QueryOutput, QueryFailure> {
    permit
        .run(async { Ok(query_cli(exe, env, proxy).await) })
        .await
        .map_err(|_| fail(QueryError::Cancelled))?
}

async fn query_cli(
    exe: &Path,
    env: &ShellEnv,
    proxy: &PreparedTurnProxy,
) -> Result<QueryOutput, QueryFailure> {
    google_subscription(env)?;
    let cwd = std::env::temp_dir();
    let args: Vec<String> = USAGE_ARGS.iter().map(|s| (*s).to_string()).collect();
    let mut cmd = crate::sandbox::create_usage_command(
        ProviderId::AntigravityCli,
        exe,
        &args,
        &cwd.to_string_lossy(),
        home(env),
    )
    .map_err(|_| fail(QueryError::Network))?;
    let remove: Vec<String> = STRIP.iter().map(|s| (*s).to_string()).collect();
    crate::chat::apply_env(
        &mut cmd,
        ProviderId::AntigravityCli,
        env,
        &remove,
        Some(proxy),
    );
    cmd.current_dir(&cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(45), cmd.output())
        .await
        .map_err(|_| fail(QueryError::Timeout))?
        .map_err(|_| fail(QueryError::Network))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let category = QueryFailure::cli(&err).category;
        return Err(fail(if category == QueryError::Authentication {
            QueryError::Authentication
        } else {
            QueryError::Network
        }));
    }
    if out.stdout.len() > 1024 * 1024 {
        return Err(fail(QueryError::InvalidData));
    }
    parse_usage(&out.stdout)
}

pub(crate) fn parse_usage(raw: &[u8]) -> Result<QueryOutput, QueryFailure> {
    let value = json_value(raw)?;
    if value["status"] != "SUCCESS"
        || value["conversation_id"] != ""
        || value["num_turns"] != 0
        || value["command"]["name"] != "usage"
        || value["duration_seconds"].as_u64().unwrap_or(1) != 0
    {
        return Err(fail(QueryError::InvalidData));
    }
    let usage = &value["usage"];
    if !usage.is_object() || token_count(usage, "input_tokens") != Some(0) || token_count(usage, "output_tokens") != Some(0) {
        return Err(fail(QueryError::InvalidData));
    }
    for key in ["thinking_tokens", "cache_read_tokens", "total_tokens"] {
        if token_count(usage, key).is_some_and(|n| n != 0) {
            return Err(fail(QueryError::InvalidData));
        }
    }
    let groups = value["command"]["data"]["groups"]
        .as_array()
        .ok_or_else(|| fail(QueryError::InvalidData))?;
    let mut windows = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for group in groups {
        let group_name = label(group["name"].as_str().unwrap_or(""));
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let Some(window) = bucket_window(bucket, group_name.as_deref()) else {
                continue;
            };
            if !ids.insert(window.id.clone()) {
                return Err(fail(QueryError::InvalidData));
            }
            windows.push(window);
        }
    }
    if windows.is_empty() {
        return Err(fail(QueryError::InvalidData));
    }
    let display = crate::usage::UsageSnapshot {
        windows: windows
            .iter()
            .map(|w| crate::usage::UsageWindow {
                window_minutes: w.window_minutes.unwrap_or(0),
                used_percent: w.used_percent.unwrap_or(0.0),
                resets_at: w.resets_at,
            })
            .collect(),
        details: None,
        observed_at: Some(crate::chat::quota::format_unix_to_utc_iso(super::now())),
        source: UsageSource::CliOutput,
    };
    Ok(QueryOutput {
        available: None,
        source: QuerySource::Cli,
        windows,
        quantities: vec![],
        display: Some(display),
    })
}

fn json_value(raw: &[u8]) -> Result<Value, QueryFailure> {
    if let Ok(value) = serde_json::from_slice::<Value>(raw) {
        return Ok(value);
    }
    let text = std::str::from_utf8(raw).map_err(|_| fail(QueryError::InvalidData))?;
    let start = text.find('{').ok_or_else(|| fail(QueryError::InvalidData))?;
    let end = text.rfind('}').ok_or_else(|| fail(QueryError::InvalidData))?;
    serde_json::from_str(&text[start..=end]).map_err(|_| fail(QueryError::InvalidData))
}

fn token_count(usage: &Value, key: &str) -> Option<u64> {
    usage.get(key).and_then(|v| {
        v.as_u64().or_else(|| {
            v.as_f64()
                .filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n <= u64::MAX as f64)
                .map(|n| n as u64)
        })
    })
}

fn label(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().count() > 80
        || value.chars().any(|c| c.is_control() || c == '·')
    {
        None
    } else {
        Some(value.to_string())
    }
}

fn bucket_id(value: &str) -> Option<&str> {
    let ok = !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then_some(value)
}

fn bucket_window(bucket: &Value, group: Option<&str>) -> Option<QuotaWindow> {
    let id = bucket_id(bucket["id"].as_str()?)?;
    let remaining = bucket["remaining_fraction"].as_f64().filter(|n| (0.0..=1.0).contains(n))?;
    let used = (1.0 - remaining) * 100.0;
    if !used.is_finite() || !(0.0..=100.0).contains(&used) {
        return None;
    }
    let window = bucket["window"].as_str().unwrap_or("").trim();
    let (period, minutes) = match window {
        "5h" => ("5h", Some(300)),
        "weekly" => ("weekly", Some(7 * 24 * 60)),
        other if bucket_id(other).is_some() => (other, None),
        _ => ("unspecified", None),
    };
    let scope = match (group, minutes.is_none() && period != "unspecified") {
        (Some(group), true) => format!("group:{group} · {id} · {period}"),
        (Some(group), false) => format!("group:{group} · {id}"),
        (None, true) => format!("bucket:{id} · {period}"),
        (None, false) => format!("bucket:{id}"),
    };
    let reset = bucket["reset_time"].as_str().and_then(|raw| {
        let raw = raw.trim();
        if raw.len() > 40 {
            return None;
        }
        let whole = raw.split_once('.').map(|(head, _)| head).unwrap_or(raw);
        let iso = if whole.ends_with('Z') { whole.to_string() } else { format!("{whole}Z") };
        crate::chat::quota::parse_utc_iso_to_unix(&iso).ok()
    });
    Some(QuotaWindow {
        id: match group {
            Some(group) => format!("{group}/{id}"),
            None => id.to_string(),
        },
        scope,
        period: period.into(),
        window_minutes: minutes,
        used_percent: Some(used),
        resets_at: reset,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "conversation_id": "", "status": "SUCCESS", "response": "quota",
      "duration_seconds": 0, "num_turns": 0,
      "usage": {"input_tokens": 0, "output_tokens": 0, "thinking_tokens": 0, "cache_read_tokens": 0, "total_tokens": 0},
      "command": {"name": "usage", "data": {"groups": [
        {"name": "Gemini Models", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.75, "reset_time": "2026-10-27T15:13:36Z"},
          {"id": "gemini-5h", "window": "5h", "remaining_fraction": 1, "reset_time": "2026-10-21T04:16:37Z"},
          {"id": "gemini-argon-wtu-weekly", "window": "weekly", "remaining_fraction": 0.8, "reset_time": "2026-10-27T18:00:00.5Z"}
        ]},
        {"name": "Claude and GPT models", "buckets": [
          {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 0.1, "reset_time": "2026-10-27T23:16:37Z"},
          {"id": "3p-5h", "window": "5h", "remaining_fraction": 0, "reset_time": "2026-10-21T04:16:37Z"},
          {"id": "future-bucket", "remaining_fraction": 0.5}
        ]}
      ]}}
    }"#;

    #[test]
    fn keeps_each_bucket_and_does_not_invent_an_unknown_period() {
        let output = parse_usage(SAMPLE.as_bytes()).unwrap();
        let ids: Vec<_> = output.windows.iter().map(|w| w.id.as_str()).collect();
        assert_eq!(ids, [
            "Gemini Models/gemini-weekly",
            "Gemini Models/gemini-5h",
            "Gemini Models/gemini-argon-wtu-weekly",
            "Claude and GPT models/3p-weekly",
            "Claude and GPT models/3p-5h",
            "Claude and GPT models/future-bucket",
        ]);
        assert_eq!(output.windows[0].used_percent, Some(25.0));
        assert_eq!(output.windows[1].used_percent, Some(0.0));
        assert_eq!(output.windows[1].window_minutes, Some(300));
        assert_eq!(output.windows[0].window_minutes, Some(10080));
        assert_eq!(output.windows[4].used_percent, Some(100.0));
        assert!(output.windows[2].resets_at.is_some());
        assert_eq!(output.windows[5].window_minutes, None);
        assert_eq!(output.windows[5].period, "unspecified");
        assert_eq!(output.windows[0].scope, "group:Gemini Models · gemini-weekly");
        assert!(output.windows.iter().all(|w| w.scope != "account"));
        assert_eq!(USAGE_ARGS, ["--print", "/usage", "--output-format", "json"]);
    }

    #[test]
    fn a_model_turn_or_incomplete_report_is_not_quota() {
        for raw in [
            "not json",
            r#"{"status":"ERROR","conversation_id":"","num_turns":0,"command":{"name":"usage"}}"#,
            r#"{"status":"SUCCESS","conversation_id":"chat","num_turns":0,"duration_seconds":0,"usage":{"input_tokens":0,"output_tokens":0},"command":{"name":"usage","data":{"groups":[]}}}"#,
            r#"{"status":"SUCCESS","conversation_id":"","num_turns":1,"duration_seconds":0,"usage":{"input_tokens":0,"output_tokens":0},"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":1}]}]}}}"#,
            r#"{"status":"SUCCESS","conversation_id":"","num_turns":0,"duration_seconds":0,"usage":{"input_tokens":12,"output_tokens":0},"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":1}]}]}}}"#,
            r#"{"status":"SUCCESS","conversation_id":"","num_turns":0,"duration_seconds":0,"usage":{"input_tokens":0,"output_tokens":0},"command":{"name":"prompt","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":1}]}]}}}"#,
            r#"{"status":"SUCCESS","conversation_id":"","num_turns":0,"duration_seconds":0,"usage":{"input_tokens":0,"output_tokens":0},"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h"}]}]}}}"#,
        ] {
            assert_eq!(parse_usage(raw.as_bytes()).err().unwrap().category, QueryError::InvalidData, "{raw}");
        }
    }

    #[test]
    fn identity_follows_the_google_login_home_and_not_an_api_key() {
        let dir = tempfile::tempdir().unwrap();
        let env = ShellEnv { vars: [("HOME".into(), dir.path().display().to_string())].into() };
        let exe = Path::new("/fixture/agy");
        let first = observe(exe, &env, b"salt").unwrap().identity.key;
        assert_eq!(observe(exe, &env, b"salt").unwrap().identity.key, first);
        let other = ShellEnv { vars: [("HOME".into(), format!("{}-other", dir.path().display()))].into() };
        assert_ne!(observe(exe, &other, b"salt").unwrap().identity.key, first);
        let config = dir.path().join(".gemini/antigravity-cli");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join("settings.json"), r#"{"modelProvider":"gemini"}"#).unwrap();
        assert_eq!(observe(exe, &env, b"salt").err().unwrap().category, QueryError::Identity);
    }
}
