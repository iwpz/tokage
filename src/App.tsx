import { startUsagePolling } from "./lib/usagePolling";
import { inTauri, inServer } from "./lib/ipc";
import { prepareDemo } from "./lib/demoMode";
import { useEffect } from "react";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TrustPrompt } from "./components/TrustPrompt";
import { WelcomeNotice } from "./components/WelcomeNotice";
import { Workspace } from "./components/Workspace";
import { PreviewPane } from "./components/PreviewPane";
import { SettingsView } from "./components/settings/SettingsView";
import { UsageDashboardView } from "./components/dashboard/UsageDashboardView";
import { StorageBanner } from "./components/StorageBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useApplyTheme } from "./lib/theme";
import { reconcileWorktreesOnStartup } from "./lib/ipc";
import { useProviders } from "./stores/providers";
import { useSettings } from "./stores/settings";
import { useUi } from "./stores/ui";

import { CommandPalette } from "./components/CommandPalette";
import { useProjects } from "./stores/projects";
import { useChat } from "./stores/chat";

export default function App() {
  useApplyTheme();
  useEffect(() => (inTauri || inServer) ? startUsagePolling() : undefined, []);
  const view = useUi((s) => s.view);
  const loadProviders = useProviders((s) => s.load);
  const demoEnabled = useSettings(s => s.demoEnabled);
  useEffect(() => { if (demoEnabled) void prepareDemo().catch(() => {}); }, [demoEnabled]);
  const welcomeSeen = useSettings((s) => s.welcomeSeen);

  // Cached CLI status renders immediately (restored from the database); a fresh scan updates it in place.
  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  // F11.g: prune stale worktree registrations; orphans remain listed in settings.
  useEffect(() => {
    void reconcileWorktreesOnStartup().catch(() => {});
  }, []);

  // Suppress native webview context menu everywhere except on editable inputs and marked selectable texts
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = !!target?.closest("input, textarea, [contenteditable='true']");
      const inSelectable = !!target?.closest("[data-selectable]");
      const hasSelection = !window.getSelection()?.isCollapsed && !!window.getSelection()?.toString().trim();
      if (!isInput && !(inSelectable && hasSelection)) {
        e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Suppress native drag-to-select on chrome and standard UI texts; only allow on inputs and marked selectable content
  useEffect(() => {
    const onSelectStart = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const isSelectable = !!target?.closest("input, textarea, [contenteditable='true'], [data-selectable]");
      if (!isSelectable) {
        e.preventDefault();
      }
    };
    document.addEventListener("selectstart", onSelectStart);
    return () => document.removeEventListener("selectstart", onSelectStart);
  }, []);

  // Global shortcuts:
  // ⌘K command palette, ⌘N new demand, ⌘. pause queue, ⌘1-3 switch workspace views, ⌘, settings, ⌘B sidebar, ⌘A scoped select-all
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const ui = useUi.getState();
      const prj = useProjects.getState();
      const chat = useChat.getState();

      if (mod && e.key.toLowerCase() === "a") {
        const activeEl = document.activeElement as HTMLElement | null;
        const isInput = !!activeEl?.closest("input, textarea, [contenteditable='true']");
        if (!isInput) {
          const selection = window.getSelection();
          const anchorNode = selection?.anchorNode;
          const selectableContainer =
            anchorNode instanceof HTMLElement
              ? anchorNode.closest("[data-selectable]")
              : anchorNode?.parentElement?.closest("[data-selectable]");

          if (selectableContainer && selection) {
            e.preventDefault();
            const range = document.createRange();
            range.selectNodeContents(selectableContainer);
            selection.removeAllRanges();
            selection.addRange(range);
          } else {
            e.preventDefault();
          }
        }
      } else if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ui.toggleCommandPalette();
      } else if (mod && e.key === ",") {
        e.preventDefault();
        ui.openSettings();
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        ui.toggleSidebar();
      } else if (mod && e.key.toLowerCase() === "n") {
        e.preventDefault();
        ui.setWorkspaceTab("plan");
        const textarea = document.querySelector("textarea");
        if (textarea) textarea.focus();
      } else if (mod && e.key === ".") {
        e.preventDefault();
        if (prj.activeSessionId) {
          void chat.cancel(prj.activeSessionId);
        }
      } else if (mod && e.key === "1") {
        e.preventDefault();
        ui.setWorkspaceTab("chat");
      } else if (mod && e.key === "2") {
        e.preventDefault();
        ui.setWorkspaceTab("plan");
      } else if (mod && e.key === "3") {
        e.preventDefault();
        ui.setWorkspaceTab("pipeline");
      } else if (e.key === "Escape") {
        if (ui.commandPaletteOpen) {
          ui.closeCommandPalette();
        } else if (ui.view === "settings") {
          ui.closeSettings();
        } else if (ui.view === "dashboard") {
          ui.closeDashboard();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <StorageBanner />
      <div className="relative flex min-h-0 flex-1">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-bg">
          <ErrorBoundary onReset={() => useUi.getState().closeDashboard()}>
            {view === "settings" ? (
              <SettingsView />
            ) : view === "dashboard" ? (
              <UsageDashboardView />
            ) : (
              <Workspace />
            )}
          </ErrorBoundary>
        </main>
        {view === "workspace" && <PreviewPane />}
      </div>
      {/* One modal at a time: workspace trust is asked after the first-launch notice. */}
      {welcomeSeen ? <TrustPrompt /> : <WelcomeNotice />}
      <CommandPalette />
    </div>
  );
}
