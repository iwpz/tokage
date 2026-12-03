//! Project context directory `.tokage/` (docs/08 §2.3, docs/02 §6).
//!
//! Tokage writes plans into the project instead of relying on each CLI's private folder, and
//! points every CLI at them through `AGENTS.md` (Claude Code reads it via `@AGENTS.md` in
//! `CLAUDE.md`). Layout:
//!
//! ```text
//! .tokage/
//!   context.md                     constraints and task state, shared by all sessions
//!   memory/<title>.md              project memories edited in Settings
//!   skills/<name>/SKILL.md         project skills edited in Settings
//!   plans/<session-id>/            structured plan (planning::storage); write authority
//!   plans/<session-id>.md          legacy single-file plan; read-only fallback / historical writes
//!   plans/history/<session-id>/N.md  earlier single-file versions, N = 1, 2, ...
//! ```
//!
//! Outside `.tokage/` Tokage only touches `AGENTS.md` (its marked block), `CLAUDE.md` (one
//! `@AGENTS.md` line) and, when the user agrees, `.gitignore` (one `.tokage/` line).

use std::{
    fs,
    io,
    path::{Path, PathBuf},
};

pub const DIR: &str = ".tokage";
const BEGIN: &str = "<!-- tokage:begin -->";
const END: &str = "<!-- tokage:end -->";
const CLAUDE_REF: &str = "@AGENTS.md";
const IGNORE_LINE: &str = ".tokage/";

const AGENTS_BLOCK: &str = "## Tokage project context

This project is worked on through Tokage. Shared context lives in `.tokage/`:

- `.tokage/context.md`: constraints and task state. Read it before starting work.
- `.tokage/memory/`: project memories, when present. Read them before starting work.
- `.tokage/skills/<name>/SKILL.md`: project skills, when present. If a skill's description matches the task, read that file and follow it.
- `.tokage/plans/<session-id>.md`: the current plan of each Tokage session. When a prompt names a plan file, follow it.

Do not edit files under `.tokage/` unless asked; Tokage maintains them.";

const CONTEXT_SKELETON: &str = "# Project context

Maintained by Tokage. Constraints and task state shared by all sessions.

## Constraints

## Task state
";

/// Relative path of a session's plan file.
pub fn plan_rel(session_id: &str) -> Result<String, String> {
    let ok = !session_id.is_empty()
        && session_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err(format!("Invalid session id: {session_id}"));
    }
    Ok(format!("{DIR}/plans/{session_id}.md"))
}

/// Whether `.tokage/` exists yet (the first write asks about `.gitignore`).
pub fn exists(root: &Path) -> bool {
    root.join(DIR).is_dir()
}

#[derive(Debug, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedPlan {
    pub path: String,
    /// 1 for the first version.
    pub version: u32,
}

/// Writes a session's plan, keeping the previous one under `plans/history/`. Also makes sure
/// `context.md`, the `AGENTS.md` block and the `CLAUDE.md` reference exist.
///
/// M7b: `planning::storage` under `.tokage/plans/<id>/` is the write authority once that
/// directory holds a plan. This function then refreshes project context and returns that
/// path. It does not write another `.tokage/plans/<id>.md`. The single file remains a
/// read-only load fallback for sessions that never got a structured save.
pub fn save_plan(root: &Path, session_id: &str, title: &str, text: &str) -> Result<SavedPlan, String> {
    let rel = plan_rel(session_id)?;
    if let Some(saved) = structured_plan_authority(root, session_id) {
        ensure_context(root).map_err(|e| format!("Failed to update project context: {e}"))?;
        return Ok(saved);
    }
    let file = root.join(&rel);
    let history = root.join(DIR).join("plans/history").join(session_id);
    let res: io::Result<u32> = (|| {
        fs::create_dir_all(file.parent().unwrap())?;
        let mut version = 1;
        if let Ok(prev) = fs::read_to_string(&file) {
            fs::create_dir_all(&history)?;
            let n = count_versions(&history) + 1;
            fs::write(history.join(format!("{n}.md")), prev)?;
            version = n + 1;
        }
        let title = title.trim().replace('\n', " ");
        let body = format!(
            "<!-- Tokage plan · session {session_id} · version {version} -->\n# {}\n\n{}\n",
            if title.is_empty() { "Plan" } else { &title },
            text.trim()
        );
        fs::write(&file, body)?;
        Ok(version)
    })();
    let version = res.map_err(|e| format!("Failed to write {rel}: {e}"))?;
    ensure_context(root).map_err(|e| format!("Failed to update project context: {e}"))?;
    Ok(SavedPlan { path: rel, version })
}

/// Path later turns should name in prompts: structured plan when present, else legacy `.md`.
pub fn resolve_plan_pointer(root: &Path, session_id: &str) -> Option<String> {
    if let Some(saved) = structured_plan_authority(root, session_id) {
        return Some(saved.path);
    }
    let rel = plan_rel(session_id).ok()?;
    root.join(&rel).is_file().then_some(rel)
}

/// Current structured document, matching `load_persisted_plan_version`: `user_edited/plan.md`
/// when present, otherwise `plan.md`. `None` when structured storage has no plan yet.
fn structured_plan_authority(root: &Path, session_id: &str) -> Option<SavedPlan> {
    let dir = root.join(DIR).join("plans").join(session_id);
    if !dir.is_dir() {
        return None;
    }
    let edited = dir.join("user_edited").join("plan.md");
    let confirmed = dir.join("plan.md");
    let (path, snapshot) = if edited.is_file() {
        (
            format!("{DIR}/plans/{session_id}/user_edited/plan.md"),
            dir.join("user_edited").join("plan.json"),
        )
    } else if confirmed.is_file() {
        (format!("{DIR}/plans/{session_id}/plan.md"), dir.join("plan.json"))
    } else {
        return None;
    };
    let version = fs::read(&snapshot)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| value.get("version")?.as_u64())
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(1);
    Some(SavedPlan { path, version })
}

fn count_versions(dir: &Path) -> u32 {
    fs::read_dir(dir)
        .map(|d| {
            d.filter_map(|e| e.ok())
                .filter_map(|e| e.file_name().to_str()?.strip_suffix(".md")?.parse::<u32>().ok())
                .max()
                .unwrap_or(0)
        })
        .unwrap_or(0)
}

/// Ensures context storage. Main checkouts also receive managed guidance links;
/// git-file checkouts preserve inherited guidance without creating project changes.
pub fn ensure_context(root: &Path) -> io::Result<()> {
    let ctx = root.join(DIR).join("context.md");
    if !ctx.exists() {
        fs::create_dir_all(ctx.parent().unwrap())?;
        fs::write(&ctx, CONTEXT_SKELETON)?;
    }
    // A plan saved in a linked checkout must not manufacture project changes
    // outside `.tokage/`. Task/plan prompts already carry explicit context paths.
    // Leave inherited user guidance untouched; main-checkout onboarding retains
    // the existing managed-link behavior.
    let git_file_checkout = root.ancestors().find_map(|dir| {
        let git = dir.join(".git");
        fs::symlink_metadata(git).ok().map(|meta| meta.is_file())
    }).unwrap_or(false);
    if !git_file_checkout {
        write_if_changed(&root.join("AGENTS.md"), |old| with_block(old.unwrap_or("")))?;
        write_if_changed(&root.join("CLAUDE.md"), |old| with_line(old, CLAUDE_REF))?;
    }
    Ok(())
}

/// Adds `.tokage/` to the project's `.gitignore` (the user agreed). Idempotent.
pub fn add_to_gitignore(root: &Path) -> io::Result<()> {
    write_if_changed(&root.join(".gitignore"), |old| with_line(old, IGNORE_LINE))
}

fn write_if_changed(path: &PathBuf, f: impl FnOnce(Option<&str>) -> String) -> io::Result<()> {
    let old = match fs::read_to_string(path) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let new = f(old.as_deref());
    if old.as_deref() != Some(new.as_str()) {
        fs::write(path, new)?;
    }
    Ok(())
}

/// Replaces the marked Tokage block, or appends one.
fn with_block(old: &str) -> String {
    let block = format!("{BEGIN}\n{AGENTS_BLOCK}\n{END}\n");
    if let (Some(b), Some(e)) = (old.find(BEGIN), old.find(END)) {
        if b < e {
            let tail = old[e + END.len()..].strip_prefix('\n').unwrap_or(&old[e + END.len()..]);
            return format!("{}{block}{tail}", &old[..b]);
        }
    }
    if old.trim().is_empty() {
        return format!("# AGENTS.md\n\n{block}");
    }
    format!("{}\n\n{block}", old.trim_end())
}

/// Appends `line` unless some line already equals it.
fn with_line(old: Option<&str>, line: &str) -> String {
    let old = old.unwrap_or("");
    if old.lines().any(|l| l.trim() == line) {
        return old.to_string();
    }
    if old.is_empty() {
        return format!("{line}\n");
    }
    let sep = if old.ends_with('\n') { "" } else { "\n" };
    format!("{old}{sep}{line}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_versions() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        assert!(!exists(r));
        let a = save_plan(r, "s-1", "Login", "v1").unwrap();
        assert_eq!(a, SavedPlan { path: ".tokage/plans/s-1.md".into(), version: 1 });
        let b = save_plan(r, "s-1", "Login", "v2").unwrap();
        assert_eq!(b.version, 2);
        let cur = fs::read_to_string(r.join(&b.path)).unwrap();
        assert!(cur.contains("# Login") && cur.contains("v2"));
        let old = fs::read_to_string(r.join(".tokage/plans/history/s-1/1.md")).unwrap();
        assert!(old.contains("v1"));
        assert_eq!(save_plan(r, "s-1", "", "v3").unwrap().version, 3);
        assert!(r.join(".tokage/context.md").exists());
        assert!(save_plan(r, "../x", "", "").is_err());
    }

    #[test]
    fn structured_plan_is_not_dual_written() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        let dir = r.join(".tokage/plans/s-1");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plan.md"), "# Spec\n\nGoal: Keep\n").unwrap();
        fs::write(dir.join("plan.json"), r#"{"version":4}"#).unwrap();
        let single = r.join(".tokage/plans/s-1.md");
        fs::write(&single, "old single\n").unwrap();

        let saved = save_plan(r, "s-1", "Login", "new reply that must not land").unwrap();
        assert_eq!(saved.path, ".tokage/plans/s-1/plan.md");
        assert_eq!(saved.version, 4);
        assert_eq!(fs::read_to_string(&single).unwrap(), "old single\n");
        assert!(!r.join(".tokage/plans/history/s-1").exists());
        assert_eq!(fs::read_to_string(dir.join("plan.md")).unwrap(), "# Spec\n\nGoal: Keep\n");
        assert!(r.join(".tokage/context.md").exists());
    }

    #[test]
    fn user_edited_plan_is_the_returned_path() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        let edited = r.join(".tokage/plans/s-1/user_edited");
        fs::create_dir_all(&edited).unwrap();
        fs::write(edited.join("plan.md"), "# Spec\n\nGoal: Draft\n").unwrap();
        fs::write(r.join(".tokage/plans/s-1/plan.md"), "# Spec\n\nGoal: Confirmed\n").unwrap();
        fs::write(edited.join("plan.json"), r#"{"version":2}"#).unwrap();

        let saved = save_plan(r, "s-1", "Login", "ignored").unwrap();
        assert_eq!(saved.path, ".tokage/plans/s-1/user_edited/plan.md");
        assert_eq!(saved.version, 2);
        assert!(!r.join(".tokage/plans/s-1.md").exists());
    }

    #[test]
    fn incomplete_structured_dir_still_writes_single_file() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        fs::create_dir_all(r.join(".tokage/plans/s-1")).unwrap();
        let saved = save_plan(r, "s-1", "Login", "draft").unwrap();
        assert_eq!(saved.path, ".tokage/plans/s-1.md");
        assert!(r.join(".tokage/plans/s-1.md").is_file());
    }

    #[test]
    fn resolve_plan_pointer_prefers_structured_then_legacy_file() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        assert_eq!(resolve_plan_pointer(r, "s-1"), None);
        fs::create_dir_all(r.join(".tokage/plans")).unwrap();
        fs::write(r.join(".tokage/plans/s-1.md"), "legacy\n").unwrap();
        assert_eq!(resolve_plan_pointer(r, "s-1").as_deref(), Some(".tokage/plans/s-1.md"));
        let dir = r.join(".tokage/plans/s-1");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plan.md"), "# Spec\n").unwrap();
        fs::write(dir.join("plan.json"), r#"{"version":1}"#).unwrap();
        assert_eq!(resolve_plan_pointer(r, "s-1").as_deref(), Some(".tokage/plans/s-1/plan.md"));
    }

    #[test]
    fn agents_and_claude_files() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        fs::write(r.join("AGENTS.md"), "# Rules\n\nUse tabs.\n").unwrap();
        fs::write(r.join("CLAUDE.md"), "Be brief.").unwrap();
        ensure_context(r).unwrap();
        ensure_context(r).unwrap();
        let agents = fs::read_to_string(r.join("AGENTS.md")).unwrap();
        assert!(agents.starts_with("# Rules\n\nUse tabs.\n\n<!-- tokage:begin -->"));
        assert!(agents.contains(".tokage/memory/") && agents.contains(".tokage/skills/<name>/SKILL.md"));
        assert_eq!(agents.matches(BEGIN).count(), 1);
        assert_eq!(fs::read_to_string(r.join("CLAUDE.md")).unwrap(), "Be brief.\n@AGENTS.md\n");
        // A stale block is replaced in place; text after it stays.
        fs::write(r.join("AGENTS.md"), format!("A\n{BEGIN}\nold\n{END}\nB\n")).unwrap();
        ensure_context(r).unwrap();
        let agents = fs::read_to_string(r.join("AGENTS.md")).unwrap();
        assert!(!agents.contains("old") && agents.starts_with("A\n") && agents.ends_with("{END}\nB\n".replace("{END}", END).as_str()));
    }


    #[test]
    fn linked_checkout_plan_save_preserves_clean_target_and_user_guidance() {
        use std::process::Command;
        let d = tempfile::tempdir().unwrap();
        let repo = d.path().join("repo");
        let wt = d.path().join("worktree");
        fs::create_dir(&repo).unwrap();
        let git = |cwd: &Path, args: &[&str]| {
            let output = Command::new("git").arg("-C").arg(cwd).args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8(output.stdout).unwrap()
        };
        git(&repo, &["init", "-b", "main"]);
        let hooks = d.path().join("empty-hooks");
        fs::create_dir(&hooks).unwrap();
        git(&repo, &["config", "core.hooksPath", hooks.to_str().unwrap()]);
        fs::write(repo.join(".gitignore"), ".tokage/\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline"]);
        git(&repo, &["worktree", "add", "-b", "session", wt.to_str().unwrap()]);
        save_plan(&wt, "s1", "Feature", "# Spec\nA plan").unwrap();
        assert!(!wt.join("AGENTS.md").exists());
        assert!(!wt.join("CLAUDE.md").exists());
        assert!(git(&wt, &["status", "--porcelain"]).is_empty());
        fs::write(wt.join("AGENTS.md"), "User rules\n").unwrap();
        fs::write(wt.join("CLAUDE.md"), "User Claude rules\n").unwrap();
        let before = git(&wt, &["status", "--porcelain"]);
        let subdir = wt.join("nested");
        fs::create_dir(&subdir).unwrap();
        save_plan(&subdir, "s2", "Nested feature", "Plan").unwrap();
        ensure_context(&wt).unwrap();
        assert_eq!(fs::read_to_string(wt.join("AGENTS.md")).unwrap(), "User rules\n");
        assert_eq!(fs::read_to_string(wt.join("CLAUDE.md")).unwrap(), "User Claude rules\n");
        assert_eq!(git(&wt, &["status", "--porcelain"]), before);
    }

    #[test]
    fn gitignore_line() {
        let d = tempfile::tempdir().unwrap();
        add_to_gitignore(d.path()).unwrap();
        fs::write(d.path().join(".gitignore"), "node_modules").unwrap();
        add_to_gitignore(d.path()).unwrap();
        add_to_gitignore(d.path()).unwrap();
        assert_eq!(fs::read_to_string(d.path().join(".gitignore")).unwrap(), "node_modules\n.tokage/\n");
    }
}
