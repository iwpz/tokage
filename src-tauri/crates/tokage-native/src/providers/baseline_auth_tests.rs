//! Isolated login / logout / expired-output probes. Never replaces real keys or
//! signs the installed CLI out. Scripts run through the production auth sandbox.
use super::*;

#[cfg(unix)]
#[tokio::test]
async fn codex_login_status_does_not_reuse_an_old_identity_on_probe_failure() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("codex");
    std::fs::write(&exe, r#"#!/bin/sh
[ "$*" = "login status" ] || exit 2
cat "$HOME/auth-output"
exit "$(cat "$HOME/auth-exit")"
"#).unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
    let env = ShellEnv { vars: [
        ("HOME".into(), dir.path().display().to_string()),
        ("PATH".into(), "/usr/bin:/bin".into()),
    ].into() };
    for (output, code, login) in [
        ("Logged in using ChatGPT", 0, CodexLogin::ChatGpt),
        ("Not logged in", 1, CodexLogin::SignedOut),
        ("Logged in using ChatGPT\nOAuth token revoked", 0, CodexLogin::SignedOut),
        ("invalid JSON / no positive identity", 0, CodexLogin::Unknown),
        ("Logged in using ChatGPT", 1, CodexLogin::Unknown),
        ("Error: --profile only applies to runtime commands", 1, CodexLogin::Unknown),
        ("API key configured - synthetic***suffix\nAuthentication is checked when you send a request.", 0, CodexLogin::ApiKeyConfigured),
        ("Logged in using an API key - synthetic***suffix", 0, CodexLogin::ApiKeyConfigured),
        ("Logged in using ChatGPT", 0, CodexLogin::ChatGpt),
    ] {
        std::fs::write(dir.path().join("auth-output"), output).unwrap();
        std::fs::write(dir.path().join("auth-exit"), code.to_string()).unwrap();
        let probe = probe_codex(&exe, &env).await;
        let expected = match login {
            CodexLogin::SignedOut | CodexLogin::Unknown => ProviderStatus::UnknownAuth,
            _ => ProviderStatus::Ready,
        };
        assert_eq!(probe.status, Some(expected));
        assert_eq!(probe.codex_source.unwrap().login, login);
        assert_eq!(probe.auth_method.as_deref(), login.method());
        assert!(probe.account.is_none(), "the executable supplied no routing proof");
        assert!(!probe.guidance.iter().any(|g| matches!(g.code, GuidanceCode::Login)));
        assert_eq!(probe.guidance.iter().any(|g| matches!(g.code, GuidanceCode::VerifyLogin)), expected == ProviderStatus::UnknownAuth);
    }
}

#[test]
fn expired_evidence_overrides_positive_login_text() {
    assert!(!status_confirms_login(ProviderId::CodexCli, true, "Logged in using ChatGPT\nOAuth token revoked"));
    assert!(!status_confirms_login(ProviderId::CodexCli, true, "Logged in using ChatGPT\nToken expired"));
}

#[cfg(unix)]
#[tokio::test]
async fn claude_login_detection_follows_cli_status_even_with_unreadable_credentials() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join(".claude");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(root.join(".credentials.json")).unwrap();
    let exe = dir.path().join("claude");
    std::fs::write(&exe, "#!/bin/sh\n[ \"$*\" = 'auth status' ] || exit 2\ncat \"$HOME/auth-output\"\nexit $(cat \"$HOME/auth-exit\")\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
    let env = ShellEnv { vars: [
        ("HOME".into(), dir.path().to_string_lossy().into_owned()),
        ("PATH".into(), "/usr/bin:/bin".into()),
    ].into() };
    let ready = r#"{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}"#;
    for (output, code, expected) in [
        (ready, 0, ProviderStatus::Ready),
        (r#"{"loggedIn":false,"authMethod":"none"}"#, 1, ProviderStatus::NeedsLogin),
        ("OAuth token revoked", 1, ProviderStatus::NeedsLogin),
        ("unrecognized output", 0, ProviderStatus::UnknownAuth),
        (ready, 1, ProviderStatus::UnknownAuth),
        (ready, 0, ProviderStatus::Ready),
    ] {
        std::fs::write(dir.path().join("auth-output"), output).unwrap();
        std::fs::write(dir.path().join("auth-exit"), code.to_string()).unwrap();
        let p = probe_claude(&exe, &env).await;
        assert_eq!(p.status, Some(expected));
        if expected == ProviderStatus::Ready {
            assert_eq!(p.account.unwrap().plan.as_deref(), Some("pro"));
        } else {
            assert!(p.account.is_none());
        }
    }
}
