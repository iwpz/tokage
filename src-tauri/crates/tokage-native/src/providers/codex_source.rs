//! Codex reports login and routing through different local management commands.
use super::{explicitly_signed_out, ProviderId, ProviderStatus};
use crate::env::ShellEnv;
use crate::usage::{self, Account, Billing};
use crate::usage_query::codex::rpc_with_limit;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncWriteExt, BufReader};
use url::{Position, Url};

#[derive(Clone, Debug, Serialize)]
pub struct CodexSource {
    pub login: CodexLogin,
    pub gateway: Option<CodexGateway>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CodexLogin {
    ChatGpt,
    ApiKeyConfigured,
    SignedIn,
    SignedOut,
    NotRequired,
    Unknown,
}

impl CodexLogin {
    pub(super) fn from_status(result: Option<(bool, &str)>) -> Self {
        let Some((success, text)) = result else {
            return Self::Unknown;
        };
        if explicitly_signed_out(text) {
            return Self::SignedOut;
        }
        if !success {
            return Self::Unknown;
        }
        for line in text.lines().map(str::trim) {
            // The CLI can append a masked portion of the key. Never retain that suffix.
            if line == "API key configured" || line.starts_with("API key configured - ") {
                return Self::ApiKeyConfigured;
            }
            if let Some(method) = line.strip_prefix("Logged in using ") {
                let method = method.trim().to_ascii_lowercase();
                if method == "chatgpt" {
                    return Self::ChatGpt;
                }
                if ["api key", "an api key"]
                    .iter()
                    .any(|m| method == *m || method.starts_with(&format!("{m} ")))
                {
                    return Self::ApiKeyConfigured;
                }
                if !method.is_empty() {
                    return Self::SignedIn;
                }
            }
        }
        Self::Unknown
    }

    pub(super) fn status(self) -> ProviderStatus {
        match self {
            Self::ChatGpt | Self::ApiKeyConfigured | Self::SignedIn => ProviderStatus::Ready,
            Self::SignedOut => ProviderStatus::NeedsLogin,
            Self::Unknown | Self::NotRequired => ProviderStatus::UnknownAuth,
        }
    }

    pub(super) fn method(self) -> Option<&'static str> {
        match self {
            Self::ChatGpt => Some("ChatGPT"),
            Self::ApiKeyConfigured => Some("API key"),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CodexGateway {
    OpenAi,
    Custom {
        provider: Option<String>,
        endpoint: Option<String>,
    },
}

pub(super) struct EffectiveConfig {
    pub gateway: CodexGateway,
    pub(super) requires_openai_auth: Option<bool>,
    file_home: Option<PathBuf>,
}

impl EffectiveConfig {
    pub fn account(&self, login: CodexLogin) -> Option<Account> {
        match &self.gateway {
            CodexGateway::Custom { provider, endpoint } => {
                let mut account = Account::new(Billing::Unknown);
                account.official = false;
                account.endpoint = endpoint.clone().or_else(|| provider.clone());
                Some(account)
            }
            CodexGateway::OpenAi => match login {
                CodexLogin::ChatGpt => Some(
                    self.file_home
                        .as_deref()
                        .map(usage::codex_file_account)
                        .unwrap_or_else(|| Account::new(Billing::Unknown)),
                ),
                CodexLogin::ApiKeyConfigured => Some(Account::new(Billing::PayAsYouGo)),
                _ => None,
            },
        }
    }
}

fn official_endpoint(raw: &str) -> bool {
    Url::parse(raw).is_ok_and(|url| {
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.host_str().is_some_and(|host| {
                ["openai.com", "chatgpt.com"]
                    .iter()
                    .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
            })
    })
}

fn public_origin(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.has_host()).then(|| {
        format!(
            "{}://{}",
            url.scheme(),
            &url[Position::BeforeHost..Position::AfterPort]
        )
    })
}

fn effective_source(
    config: &Value,
    reported_home: Option<&str>,
    env: &ShellEnv,
) -> Option<EffectiveConfig> {
    let config = config.as_object()?;
    // An older CLI may expose the base config and the name of a separate profile.
    // Its base provider is insufficient to identify that profile's effective route.
    if config.get("profile").is_some_and(|v| !v.is_null()) {
        return None;
    }
    let selected = match config.get("model_provider") {
        None | Some(Value::Null) => "openai",
        Some(value) => value.as_str().filter(|id| !id.is_empty())?,
    };
    let provider = config.get("model_providers").and_then(|p| p.get(selected));
    let base = config
        .get("openai_base_url")
        .and_then(Value::as_str)
        .or_else(|| env.vars.get("OPENAI_BASE_URL").map(String::as_str));
    let chat = config.get("chatgpt_base_url").and_then(Value::as_str);
    let override_url = [base, chat]
        .into_iter()
        .flatten()
        .find(|s| !s.is_empty() && !official_endpoint(s));
    if selected != "openai" || provider.is_some() || override_url.is_some() {
        let url = provider
            .and_then(|p| p["base_url"].as_str())
            .or_else(|| (selected == "openai").then_some(override_url).flatten());
        let name = selected.len() <= 100
            && selected
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
        let gateway = CodexGateway::Custom {
            provider: (name && selected != "openai" && !usage::looks_secret(selected))
                .then(|| selected.to_owned()),
            endpoint: url.and_then(public_origin),
        };
        let requires_openai_auth = match provider {
            Some(def) if def.is_object() => def.get("requires_openai_auth").map_or(Some(false), Value::as_bool),
            None if selected == "openai" => Some(true),
            _ => None,
        };
        return Some(EffectiveConfig {
            gateway,
            requires_openai_auth,
            file_home: None,
        });
    }

    let file_store = config
        .get("cli_auth_credentials_store")
        .and_then(Value::as_str)
        == Some("file");
    let has_key_override = ["CODEX_API_KEY", "OPENAI_API_KEY"]
        .iter()
        .any(|k| env.vars.get(*k).is_some_and(|v| !v.is_empty()));
    let file_home = if file_store && !has_key_override {
        // Read only our own expected CLI directory after the executable confirms it.
        let expected = env
            .vars
            .get("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| super::home(env).map(|p| p.join(".codex")));
        expected.filter(|p| p.is_absolute() && Some(p.as_path()) == reported_home.map(Path::new))
    } else {
        None
    };
    Some(EffectiveConfig {
        gateway: CodexGateway::OpenAi,
        requires_openai_auth: Some(true),
        file_home,
    })
}

/// Only initialize and read the local effective configuration. Never request an account
/// refresh, quota, model, or thread. Discard the raw config, which may contain secrets.
pub(super) async fn effective_config(exe: &Path, env: &ShellEnv) -> Option<EffectiveConfig> {
    let dir = tempfile::tempdir().ok()?;
    let mut cmd = crate::sandbox::codex_config_command(
        exe,
        dir.path(),
        env.vars.get("HOME").map(String::as_str),
    )
    .ok()?;
    crate::chat::apply_env(&mut cmd, ProviderId::CodexCli, env, &[], None);
    cmd.current_dir(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::proc::isolate(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let _group = crate::proc::Group::with_dir(&child, None);
    let mut input = child.stdin.take()?;
    let mut output = BufReader::new(child.stdout.take()?);
    let read = async {
        let init = rpc_with_limit(
            &mut output,
            &mut input,
            1,
            "initialize",
            json!({"clientInfo":{"name":"tokage-config","version":env!("CARGO_PKG_VERSION")}}),
            65536,
        )
        .await
        .ok()?;
        input
            .write_all(b"{\"method\":\"initialized\",\"params\":{}}\n")
            .await
            .ok()?;
        let result = rpc_with_limit(
            &mut output,
            &mut input,
            2,
            "config/read",
            json!({"includeLayers": false}),
            1024 * 1024,
        )
        .await
        .ok()?;
        effective_source(&result["config"], init["codexHome"].as_str(), env)
    };
    tokio::time::timeout(Duration::from_secs(6), read)
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_comes_from_selected_provider_and_only_discloses_the_public_origin() {
        let env = ShellEnv::default();
        assert!(effective_source(&json!({"profile":"work","model_provider":"openai"}), None, &env).is_none());
        for (id, requires) in [("gateway-a", true), ("gateway-b", false)] {
            let config = json!({
                "model_provider": id, "cli_auth_credentials_store": "file",
                "model_providers": {
                    "gateway-a": {"base_url":"http://user:password@localhost:8001/private?key=value#fragment","requires_openai_auth": true},
                    "gateway-b": {"base_url":"http://127.0.0.1:8002/private","requires_openai_auth": false}
                }
            });
            let source = effective_source(&config, None, &env).unwrap();
            let expected = if requires {
                "http://localhost:8001"
            } else {
                "http://127.0.0.1:8002"
            };
            assert!(
                matches!(&source.gateway, CodexGateway::Custom { provider: Some(name), endpoint: Some(url) } if name == id && url == expected)
            );
            assert_eq!(source.requires_openai_auth, Some(requires));
            for login in [
                CodexLogin::ChatGpt,
                CodexLogin::ApiKeyConfigured,
                CodexLogin::SignedOut,
            ] {
                let account = source.account(login).unwrap();
                assert!(!account.official && account.plan.is_none() && account.usage.is_none());
                assert_eq!(account.billing, Billing::Unknown);
            }
        }
        let unlisted = effective_source(&json!({"model_provider":"other-built-in"}), None, &env).unwrap();
        assert_eq!(unlisted.requires_openai_auth, None);
        for config in [
            json!({"openai_base_url":"https://relay.example.org"}),
            json!({"chatgpt_base_url":"https://chatgpt.com.other.invalid"}),
            json!({"model_providers":{"openai":{"base_url":"http://[::1]:8080/token"}}}),
        ] {
            assert!(matches!(
                effective_source(&config, None, &env).unwrap().gateway,
                CodexGateway::Custom { .. }
            ));
        }
    }

    #[test]
    fn file_plan_requires_the_effective_official_file_store_and_matching_home() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_str().unwrap();
        let env = ShellEnv {
            vars: [("CODEX_HOME".into(), home.to_owned())].into(),
        };
        std::fs::write(dir.path().join("auth.json"), r#"{"auth_mode":"chatgpt","tokens":{"account_id":"a","id_token":"h.eyJodHRwczovL2FwaS5vcGVuYWkuY29tL2F1dGgiOnsiY2hhdGdwdF9hY2NvdW50X2lkIjoiYSIsImNoYXRncHRfcGxhbl90eXBlIjoicGx1cyJ9fQ.s"}}"#).unwrap();
        for (store, reported, expected) in [
            ("file", Some(home), Some("plus")),
            ("file", Some("/another/account"), None),
            ("file", None, None),
            ("keyring", Some(home), None),
            ("auto", Some(home), None),
            ("ephemeral", Some(home), None),
        ] {
            let cfg = json!({"model_provider":"openai","cli_auth_credentials_store":store,"chatgpt_base_url":"https://chatgpt.com/backend-api"});
            let source = effective_source(&cfg, reported, &env).unwrap();
            assert_eq!(
                source.account(CodexLogin::ChatGpt).unwrap().plan.as_deref(),
                expected
            );
            assert!(source
                .account(CodexLogin::ApiKeyConfigured)
                .unwrap()
                .plan
                .is_none());
            assert!(source.account(CodexLogin::Unknown).is_none());
        }
    }
}
