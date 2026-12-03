import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useComposerDraft } from "../../lib/composerDraft";
import { runtimeRouteTaskMessage, runtimeRequest, runtimeSubmit, type RuntimeTaskMessagePreview, type RuntimeCommand } from "../../lib/runtime";
import { useRuntime } from "../../stores/runtime";
import { useProjects } from "../../stores/projects";
import { useUi } from "../../stores/ui";
import { RuntimeTaskContext } from "./RuntimeTaskContext";
import { Button } from "../ui";
import { ContextUsagePopover } from "../workspace/ContextUsagePopover";
import { RuntimeContextUsage } from "./RuntimeContextUsage";

/** Only a current, reviewed task destination can receive the draft. */
export function RuntimeComposer({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const snapshot = useRuntime(state => state.runs[sessionId]?.snapshot);
  const readError = useRuntime(state => state.readErrors[sessionId]);
  const workerError = useRuntime(state => state.errors[sessionId]);
  const [text, setText] = useComposerDraft(`followup:${sessionId}`);
  const [target, setTarget] = useComposerDraft(`followup-target:${sessionId}`);
  const [result, setResult] = useState<{ key: string; preview?: RuntimeTaskMessagePreview; error?: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const targetSelect = useRef<HTMLSelectElement>(null);
  const noticeId = useId();
  const [refresh, setRefresh] = useState(0);
  const key = JSON.stringify([sessionId, text, target, snapshot?.revision, snapshot?.configHash, snapshot?.approvedDigest, refresh]);

  useEffect(() => {
    if (!snapshot?.plan || !text.trim()) return;
    let active = true;
    const timer = setTimeout(() => {
      void runtimeRouteTaskMessage(sessionId, text, target || null).then(
        preview => { if (active) setResult({ key, preview }); },
        cause => { if (active) setResult({ key, error: String(cause) }); },
      );
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [key]);

  if (!snapshot) return null;
  const tasks = snapshot.plan?.plan.tasks ?? [];
  const missingTarget = !!target && !tasks.some(task => task.id === target);
  const route = result?.key === key ? result : undefined;
  const preview = route?.preview;
  const current = preview?.revision === snapshot.revision && preview.configHash === snapshot.configHash &&
    preview.planDigest === snapshot.approvedDigest;
  const taskId = current ? preview.taskId : null;
  const trusted = () => useProjects.getState().projects.find(p => p.sessions.some(s => s.id === sessionId))?.trusted === true;
  const trustMessage = t("settings.cli.trust.blocked");
  const blockingError = readError || workerError || (error === trustMessage && trusted() ? "" : error);
  const canSend = !!taskId && !!preview?.sourceTurn && !preview.unavailableReason && !busy && !blockingError;

  const submit = async () => {
    if (sending.current || !canSend || !preview || !taskId) return;
    if (!trusted()) { setError(trustMessage); return; }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await runtimeSubmit(runtimeRequest(snapshot, { type: "AppendRoutedTaskMessage", payload: {
        message: text, explicitTaskId: target || null, targetTaskId: taskId, sourceTurn: preview.sourceTurn,
        configHash: preview.configHash, confirmationDigest: preview.planDigest,
      } }));
      setText(value => value === text ? "" : value);
      setResult(undefined);
      await useRuntime.getState().refresh(sessionId);
    } catch (cause) {
      setError(String(cause));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const contextCommand = async (command: RuntimeCommand) => {
    if (sending.current) return;
    if (!trusted()) { setError(trustMessage); return; }
    sending.current = true;
    setBusy(true);
    setError("");
    try { await useRuntime.getState().command(sessionId, command); }
    catch (cause) { setError(String(cause)); }
    finally { sending.current = false; setBusy(false); }
  };
  const retryRead = () => {
    setError("");
    setRefresh(value => value + 1);
    void useRuntime.getState().refresh(sessionId).catch(cause => setError(String(cause)));
  };
  const selectTarget = () => {
    const select = targetSelect.current;
    select?.focus();
    // Some desktop webviews support focusing a native select but cannot expand it programmatically.
    try { select?.showPicker?.(); } catch { /* The focused select remains keyboard accessible. */ }
  };
  const openPipeline = () => useUi.getState().setWorkspaceTab("pipeline");
  const choose = { label: t("taskMessage.choose"), run: selectTarget };
  const pipeline = { label: t("workspace.tabs.pipeline"), run: openPipeline };
  let issue = blockingError;
  let action = { label: t("runtime.retryRead"), run: retryRead };
  if (issue === trustMessage) {
    action = { label: t("taskMessage.reviewTrust"), run: () => useUi.getState().openTrustPrompt() };
  } else if (!issue && missingTarget) {
    issue = t("taskMessage.missing", { id: target });
    action = choose;
  } else if (!issue && route?.error) {
    issue = route.error;
    if (route.error.includes("select one target explicitly")) action = choose;
  } else if (!issue && text.trim() && !snapshot.plan) {
    issue = t("taskMessage.noPlan");
    action = pipeline;
  } else if (!issue && preview && !current) {
    issue = t("taskMessage.stale");
  } else if (!issue && current && !taskId) {
    const replan = preview.route.type === "INCREMENTAL_REPLAN";
    issue = t(replan ? "taskMessage.replan" : "taskMessage.direct");
    action = replan ? pipeline : choose;
  } else if (!issue && taskId && (preview?.unavailableReason || !preview?.sourceTurn)) {
    issue = snapshot.execution?.tasks[taskId]?.state === "DONE"
      ? t("taskMessage.finished", { id: taskId })
      : preview?.unavailableReason || t("taskMessage.noWindow", { id: taskId });
    action = choose;
  }

  return <section aria-label={t("taskMessage.title")} className="mx-auto mt-3 w-full max-w-3xl px-3 pb-4 sm:mt-4 sm:px-6 sm:pb-6">
    {issue && <div id={noticeId} role="alert" className="mb-2 flex flex-wrap items-baseline gap-x-2 px-1 text-xs text-warning">
      <span>{issue}</span>
      <button type="button" disabled={busy} className="font-medium underline" onClick={action.run}>{action.label}</button>
    </div>}
    <div className="rounded-2xl surface-card focus-within:shadow-[0_0_0_1px_var(--line-strong),var(--shadow-pop)]">
      <textarea aria-label={t("taskMessage.text")} aria-describedby={issue ? noticeId : undefined}
        placeholder={t("taskMessage.text")} value={text} rows={3}
        onChange={event => { setText(event.target.value); setError(""); }}
        onKeyDown={event => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
        }}
        className="block w-full resize-y bg-transparent px-4 pt-3 text-[14px] text-fg placeholder:text-subtle focus:outline-none" />
      <div className="flex flex-wrap items-center gap-2 px-3 pb-3 pt-1">
        <select ref={targetSelect} aria-label={t("taskMessage.target")} title={t("taskMessage.hint")} value={target} disabled={busy}
          onChange={event => { setTarget(event.target.value); setError(""); }}
          className="h-7 min-w-0 max-w-[min(55%,18rem)] rounded-md bg-hover px-2 text-xs text-fg">
          <option value="">{t("taskMessage.auto")}</option>
          {missingTarget && <option value={target}>{t("taskMessage.missing", { id: target })}</option>}
          {tasks.map(task => <option key={task.id} value={task.id}>
            {task.id} · {task.title} · {snapshot.execution?.tasks[task.id]?.state ?? "PENDING"}
          </option>)}
        </select>
        <Button size="sm" variant="primary" className="ml-auto" disabled={!canSend} onClick={() => void submit()}
          title={current ? preview.route.reason : undefined}>
          {taskId ? t("taskMessage.sendTo", { id: taskId }) : t("taskMessage.send")}
        </Button>
        <ContextUsagePopover>
          <RuntimeContextUsage sessionId={sessionId} />
          {taskId && <RuntimeTaskContext key={taskId} snapshot={snapshot} taskId={taskId}
            busy={busy || !!readError || !!workerError} onCommand={command => void contextCommand(command)} />}
        </ContextUsagePopover>
      </div>
    </div>
  </section>;
}
