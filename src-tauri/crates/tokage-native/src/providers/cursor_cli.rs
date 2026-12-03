//! Cursor's date-versioned agent and the unified Grok distribution share a wire format.
//! The standalone Grok CLI and unrelated programs named `agent` do not own that adapter.
use super::{has_env, ProviderId, ShellEnv};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Family {
    Legacy,
    Unified,
    Standalone,
}

impl Family {
    pub(crate) fn process_id(self) -> ProviderId {
        match self {
            Self::Legacy => ProviderId::CursorCli,
            _ => ProviderId::GrokCli,
        }
    }

    pub(crate) fn key(self, env: &ShellEnv) -> Option<&'static str> {
        if self == Self::Unified && has_env(env, "XAI_API_KEY") {
            Some("XAI_API_KEY")
        } else {
            has_env(env, "CURSOR_API_KEY").then_some("CURSOR_API_KEY")
        }
    }
}

#[derive(Clone)]
pub(crate) struct Release {
    pub family: Family,
    pub version: String,
}

fn parse(banner: &str) -> Option<Release> {
    use regex::Regex;
    use std::sync::OnceLock;
    static LEGACY: OnceLock<Regex> = OnceLock::new();
    static GROK: OnceLock<Regex> = OnceLock::new();
    let date = LEGACY.get_or_init(|| Regex::new(r"^(?:(?:cursor-agent|agent) )?(20[0-9]{2}\.(?:0?[1-9]|1[012])\.(?:0?[1-9]|[12][0-9]|3[01])(?:-[[:alnum:].-]+)?)$").unwrap());
    let grok = GROK.get_or_init(|| {
        Regex::new(r"^grok ([0-9]+\.[0-9]+\.[0-9]+(?:[-+][[:alnum:].-]+)?)(?:\s|$)").unwrap()
    });
    banner.lines().map(str::trim).find_map(|line| {
        if let Some(m) = date.captures(line) {
            return Some(Release {
                family: Family::Legacy,
                version: m[1].into(),
            });
        }
        let m = grok.captures(line)?;
        let family = if line.split_whitespace().any(|w| w == "[unified]") {
            Family::Unified
        } else {
            Family::Standalone
        };
        Some(Release {
            family,
            version: m[1].into(),
        })
    })
}

pub(crate) async fn identify(exe: &Path, env: &ShellEnv) -> Option<Release> {
    // Generic aliases can belong to other products. A version lookup needs no API keys.
    let clean = ShellEnv {
        vars: crate::chat::child_env::assemble_gate_env(env, &[]),
    };
    let (ok, banner) = super::run(exe, &["--version"], &clean, 8).await?;
    ok.then(|| parse(&banner)).flatten()
}

pub(crate) struct Selected {
    pub exe: PathBuf,
    pub name: &'static str,
    pub release: Release,
}

pub(crate) async fn select(
    id: ProviderId,
    env: &ShellEnv,
    custom: Option<&str>,
) -> Option<Selected> {
    let names = if id == ProviderId::GrokCli {
        &["grok"][..]
    } else {
        &["grok", "cursor-agent", "agent"][..]
    };
    let cwd = std::env::current_dir().ok()?;
    let mut paths = Vec::new();
    if let Some(path) = custom {
        let exe = PathBuf::from(path);
        if !exe.is_file() {
            return None;
        }
        let name = names
            .iter()
            .copied()
            .find(|n| exe.file_stem().is_some_and(|s| s == *n));
        paths.push((exe, name));
    } else {
        for &name in names {
            if let Ok(candidates) = which::which_in_all(name, env.path(), &cwd) {
                paths.extend(candidates.map(|exe| (exe, Some(name))));
            }
        }
    }
    let mut checked = HashMap::new();
    let mut legacy = None;
    for (exe, name) in paths {
        let target = exe.canonicalize().unwrap_or_else(|_| exe.clone());
        let release = match checked.get(&target) {
            Some(cached) => Clone::clone(cached),
            None => {
                let r = identify(&exe, env).await;
                checked.insert(target, r.clone());
                r
            }
        };
        let Some(release) = release else {
            continue;
        };
        let family = release.family;
        let selected = Selected {
            exe,
            name: name.unwrap_or(if family == Family::Legacy {
                "cursor-agent"
            } else {
                "grok"
            }),
            release,
        };
        match (id, family) {
            (ProviderId::CursorCli, Family::Unified)
            | (ProviderId::GrokCli, Family::Standalone) => return Some(selected),
            (ProviderId::CursorCli, Family::Legacy) if legacy.is_none() => legacy = Some(selected),
            _ => (),
        }
    }
    legacy
}

pub(crate) const UNIFIED_VERSIONS: crate::chat::adapter::VersionRange =
    crate::chat::adapter::VersionRange {
        min: "2.0.9",
        below: Some("3"),
    };

pub(crate) fn models(text: &str) -> Vec<super::ModelInfo> {
    let Some((_, rows)) = text.split_once("Available models:") else {
        return Vec::new();
    };
    let mut models = Vec::new();
    for row in rows.lines().map(str::trim) {
        let Some(item) = row.strip_prefix("- ").or_else(|| row.strip_prefix("* ")) else {
            continue;
        };
        let Some(id) = item.split_whitespace().next() else {
            continue;
        };
        if id == "default" || models.iter().any(|m: &super::ModelInfo| m.id == id) {
            continue;
        }
        models.push(super::ModelInfo {
            id: id.into(),
            name: id.into(),
        });
    }
    models
}

pub(crate) fn grok_home(env: &ShellEnv) -> Option<PathBuf> {
    env.vars
        .get("GROK_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| super::home(env).map(|h| h.join(".grok")))
}

pub(crate) async fn process_for(id: ProviderId, exe: &Path, env: &ShellEnv) -> ProviderId {
    if id == ProviderId::CursorCli
        && identify(exe, env)
            .await
            .is_some_and(|r| r.family == Family::Unified)
    {
        ProviderId::GrokCli
    } else {
        id
    }
}

/// Pre-migration Tokage builds persisted raw unified session IDs. Accept those
/// when this Grok installation actually has their native session metadata.
pub(crate) fn resume_id<'a>(family: Family, id: &'a str, env: &ShellEnv) -> Option<&'a str> {
    if id.trim().is_empty() {
        return None;
    }
    if let Some(native) = id.strip_prefix("grok:") {
        return (family == Family::Unified && valid_id(native)).then_some(native);
    }
    if family == Family::Legacy {
        return Some(id);
    }
    (valid_id(id)
        && grok_home(env)?
            .join("agent-host/sessions")
            .join(id)
            .join("meta.json")
            .is_file())
    .then_some(id)
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{detect_one, ProviderStatus};

    #[test]
    fn distribution_identity_precedes_version_range() {
        for (banner, family) in [
            ("2026.11.22-e9042b2", Family::Legacy),
            (
                "grok 2.0.9 (abc, public 1.0.100) [unified]",
                Family::Unified,
            ),
            ("grok 1.0.100", Family::Standalone),
            ("grok 2.0.9", Family::Standalone),
        ] {
            assert_eq!(parse(banner).unwrap().family, family);
        }
        for unrelated in ["Acme agent 2.0.9", "agent 1.2.3", "unknown"] {
            assert!(parse(unrelated).is_none());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn mixed_and_pinned_installations_keep_auth_and_history_in_the_selected_family() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let legacy = d.path().join("cursor-agent");
        let new = d.path().join("agent");
        let stock = d.path().join("grok");
        let stub = |path: &Path, banner: &str| {
            let script=format!("#!/bin/sh\ncase \"$1\" in\n--version) echo '{banner}';;\nstatus) echo '{{\"isAuthenticated\":true,\"status\":\"authenticated\",\"userInfo\":{{\"email\":\"u@test.invalid\"}}}}';;\nabout) echo '{{\"subscriptionTier\":\"Pro\"}}';;\nmodels) printf 'Available models:\\n  - grok-build\\n';;\nesac\n");
            std::fs::write(path, script).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        stub(&legacy, "2026.11.22-e9042b2");
        stub(&new, "grok 2.0.9 (public 1.0.100) [unified]");
        stub(&stock, "grok 1.0.100");
        let mut env = ShellEnv {
            vars: [
                ("PATH".into(), d.path().display().to_string()),
                ("HOME".into(), d.path().display().to_string()),
                ("XAI_API_KEY".into(), "test-key".into()),
            ]
            .into(),
        };
        let selected = detect_one(&env, ProviderId::CursorCli, None).await.unwrap();
        assert_eq!(selected.path.as_deref(), new.to_str());
        assert_eq!(selected.status, ProviderStatus::Ready);
        assert_eq!(selected.auth_method.as_deref(), Some("XAI_API_KEY"));
        assert!(selected.account.as_ref().unwrap().plan.is_none());
        assert_eq!(selected.adapter.as_ref().unwrap().tested, "2.0.9");
        let line = crate::chat::adapter::cursor_terminal_resume(
            &selected,
            "grok:one",
            "/my project",
            &env,
        )
        .unwrap();
        assert!(line.contains(new.to_str().unwrap()) && line.ends_with("--resume one"));
        let pinned = detect_one(&env, ProviderId::CursorCli, legacy.to_str())
            .await
            .unwrap();
        assert_eq!(pinned.auth_method.as_deref(), Some("u@test.invalid"));
        assert_eq!(pinned.account.unwrap().plan.as_deref(), Some("Pro"));
        assert_eq!(
            detect_one(&env, ProviderId::CursorCli, stock.to_str())
                .await
                .unwrap()
                .status,
            ProviderStatus::Degraded
        );
        assert_eq!(
            select(ProviderId::GrokCli, &env, None).await.unwrap().exe,
            stock
        );
        std::fs::remove_file(&stock).unwrap();
        std::fs::rename(&new, &stock).unwrap();
        std::fs::remove_file(&legacy).unwrap();
        assert!(select(ProviderId::GrokCli, &env, None).await.is_none());
        assert_eq!(
            super::super::usage_executable(ProviderId::CursorCli, &env, None)
                .await
                .unwrap(),
            stock
        );
        let first = d.path().join("standalone-bin");
        std::fs::create_dir(&first).unwrap();
        stub(&first.join("grok"), "grok 1.0.100");
        std::os::unix::fs::symlink("grok", first.join("agent")).unwrap();
        env.vars.insert(
            "PATH".into(),
            std::env::join_paths([first.as_path(), d.path()])
                .unwrap()
                .into_string()
                .unwrap(),
        );
        assert_eq!(
            select(ProviderId::CursorCli, &env, None).await.unwrap().exe,
            stock
        );
        assert_eq!(
            select(ProviderId::GrokCli, &env, None).await.unwrap().exe,
            first.join("grok")
        );
    }
}
