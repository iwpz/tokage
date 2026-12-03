//! Tokage memory and skills.
//!
//! Project files live in `<checkout>/.tokage/` and `AGENTS.md` tells every CLI to read them.
//! Global files live in the user profile (`.tokage` under the home directory on every OS,
//! which is `%USERPROFILE%\.tokage` on Windows). CLIs do not read that directory, so its
//! text is injected into the turn prompt.

use std::{fs, path::{Path, PathBuf}};

use serde::Serialize;

use crate::env::ShellEnv;

const MEMORY: &str = "memory";
const SKILLS: &str = "skills";
const INJECTION_BUDGET: usize = 16_000;
const ENTRY_BUDGET: usize = 4_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    Global,
    Project,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Memory,
    Skill,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuidanceEntry {
    pub id: String,
    pub kind: &'static str,
    pub title: String,
    pub description: String,
    pub body: String,
}

pub fn profile_dir(env: &ShellEnv) -> Result<PathBuf, String> {
    let home = env
        .vars
        .get("USERPROFILE")
        .filter(|value| !value.is_empty())
        .or_else(|| env.vars.get("HOME").filter(|value| !value.is_empty()))
        .ok_or("Home directory is not set")?;
    Ok(PathBuf::from(home).join(".tokage"))
}

pub fn parse_scope(scope: &str) -> Result<Scope, String> {
    match scope {
        "global" => Ok(Scope::Global),
        "project" => Ok(Scope::Project),
        _ => Err("Unknown guidance scope".into()),
    }
}

pub fn parse_kind(kind: &str) -> Result<Kind, String> {
    match kind {
        "memory" => Ok(Kind::Memory),
        "skill" => Ok(Kind::Skill),
        _ => Err("Unknown guidance kind".into()),
    }
}

fn scope_root(env: &ShellEnv, scope: Scope, cwd: Option<&Path>) -> Result<PathBuf, String> {
    match scope {
        Scope::Global => profile_dir(env),
        Scope::Project => {
            let cwd = cwd.filter(|path| path.is_dir()).ok_or("Open a project before editing its memory")?;
            Ok(cwd.join(".tokage"))
        }
    }
}

pub fn list(env: &ShellEnv, scope: Scope, cwd: Option<&Path>, kind: Kind) -> Result<Vec<GuidanceEntry>, String> {
    let root = scope_root(env, scope, cwd)?;
    let dir = root.join(kind.dir());
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut entries = Vec::new();
    for item in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let path = item.path();
        let Some(id) = kind.id_of(&path) else { continue };
        if !valid_id(&id) {
            continue;
        }
        let file = kind.file(&root, &id);
        if let Ok(text) = fs::read_to_string(&file) {
            entries.push(entry(kind, id, &text));
        }
    }
    entries.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()).then(a.id.cmp(&b.id)));
    Ok(entries)
}

pub fn save(
    env: &ShellEnv,
    scope: Scope,
    cwd: Option<&Path>,
    kind: Kind,
    previous_id: Option<&str>,
    title: &str,
    description: &str,
    body: &str,
) -> Result<GuidanceEntry, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err(match kind {
            Kind::Memory => "A memory needs a title".into(),
            Kind::Skill => "A skill needs a name".into(),
        });
    }
    let description = description.trim();
    if kind == Kind::Skill && description.is_empty() {
        return Err("A skill needs a description".into());
    }
    let root = scope_root(env, scope, cwd)?;
    fs::create_dir_all(root.join(kind.dir())).map_err(|e| e.to_string())?;
    let root = contained_root(&root)?;
    let id = match (kind, previous_id.map(str::trim).filter(|id| !id.is_empty())) {
        (Kind::Memory, Some(id)) => {
            valid_id(id).then(|| id.to_string()).ok_or("Invalid memory id")?
        }
        (_, previous) => unique_id(&root, kind, &slug(title), previous)?,
    };
    let path = kind.file(&root, &id);
    ensure_parent(&root, &path)?;
    let text = render(kind, title, description, body);
    atomic_write(&path, &text)?;
    if let Some(previous) = previous_id.map(str::trim).filter(|previous| !previous.is_empty() && *previous != id) {
        if valid_id(previous) {
            let old = kind.file(&root, previous);
            if old != path {
                remove_entry(kind, &root, previous)?;
            }
        }
    }
    Ok(entry(kind, id, &text))
}

pub fn delete(env: &ShellEnv, scope: Scope, cwd: Option<&Path>, kind: Kind, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Invalid id".into());
    }
    let root = contained_root(&scope_root(env, scope, cwd)?)?;
    remove_entry(kind, &root, id)
}

/// Text prepended to a turn. Empty when this profile and checkout have no guidance.
pub fn injection(env: &ShellEnv, cwd: &Path) -> String {
    let mut parts = Vec::new();
    if let Ok(memories) = list(env, Scope::Global, None, Kind::Memory) {
        if !memories.is_empty() {
            let mut block = String::from("Tokage global memory applies in every project:");
            for item in memories {
                block.push_str("\n\n## ");
                block.push_str(&item.title);
                push_clipped(&mut block, &item.body);
            }
            parts.push(block);
        }
    }
    if let Ok(skills) = list(env, Scope::Global, None, Kind::Skill) {
        if !skills.is_empty() {
            let mut block = String::from(
                "Tokage skills you may use. When a skill's description matches the task, follow its instructions.",
            );
            for item in skills {
                block.push_str("\n\n## ");
                block.push_str(&item.title);
                if !item.description.is_empty() {
                    block.push_str("\n");
                    block.push_str(&item.description);
                }
                push_clipped(&mut block, &item.body);
            }
            parts.push(block);
        }
    }
    let project_has_guidance = cwd.is_dir()
        && (list(env, Scope::Project, Some(cwd), Kind::Memory).ok().is_some_and(|items| !items.is_empty())
            || list(env, Scope::Project, Some(cwd), Kind::Skill).ok().is_some_and(|items| !items.is_empty()));
    if project_has_guidance {
        parts.push(
            "Project memories and skills for this checkout are in `.tokage/memory/` and `.tokage/skills/`. Read a file there when it matches the task. Follow those files."
                .into(),
        );
    }
    let mut out = String::new();
    for part in parts {
        let next = if out.is_empty() { part } else { format!("{out}\n\n{part}") };
        if next.chars().count() > INJECTION_BUDGET {
            if !out.is_empty() {
                out.push_str("\n\n(Further Tokage guidance was omitted for length.)");
            }
            break;
        }
        out = next;
    }
    out
}

fn push_clipped(block: &mut String, body: &str) {
    let body = body.trim();
    if body.is_empty() {
        return;
    }
    block.push_str("\n\n");
    let count = body.chars().count();
    if count <= ENTRY_BUDGET {
        block.push_str(body);
    } else {
        let clipped: String = body.chars().take(ENTRY_BUDGET).collect();
        block.push_str(clipped.trim_end());
        block.push_str("\n…");
    }
}

impl Kind {
    fn dir(self) -> &'static str {
        match self {
            Kind::Memory => MEMORY,
            Kind::Skill => SKILLS,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Kind::Memory => "memory",
            Kind::Skill => "skill",
        }
    }

    fn file(self, root: &Path, id: &str) -> PathBuf {
        match self {
            Kind::Memory => root.join(MEMORY).join(format!("{id}.md")),
            Kind::Skill => root.join(SKILLS).join(id).join("SKILL.md"),
        }
    }

    fn id_of(self, path: &Path) -> Option<String> {
        match self {
            Kind::Memory => path.file_stem().and_then(|s| s.to_str()).filter(|_| path.extension().is_some_and(|e| e == "md")).map(str::to_string),
            Kind::Skill => path.file_name().and_then(|s| s.to_str()).map(str::to_string).filter(|_| path.join("SKILL.md").is_file()),
        }
    }
}

fn entry(kind: Kind, id: String, text: &str) -> GuidanceEntry {
    let (meta, body) = split_frontmatter(text);
    let title = meta_value(&meta, if kind == Kind::Skill { "name" } else { "title" })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| id.clone());
    GuidanceEntry {
        id,
        kind: kind.as_str(),
        title,
        description: meta_value(&meta, "description").unwrap_or_default(),
        body,
    }
}

fn render(kind: Kind, title: &str, description: &str, body: &str) -> String {
    let key = if kind == Kind::Skill { "name" } else { "title" };
    let mut text = format!("---\n{key}: {}\n", yaml_string(title));
    if kind == Kind::Skill || !description.trim().is_empty() {
        text.push_str(&format!("description: {}\n", yaml_string(description.trim())));
    }
    text.push_str("---\n");
    let body = body.trim();
    if !body.is_empty() {
        text.push('\n');
        text.push_str(body);
        text.push('\n');
    }
    text
}

fn yaml_string(value: &str) -> String {
    if value.chars().any(|c| c.is_whitespace() || matches!(c, ':' | '#' | '"' | '\'' | '{' | '}' | '[' | ']' | '&' | '*' | '!' | '|' | '>' | '%' | '@' | '`'))
        || value.is_empty()
    {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n"))
    } else {
        value.to_string()
    }
}

fn split_frontmatter(text: &str) -> (Vec<(String, String)>, String) {
    let Some(rest) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else {
        return (vec![], text.trim().to_string());
    };
    let Some((head, body)) = rest.split_once("\n---") else {
        return (vec![], text.trim().to_string());
    };
    let meta = head
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            Some((key.trim().to_string(), unquote(value.trim())))
        })
        .collect();
    (meta, body.trim().trim_start_matches('\n').to_string())
}

fn meta_value(meta: &[(String, String)], key: &str) -> Option<String> {
    meta.iter().find(|(name, _)| name == key).map(|(_, value)| value.clone())
}

fn unquote(value: &str) -> String {
    let quoted = value.strip_prefix('"').and_then(|v| v.strip_suffix('"'));
    quoted
        .map(|v| v.replace("\\n", "\n").replace("\\\"", "\"").replace("\\\\", "\\"))
        .unwrap_or_else(|| value.to_string())
}

fn slug(title: &str) -> String {
    let mut out = String::new();
    for c in title.trim().chars() {
        if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' ) || c.is_control() {
            continue;
        }
        if out.chars().count() >= 80 {
            break;
        }
        out.push(c);
    }
    let out = out.trim().trim_matches('.').trim().to_string();
    if out.is_empty() { "note".into() } else { out }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && id.chars().count() <= 80
        && !id.ends_with('.')
        && !id.ends_with(' ')
        && id.chars().all(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
}

fn unique_id(root: &Path, kind: Kind, base: &str, previous: Option<&str>) -> Result<String, String> {
    if let Some(previous) = previous {
        if !valid_id(previous) {
            return Err("Invalid id".into());
        }
        if kind == Kind::Memory {
            return Ok(previous.to_string());
        }
    }
    let mut candidate = base.to_string();
    let mut n = 2u32;
    loop {
        if !valid_id(&candidate) {
            return Err("Invalid name".into());
        }
        let path = kind.file(root, &candidate);
        if !path.exists() || previous == Some(candidate.as_str()) {
            return Ok(candidate);
        }
        candidate = format!("{base}-{n}");
        n += 1;
        if n > 100 {
            return Err("Could not choose a free name".into());
        }
    }
}

fn contained_root(root: &Path) -> Result<PathBuf, String> {
    if root.exists() {
        root.canonicalize().map_err(|e| e.to_string())
    } else {
        Ok(root.to_path_buf())
    }
}

fn ensure_parent(root: &Path, file: &Path) -> Result<(), String> {
    let parent = file.parent().ok_or("Invalid guidance path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let parent = parent.canonicalize().map_err(|e| e.to_string())?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    if parent.starts_with(&root) {
        Ok(())
    } else {
        Err("Guidance path escapes its directory".into())
    }
}

fn atomic_write(path: &Path, text: &str) -> Result<(), String> {
    let tmp = path.with_extension("md.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn remove_entry(kind: Kind, root: &Path, id: &str) -> Result<(), String> {
    let path = kind.file(root, id);
    if !path.exists() {
        return Ok(());
    }
    let canon = path.canonicalize().map_err(|e| e.to_string())?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    if !canon.starts_with(&root) {
        return Err("Guidance path escapes its directory".into());
    }
    match kind {
        Kind::Memory => fs::remove_file(&canon).map_err(|e| e.to_string()),
        Kind::Skill => fs::remove_dir_all(canon.parent().unwrap_or(&canon)).map_err(|e| e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_at(home: &Path) -> ShellEnv {
        ShellEnv { vars: [("HOME".into(), home.display().to_string())].into() }
    }

    #[test]
    fn windows_profile_uses_userprofile_before_home() {
        let env = ShellEnv {
            vars: [
                ("HOME".into(), "/home/from-shell".into()),
                ("USERPROFILE".into(), "C:\\Users\\dev".into()),
            ]
            .into(),
        };
        assert_eq!(
            profile_dir(&env).unwrap(),
            PathBuf::from("C:\\Users\\dev").join(".tokage")
        );
    }

    #[test]
    fn global_memory_is_injected_and_project_files_stay_a_pointer() {
        let home = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let env = env_at(home.path());
        save(&env, Scope::Global, None, Kind::Memory, None, "Prefer small commits", "", "Keep each commit to one change.").unwrap();
        save(&env, Scope::Global, None, Kind::Skill, None, "review-diff", "Review a local diff", "Read the diff before commenting.").unwrap();
        save(&env, Scope::Project, Some(project.path()), Kind::Memory, None, "仓库约定", "", "用中文写提交说明。").unwrap();
        let text = injection(&env, project.path());
        assert!(text.contains("Prefer small commits"));
        assert!(text.contains("Keep each commit to one change."));
        assert!(text.contains("review-diff"));
        assert!(text.contains("Review a local diff"));
        assert!(text.contains("Read the diff before commenting."));
        assert!(!text.contains("用中文写提交说明"));
        assert!(text.contains(".tokage/memory/"));
        assert!(injection(&env_at(tempfile::tempdir().unwrap().path()), tempfile::tempdir().unwrap().path()).is_empty());
    }

    #[test]
    fn rename_keeps_memory_id_and_rejects_path_escape() {
        let home = tempfile::tempdir().unwrap();
        let env = env_at(home.path());
        let created = save(&env, Scope::Global, None, Kind::Memory, None, "Notes", "", "first").unwrap();
        let updated = save(&env, Scope::Global, None, Kind::Memory, Some(&created.id), "Renamed", "", "second").unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.title, "Renamed");
        assert_eq!(list(&env, Scope::Global, None, Kind::Memory).unwrap().len(), 1);
        let escaped = save(&env, Scope::Global, None, Kind::Skill, None, "../escape", "desc", "body").unwrap();
        assert!(!escaped.id.contains('/') && !escaped.id.contains('\\'));
        assert!(home.path().join(".tokage/skills").join(&escaped.id).join("SKILL.md").is_file());
        delete(&env, Scope::Global, None, Kind::Memory, &created.id).unwrap();
        assert!(list(&env, Scope::Global, None, Kind::Memory).unwrap().is_empty());
    }
}
