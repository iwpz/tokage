import { RuntimeComposer } from "./planning/RuntimeComposer";
import { ContextActionHistory } from "./workspace/ContextActionHistory";
import { DirectHistory } from "./workspace/DirectHistory";
import { DirectRecoveryMenu } from "./workspace/DirectRecoveryMenu";
import { batchIsRunning, canProposeDelegation, proposeDelegation, useDelegations } from "../lib/directDelegation";
import { selectDirectResource } from "../lib/directRouting";
import { buildHandoffBrief, handoffSource } from "../lib/handoff";
import { upgradeDirectSession } from "../lib/planUpgrade";
import { legacyContextInputRequest } from "../lib/contextInputs";
import { useContextInputs } from "../lib/useContextInputs";
import { restoreComposerDraft, useComposerDraft, type ComposerMode } from "../lib/composerDraft";
import { useModelDisplay, useModelLabel } from "../lib/useModelLabel";
import {
  getActiveSessionModelRef,
  getReadySmartHandoffMessage,
  getUnsentModelSwitchMessage,
  hasUnsentSmartHandoff,
  isSmartHandoffGenerating,
  modelSwitchDelivered,
} from "../lib/modelHandoff";
import { ProviderLogo } from "./ProviderLogo";
import { createRuntimePlan } from "../lib/runtimeDispatch";
import { RuntimeView } from "./planning/RuntimeView";
import { runtimeList, runtimeSnapshot, type RuntimeSnapshot } from "../lib/runtime";
import { useRuntime } from "../stores/runtime";
import { builtinDebugCatalog } from "../lib/debugProvider";
import { DemoChecks } from "./workspace/DemoChecks";
import { demoIdentity, DEMO_PROJECT_ID } from "../lib/demoIdentity";
import { useEffect, useMemo, useState, useRef, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, ChevronDown, ListPlus, Folder, FolderPlus, GitFork, MessagesSquare, Network, Square, Workflow, ScrollText } from "lucide-react";
import { cn } from "../lib/cn";
import { inTauri, inServer, createSessionWorktree, pickProjectDirectory, deriveSessionTitleFromSpec, type TurnMode } from "../lib/ipc";
import { directBlocked, optionSummary, recommend, refKey, sameRef, selectableGroups, type ModelRef } from "../lib/models";
import { dispatchAsync } from "../lib/dispatch";
import { planTurn } from "../lib/turn";
import { sessionCwd, useProjects } from "../stores/projects";
import { useProviders } from "../stores/providers";
import { isStreaming, useChat } from "../stores/chat";
import { useSettings, type RequestMode } from "../stores/settings";
import { useUi, type WorkspaceTab } from "../stores/ui";
import { useGitInfo } from "../lib/useGitInfo";
import { ProjectMenu } from "./ProjectMenu";
import { ModelPicker } from "./ModelPicker";
import { ModelLabel } from "./ModelLabel";
import { locateSpec, optionsOf, parseSpec } from "../lib/modelSpec";
import { Conversation } from "./Conversation";
import { MessageQueue } from "./MessageQueue";
import { ComposerModePicker, PlanResourceSelect } from "./workspace/ComposerModePicker";
import { chatAuthMode, useAuth } from "../stores/auth";
import { PlanReview } from "./planning/PlanReview";
import { PipelineView } from "./planning/PipelineView";
import { GitStatusBar } from "./GitBar";
import { CompactNextTurn } from "./workspace/CompactNextTurn";
import { ContextDecisionDetails } from "./workspace/ContextDecisionDetails";
import { ContextUsagePopover, ContextUsageRow } from "./workspace/ContextUsagePopover";
import { SessionHistoryView } from "./workspace/SessionHistoryView";
import { hasActiveLegacyPipeline, upgradeSessionToRuntime, usesSharedTransport } from "../lib/legacySunset";
import {
  loadPlan,
  type Plan,
  type PlanDiff,
} from "../lib/ipc";
import {
  getLastDirectPrefer,
  notifyReplanReady,
  routePipelineAppend,
  setReplanReadyHandler,
} from "../lib/appendTriage";
import { confirmReplan, replanSession, startReplanTurn } from "../lib/replan";
import { continueInterrupted, interruptExecution, supplementTask } from "../lib/taskRunner";
import { askAboutPipeline } from "../lib/pipelineAsk";
import { PlanDiffView } from "./planning/PlanDiffView";
import { Logo } from "./Logo";
import { Button, Modal } from "./ui";
import { useExecution } from "../stores/execution";

export function Workspace() {
  const { projects, activeProjectId } = useProjects();
  const project = projects.find((p) => p.id === activeProjectId) ?? null;

  return (
    project ? <ProjectWorkspace /> : <Welcome />
  );
}

function Welcome() {
  const { t } = useTranslation();
  const addProject = useProjects((s) => s.addProject);

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-md text-center">
        <Logo className="mx-auto size-12" />
        <h1 className="mt-5 text-xl font-semibold">{t("workspace.welcomeTitle")}</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">{t("workspace.welcomeBody")}</p>
        <Button
          variant="primary"
          className="mt-6"
          onClick={async () => {
            const path = await pickProjectDirectory();
            if (path) addProject(path);
          }}
        >
          <FolderPlus className="size-4" />
          {t("sidebar.addProject")}
        </Button>
      </div>
    </div>
  );
}

const TAB_ICONS: Record<WorkspaceTab, typeof Network> = {
  chat: MessagesSquare,
  plan: Network,
  pipeline: Workflow,
  session: ScrollText,
};

function ProjectWorkspace() {
  const { t } = useTranslation();
  const modelLabel = useModelLabel();
  const activeProjectId = useProjects((s) => s.activeProjectId);
  const activeSessionId = useProjects((s) => s.activeSessionId);
  const { workspaceTab, setWorkspaceTab } = useUi();
  const isDemo = activeProjectId === DEMO_PROJECT_ID || !!demoIdentity(activeSessionId);
  const runtimeRun=useRuntime(s=>activeSessionId?s.runs[activeSessionId]:undefined);
  const runtimePlan = runtimeRun?.snapshot.plan?.plan;
  useEffect(() => {
    if (!activeSessionId || !runtimePlan?.spec) return;
    const project = useProjects.getState().projects.find(p => p.sessions.some(s => s.id === activeSessionId));
    const session = project?.sessions.find(s => s.id === activeSessionId);
    if (session && !session.userRenamed) {
      void deriveSessionTitleFromSpec(runtimePlan.spec).then((title) => {
        if (title.trim()) {
          useProjects.getState().autoRenameSession(activeSessionId, title.trim());
        }
      });
    }
  }, [activeSessionId, runtimePlan?.spec]);
  const [runtimeLookup,setRuntimeLookup]=useState<{sessionId:string|null;status:"loading"|"ready"|"error";error?:string}>({sessionId:null,status:"ready"});
  const [lookupRetry,setLookupRetry]=useState(0);
  useEffect(()=>{
    if(!activeSessionId||isDemo||!(inTauri || inServer))return;
    let current=true;setRuntimeLookup({sessionId:activeSessionId,status:"loading"});
    void runtimeSnapshot(activeSessionId).then(async snapshot=>{if(snapshot)await useRuntime.getState().refresh(activeSessionId);if(current)setRuntimeLookup({sessionId:activeSessionId,status:"ready"});}).catch(e=>{if(current)setRuntimeLookup({sessionId:activeSessionId,status:"error",error:String(e)});});
    return()=>{current=false;};
  },[activeSessionId,isDemo,lookupRetry]);
  const [sharedRuns,setSharedRuns]=useState<RuntimeSnapshot[]|null>(null);
  const [sharedRunError,setSharedRunError]=useState("");
  const [upgradeBusy,setUpgradeBusy]=useState(false);
  const [upgradeError,setUpgradeError]=useState("");
  const legacyPipeline=useExecution(s=>activeSessionId?s.pipelines[activeSessionId]:undefined);
  const legacyPipelineActive=!!(activeSessionId&&legacyPipeline&&hasActiveLegacyPipeline(activeSessionId));
  const contextMode = useSettings((s) => s.contextMode);
  const configuredDebugOutput = useSettings((s) => s.debugProvider.output);
  const debugOutput = isDemo ? "mock" : configuredDebugOutput;
  const conv = useChat((s) => (activeSessionId ? s.conversations[activeSessionId] : undefined));

  const [replanDiff, setReplanDiff] = useState<{
    current: Plan;
    proposed: Plan;
    diff: PlanDiff;
  } | null>(null);
  const [replanBusy, setReplanBusy] = useState(false);

  useEffect(() => {
    setReplanReadyHandler((payload) => {
      if (payload.sessionId !== activeSessionId) return;
      setReplanDiff({
        current: payload.current,
        proposed: payload.proposed,
        diff: payload.diff,
      });
    });
    return () => setReplanReadyHandler(null);
  }, [activeSessionId]);

  const cacheAware = useSettings(s=>s.cacheAware);
  const minSaving = useSettings(s=>s.contextMinSaving);
  const contextRequest = !activeSessionId || runtimeRun || isDemo || debugOutput === "mock"
    ? null
    : legacyContextInputRequest(conv, cacheAware, minSaving, activeSessionId);
  const contextInputs = useContextInputs(contextRequest, contextMode !== "off" || workspaceTab === "chat");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isDemo && <div role="note" className="border-b border-border bg-accent-soft px-4 py-2 text-xs text-accent">{t("demo.banner")}</div>}
      {debugOutput !== "off" && <div role="status" className="border-b border-border bg-accent-soft px-4 py-2 text-xs text-accent">
        {t("debugProvider.banner", { source: t(`debugProvider.outputs.${debugOutput}`) })}
        {debugOutput === "mock" ? t("debugProvider.mockBanner") : t("debugProvider.realBanner")}
      </div>}
      {isDemo && activeSessionId && <DemoChecks sessionId={activeSessionId} />}
      {(inTauri || inServer)&&!isDemo&&activeProjectId&&<DirectRecoveryMenu key={activeProjectId} projectId={activeProjectId} projectPath={useProjects.getState().projects.find(p=>p.id===activeProjectId)?.path??""}/>}

          {sharedRunError&&<p role="alert" className="p-3 text-warning">{sharedRunError}</p>}
          <Modal open={sharedRuns!==null} onClose={()=>setSharedRuns(null)} title={t("runtime.openRuns")}>
            <div className="p-4 space-y-3">{sharedRuns?.length===0&&<p>{t("runtime.noRuns")}</p>}{sharedRuns?.map(run=><div key={run.runId} className="text-sm"><p>{run.requirement}</p><p className="text-xs text-muted">{run.runId} · {run.state}</p><Button onClick={()=>{if(!activeProjectId)return;useProjects.getState().attachRuntimeSession(activeProjectId,run.runId,run.requirement.split("\n")[0].slice(0,60));setWorkspaceTab("pipeline");setSharedRuns(null);void useRuntime.getState().refresh(run.runId).catch(e=>setSharedRunError(String(e)));}}>{t("runtime.openRun")}</Button></div>)}</div>
          </Modal>
      {activeSessionId ? (
        <>
          {conv?.linkedFrom && <div className="border-b border-line px-4 py-2 text-xs text-muted">{t("workspace.direct.linkedPlan")} <button className="text-accent underline" onClick={()=>{if(activeProjectId)useProjects.getState().selectSession(activeProjectId,conv.linkedFrom!.sessionId);}}>{t("workspace.direct.openSource")}</button></div>}
          <div role="tablist" aria-label={t("workspace.tabs.viewsAria")} className="flex items-center gap-1 border-b border-line px-4">
            {(Object.keys(TAB_ICONS) as WorkspaceTab[]).map((tab) => {
              const Icon = TAB_ICONS[tab];
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={workspaceTab === tab}
                  onClick={() => setWorkspaceTab(tab)}
                  className={cn(
                    "relative inline-flex h-9 items-center gap-1.5 px-3 text-[13px] font-medium transition-colors duration-150",
                    "after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:transition-colors after:duration-200",
                    workspaceTab === tab
                      ? "text-fg font-semibold after:bg-accent"
                      : "text-muted hover:text-fg after:bg-transparent",
                  )}
                >
                  <Icon className="size-3.5" />
                  {t(`workspace.tabs.${tab}`)}
                </button>
              );
            })}
            {(inTauri || inServer)&&!isDemo&&<Button variant="ghost" className="ml-auto" size="sm" title={t("runtime.openRuns")} aria-label={t("runtime.openRuns")} onClick={()=>{const project=useProjects.getState().projects.find(p=>p.id===activeProjectId);if(project)void runtimeList(project.path).then(rows=>{setSharedRunError("");setSharedRuns(rows);}).catch(e=>setSharedRunError(String(e)));}}><ScrollText className="size-3.5" /></Button>}
          </div>
          {(inTauri || inServer) && !runtimeRun && !isDemo && activeSessionId && <CompactNextTurn key={activeSessionId} sessionId={activeSessionId} inputs={debugOutput==="off" && contextMode!=="off"?contextInputs:null}/>}
          {(inTauri || inServer) && !runtimeRun && !isDemo && <DirectHistory key={`direct-${activeSessionId}`} sessionId={activeSessionId}/>}
          {(inTauri || inServer)&&!isDemo&&(runtimeLookup.sessionId!==activeSessionId||runtimeLookup.status==="loading")?<p className="p-5 text-muted">{t("runtime.loading")}</p>:(inTauri || inServer)&&!isDemo&&runtimeLookup.status==="error"?<div className="p-5"><p role="alert">{runtimeLookup.error}</p><Button onClick={()=>setLookupRetry(value=>value+1)}>{t("runtime.retryRead")}</Button></div>:runtimeRun ? <RuntimeView sessionId={activeSessionId} view={workspaceTab} onSwitchTab={setWorkspaceTab}/> : workspaceTab === "chat" ? (
            <Conversation sessionId={activeSessionId} />
          ) : workspaceTab === "plan" ? (
            <>
            {(inTauri || inServer) && !isDemo && activeSessionId && usesSharedTransport(activeSessionId) && (
              <div className="flex flex-wrap items-center gap-2 border-b border-line bg-warning/10 px-4 py-2 text-xs text-warning" role="status">
                <span className="flex-1">{legacyPipelineActive ? t("runtime.legacyFinishOnly") : t("runtime.legacyEngineNotice")}</span>
                {!legacyPipelineActive && (
                  <Button size="sm" variant="ghost" disabled={upgradeBusy} onClick={()=>{
                    setUpgradeError("");setUpgradeBusy(true);
                    void upgradeSessionToRuntime(activeSessionId).then(()=>{setWorkspaceTab("pipeline");}).catch(e=>setUpgradeError(String(e))).finally(()=>setUpgradeBusy(false));
                  }}>{t("runtime.upgradeToRuntime")}</Button>
                )}
                {upgradeError && <p className="w-full text-danger" role="alert">{upgradeError}</p>}
              </div>
            )}
            <PlanReview
              key={activeSessionId}
              sessionId={activeSessionId}
              onSwitchTab={setWorkspaceTab}
              onRequestReplan={(feedback) => {
                void (async () => {
                  if (!activeSessionId) return;
                  setWorkspaceTab("chat");
                  setReplanBusy(true);
                  try {
                    const project = useProjects
                      .getState()
                      .projects.find((p) => p.sessions.some((s) => s.id === activeSessionId));
                    if (!project) return;
                    const cwd = sessionCwd(project, activeSessionId);
                    const current = await loadPlan(cwd, activeSessionId);
                    const result = await startReplanTurn(activeSessionId, current, feedback);
                    if ("error" in result) {
                      useChat.getState().postSystemMessage(
                        activeSessionId,
                        t("workspaceMsg.replanError", { error: result.error }),
                      );
                      return;
                    }
                    setReplanDiff({
                      current,
                      proposed: result.proposed,
                      diff: result.diff,
                    });
                  } catch (err) {
                    useChat.getState().postSystemMessage(
                      activeSessionId,
                      t("workspaceMsg.replanFailed", { err: String(err) }),
                    );
                  } finally {
                    setReplanBusy(false);
                  }
                })();
              }}
            />
            </>
          ) : workspaceTab === "pipeline" ? (
            <>
            {(inTauri || inServer) && !isDemo && activeSessionId && usesSharedTransport(activeSessionId) && (
              <div className="flex flex-wrap items-center gap-2 border-b border-line bg-warning/10 px-4 py-2 text-xs text-warning" role="status">
                <span className="flex-1">{legacyPipelineActive ? t("runtime.legacyFinishOnly") : t("runtime.upgradeToRuntimeHelp")}</span>
                {!legacyPipelineActive && (
                  <Button size="sm" variant="ghost" disabled={upgradeBusy} onClick={()=>{
                    setUpgradeError("");setUpgradeBusy(true);
                    void upgradeSessionToRuntime(activeSessionId).then(()=>{setWorkspaceTab("pipeline");}).catch(e=>setUpgradeError(String(e))).finally(()=>setUpgradeBusy(false));
                  }}>{t("runtime.upgradeToRuntime")}</Button>
                )}
                {upgradeError && <p className="w-full text-danger" role="alert">{upgradeError}</p>}
              </div>
            )}
            {legacyPipelineActive || isDemo || !(inTauri || inServer) || (activeSessionId && !usesSharedTransport(activeSessionId))
              ? <PipelineView sessionId={activeSessionId} onSwitchTab={setWorkspaceTab} />
              : <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted">{t("runtime.upgradeToRuntimeHelp")}</div>}
            </>
          ) : (
            <div className="flex flex-1 min-h-0 flex-col">
              {(inTauri || inServer) && !runtimeRun && !isDemo && activeSessionId && (
                <div className="border-b border-line px-4 py-2">
                  <ContextActionHistory key={`history-${activeSessionId}`} sessionId={activeSessionId} />
                </div>
              )}
              <SessionHistoryView sessionId={activeSessionId} projectId={activeProjectId} />
            </div>
          )}
          {replanDiff && activeSessionId && (
            <PlanDiffView
              diff={replanDiff.diff}
              busy={replanBusy}
              onCancel={() => setReplanDiff(null)}
              onConfirm={async () => {
                setReplanBusy(true);
                try {
                  const result = await confirmReplan({
                    sessionId: activeSessionId,
                    currentPlan: replanDiff.current,
                    proposed: replanDiff.proposed,
                    diff: replanDiff.diff,
                  });
                  if ("error" in result) {
                    useChat.getState().postSystemMessage(
                      activeSessionId,
                      t("workspaceMsg.replanError", { error: result.error }),
                    );
                  } else {
                    useChat.getState().postSystemMessage(
                      activeSessionId,
                      t("workspaceMsg.replanApplied", { version: result.plan.version ?? "?", count: result.adaptationTasks.length }),
                    );
                    setWorkspaceTab("plan");
                    // Tasks interrupted for the replan resume now; redefined ones start fresh.
                    void continueInterrupted(activeSessionId);
                  }
                } finally {
                  setReplanBusy(false);
                  setReplanDiff(null);
                }
              }}
            />
          )}
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center p-8">
          <div className="max-w-lg text-center">
            <h1 className="text-2xl font-semibold">
              {t("workspace.emptyTitleBefore")}
              <ProjectSwitcher />
              {t("workspace.emptyTitleAfter")}
            </h1>
          </div>
        </div>
      )}
      {(!activeSessionId || workspaceTab === "chat") && (runtimeRun && activeSessionId
        ? <RuntimeComposer key={activeSessionId} sessionId={activeSessionId}/>
        : (inTauri || inServer)&&!isDemo&&activeSessionId&&(runtimeLookup.sessionId!==activeSessionId||runtimeLookup.status!=="ready")
          ? null : <Composer contextUsage={
            <ContextUsagePopover key={activeSessionId} inputs={contextInputs}>
              <ContextUsageRow
                label={t("workspace.context.mainAgent")}
                model={contextRequest ? modelLabel({ provider: contextRequest.provider, requestedModel: contextRequest.model }) : undefined}
                inputs={contextInputs}
              />
              {contextMode !== "off" && contextInputs?.preview.cooldownBlocked && (
                <p className="text-warning">{t(contextInputs.cooldown.known ? "workspace.context.cooldownBlocked" : "workspace.context.cooldownUnknown")}</p>
              )}
              {contextMode !== "off" && <ContextDecisionDetails inputs={contextInputs} />}
            </ContextUsagePopover>
          } />)}
    </div>
  );
}

/** Underlined project name in the empty-state title; click to switch or add projects. */
function ProjectSwitcher() {
  const project = useProjects((s) => s.projects.find((p) => p.id === s.activeProjectId));
  if (!project) return null;
  return (
    <ProjectMenu
      trigger={project.name}
      triggerClassName="rounded underline decoration-subtle decoration-2 underline-offset-4 hover:decoration-fg focus-visible:outline-2 focus-visible:outline-ring"
    />
  );
}

/** Project picker, git status and the worktree option, shown under the composer. */
function ComposerContext({ worktree, onWorktree }: { worktree: boolean; onWorktree: (v: boolean) => void }) {
  const { t } = useTranslation();
  const project = useProjects((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const activeSessionId = useProjects((s) => s.activeSessionId);
  const session = project?.sessions.find((x) => x.id === activeSessionId);
  // Refresh after each turn: the agent may have edited files or switched branches.
  const turns = useChat((s) => (activeSessionId ? s.conversations[activeSessionId]?.messages.length : 0));
  const busy = useChat((s) => (activeSessionId ? isStreaming(s.conversations[activeSessionId]) : false));
  const [gitTick, setGitTick] = useState(0);
  const cwd = project ? sessionCwd(project, activeSessionId) : undefined;
  const git = useGitInfo(cwd, `${turns}:${busy}:${gitTick}`);
  if (!project) return null;

  // An existing session keeps the folder it started in; the checkbox applies to new ones.
  const locked = !!session;
  const checked = session ? !!session.worktree : worktree;
  const canWorktree = !!git?.isRepo && git.hasCommits;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-1 gap-y-1 px-1 text-xs text-muted">
      <ProjectMenu
        placement="top"
        trigger={
          <>
            <Folder aria-hidden className="size-3.5" />
            <span className="max-w-48 truncate">{project.name}</span>
            <ChevronDown aria-hidden className="size-3" />
          </>
        }
        triggerClassName="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 hover:bg-hover hover:text-fg"
      />
      {git?.isRepo && cwd && (
        <GitStatusBar cwd={cwd} git={git} onChanged={() => setGitTick((n) => n + 1)} />
      )}
      {git && !git.isRepo && <span className="px-1.5 text-subtle">{t("workspace.git.notRepo")}</span>}
      {git?.isRepo && (
        <label
          title={
            locked
              ? session?.worktree
                ? t("workspace.git.worktreeAt", { path: session.worktree.root })
                : t("workspace.git.worktreeLocked")
              : canWorktree
                ? t("workspace.git.worktreeHint")
                : t("workspace.git.worktreeNoCommits")
          }
          className={cn(
            "ml-auto inline-flex h-6 items-center gap-1.5 rounded-md px-1.5",
            locked || !canWorktree ? "text-subtle" : "cursor-pointer hover:bg-hover hover:text-fg",
          )}
        >
          <input
            type="checkbox"
            checked={checked && (locked || canWorktree)}
            disabled={locked || !canWorktree}
            onChange={(e) => onWorktree(e.target.checked)}
            className="size-3.5 accent-[var(--accent)]"
          />
          <GitFork aria-hidden className="size-3.5" />
          {t("workspace.git.worktree")}
        </label>
      )}
    </div>
  );
}

const MODES = ["direct", "plan"] as const;

/** What a message means while a plan is executing (replaces MODES until the plan is done). */
type ExecMode = "supplement" | "replan" | "ask";
const EXEC_MODES: ExecMode[] = ["supplement", "replan", "ask"];
const LIVE_STATES = ["RUNNING", "VERIFYING", "REPAIRING"];
const FINISHED_STATES = ["DONE", "CANCELLED", "SKIPPED"];

type ExecConfirm =
  | { kind: "supplement"; taskId: string; title: string; live: boolean; text: string }
  | { kind: "replan"; text: string; live: string[] };

interface ModelSwitchDialogState {
  sessionId: string;
  fromRef: ModelRef;
  fromModelName?: string;
  toRef: ModelRef;
  toModelName: string;
  normalizedPick: ModelRef | null;
}

function Composer({ contextUsage }: { contextUsage: React.ReactNode }) {
  const { t } = useTranslation();
  const modelLabel = useModelLabel();
  const displayModel = useModelDisplay();
  const defaultMode = useSettings((s) => (s.rememberMode ? s.lastMode : s.requestMode));
  const setSetting = useSettings((s) => s.set);
  const enabled = useSettings((s) => s.providerEnabled);
  const trust = useSettings((s) => s.providerTrust);
  const blockedModels = useSettings((s) => s.blockedModels);
  const banningLevel = useSettings((s) => s.modelBanningLevel);
  const modelProviderPreferences = useSettings((s) => s.modelProviderPreferences);
  const modelChannelAccess = useSettings((s) => s.modelChannelAccess);
  const providers = useProviders((s) => s.providers);
  const project = useProjects((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const isDemoProject = project?.id === DEMO_PROJECT_ID;
  const activeSessionId = useProjects((s) => s.activeSessionId);
  const createSession = useProjects((s) => s.createSession);
  const renameSession = useProjects((s) => s.renameSession);
  const setSessionWorktree = useProjects((s) => s.setSessionWorktree);
  const { picks, setPick, cancel, enqueue, modelOptions, setModelOptions } = useChat();
  const delegationRunning = useDelegations(activeSessionId ?? "").some(batchIsRunning);
  const debugOutput = useSettings((s) => s.debugProvider.output);
  const conversation = useChat((s) => (activeSessionId ? s.conversations[activeSessionId] : undefined));
  const handoffGenerating = isSmartHandoffGenerating(conversation);
  const readyHandoff = getReadySmartHandoffMessage(conversation);
  const busy = isStreaming(conversation) || handoffGenerating;
  const [switchDialog, setSwitchDialog] = useState<ModelSwitchDialogState | null>(null);
  const setWorkspaceTab = useUi((s) => s.setWorkspaceTab);
  const openTrustPrompt = useUi((s) => s.openTrustPrompt);
  const draftKey = activeSessionId ? `chat:${activeSessionId}` : `project:${project?.id}`;
  const [text, saveDraft, draftMode] = useComposerDraft(draftKey);
  const [selectedMode, setModeState] = useState<ComposerMode>(draftMode ?? (defaultMode === "auto" ? "direct" : defaultMode));
  const mode = draftMode ?? selectedMode;
  const setText = (update: SetStateAction<string>) => saveDraft(update, mode);
  useEffect(()=>{
    const conv=activeSessionId?useChat.getState().conversations[activeSessionId]:undefined;
    const last=[...conv?.messages??[]].reverse().find(m=>m.role==="assistant"&&m.origin!=="tokage");
    const fallback = defaultMode === "auto" ? "direct" : defaultMode;
    const previous = last?.mode === "plan" && conv?.lockedModel ? "fixed" : last?.mode;
    setModeState(draftMode ?? previous ?? fallback);
  },[draftKey]);
  // Always recorded, so turning "remember" on later starts from the latest choice.
  const setMode = (m: ComposerMode) => {
    setError(null);
    setModeState(m);
    if (text) saveDraft(text, m);
    setSetting("lastMode", m);
  };
  const [importOpen,setImportOpen]=useState(false);
  const [importText,setImportText]=useState("");
  const [importRequirement,setImportRequirement]=useState("");
  const [importBusy,setImportBusy]=useState(false);

  const [error, setError] = useState<string | null>(null);
  const [handoffDialog,setHandoffDialog]=useState<{kind:"resource"|"plan";sessionId:string;sourceMessageId:string;brief:string;ref?:ModelRef}|null>(null);
  const [handoffBusy,setHandoffBusy]=useState(false);
  useEffect(()=>{setHandoffDialog(null);},[activeSessionId]);
  const worktree = useSettings((s) => s.sessionWorktree);
  const [starting, setStarting] = useState(false);
  const pipeline = useExecution((s) => (activeSessionId ? s.pipelines[activeSessionId] : undefined));
  const execActive = !!pipeline && (pipeline.tasks?.length ?? 0) > 0 && pipeline.status !== "DONE";
  const [execMode, setExecMode] = useState<ExecMode>("supplement");
  const [targetTask, setTargetTask] = useState("");
  const [confirm, setConfirm] = useState<ExecConfirm | null>(null);
  const [execBusy, setExecBusy] = useState(false);
  const stateOf = (id: string) => pipeline?.taskStates[id] ?? "PENDING";
  const targetTasks = pipeline?.tasks?.filter((x) => !FINISHED_STATES.includes(stateOf(x.id))) ?? [];
  const selectedTask = targetTasks.find((x) => x.id === targetTask) ?? targetTasks[0];
  const groupsFor = useMemo(
    () => ({
      plan: isDemoProject ? selectableGroups(builtinDebugCatalog(), {}, {}, "plan") : selectableGroups(
        providers,
        enabled,
        trust,
        "plan",
        blockedModels,
        banningLevel,
        modelProviderPreferences,
        modelChannelAccess,
      ),
      direct: isDemoProject ? selectableGroups(builtinDebugCatalog(), {}, {}, "direct") : selectableGroups(
        providers,
        enabled,
        trust,
        "direct",
        blockedModels,
        banningLevel,
        modelProviderPreferences,
        modelChannelAccess,
      ),
    }),
    [isDemoProject, providers, enabled, trust, blockedModels, banningLevel, modelProviderPreferences, modelChannelAccess],
  );
  const recommended = useMemo(
    () => ({
      plan: recommend(groupsFor.plan, "plan", modelProviderPreferences, modelChannelAccess),
      direct: recommend(groupsFor.direct, "direct", modelProviderPreferences, modelChannelAccess),
      // Single-model defaults to a capable direct pick (broader catalog than plan-only).
      fixed: recommend(groupsFor.direct, "direct", modelProviderPreferences, modelChannelAccess),
    }),
    [groupsFor, modelProviderPreferences, modelChannelAccess],
  );
  // A manual pick only sticks while its provider and model are still selectable in that mode.
  const valid = (m: TurnMode | "fixed", ref: ModelRef | null) => {
    const groups = m === "fixed" ? groupsFor.direct : groupsFor[m];
    return ref && groups.some((g) => g.provider.id === ref.provider && g.models.some((x) => x.key === ref.model))
      ? ref
      : null;
  };
  const directSelection = selectDirectResource(groupsFor.direct,conversation,picks.direct,{modelProviderPreferences,modelChannelAccess});
  const previewSession = activeSessionId ?? (isDemoProject ? "tokage-demo-success-en-preview" : undefined);
  const pickFor = (m: ComposerMode) => m === "direct"
    ? directSelection.ref
    : planTurn(text || "Plan", m, null, "plan", previewSession)?.ref ?? null;
  const openHandoff=(kind:"resource"|"plan",ref?:ModelRef)=>{
    if(!conversation||!activeSessionId||!project||busy)return;
    setError(null);
    setHandoffDialog({kind,ref,sessionId:activeSessionId,sourceMessageId:handoffSource(conversation),brief:buildHandoffBrief(conversation,sessionCwd(project,activeSessionId))});
  };
  const confirmHandoff=async()=>{
    const dialog=handoffDialog;
    if(!dialog||dialog.sessionId!==activeSessionId)return;
    setHandoffBusy(true);setError(null);
    try{
      if(dialog.kind==="resource"&&dialog.ref){
        useChat.getState().acceptDirectHandoff(dialog.sessionId,dialog.ref,dialog.brief,dialog.sourceMessageId);
      }else{
        const requirement=text.trim()||conversation?.messages.find(m=>m.role==="user"&&m.origin!=="tokage")?.text||"";
        await upgradeDirectSession(dialog.sessionId,requirement,dialog.brief,dialog.sourceMessageId);
        setMode("plan");setWorkspaceTab("plan");setText("");
      }
      setHandoffDialog(null);
    }catch(error){setError(String(error));}finally{setHandoffBusy(false);}
  };

  const submitExec = async (prompt: string) => {
    if (!activeSessionId || !pipeline) return;
    setError(null);
    if (execMode === "ask") {
      setText("");
      setWorkspaceTab("chat");
      if (!(await askAboutPipeline(activeSessionId, prompt))) setError(t("workspace.composer.noModels"));
      return;
    }
    if (execMode === "replan") {
      const live = pipeline.tasks.filter((x) => LIVE_STATES.includes(stateOf(x.id))).map((x) => `${x.id} · ${x.title}`);
      setConfirm({ kind: "replan", text: prompt, live });
      return;
    }
    const task = selectedTask;
    if (!task) {
      setError(t("workspace.composer.exec.noTarget"));
      return;
    }
    setConfirm({ kind: "supplement", taskId: task.id, title: task.title, live: LIVE_STATES.includes(stateOf(task.id)), text: prompt });
  };

  const runConfirm = async () => {
    const c = confirm;
    if (!c || !activeSessionId) return;
    setConfirm(null);
    setExecBusy(true);
    setText("");
    setWorkspaceTab("chat");
    const say = (msg: string) => useChat.getState().postSystemMessage(activeSessionId, msg);
    try {
      if (c.kind === "supplement") {
        const r = await supplementTask(activeSessionId, c.taskId, c.text);
        say(
          r === "continued"
            ? t("workspace.composer.exec.sent.continued", { taskId: c.taskId })
            : r === "updated"
              ? t("workspace.composer.exec.sent.updated", { taskId: c.taskId })
              : t("workspace.composer.exec.sent.finished", { taskId: c.taskId }),
        );
      } else {
        await interruptExecution(activeSessionId);
        say(t("workspace.composer.exec.sent.replanInterrupted"));
        const result = await replanSession(activeSessionId, c.text);
        if ("error" in result) {
          say(t("workspaceMsg.replanError", { error: result.error }));
        } else {
          notifyReplanReady({ sessionId: activeSessionId, ...result });
        }
      }
    } finally {
      setExecBusy(false);
    }
  };

  const importPlan=async()=>{
    if(!project||!importText.trim()||!importRequirement.trim()||importBusy)return;
    if(project.trusted!==true){setError(t("settings.cli.trust.blocked"));openTrustPrompt();return;}
    const selected=planTurn(importRequirement,mode==="fixed"?"fixed":"plan",null,"plan",activeSessionId??undefined);
    if(!selected){setError(t("workspace.composer.noModels"));return;}
    setImportBusy(true);setError(null);
    try{
      const wt=worktree?await createSessionWorktree(project.path,`s-${Date.now().toString(36)}`):undefined;
      const id=createSession(project.id,importRequirement.split("\n")[0].slice(0,60),wt);
      useChat.getState().setLockedModel(id,mode==="fixed"?selected.ref:null);
      await createRuntimePlan(id,wt?.cwd??project.path,importRequirement,selected,mode==="fixed",importText);
      setImportOpen(false);setImportText("");setImportRequirement("");setWorkspaceTab("plan");
    }catch(e){setError(String(e));}finally{setImportBusy(false);}
  };
  const canSendHandoffOnly = !execActive && mode === "fixed" && !!readyHandoff && !busy;
  const showDelegation = (inTauri || inServer) && mode === "direct" && !isDemoProject && !pipeline
    && canProposeDelegation(directSelection.ref?.provider) && debugOutput === "off";
  const submitLock = useRef(false);
  const submitRequest = async (proposal: boolean) => {
    const prompt = text.trim() || (canSendHandoffOnly ? t("workspace.handoff.sendOnlyPrompt") : "");
    if (!prompt || !project || starting || execBusy) return;
    if (proposal && (!showDelegation || busy || delegationRunning)) return;
    if (project.trusted !== true) {
      setError(t("settings.cli.trust.blocked"));
      openTrustPrompt();
      return;
    }
    if(activeSessionId&&useRuntime.getState().runs[activeSessionId]){
      setError(t("runtime.composerHint"));setWorkspaceTab("pipeline");return;
    }
    // While a turn runs, new messages line up behind it.
    if (activeSessionId && busy) {
      enqueue(activeSessionId, prompt, mode);
      setText("");
      setError(null);
      return;
    }

    // While a plan executes, the composer addresses the execution, not a new request.
    if (execActive) {
      await submitExec(prompt);
      return;
    }

    // F16.e: while a pipeline is active, triage append → task / replan / previous-or-fresh direct.
    if (activeSessionId) {
      const pipeline = useExecution.getState().pipelines[activeSessionId];
      if (pipeline && pipeline.status !== "DONE") {
        const routed = await routePipelineAppend(activeSessionId, prompt);
        if (routed?.action === "handled") {
          setText("");
          setError(null);
          setWorkspaceTab("chat");
          return;
        }
        if (routed?.action === "direct") {
          setError(null);
          setWorkspaceTab("chat");
          setText("");
          const prefer = routed.preferPrevious
            ? getLastDirectPrefer(activeSessionId)
            : null;
          // Keep single-model lock; otherwise force a direct route for plan/append follow-ups.
          const appendMode: RequestMode =
            mode === "fixed" ? "fixed" : prefer || mode === "plan" ? "direct" : mode;
          const result = await dispatchAsync(activeSessionId, prompt, appendMode, prefer);
          if (result === "noModel") setError(t("workspace.composer.noModels"));
          return;
        }
      }
    }

    const selected = planTurn(prompt, mode, null, null, previewSession);
    if (!selected) {
      setError(t("workspace.composer.noModels"));
      return;
    }
    if (proposal && !canProposeDelegation(selected.ref.provider)) return;
    setError(null);
    let sessionId = activeSessionId;
    if (!sessionId) {
      const title = prompt.split("\n")[0].slice(0, 60);
      let wt;
      if (worktree) {
        // Branch names are short; uniqueness comes from the time-based suffix.
        setStarting(true);
        try {
          wt = await createSessionWorktree(project.path, `s-${Date.now().toString(36)}`);
        } catch (e) {
          setError(t("workspace.git.worktreeFailed", { error: String(e) }));
          return;
        } finally {
          setStarting(false);
        }
      }
      sessionId = createSession(project.id, title, wt);
    } else {
      const currentSession = project?.sessions.find((s) => s.id === sessionId);
      if (currentSession) {
        if (!currentSession.worktree && worktree && project?.path) {
          try {
            const wt = await createSessionWorktree(project.path, `s-${Date.now().toString(36)}`);
            setSessionWorktree(sessionId, wt);
          } catch {
            // keep going even if worktree creation fails
          }
        }
        const defaultTitle = t("sidebar.newSession");
        const enTitle = t("sidebar.newSession", { lng: "en" });
        const zhTitle = t("sidebar.newSession", { lng: "zh" });
        if (
          currentSession.title === defaultTitle ||
          currentSession.title === enTitle ||
          currentSession.title === zhTitle ||
          currentSession.title === "New session" ||
          currentSession.title === "New Session"
        ) {
          const title = prompt.split("\n")[0].slice(0, 60);
          if (title) renameSession(sessionId, title);
        }
      }
    }
    setWorkspaceTab("chat");
    setText("");
    try {
      if (proposal) {
        await proposeDelegation(sessionId, prompt, { provider: selected.ref.provider, model: selected.variant.id });
        return;
      }
      const result = await dispatchAsync(sessionId, prompt, mode);
      if (result === "sent") return;
      if (result === "noModel") setError(t("workspace.composer.noModels"));
    } catch (cause) {
      setError(String(cause));
    }
    restoreComposerDraft(`chat:${sessionId}`, prompt, mode);
  };

  const submit=async(proposal = false)=>{
    if(submitLock.current)return;
    submitLock.current=true;
    const original=text;
    try {await submitRequest(proposal);}
    catch(error){setError(String(error));setText(current=>current||original);}
    finally {submitLock.current=false;}
  };

  /** Explicit queue shortcut (⌘↵); does not start a turn when the session is idle. */
  const queueDraft = () => {
    const prompt = text.trim();
    if (!prompt || !activeSessionId || starting || execBusy || submitLock.current) return;
    if (project?.trusted !== true) {
      setError(t("settings.cli.trust.blocked"));
      openTrustPrompt();
      return;
    }
    enqueue(activeSessionId, prompt, mode);
    setText("");
    setError(null);
  };

  const pipelineRunning = execActive && pipeline?.status === "RUNNING";
  /** Streaming turn, or idle composer while orchestration is dispatching. */
  const showStop = busy || (pipelineRunning && !text.trim());
  const handleStop = () => {
    if (!activeSessionId) return;
    // Orchestration: pause further dispatch; chat/planning stream: cancel the active turn.
    if (pipelineRunning) useExecution.getState().pauseExecution(activeSessionId);
    if (busy) void cancel(activeSessionId);
  };

  const pickerMode = execActive ? "plan" : mode;
  const groups = pickerMode === "fixed" ? groupsFor.direct : groupsFor[pickerMode];
  const selectedModel = pickFor(pickerMode);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const authGlobal = useSettings(s => s.authMode);
  const authProject = useSettings(s => project && s.authProjectModes[project.id]);
  const authSession = useAuth(s => activeSessionId && s.sessionModes[activeSessionId]);
  const expiresAt = useAuth(s => activeSessionId ? s.fullAutoGrants[activeSessionId]?.expiresAt : null);
  const codexSelected = !execActive && mode === "direct" && selectedModel?.provider === "CODEX_CLI"
    && !isDemoProject && debugOutput === "off";
  const permission = codexSelected ? chatAuthMode({
    global: authGlobal,
    project: authProject ?? null,
    session: expiresAt != null && expiresAt <= Date.now() ? null : authSession || null,
  }, groups.find(g => g.provider.id === selectedModel.provider)?.provider) : null;
  const recoveredStartup=mode==="direct"?conversation?.recoveredStartup:undefined;
  const recoveredPick=recoveredStartup?locateSpec(groupsFor.direct,`${recoveredStartup.ref.provider}:${recoveredStartup.variant.id}`):null;
  const composerOptions=recoveredStartup&&recoveredPick?{...modelOptions,[refKey(recoveredStartup.ref)]:optionsOf(recoveredPick.model,recoveredPick.variant,recoveredStartup.variant)}:modelOptions;

  const handleModelPickChange = (targetRef: ModelRef | null) => {
    setError(null);
    if (pickerMode === "direct" && activeSessionId) {
      if (targetRef === null) {
        useChat.getState().setDirectModel(activeSessionId, null);
        return;
      }
      const previous = [...(conversation?.messages ?? [])].reverse().find((m) => m.role === "assistant" && m.mode === "direct")?.ref;
      if (previous && !sameRef(previous, targetRef)) openHandoff("resource", targetRef);
      else useChat.getState().setDirectModel(activeSessionId, targetRef);
      return;
    }
    const rec = pickerMode === "fixed" ? recommended.fixed : recommended[pickerMode];
    const effectiveRef = targetRef ?? rec;
    const normalizedPick = effectiveRef && sameRef(effectiveRef, rec) ? null : effectiveRef;

    if (pickerMode === "fixed" && activeSessionId && effectiveRef) {
      const currentConv = useChat.getState().conversations[activeSessionId];
      const unsentSwitch = getUnsentModelSwitchMessage(currentConv);
      if (
        unsentSwitch?.modelSwitch &&
        !modelSwitchDelivered(unsentSwitch.modelSwitch) &&
        sameRef(effectiveRef, unsentSwitch.modelSwitch.fromRef)
      ) {
        setPick("fixed", normalizedPick);
        useChat.getState().cancelUnsentModelSwitch(activeSessionId);
        return;
      }
      if (hasUnsentSmartHandoff(currentConv)) {
        setPick("fixed", normalizedPick);
        useChat.getState().updateModelSwitchTarget(
          activeSessionId,
          effectiveRef,
          modelLabel({ provider: effectiveRef.provider, requestedModel: effectiveRef.model }),
        );
        return;
      }
      const activeSessionModel = getActiveSessionModelRef(currentConv);
      if (activeSessionModel) {
        if (sameRef(effectiveRef, activeSessionModel.ref)) {
          setPick("fixed", normalizedPick);
          useChat.getState().setLockedModel(activeSessionId, effectiveRef);
          useChat.getState().clearUnsentDirectSwitch(activeSessionId);
          return;
        }
        const currentDisplayRef = pickFor("fixed");
        if (!sameRef(effectiveRef, currentDisplayRef)) {
          setSwitchDialog({
            sessionId: activeSessionId,
            fromRef: activeSessionModel.ref,
            fromModelName: activeSessionModel.modelName,
            toRef: effectiveRef,
            toModelName: modelLabel({ provider: effectiveRef.provider, requestedModel: effectiveRef.model }),
            normalizedPick,
          });
          return;
        }
      }
    }

    setPick(pickerMode, normalizedPick);
    if (pickerMode === "fixed" && activeSessionId && effectiveRef) {
      useChat.getState().setLockedModel(activeSessionId, effectiveRef);
    }
  };
  // Resolve the stored assignment against the full catalog, even if its CLI is
  // temporarily unavailable. Supplementing a task keeps its assigned model.
  const assignedSpec = selectedTask?.assigned_model;
  const assignedPick = locateSpec(providers.map((provider) => ({ provider, models: provider.modelGroups })), assignedSpec);
  const assigned = assignedSpec ? parseSpec(assignedSpec) : null;
  const assignedProvider = assignedPick?.ref.provider ?? assigned?.provider;
  const assignedDetails = assignedPick ? optionSummary(
    assignedPick.model,
    optionsOf(assignedPick.model, assignedPick.variant, selectedTask?.model_params),
    (axis, v) => axis === "effort"
      ? t(`settings.cli.efforts.${v}` as "settings.cli.efforts.low", { defaultValue: v })
      : axis === "tier"
        ? t(`workspace.composer.picker.tiers.${v}` as "workspace.composer.picker.tiers.balance", { defaultValue: v })
        : v === "default" ? t("workspace.composer.picker.contextDefault") : v.toUpperCase(),
    { thinking: t("workspace.composer.picker.thinking"), fast: t("workspace.composer.picker.fast") },
  ) : [];
  const direct = !execActive && mode === "direct";
  const modelUnavailable = direct && directSelection.reason === "unavailable";
  const missingModel = !execActive && !busy && !selectedModel && (!!text.trim() || modelUnavailable);
  const modelProblem = missingModel || error === t("workspace.composer.noModels");
  const modalOpen = !!handoffDialog || importOpen;
  const trustError = error === t("settings.cli.trust.blocked");
  const visibleError = trustError && project?.trusted ? null : error;
  const notice = !modalOpen && (visibleError || (missingModel && t(modelUnavailable
    ? "workspace.composer.modelUnavailable" : "workspace.composer.noModels")));
  const modelDetails = direct ? <>
    <p>{t(`workspace.direct.routing.${directSelection.reason}`)}</p>
    {conversation?.directHandoff && <p>{t("workspace.direct.handoffQueued")}</p>}
    {codexSelected && <p>{t("workspace.composer.directLimit.CODEX_READ_ONLY")}</p>}
    {groupsFor.plan.some(g => directBlocked(g.provider)) && <p>{t("workspace.composer.directLimit.cursorExcluded")}</p>}
  </> : undefined;

  return (
    <div className="mx-auto w-full max-w-3xl mt-3 sm:mt-4 px-3 pb-4 sm:px-6 sm:pb-6">
      <Modal open={handoffDialog!==null} onClose={()=>!handoffBusy&&setHandoffDialog(null)} title={t(handoffDialog?.kind==="plan"?"workspace.direct.upgradeTitle":"workspace.direct.handoffTitle")}>
        <div className="space-y-3 overflow-auto p-4 text-sm">
          <p>{t(handoffDialog?.kind==="plan"?"workspace.direct.upgradeHint":"workspace.direct.handoffHint")}</p>
          {handoffDialog?.ref&&<p>{modelLabel({provider:handoffDialog.ref.provider,requestedModel:handoffDialog.ref.model})}</p>}
          {handoffDialog?.kind==="plan"&&<ModelPicker
            label={t("workspace.composer.picker.label.plan")}
            groups={groupsFor.plan}
            value={planTurn(text||"Plan","plan",null,"plan",activeSessionId??undefined)?.ref??null}
            recommended={recommended.plan}
            overridden={!!picks.plan}
            onChange={ref=>setPick("plan",ref)}
            onReset={()=>setPick("plan",null)}
            options={modelOptions}
            onOptionsChange={setModelOptions}
            disabled={handoffBusy}
            placement="down"
          />}
          <textarea aria-label={t("workspace.direct.brief")} className="min-h-64 w-full rounded border border-border bg-bg p-3 text-xs" value={handoffDialog?.brief??""} disabled={handoffBusy} onChange={e=>setHandoffDialog(d=>d?{...d,brief:e.target.value}:d)}/>
          {error&&<p role="alert" className="text-warning">{error}</p>}
          <Button disabled={handoffBusy||!handoffDialog?.brief.trim()} onClick={()=>void confirmHandoff()}>{t(handoffDialog?.kind==="plan"?"workspace.direct.createLinkedPlan":"workspace.direct.acceptHandoff")}</Button>
        </div>
      </Modal>
      {notice && <div role="alert" className="mb-2 flex flex-wrap items-baseline gap-x-2 px-1 text-xs text-warning">
        <span>{notice}</span>
        {trustError && visibleError && <button type="button" className="font-medium underline" onClick={() => openTrustPrompt()}>
          {t("taskMessage.reviewTrust")}
        </button>}
        {modelProblem && (!visibleError || visibleError === t("workspace.composer.noModels")) &&
          <button type="button" className="font-medium underline" onClick={() => {
            if (groups.length) {
              modelTrigger.current?.focus();
              modelTrigger.current?.click();
            } else {
              useUi.getState().openSettings("cli");
            }
          }}>{t(groups.length ? "workspace.composer.chooseModel" : "workspace.composer.configureCli")}</button>}
      </div>}
      <div className="relative rounded-2xl surface-card transition-shadow duration-150 focus-within:shadow-[0_0_0_1px_var(--line-strong),var(--shadow-pop)]">
        <textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setError(null); }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.shiftKey) return; // newline
            e.preventDefault();
            if (e.metaKey || e.ctrlKey) queueDraft();
            else void submit();
          }}
          rows={3}
          aria-label={busy ? t("workspace.composer.placeholderBusy") : t("workspace.composer.placeholder")}
          placeholder={busy ? t("workspace.composer.placeholderBusy") : t("workspace.composer.placeholder")}
          className="block w-full resize-none bg-transparent px-4 pt-3 text-[14px] text-fg placeholder:text-subtle focus:outline-none"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3">
          {execActive ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <ComposerModePicker selected={execMode} disabled={execBusy || busy} onChange={setExecMode}
                choices={EXEC_MODES.map(value => ({ value, label: t(`workspace.composer.exec.modes.${value}`),
                  description: t(`workspace.composer.exec.desc.${value}`) }))} />
              {execMode === "supplement" && (
                <select
                  aria-label={t("workspace.composer.exec.target")}
                  value={selectedTask?.id ?? ""}
                  disabled={targetTasks.length === 0}
                  onChange={(e) => setTargetTask(e.target.value)}
                  className="h-6 min-w-0 max-w-[10rem] truncate rounded-md bg-hover px-1.5 text-xs text-fg"
                >
                  {targetTasks.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.id} · {x.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <ComposerModePicker selected={mode === "fixed" ? "plan" : mode} disabled={busy || handoffBusy || starting}
              choices={MODES.map(value => ({ value, label: t(`workspace.composer.modes.${value}`),
                description: t(`workspace.composer.modeDesc.${value}`) }))}
              onChange={value => {
                if (value === "plan" && activeSessionId && conversation?.messages.some(m => m.role === "assistant" && m.mode === "direct")) {
                  openHandoff("plan");
                } else setMode(value);
              }}>
              {mode !== "direct" && <label className="mt-1 flex items-center justify-between gap-2 border-t border-line px-2.5 py-2 text-xs text-muted">
                {t("workspace.composer.planResources")}
                <PlanResourceSelect value={mode} disabled={busy || starting || handoffBusy} onChange={setMode} />
              </label>}
            </ComposerModePicker>
          )}
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
            {(inTauri || inServer)&&!isDemoProject&&!activeSessionId&&<Button variant="ghost" size="sm" title={t("runtime.importOrdinary")} aria-label={t("runtime.importOrdinary")} onClick={()=>{setImportRequirement(text);setImportOpen(true);}}><ListPlus className="size-4" /></Button>}
            {execActive && execMode === "supplement" ? (
              <span
                className="inline-flex h-7 min-w-0 max-w-72 items-center rounded-md px-2 text-xs text-muted"
                title={t("workspace.composer.exec.lockedModelHint")}
              >
                {assignedProvider ? (
                  <ModelLabel
                    provider={assignedProvider}
                    providerName={providers.find((p) => p.id === assignedProvider)?.name}
                    modelName={assignedPick?.model.name ?? assigned!.model}
                    details={assignedDetails}
                  />
                ) : (
                  <span className="truncate">{assigned?.model ? modelLabel(assigned.model) : t("workspace.composer.exec.lockedModel")}</span>
                )}
              </span>
            ) : (
            <ModelPicker
              label={t(`workspace.composer.picker.label.${pickerMode}`)}
              groups={groups}
              disabled={busy || handoffBusy}
              value={selectedModel}
              recommended={recommended[pickerMode]}
              overridden={pickerMode === "direct" ? directSelection.reason === "manual"
                : !!valid(pickerMode, picks[pickerMode]) && !sameRef(picks[pickerMode], recommended[pickerMode])}
              triggerRef={modelTrigger}
              placeholder={modelUnavailable && groups.length ? t("workspace.composer.chooseModel") : undefined}
              status={permission ? t(permission === "full_auto" ? "settings.security.modes.full_auto" : permission === "auto" ? "settings.security.modes.auto" : "workspace.composer.readOnly") : undefined}
              description={modelDetails}
              onChange={(ref) => handleModelPickChange(ref)}
              onReset={() => handleModelPickChange(null)}
              options={composerOptions}
              onOptionsChange={(ref,options)=>{
                setModelOptions(ref,options);
                if(activeSessionId&&sameRef(conversation?.recoveredStartup?.ref??null,ref))useChat.setState(s=>({conversations:{...s.conversations,[activeSessionId]:{...s.conversations[activeSessionId],recoveredStartup:undefined}}}));
              }}
            />
            )}
            {showDelegation && (
              <Button type="button" size="sm" variant="secondary"
                disabled={!text.trim() || busy || delegationRunning || starting}
                title={t("delegation.proposeHint")}
                onClick={() => void submit(true)}>{t("delegation.propose")}</Button>
            )}
            {activeSessionId && <MessageQueue sessionId={activeSessionId} onError={setError} onRestore={value =>
              setText(current => current.trim() ? `${current.trimEnd()}\n\n${value}` : value)} />}
            {showStop ? (
              <button
                type="button"
                aria-label={pipelineRunning ? t("workspace.composer.pauseOrchestration") : t("workspace.composer.stop")}
                title={pipelineRunning ? t("workspace.composer.pauseOrchestrationHint") : t("workspace.composer.stopHint")}
                onClick={handleStop}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-fg text-bg"
              >
                <Square className="size-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                aria-label={
                  canSendHandoffOnly && !text.trim()
                    ? t("workspace.handoff.sendHandoffOnly")
                    : t("workspace.composer.send")
                }
                title={
                  canSendHandoffOnly && !text.trim()
                    ? t("workspace.handoff.sendHandoffOnlyHint")
                    : t("workspace.composer.hint")
                }
                disabled={(!text.trim() && !canSendHandoffOnly) || starting || missingModel}
                onClick={() => void submit()}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-(image:--accent-grad) text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_2px_6px_-1px_rgba(0,0,0,0.25)] transition-[transform,filter] duration-150 enabled:hover:brightness-105 enabled:active:scale-95 disabled:opacity-40"
              >
                <ArrowUp className="size-4" />
              </button>
            )}
            {contextUsage}
          </div>
        </div>
      </div>
      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === "replan" ? t("workspace.composer.exec.replanTitle") : t("workspace.composer.exec.supplementTitle")}
        className="max-w-md"
      >
        {confirm && (
          <div className="space-y-3 p-5 text-[13px] text-fg">
            {confirm.kind === "supplement" ? (
              <p>
                {confirm.live
                  ? t("workspace.composer.exec.supplementLive", { taskId: confirm.taskId, title: confirm.title })
                  : t("workspace.composer.exec.supplementIdle", { taskId: confirm.taskId, title: confirm.title })}
              </p>
            ) : (
              <>
                <p>{t("workspace.composer.exec.replanBody")}</p>
                {confirm.live.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-5 text-muted">
                    {confirm.live.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            <p className="rounded-md bg-hover px-3 py-2 text-xs text-muted">{confirm.text}</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                {t("workspace.composer.exec.cancel")}
              </Button>
              <Button variant="primary" size="sm" onClick={() => void runConfirm()}>
                {confirm.kind === "replan" ? t("workspace.composer.exec.replanConfirm") : t("workspace.composer.exec.supplementConfirm")}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={importOpen} onClose={()=>{if(!importBusy)setImportOpen(false);}} title={t("runtime.importOrdinary")}>
        <div className="p-5 space-y-3">{error&&<p role="alert" className="text-warning">{error}</p>}<p className="text-sm">{t("runtime.importNoInference")}</p><label className="block text-sm">{t("runtime.requirement")}<textarea className="block w-full border border-border bg-transparent p-2" value={importRequirement} onChange={e=>setImportRequirement(e.target.value)}/></label><label className="block text-sm">{t("runtime.plan")}<textarea className="block min-h-60 w-full border border-border bg-transparent p-2 font-mono text-xs" value={importText} onChange={e=>setImportText(e.target.value)}/></label><Button disabled={importBusy||!importText.trim()||!importRequirement.trim()} onClick={()=>void importPlan()}>{t("runtime.importOrdinary")}</Button></div>
      </Modal>

      <Modal
        open={!!switchDialog}
        onClose={() => setSwitchDialog(null)}
        title={t("workspace.handoff.dialogTitle")}
        className="max-w-lg"
      >
        {switchDialog && (
          <div data-testid="model-switch-dialog" className="space-y-4 p-5 text-[13px] text-fg">
            <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-line bg-hover/50 px-3 py-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 rounded-md bg-elevated px-2 py-1 font-medium text-fg shadow-[0_0_0_1px_var(--line)]">
                <ProviderLogo
                  id={switchDialog.fromRef.provider}
                  name={
                    displayModel({
                      provider: switchDialog.fromRef.provider,
                      requestedModel: switchDialog.fromRef.model,
                      modelName: switchDialog.fromModelName,
                    }).provider
                  }
                  className="size-4 rounded [&>*]:size-3.5"
                />
                <span>
                  {
                    displayModel({
                      provider: switchDialog.fromRef.provider,
                      requestedModel: switchDialog.fromRef.model,
                      modelName: switchDialog.fromModelName,
                    }).label
                  }
                </span>
              </span>
              <span className="text-muted">→</span>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-elevated px-2 py-1 font-medium text-fg shadow-[0_0_0_1px_var(--line)]">
                <ProviderLogo
                  id={switchDialog.toRef.provider}
                  name={
                    displayModel({
                      provider: switchDialog.toRef.provider,
                      requestedModel: switchDialog.toRef.model,
                      modelName: switchDialog.toModelName,
                    }).provider
                  }
                  className="size-4 rounded [&>*]:size-3.5"
                />
                <span>
                  {
                    displayModel({
                      provider: switchDialog.toRef.provider,
                      requestedModel: switchDialog.toRef.model,
                      modelName: switchDialog.toModelName,
                    }).label
                  }
                </span>
              </span>
            </div>

            <p className="text-xs leading-relaxed text-muted">{t("workspace.handoff.dialogDesc")}</p>

            <div className="space-y-2.5">
              <button
                type="button"
                data-testid="model-switch-direct-btn"
                onClick={() => {
                  const d = switchDialog;
                  setSwitchDialog(null);
                  setPick("fixed", d.normalizedPick);
                  useChat.getState().recordDirectModelSwitch(d.sessionId, {
                    fromRef: d.fromRef,
                    fromModelName: d.fromModelName,
                    toRef: d.toRef,
                    toModelName: d.toModelName,
                  });
                }}
                className="block w-full rounded-xl border border-line bg-elevated/60 p-3.5 text-left transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
              >
                <div className="font-semibold text-fg">{t("workspace.handoff.directOptionTitle")}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{t("workspace.handoff.directOptionDesc")}</p>
              </button>

              <button
                type="button"
                data-testid="model-switch-smart-btn"
                onClick={() => {
                  const d = switchDialog;
                  setSwitchDialog(null);
                  setPick("fixed", d.normalizedPick);
                  setWorkspaceTab("chat");
                  const targetCwd = project ? sessionCwd(project, d.sessionId) : "";
                  void useChat.getState().startSmartModelHandoff({
                    sessionId: d.sessionId,
                    cwd: targetCwd,
                    fromRef: d.fromRef,
                    fromModelName: d.fromModelName,
                    toRef: d.toRef,
                    toModelName: d.toModelName,
                  });
                }}
                className="block w-full rounded-xl border border-accent/40 bg-accent-soft/30 p-3.5 text-left transition-colors hover:border-accent hover:bg-accent-soft/50 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <div className="font-semibold text-accent">{t("workspace.handoff.smartOptionTitle")}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{t("workspace.handoff.smartOptionDesc")}</p>
              </button>
            </div>

            <div className="flex justify-end pt-1">
              <Button variant="ghost" size="sm" onClick={() => setSwitchDialog(null)}>
                {t("workspace.composer.exec.cancel")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
      <ComposerContext worktree={worktree} onWorktree={(v) => setSetting("sessionWorktree", v)} />
    </div>
  );
}
