import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  batchIsRunning, delegationKey, delegationReport, loadDelegations, reconcileDelegation, startDelegation, stopDelegation,
  useDelegationModels, useDelegations, type DelegationAttempt, type DelegationBatch,
  type DelegationSelection, type DelegationTask,
} from "../../lib/directDelegation";
import { demoIdentity } from "../../lib/demoIdentity";
import { dispatchAsync } from "../../lib/dispatch";
import { inTauri, inServer } from "../../lib/ipc";
import { Button } from "../ui";

const FIELD = "w-full rounded-md border border-line bg-base px-2 py-1.5 text-sm text-fg";
type Options = ReturnType<typeof useDelegationModels>;

export function useDirectDelegationFeed(sessionId: string) {
  const batches = useDelegations(sessionId);
  const running = batches.some(batchIsRunning);
  const [error, setError] = useState<string | null>(null);
  const supported = (inTauri || inServer) && !demoIdentity(sessionId);
  useEffect(() => {
    if (!supported) return;
    let alive = true;
    const refresh = () => void loadDelegations(sessionId).then(
      () => { if (alive) setError(null); },
      (error) => { if (alive) setError(String(error)); },
    );
    refresh();
    const timer = running ? window.setInterval(refresh, 1200) : undefined;
    return () => { alive = false; window.clearInterval(timer); };
  }, [sessionId, running, supported]);

  return { batches, error };
}

export function DirectDelegationCard({ sessionId, batch }: { sessionId: string; batch: DelegationBatch }) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const currentOptions = useDelegationModels();
  const allowed = new Set(batch.candidates.map(delegationKey));
  const models = currentOptions.filter((model) => allowed.has(delegationKey(model.ref)));
  const active = batchIsRunning(batch);
  const action = async (fn: () => Promise<unknown>) => {
    setError(null);
    setPending(true);
    try { await fn(); }
    catch (error) { setError(String(error)); }
    finally { setPending(false); }
  };
  return <section className="space-y-3 rounded-xl border border-line bg-elevated p-4" aria-label={t("delegation.title")}>
    <header className="flex items-center justify-between gap-3">
      <h3 className="font-semibold text-fg">{t("delegation.title")}</h3>
      {active && <Button size="sm" variant="secondary" disabled={pending} onClick={() =>
        void action(() => stopDelegation(sessionId, batch.id))}>{t("delegation.stopAll")}</Button>}
    </header>
    <p className="whitespace-pre-wrap break-words text-sm text-fg">{batch.prompt}</p>
    <p className="break-all text-xs text-subtle">{t("delegation.workspace", { cwd: batch.cwd })}</p>
    <p className="text-xs text-subtle">{t("delegation.proposalStatus", {
      model: batch.proposal.actualModel ?? batch.proposal.model.model,
      status: t(`delegation.status.${batch.proposal.status}`),
    })}</p>
    {batch.proposal.error && <p role="alert" className="text-sm text-danger">{batch.proposal.error}</p>}
    {batch.proposal.status === "unknown" && <Button size="sm" variant="secondary" disabled={pending}
      onClick={() => void action(() => reconcileDelegation(sessionId, batch.id))}>{t("delegation.reconcile")}</Button>}
    {batch.jobs ? <WorkerResults batch={batch} sessionId={sessionId} pending={pending} models={models} action={action} />
      : batch.tasks.length ? <ProposedTasks tasks={batch.tasks} models={models} pending={pending} start={(selections) =>
        void action(() => startDelegation(sessionId, batch.id, selections))} />
        : batch.proposal.status === "completed" && <p className="text-sm text-subtle">{t("delegation.empty")}</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </section>;
}

function ProposedTasks({ tasks, models, pending, start }: {
  tasks: DelegationTask[]; models: Options; pending: boolean;
  start: (selections: DelegationSelection[]) => void;
}) {
  const { t } = useTranslation();
  const [drafts, edit] = useState(() => tasks.map((task) => ({ task, model: task.modelId ?? "", checked: true })));
  const selected = drafts.flatMap((row, index) => row.checked ? [{ ...row, index }] : []);
  const ready = selected.length > 0 && selected.every(({ task, model }) =>
    !!task.title.trim() && !!task.scope.trim() && !!task.deliverable.trim() && models.some((option) => delegationKey(option.ref) === model));
  const update = (index: number, patch: Partial<(typeof drafts)[number]>) =>
    edit(rows => rows.map((row, i) => i === index ? { ...row, ...patch } : row));

  return <>
    <p className="text-sm text-subtle">{t("delegation.review")}</p>
    {drafts.map(({ task, model, checked }, index) => <fieldset key={index} className="grid gap-2 rounded-lg border border-line p-3" disabled={pending}>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={checked} onChange={(e) => update(index, { checked: e.currentTarget.checked })} />
        {t("delegation.selectTask", { title: task.title })}
      </label>
      <label className="text-xs text-subtle">{t("delegation.taskTitle")}<input className={FIELD} maxLength={80} value={task.title}
        onChange={(e) => update(index, { task: { ...task, title: e.currentTarget.value } })} /></label>
      <label className="text-xs text-subtle">{t("delegation.scope")}<textarea className={FIELD} rows={2} maxLength={1000} value={task.scope}
        onChange={(e) => update(index, { task: { ...task, scope: e.currentTarget.value } })} /></label>
      <label className="text-xs text-subtle">{t("delegation.deliverable")}<textarea className={FIELD} rows={2} maxLength={650} value={task.deliverable}
        onChange={(e) => update(index, { task: { ...task, deliverable: e.currentTarget.value } })} /></label>
      <label className="text-xs text-subtle">{t("delegation.model")}
        <select className={FIELD} value={models.some((option) => delegationKey(option.ref) === model) ? model : ""}
          onChange={(e) => update(index, { model: e.currentTarget.value })}>
          <option value="">{t("delegation.chooseModel")}</option>
          {models.map((option) => <option key={delegationKey(option.ref)} value={delegationKey(option.ref)}>{option.label}</option>)}
        </select>
      </label>
      {task.modelId === model && task.reason && <p className="text-xs text-subtle">{task.reason}</p>}
    </fieldset>)}
    <Button disabled={!ready || pending} onClick={() => start(selected.map(({ index, task, model }) => ({
      index, task, attemptId: crypto.randomUUID(), model: models.find((option) => delegationKey(option.ref) === model)!.ref,
    })))}>{t("delegation.start")}</Button>
  </>;
}

function WorkerResults({ batch, sessionId, pending, models, action }: {
  batch: DelegationBatch;
  sessionId: string;
  pending: boolean;
  models: Options;
  action: (fn: () => Promise<unknown>) => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<number[]>([]);
  const [forwarded, setForwarded] = useState(false);
  const report = delegationReport(batch, selected);
  const send = async () => {
    if (!report) return;
    const prompt = t("delegation.forwardPrompt", { report, interpolation: { escapeValue: false } });
    const result = await dispatchAsync(sessionId, prompt, "direct", undefined, batch.proposal.model);
    if (result !== "sent") throw new Error(t("delegation.forwardFailed"));
    setForwarded(true);
  };

  return <>
    {batch.jobs?.map((job, index) => {
      const current = job.attempts.at(-1)!;
      const finished = current.status === "completed" && !!current.finding;
      const canRetry = (current.status === "failed" || current.status === "stopped")
        && models.some((option) => delegationKey(option.ref) === delegationKey(current.model));
      return <div className="space-y-2 rounded-lg border border-line p-3 text-sm" key={job.attempts[0].id}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-medium">{job.task.title}</h4>
          {current.status === "running" && <Button size="sm" variant="secondary" disabled={pending}
            onClick={() => action(() => stopDelegation(sessionId, batch.id, index))}>{t("delegation.stop")}</Button>}
          {current.status === "unknown" && <Button size="sm" variant="secondary" disabled={pending}
            onClick={() => action(() => reconcileDelegation(sessionId, batch.id, index))}>{t("delegation.reconcile")}</Button>}
          {canRetry && <Button size="sm" variant="secondary" disabled={pending || batchIsRunning(batch)} onClick={() => {
            setForwarded(false);
            setSelected((rows) => rows.filter((row) => row !== index));
            action(() => startDelegation(sessionId, batch.id, [{ index, task: job.task, model: current.model, attemptId: crypto.randomUUID() }], index));
          }}>{t("delegation.retry")}</Button>}
        </div>
        <AttemptDetails attempt={current} />
        {job.attempts.slice(0, -1).map((attempt, i) => <details key={attempt.id} className="text-xs">
          <summary className="cursor-pointer text-subtle">{t("delegation.attempt", { count: i + 1 })}</summary>
          <AttemptDetails attempt={attempt} />
        </details>)}
        {finished && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={selected.includes(index)} onChange={(e) => {
            const checked = e.currentTarget.checked;
            setForwarded(false);
            setSelected((rows) => checked ? [...rows, index] : rows.filter((row) => row !== index));
          }} />
          {t("delegation.selectResult")}
        </label>}
      </div>;
    })}
    <Button disabled={!report || pending || forwarded || batchIsRunning(batch)} onClick={() => action(send)}>{t("delegation.forward")}</Button>
    {forwarded && <span className="ml-2 text-xs text-subtle" role="status">{t("delegation.forwarded")}</span>}
  </>;
}

function AttemptDetails({ attempt }: { attempt: DelegationAttempt }) {
  const { t } = useTranslation();
  return <div className="space-y-2">
    <p className="text-xs text-subtle">{t("delegation.proposalStatus", {
      model: attempt.actualModel ?? attempt.model.model, status: t(`delegation.status.${attempt.status}`),
    })}</p>
    {attempt.usage && <p className="text-xs text-subtle">{t("delegation.tokens", {
      input: attempt.usage.inputTokens, output: attempt.usage.outputTokens,
    })}</p>}
    {attempt.error && <p role="alert" className="text-danger">{attempt.error}</p>}
    {attempt.finding && <div className="space-y-2 break-words">
      <p className="whitespace-pre-wrap">{attempt.finding.conclusion}</p>
      {(["evidence", "unconfirmed"] as const).map((field) => attempt.finding![field].length > 0 &&
        <div key={field}><p className="font-medium">{t(`delegation.${field}`)}</p>
          <ul className="list-disc pl-5">{attempt.finding![field].map((item, i) => <li key={i}>{item}</li>)}</ul>
        </div>)}
    </div>}
    {attempt.output && <details>
      <summary className="cursor-pointer text-subtle">{t("delegation.rawOutput")}</summary>
      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-xs">{attempt.output}</pre>
    </details>}
  </div>;
}
