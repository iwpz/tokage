/** Git, worktree, filesystem, and shell IPC wrappers. */

import { hasBackend, inTauri, invoke } from "./transport";
import { MOCK_FILES } from "./mock";
import type { BuildInfo, CheckoutIdentity, FileText, GitBranchInfo, GitFileDiff, GitInfo, GitStatusFile, OpenTarget, OrphanWorktreeEntry, SavedPlan, ScopeSnapshot, StagedUpdateInfo, TaskItem, Worktree, WorktreeMergeOutcome } from "./types";

export async function gitInfo(path: string): Promise<GitInfo> {
  if (!hasBackend) {
    const wt = path.includes("/worktrees/");
    return {
      isRepo: true,
      branch: wt ? "tokage/" + path.split("/").pop() : "main",
      detached: false,
      hasCommits: true,
      upstream: wt ? null : "origin/main",
      ahead: wt ? 0 : 2,
      behind: 0,
      changes: 3,
      staged: 1,
      unstaged: 1,
      untracked: 1,
      conflicted: 0,
      insertions: 24,
      deletions: 7,
      linkedWorktree: wt,
      root: path,
    };
  }
  return invoke<GitInfo>("git_info", { path });
}

export async function gitListBranches(path: string): Promise<GitBranchInfo[]> {
  if (!hasBackend) {
    return [
      { name: "main", current: true },
      { name: "feature/demo", current: false },
    ];
  }
  return invoke<GitBranchInfo[]>("git_list_branches", { path });
}

/** Throws `"DIRTY"` when the working tree has uncommitted changes. */
export async function gitCheckoutBranch(path: string, branch: string): Promise<void> {
  if (!hasBackend) return;
  await invoke("git_checkout_branch", { path, branch });
}

/** Throws `"DIRTY"` when the working tree has uncommitted changes. */
export async function gitCreateBranch(path: string, branch: string): Promise<void> {
  if (!hasBackend) return;
  await invoke("git_create_branch", { path, branch });
}

export async function gitStatusFiles(path: string): Promise<GitStatusFile[]> {
  if (!hasBackend) {
    return [
      { path: "src/App.tsx", change: "modified", insertions: 12, deletions: 3 },
      { path: "README.md", change: "modified", insertions: 8, deletions: 2 },
      { path: "new-file.ts", change: "untracked", insertions: 4, deletions: 0 },
    ];
  }
  return invoke<GitStatusFile[]>("git_status_files", { path });
}

export async function gitFileDiff(path: string, file: string): Promise<GitFileDiff> {
  if (!hasBackend) {
    return {
      path: file,
      change: "modified",
      diff: `--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,4 @@\n line1\n-line2\n+line2 changed\n line3\n+line4\n`,
      insertions: 2,
      deletions: 1,
    };
  }
  return invoke<GitFileDiff>("git_file_diff", { path, file });
}

/** New linked worktree on branch `tokage/<name>` from `baseRef` (default HEAD). */
export async function createSessionWorktree(
  path: string,
  name: string,
  baseRef?: string | null,
): Promise<Worktree> {
  if (!hasBackend) {
    const root = `~/Library/Application Support/dev.tokage.app/worktrees/mock/${name}`;
    return { root, cwd: root, branch: `tokage/${name}` };
  }
  return invoke<Worktree>("create_session_worktree", {
    path,
    name,
    baseRef: baseRef ?? null,
  });
}

/**
 * Removes a session worktree. Rejects with "DIRTY" when the checkout has uncommitted
 * changes and `force` is false. `keepBranch` retains the `tokage/` branch (F11).
 */
export async function removeSessionWorktree(
  root: string,
  branch: string,
  force: boolean,
  keepBranch = false,
): Promise<void> {
  if (!hasBackend) return;
  await invoke("remove_session_worktree", { root, branch, force, keepBranch });
}

/** F11: stage + commit in a task worktree. Returns false if nothing to commit. */
export async function commitTaskWorktree(
  root: string,
  message: string,
  expectedScope: ScopeSnapshot,
  coAuthor = false,
): Promise<boolean> {
  if (!hasBackend) return false;
  return invoke<boolean>("commit_task_worktree", { root, message, expectedScope, coAuthor });
}

/** F11: merge task branch into integration worktree (rejects main checkout paths). */
export async function mergeTaskWorktree(
  integrationRoot: string,
  integrationBranch: string,
  taskBranch: string,
  task: TaskItem,
  expectedCommit: string,
  coAuthor = false,
): Promise<WorktreeMergeOutcome> {
  if (!hasBackend) {
    return { success: { mergedBranch: integrationBranch } };
  }
  return invoke<WorktreeMergeOutcome>("merge_task_worktree_cmd", {
    integrationRoot,
    integrationBranch,
    taskBranch,
    task,
    expectedCommit,
    coAuthor,
  });
}

/** F11.e: create worktree from integration + pre-merge task branch (conflict markers ok). */
export async function prepareIntegrationWorktree(
  projectPath: string,
  name: string,
  integrationBranch: string,
  taskBranch: string,
  existingWorktree: Worktree,
  expectedCommit: string,
  expectedConflicts: string[],
): Promise<Worktree> {
  if (!hasBackend) {
    const root = `~/Library/Application Support/dev.tokage.app/worktrees/mock/${name}`;
    return { root, cwd: root, branch: `tokage/${name}` };
  }
  return invoke<Worktree>("prepare_integration_worktree", {
    projectPath,
    name,
    integrationBranch,
    taskBranch,
    existingWorktree,
    expectedCommit,
    expectedConflicts,
  });
}

/** F11: remove task worktree; keepBranch defaults true. */
export async function removeTaskWorktree(
  root: string,
  branch: string,
  keepBranch = true,
  force = false,
  expectedCommit?: string,
): Promise<void> {
  if (!hasBackend) return;
  await invoke("remove_task_worktree", { root, branch, keepBranch, force, expectedCommit: expectedCommit ?? null });
}

export async function gitRevParse(path: string, rev?: string | null): Promise<string> {
  if (!hasBackend) return "mock-sha";
  return invoke<string>("git_rev_parse", { path, rev: rev ?? null });
}

export async function gitCheckoutIdentity(path: string): Promise<CheckoutIdentity> {
  if (!hasBackend) return { head: await gitRevParse(path, "HEAD"), reference: "refs/heads/main" };
  return invoke<CheckoutIdentity>("git_checkout_identity", { path });
}

export async function gitScopeSnapshot(workdir: string): Promise<ScopeSnapshot> {
  if (!hasBackend) return { root: workdir, workdir, prefix: "", clean: true, head: "mock-sha", files: {} };
  return invoke<ScopeSnapshot>("git_scope_snapshot", { workdir });
}

/** Content backup must complete before launching any pipeline CLI. */
export async function gitCaptureRollback(workdir: string, turnId: string, expected: ScopeSnapshot): Promise<void> {
  if (!hasBackend) return;
  await invoke("git_capture_rollback", { workdir, turnId, expected });
}

export async function gitRollbackChanges(workdir: string, turnId: string): Promise<string[]> {
  if (!hasBackend) throw new Error("Rollback requires native content backups");
  return invoke<string[]>("git_rollback_changes", { workdir, turnId });
}

/** F11.f: merge integration branch into user main checkout. Throws `"DIRTY"` / `"CONFLICT"`. */
export async function mergeIntegrationToCheckout(
  projectPath: string,
  branch: string,
  expected: ScopeSnapshot,
  target?: CheckoutIdentity | null,
  coAuthor = false,
): Promise<void> {
  if (!hasBackend) return;
  return invoke<void>("merge_integration_to_checkout", {
    projectPath,
    branch,
    expected,
    target: target ?? null,
    coAuthor,
  });
}

/** F11.f: write `git diff fromRef..toRef` to outPath. */
export async function gitContainsCommit(path: string, branch: string, source: string): Promise<boolean> {
  if (!hasBackend) return true;
  return invoke("git_contains_commit", { path, branch, source });
}

export async function reconcileIntegrationDelivery(path: string, source: string, target: { head: string; reference: string }): Promise<boolean> {
  if (!hasBackend) return false;
  return invoke("reconcile_integration_delivery", { path, source, target });
}

export async function exportIntegrationPatch(
  projectPath: string,
  fromRef: string,
  toRef: string,
  outPath: string,
  allowIdentical = false,
): Promise<void> {
  if (!hasBackend) return;
  return invoke<void>("export_integration_patch", {
    projectPath,
    fromRef,
    toRef,
    outPath,
    allowIdentical,
  });
}

/** F11.g: `git worktree prune`. */
export async function pruneProjectWorktrees(projectPath: string): Promise<void> {
  if (!hasBackend) return;
  return invoke<void>("prune_project_worktrees", { projectPath });
}

/** F11.g: scan `{app_data}/worktrees/` for leftover checkouts. */
export async function listOrphanWorktrees(): Promise<OrphanWorktreeEntry[]> {
  if (!hasBackend) return [];
  return invoke<OrphanWorktreeEntry[]>("list_orphan_worktrees");
}

/** F11.g: prune stale worktree registrations at app start. */
export async function reconcileWorktreesOnStartup(): Promise<number> {
  if (!hasBackend) return 0;
  return invoke<number>("reconcile_worktrees_on_startup");
}

/** F11.g: force-remove an orphan under app worktrees/. */
export async function removeOrphanWorktree(
  root: string,
  branch?: string | null,
): Promise<void> {
  if (!hasBackend) return;
  return invoke<void>("remove_orphan_worktree", {
    root,
    branch: branch ?? null,
  });
}

/** Reads a text file inside `root` for the preview pane. */
export async function readProjectFile(root: string, path: string): Promise<FileText> {
  if (!hasBackend) {
    const text = MOCK_FILES[path] ?? MOCK_FILES[`${root}/${path}`] ?? MOCK_FILES[path.split("/").pop() ?? ""] ?? null;
    if (text === null) throw new Error(`File not found: ${path}`);
    return { text, binary: false, size: text.length };
  }
  return invoke<FileText>("read_project_file", { root, path });
}

export const REPO_URL = "https://github.com/iwpz/tokage";

export async function getBuildInfo(): Promise<BuildInfo> {
  if (!hasBackend) {
    return {
      version: __APP_VERSION__,
      commit: null,
      kind: "local",
      repoUrl: REPO_URL,
      sourceUrl: `${REPO_URL}/tree/master`,
      releaseSha256: "https://github.com/iwpz/tokage/releases/latest/download/SHA256SUMS",
      macosTeamId: "Developer ID Application: Tokage OpenSource Project (TEAM_ID_TOKAGE_PROD)",
      windowsSigner: "CN=Tokage OpenSource Project, O=Tokage Team, L=Tokyo, C=JP",
      // Browser/dev stub mirrors Rust default (no official pubkey).
      knowledgeUpdateEnabled: false,
    };
  }
  return invoke<BuildInfo>("build_info");
}

/** Opens an http(s) link in the default browser. */
export async function openExternalUrl(url: string): Promise<void> {
  if (!inTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  await invoke("open_external_url", { url });
}

/** Downloads a knowledge pack from a custom URL (https, or http on localhost) as raw text. */
export async function fetchKnowledgePack(url: string): Promise<string> {
  if (!hasBackend) {
    const res = await fetch(url.trim());
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }
  return invoke<string>("fetch_knowledge_pack", { url });
}

/** Checks the official release host for updated knowledge pack, verifies minisign & stages to pending.json (P8.m4a). */
export async function checkKnowledgePackUpdate(
  currentPackVersion: string,
  metadataUrl?: string
): Promise<StagedUpdateInfo | null> {
  if (!hasBackend) return null;
  return invoke<StagedUpdateInfo | null>("check_knowledge_pack_update", {
    currentPackVersion,
    metadataUrl,
  });
}

/** Returns info on staged pending knowledge pack if pending.json exists (P8.m4a). */
export async function getPendingKnowledgeUpdate(): Promise<StagedUpdateInfo | null> {
  if (!hasBackend) return null;
  return invoke<StagedUpdateInfo | null>("get_pending_knowledge_update");
}

/** Atomically applies the staged pending knowledge pack into SQLite (P8.m4a). */
export async function applyKnowledgePackUpdate(): Promise<any> {
  if (!hasBackend) return null;
  return invoke<any>("apply_knowledge_pack_update");
}

export async function listOpenTargets(): Promise<OpenTarget[]> {
  if (!hasBackend) return ["FILE_MANAGER", "VS_CODE", "TERMINAL"];
  return invoke<OpenTarget[]>("list_open_targets");
}

export async function openPathIn(path: string, target: OpenTarget): Promise<void> {
  if (!hasBackend) {
    console.info(`[mock] open ${path} in ${target}`);
    return;
  }
  await invoke("open_path_in", { path, target });
}

export async function pickProjectDirectory(): Promise<string | null> {
  if (!inTauri) {
    const p = window.prompt("Project path", "~/code/my-project");
    return p?.trim() || null;
  }
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({ directory: true, multiple: false });
    return typeof result === "string" ? result : null;
  } catch (err) {
    console.warn("Native file picker failed or unavailable, falling back to prompt:", err);
    const p = window.prompt("Project path", "~/code/my-project");
    return p?.trim() || null;
  }
}

export async function saveSessionPlan(cwd: string, sessionId: string, title: string, text: string): Promise<SavedPlan | null> {
  if (!hasBackend) return null;
  return invoke<SavedPlan>("save_session_plan", { cwd, sessionId, title, text });
}

/** Ensures `.tokage/context.md` (and main-checkout guidance links) without writing a plan file. */
export async function ensureProjectContext(cwd: string): Promise<void> {
  if (hasBackend) await invoke("ensure_project_context", { cwd });
}

/** Structured plan path when present, else legacy `.tokage/plans/<id>.md`, else null. */
export async function resolveSessionPlanFile(cwd: string, sessionId: string): Promise<string | null> {
  return hasBackend ? invoke<string | null>("resolve_session_plan_file", { cwd, sessionId }) : null;
}

export async function tokageDirExists(cwd: string): Promise<boolean> {
  return hasBackend ? invoke<boolean>("tokage_dir_exists", { cwd }) : true;
}

/** Whether `path` is an existing directory (always true outside Tauri). */
export async function pathIsDir(path: string): Promise<boolean> {
  return hasBackend ? invoke<boolean>("path_is_dir", { path }) : true;
}

export async function ignoreTokageDir(path: string): Promise<void> {
  if (hasBackend) await invoke("ignore_tokage_dir", { path });
}

export async function removeTokageDir(path: string): Promise<void> {
  if (hasBackend) await invoke("remove_tokage_dir", { path });
}

/** Yes / no question in a native dialog. */
export async function askYesNo(message: string, title: string): Promise<boolean> {
  if (!inTauri) return window.confirm(message);
  const { ask } = await import("@tauri-apps/plugin-dialog");
  return ask(message, { title, kind: "info" });
}
