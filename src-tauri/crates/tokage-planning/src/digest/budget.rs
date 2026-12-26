//! Markdown formatter and 8K token budget manager for RepoDigest (P5.m1d).

use tokage_core::planning::{HotspotItem, ManifestSummary, ProjectCommands};

/// Target token budget limit for RepoDigest (docs/02 §3, P5.m1d).
pub const DEFAULT_DIGEST_MAX_TOKENS: usize = 8000;

/// Fast heuristic for estimating token count (approx 4 chars per token).
pub fn estimate_tokens(text: &str) -> usize {
    (text.len() + 3) / 4
}

/// Assembles the Markdown digest from components and enforces the token budget.
pub fn format_and_trim_digest(
    project_path: &str,
    primary_languages: &[String],
    manifests: &[ManifestSummary],
    commands: &ProjectCommands,
    conventions: &str,
    tree_summary: &str,
    symbols: &[String],
    hotspots: &[HotspotItem],
    max_tokens: usize,
) -> (String, usize) {
    let mut header_section = format!("# Project Digest: {project_path}\n\n");
    if !primary_languages.is_empty() {
        header_section.push_str(&format!("- **Primary Languages**: {}\n", primary_languages.join(", ")));
    }

    // Build commands section (Priority 1: must be retained)
    let mut commands_section = String::from("\n## Discovered Build & Test Commands\n");
    if !commands.build.is_empty() {
        commands_section.push_str(&format!("- **Build**: `{}`\n", commands.build.join("`, `")));
    }
    if !commands.test.is_empty() {
        commands_section.push_str(&format!("- **Test**: `{}`\n", commands.test.join("`, `")));
    }
    if !commands.check.is_empty() {
        commands_section.push_str(&format!("- **Check**: `{}`\n", commands.check.join("`, `")));
    }
    if !commands.lint.is_empty() {
        commands_section.push_str(&format!("- **Lint**: `{}`\n", commands.lint.join("`, `")));
    }

    // Manifests section (Priority 1)
    let mut manifests_section = String::from("\n## Project Manifests\n");
    for m in manifests {
        let name_str = m.name.as_deref().unwrap_or("-");
        let ver_str = m.version.as_deref().unwrap_or("-");
        let pm_str = m.package_manager.as_deref().unwrap_or("-");
        manifests_section.push_str(&format!(
            "- **{}** (`{}`): name `{}`, version `{}`, package manager `{}`\n",
            m.manifest_type, m.path, name_str, ver_str, pm_str
        ));
        if !m.dependencies.is_empty() {
            let sample_deps = if m.dependencies.len() > 15 {
                format!("{} ... (+{} more)", m.dependencies[..15].join(", "), m.dependencies.len() - 15)
            } else {
                m.dependencies.join(", ")
            };
            manifests_section.push_str(&format!("  - Dependencies: {sample_deps}\n"));
        }
    }

    // Conventions section (Priority 2)
    let conventions_section = if !conventions.trim().is_empty() {
        format!("\n## Project Conventions & Instructions\n{conventions}\n")
    } else {
        String::new()
    };

    // Hotspots section (Priority 3)
    let mut hotspots_section = String::from("\n## Recent Git Hotspots\n");
    if hotspots.is_empty() {
        hotspots_section.push_str("*(No git history available)*\n");
    } else {
        for h in hotspots {
            hotspots_section.push_str(&format!("- `{}` ({} touches)\n", h.path, h.commit_count));
        }
    }

    // Base content without tree and symbols
    let base = format!("{header_section}{commands_section}{manifests_section}{conventions_section}{hotspots_section}");
    // The estimator rounds the final byte count up once. Charge every byte,
    // including fences and truncation markers, against that same limit.
    let limit = max_tokens.saturating_mul(4);
    let mut md = base;
    if md.len() > limit {
        let marker = "\n... (digest trimmed)\n";
        let suffix = if limit >= marker.len() { marker } else { "" };
        let mut end = limit - suffix.len();
        while !md.is_char_boundary(end) {
            end -= 1;
        }
        let cut = md[..end].rfind('\n').unwrap_or(end);
        md.truncate(cut);
        md.push_str(suffix);
    } else {
        let available = limit - md.len();
        let tree = "\n## Directory Tree\n```text\n";
        let syms = "\n## Public Symbols & Signatures\n```text\n";
        let tree_limit = if symbols.is_empty() || available / 2 < syms.len() + FOOTER.len() {
            available
        } else {
            available / 2
        };
        append_section(&mut md, tree_limit, tree, tree_summary.lines(), "... (tree trimmed)\n");
        let left = limit - md.len();
        if !symbols.is_empty() {
            append_section(&mut md, left, syms, symbols.iter().map(String::as_str),
                           "... (symbols trimmed for token budget)\n");
        }
    }
    let tokens = estimate_tokens(&md);
    (md, tokens)
}

const FOOTER: &str = "\n```\n";

fn append_section<'a>(
    md: &mut String,
    available: usize,
    header: &str,
    lines: impl Iterator<Item = &'a str>,
    marker: &str,
) {
    let Some(capacity) = available.checked_sub(header.len() + FOOTER.len()) else {
        return;
    };
    md.push_str(header);
    let start = md.len();
    for line in lines {
        if line.len() >= capacity - (md.len() - start) {
            if marker.len() <= capacity {
                // Reclaim whole lines only if a marker is actually needed.
                let limit = start + capacity - marker.len();
                if md.len() > limit {
                    let cut = md.as_bytes()[start..limit].iter().rposition(|&b| b == b'\n');
                    md.truncate(start + cut.map_or(0, |i| i + 1));
                }
                md.push_str(marker);
            }
            break;
        }
        md.push_str(line);
        md.push('\n');
    }
    md.push_str(FOOTER);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_format_and_trim_digest_respects_token_budget() {
        let commands = ProjectCommands {
            build: vec!["cargo build".into()],
            test: vec!["cargo test".into()],
            check: vec![],
            lint: vec![],
        };

        let mut large_tree = String::new();
        for i in 0..1000 {
            large_tree.push_str(&format!("├── file_{i}.rs\n"));
        }

        let mut large_syms = Vec::new();
        for i in 0..1000 {
            large_syms.push(format!("src/file_{i}.rs: pub fn run_{i}()"));
        }

        let (md, tokens) = format_and_trim_digest(
            "/test/project",
            &["Rust".into()],
            &[],
            &commands,
            "",
            &large_tree,
            &large_syms,
            &[],
            1000, // Strict limit 1000 tokens
        );

        assert!(tokens <= 1000);
        assert_eq!(tokens, estimate_tokens(&md));
        assert!(md.contains("cargo build"));
        assert!(md.contains("cargo test"));
        assert!(md.contains("trimmed"));
    }
    #[test]
    fn hard_limit_includes_utf8_headers_fences_and_markers() {
        let commands = ProjectCommands {
            build: vec!["cargo build".into()], test: vec![], check: vec![], lint: vec![],
        };
        let tree = "目录/🐟.rs\n".repeat(5000);
        let symbols = vec!["fn 符号()".to_owned(); 5000];
        for budget in (0..256).chain([7999, 8000, 8001]) {
            for conventions in ["", "说明🐟".repeat(6000).as_str()] {
                let (md, used) = format_and_trim_digest(
                    "/工作区", &[], &[], &commands, conventions, &tree, &symbols, &[], budget,
                );
                assert_eq!(used, estimate_tokens(&md));
                assert!(used <= budget);
                assert_eq!(md.matches("```").count() % 2, 0);
            }
        }
    }
}
