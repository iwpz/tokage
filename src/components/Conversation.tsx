import { CompactFailureRecovery } from "./workspace/CompactFailureRecovery";
import { DirectDelegationCard, useDirectDelegationFeed } from "./workspace/DirectDelegation";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Bot,
  Brain,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  CircleX,
  Clock,
  ExternalLink,
  FileMinus2,
  FilePen,
  FilePlus2,
  Globe,
  Loader2,
  Pause,
  Play,
  Search,
  ShieldCheck,
  Square,
  FileText,
  Terminal,
  Wrench,
} from "lucide-react";
import { cn } from "../lib/cn";
import { parseSpec } from "../lib/modelSpec";
import { useModelDisplay, useModelLabel } from "../lib/useModelLabel";
import { providerDisplayName } from "../lib/modelDisplay";
import { reconcileModel } from "../lib/modelReconcile";
import type { TaskItem, ToolKind } from "../lib/ipc";
import { messagesOf, splitReply, useChat, type ApprovalPart, type ChatMessage, type FileChange, type Part, type ToolPart } from "../stores/chat";
import { useExecution } from "../stores/execution";
import { sessionCwd, useProjects } from "../stores/projects";
import { useUi } from "../stores/ui";
import { dispatchAsync } from "../lib/dispatch";
import { modelSwitchDelivered, modelSwitchVisible } from "../lib/modelHandoff";
import { continueInterrupted, continueTask, dispatchReadyTasks, interruptExecution } from "../lib/taskRunner";
import { ApprovalCard } from "./ApprovalCard";
import { FullAutoBanner } from "./FullAutoBanner";
import { Markdown } from "./Markdown";
import { ProviderLogo } from "./ProviderLogo";
import { CompactPayload } from "./workspace/CompactPayload";
import { renderLogMsg, renderLogMsgs } from "../lib/logMsg";
import { formatToolOutput } from "../lib/formatToolOutput";

export function Conversation({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const messages = useChat((s) => messagesOf(s.conversations[sessionId]));
  const { batches, error: delegationError } = useDirectDelegationFeed(sessionId);
  const pipeline = useExecution((s) => s.pipelines[sessionId]);
  const hasPipeline = !!(pipeline?.tasks && pipeline.tasks.length > 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const last = messages[messages.length - 1];
  const lastSize = (last?.text.length ?? 0) + (last?.parts?.length ?? 0) + (last?.files?.length ?? 0);

  // Follow the stream while a reply grows or pipeline starts, unless the user scrolled up to read.
  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, lastSize, hasPipeline, batches.length]);

  // m2c: Cold start / session switch detection: check if there is an active/persisted pipeline on disk
  const project = useProjects((s) => s.projects.find((p) => p.sessions.some((x) => x.id === sessionId)));
  const cwd = project && sessionId ? sessionCwd(project, sessionId) : null;
  const loadPipelineFromDisk = useExecution((s) => s.loadPipelineFromDisk);

  useEffect(() => {
    if (!pipeline && cwd && sessionId) {
      loadPipelineFromDisk(cwd, sessionId);
    }
  }, [sessionId, cwd, pipeline, loadPipelineFromDisk]);

  const timeline = [];
  let nextBatch = 0;
  const appendBatch = () => {
    const batch = batches[nextBatch++];
    timeline.push(<li key={`delegation-${batch.id}`}><DirectDelegationCard sessionId={sessionId} batch={batch} /></li>);
  };
  for (const [index, message] of messages.entries()) {
    const timestamp = message.startedAt ?? messages[index + 1]?.startedAt;
    while (timestamp !== undefined && batches[nextBatch]?.createdAt <= timestamp) appendBatch();
    if (message.modelSwitch && !modelSwitchVisible(message)) continue;
    timeline.push(
      <li key={message.id}>
        {message.modelSwitch ? (
          <ModelSwitchItem m={message} sessionId={sessionId} />
        ) : message.role === "user" ? (
          <UserBubble m={message} />
        ) : (
          <AssistantReply m={message} sessionId={sessionId} />
        )}
      </li>,
    );
  }
  while (nextBatch < batches.length) appendBatch();

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-live="polite"
      aria-label={t("workspace.tabs.streamAria")}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <FullAutoBanner sessionId={sessionId} />
      {timeline.length === 0 && !hasPipeline && (
        <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-subtle">{t("workspace.chat.empty")}</div>
      )}
        <ol aria-label={t("workspace.tabs.chat")} className="mx-auto flex max-w-3xl flex-col gap-6 px-3 py-6 sm:px-6">
          {timeline}
          {hasPipeline && (
            <li key="plan-subagents-pipeline">
              <PlanSubagentsBanner sessionId={sessionId} />
            </li>
          )}
          {delegationError && <li role="alert" className="text-sm text-danger">{delegationError}</li>}
        </ol>
      <div ref={endRef} />
    </div>
  );
}

/** User messages longer than this (characters or lines) start folded. */
const FOLD_CHARS = 600;
const FOLD_LINES = 10;

function ModelSwitchItem({ m, sessionId }: { m: ChatMessage; sessionId: string }) {
  const { t } = useTranslation();
  const displayModel = useModelDisplay();
  const openPreview = useUi((s) => s.openPreview);
  const project = useProjects((s) => s.projects.find((p) => p.sessions.some((x) => x.id === sessionId)));
  const cwd = project ? sessionCwd(project, sessionId) : null;
  const [open, setOpen] = useState(false);
  const [sendingOnly, setSendingOnly] = useState(false);

  const sw = m.modelSwitch;
  if (!sw) return null;

  const fromModel = displayModel({
    provider: sw.fromRef.provider,
    requestedModel: sw.fromRef.model,
    modelName: sw.fromModelName,
  });
  const toModel = displayModel({
    provider: sw.toRef.provider,
    requestedModel: sw.toRef.model,
    modelName: sw.toModelName,
  });

  const handoff = sw.kind === "smart" ? sw.handoff : undefined;
  const isGenerating = handoff?.status === "generating";
  const isReady = handoff?.status === "ready";
  const isSent = handoff?.status === "sent";
  const isLocal = handoff?.source === "tokage_local";
  const delivered = modelSwitchDelivered(sw);
  const fromCaption = switchCaption(fromModel);
  const toCaption = switchCaption(toModel);

  const handleSendHandoffOnly = async () => {
    if (!isReady || sendingOnly) return;
    setSendingOnly(true);
    try {
      await dispatchAsync(sessionId, t("workspace.handoff.sendOnlyPrompt"), "fixed");
    } finally {
      setSendingOnly(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {handoff && (
        <div
          data-testid="smart-handoff-card"
          className="rounded-xl border border-line bg-elevated/60 p-3 text-xs shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={open}
              data-testid="smart-handoff-toggle"
              onClick={() => setOpen((v) => !v)}
              className="inline-flex min-w-0 flex-1 items-center gap-2 text-left text-fg focus-visible:outline-none"
            >
              <ChevronRight
                aria-hidden
                className={cn("size-3.5 shrink-0 text-muted transition-transform", open && "rotate-90")}
              />
              {isGenerating ? (
                <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin text-accent" />
              ) : (
                <CircleCheck
                  aria-hidden
                  className={cn("size-3.5 shrink-0", isReady ? "text-success" : "text-muted")}
                />
              )}
              <span className="font-medium text-fg">{t("workspace.handoff.stepTitle")}</span>
              {isGenerating && (
                <span className="truncate text-subtle">
                  {t("workspace.handoff.generatingStatus", { model: fromModel.label })}
                </span>
              )}
              {isReady && (
                <span
                  data-testid="handoff-ready-badge"
                  className="shrink-0 rounded-md bg-success/15 px-1.5 py-0.5 font-medium text-success"
                >
                  {t("workspace.handoff.readyBadge")}
                </span>
              )}
              {isSent && (
                <span className="shrink-0 rounded-md bg-hover px-1.5 py-0.5 text-muted">
                  {t("workspace.handoff.sentBadge")}
                </span>
              )}
              {isLocal && (
                <span
                  data-testid="handoff-local-badge"
                  className="shrink-0 rounded-md bg-warning/15 px-1.5 py-0.5 font-medium text-warning"
                >
                  {t("workspace.handoff.localSourceBadge")}
                </span>
              )}
              <span className="ml-auto shrink-0 text-[11px] text-muted">
                {open ? t("workspace.handoff.collapseDetail") : t("workspace.handoff.expandDetail")}
              </span>
            </button>

            {isGenerating && (
              <button
                type="button"
                data-testid="handoff-use-local-btn"
                onClick={() => void useChat.getState().switchHandoffToLocal(sessionId, m.id)}
                className="shrink-0 rounded-lg border border-line bg-hover px-2.5 py-1 text-xs font-medium text-fg hover:bg-elevated"
              >
                {t("workspace.handoff.useLocalButton")}
              </button>
            )}

            {isReady && (
              <button
                type="button"
                data-testid="send-handoff-only-btn"
                disabled={sendingOnly}
                onClick={() => void handleSendHandoffOnly()}
                className="shrink-0 rounded-lg bg-(image:--accent-grad) px-2.5 py-1 text-xs font-medium text-accent-fg shadow-xs transition-all hover:brightness-105 disabled:opacity-50"
              >
                {t("workspace.handoff.sendHandoffOnly")}
              </button>
            )}
          </div>

          {isLocal && (
            <p
              role="note"
              data-testid="handoff-local-notice"
              className="mt-2 flex items-start gap-1.5 rounded-lg bg-warning/10 px-2.5 py-1.5 text-xs text-warning"
            >
              <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {handoff.fallbackReason
                  ? t("workspace.handoff.localNoticeWithReason", { reason: handoff.fallbackReason })
                  : t("workspace.handoff.localNotice")}
              </span>
            </p>
          )}

          {isReady && (
            <p className="mt-2 text-xs text-muted">
              {t("workspace.handoff.readyHint", { model: toModel.label })}
            </p>
          )}

          {open && (
            <div
              data-testid="handoff-document-detail"
              data-selectable
              className="mt-2.5 max-h-96 overflow-y-auto rounded-lg border border-line bg-bg/60 p-3 text-xs text-fg"
            >
              {handoff.document.trim() ? (
                <Markdown
                  streaming={isGenerating}
                  text={handoff.document}
                  onOpenFile={(p) => cwd && openPreview({ root: cwd, path: p, diff: null, change: null })}
                  className="text-xs"
                />
              ) : (
                <p className="text-subtle">{t("workspace.handoff.collectingPlaceholder")}</p>
              )}
            </div>
          )}
        </div>
      )}

      {delivered && (
        <div
          role="separator"
          data-testid="model-switch-notice"
          className="flex items-center gap-3 text-xs text-muted"
        >
          <span aria-hidden className="h-px min-w-6 flex-1 bg-line" />
          <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5">
            <span>{t("workspace.handoff.dividerFrom")}</span>
            <span className="inline-flex items-center gap-1 font-medium text-fg">
              <ProviderLogo id={sw.fromRef.provider} name={fromModel.provider} className="size-3.5 rounded bg-transparent [&>*]:size-3" />
              <span>{fromCaption}</span>
            </span>
            <span>{t("workspace.handoff.switchedTo")}</span>
            <span className="inline-flex items-center gap-1 font-medium text-fg">
              <ProviderLogo id={sw.toRef.provider} name={toModel.provider} className="size-3.5 rounded bg-transparent [&>*]:size-3" />
              <span>{toCaption}</span>
            </span>
          </span>
          <span aria-hidden className="h-px min-w-6 flex-1 bg-line" />
        </div>
      )}
    </div>
  );
}

function switchCaption(display: { name: string; details: string[] }) {
  const extras = display.details.filter((detail) => !display.name.toLowerCase().includes(detail.toLowerCase()));
  return [display.name, ...extras].filter(Boolean).join(" ");
}

export function UserBubble({ m }: { m: ChatMessage }) {
  const { t } = useTranslation();
  const long = m.text.length > FOLD_CHARS || m.text.split("\n").length > FOLD_LINES;
  const [open, setOpen] = useState(false);
  const folded = long && !open;
  return (
    <div className="ml-auto flex w-fit max-w-[85%] flex-col items-end">
      {m.recoveredRawInput&&<p className="mb-1 text-xs text-muted">{t("workspace.direct.savedTransportInput")}</p>}
      <div
        data-selectable
        className={cn(
          "relative rounded-2xl bg-hover px-4 py-2.5 text-[14px] whitespace-pre-wrap text-fg",
          folded && "max-h-48 overflow-hidden",
        )}
      >
        {m.text}
        {folded && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-12 rounded-b-2xl bg-linear-to-t from-hover to-transparent" />
        )}
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 inline-flex items-center gap-0.5 rounded px-1.5 text-xs text-muted hover:text-fg"
        >
          <ChevronRight aria-hidden className={cn("size-3 transition-transform", open ? "-rotate-90" : "rotate-90")} />
          {open ? t("workspace.chat.collapse") : t("workspace.chat.expand")}
        </button>
      )}
    </div>
  );
}

function useOpenFile(m: ChatMessage) {
  const openPreview = useUi((s) => s.openPreview);
  return (path: string, f?: FileChange) => {
    if (!m.cwd) return;
    const known = f ?? m.files?.find((x) => x.path === path || x.absPath === path);
    openPreview({ root: m.cwd, path: known?.previewPath ?? known?.absPath ?? path, diff: known?.diff ?? null, change: known?.change ?? null });
  };
}

export function AssistantReply({ m, sessionId }: { m: ChatMessage; sessionId: string }) {
  const { t } = useTranslation();
  const streaming = m.status === "streaming";
  const displayModel = useModelDisplay();
  const model = displayModel({ provider: m.provider, requestedModel: m.model ?? m.modelName ?? "", modelName: m.modelName });
  const openFile = useOpenFile(m);
  const { process, answer } = splitReply(m.parts ?? []);
  const pendingApproval = m.parts?.find((p): p is ApprovalPart => p.type === "approval" && !p.resolved);
  // While the CLI is still working, the trailing text may be narration before the next step;
  // it's shown as the answer either way, and moves into the process when a step follows.
  const reported = m.reportedModel && m.reportedModel !== m.model ? m.reportedModel : null;
  // An alias or router resolving is normal; a different model than picked is worth a flag.
  const differs =
    !m.debugRoute && reported && m.provider && m.model ? reconcileModel(m.provider, m.model, reported).kind === "mismatch" : false;

  return (
    <article aria-busy={streaming} className="text-[14px] text-fg">
      <header className="mb-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-subtle">
        {m.provider && (
          <>
            <ProviderLogo id={m.provider} name={model.provider} className="size-5 rounded-md [&>*]:size-3.5" />
            <span className="font-medium text-muted" title={model.label}>{model.label}</span>
            {reported && (
              <span
                title={differs ? t("workspace.chat.reportedModelDiffers", { requested: model.label }) : t("workspace.chat.reportedModel")}
                className={cn("font-mono text-[11px]", differs && "text-warning")}
              >
                ({displayModel({ provider: m.provider, requestedModel: reported }).name})
              </span>
            )}
          </>
        )}
        {m.debugRoute && <span className="rounded bg-accent-soft px-1.5 text-accent" title={`${displayModel({ provider: m.debugRoute.requestedProvider, requestedModel: m.debugRoute.requestedModel }).label} → ${displayModel({ provider: m.debugRoute.actualProvider, requestedModel: m.debugRoute.actualModel }).label}`}>
          {t("debugProvider.route", { source: displayModel({ provider: m.debugRoute.actualProvider, requestedModel: m.debugRoute.actualModel }).label })}
        </span>}
        {m.mode && <span className="rounded bg-accent-soft px-1.5 text-accent">{t(`workspace.composer.modes.${m.mode}`)}</span>}
        {m.handoffFrom && <span>{t("workspace.direct.continuedFrom", {
          model: displayModel({ provider: m.handoffFrom.provider, requestedModel: m.handoffFrom.model }).label,
        })}</span>}
        {m.auto && <span className="rounded bg-hover px-1.5">{t("workspace.composer.modes.auto")}</span>}
      </header>

      {m.compactAction?.state === "unknown" && <p role="status" className="mb-2 text-xs text-warning">{t("workspace.context.turnUnknown")}</p>}
      <CompactPayload payload={m.compactAction?.preparedPayload} />
      <CompactFailureRecovery sessionId={sessionId} message={m} />

      {process.length > 0 && (
        <Process parts={process} m={m} live={streaming && !answer} onOpenFile={openFile} sessionId={sessionId} />
      )}

      {m.todos && m.todos.length > 0 && <TodoList items={m.todos} />}

      {answer && <Markdown streaming={streaming} text={answer} onOpenFile={(p) => openFile(p)} className="text-[14px]" />}

      {pendingApproval && (
        <ApprovalCard p={pendingApproval} m={m} sessionId={sessionId} />
      )}

      {streaming && !answer && process.length === 0 && (
        <p role="status" className="inline-flex items-center gap-1.5 text-xs text-subtle">
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          {t("workspace.chat.thinking")}
        </p>
      )}

      {m.files && m.files.length > 0 && <FileList files={m.files} onOpen={(f) => openFile(f.path, f)} />}

      <Footer m={m} hasBodyStreaming={streaming && !answer && process.length === 0} />
    </article>
  );
}

function Footer({ m, hasBodyStreaming }: { m: ChatMessage; hasBodyStreaming?: boolean }) {
  const { t } = useTranslation();
  if (m.status === "waiting_approval") {
    return null;
  }
  if (m.status === "streaming" && !hasBodyStreaming) {
    return (
      <p role="status" className="mt-2 inline-flex items-center gap-1.5 text-xs text-subtle">
        <Loader2 aria-hidden className="size-3 animate-spin" />
        {t("workspace.chat.streaming")}
      </p>
    );
  }
  if (m.status === "error") {
    // If the quota step already displays this error, do not repeat it at the bottom (P3.m7c).
    const alreadyInQuota = m.parts?.some(
      (p) => p.type === "quota" && (m.error?.includes(p.raw) || p.raw.includes(m.error || "")),
    );
    if (alreadyInQuota) {
      return null;
    }
    return (
      <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-danger">
        <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
        <span data-selectable className="whitespace-pre-wrap">
          {m.error}
        </span>
      </p>
    );
  }
  const u = m.usage;
  const bits = [
    m.status === "cancelled" ? t("workspace.chat.cancelled") : null,
    u && (u.input > 0 || u.output > 0)
      ? t("workspace.chat.usage", { input: u.input.toLocaleString(), output: u.output.toLocaleString() })
      : null,
    u?.costUsd != null ? `$${u.costUsd.toFixed(4)}` : m.status === "done" && m.provider ? t("pricing.unknownCost") : null,
    u?.credits != null ? t("workspace.chat.credits", { value: u.credits.toFixed(6) }) : null,
    u?.premiumRequests ? t("workspace.chat.premium", { count: u.premiumRequests }) : null,
    m.plan ? t("workspace.tokageDir.saved", { path: m.plan.path, version: m.plan.version }) : null,
    m.planError ? t("workspace.tokageDir.failed", { error: m.planError }) : null,
  ].filter(Boolean);
  if (bits.length === 0) return null;
  return <p className="mt-2 text-xs text-subtle tabular-nums">{bits.join(" · ")}</p>;
}

const TODO_ICONS = {
  pending: Circle,
  in_progress: Loader2,
  completed: CircleCheck,
  skipped: CircleMinus,
  failed: CircleX,
} as const;

const TODO_TONE = {
  pending: "text-subtle",
  in_progress: "text-accent",
  completed: "text-success",
  skipped: "text-subtle",
  failed: "text-danger",
} as const;

function TodoList({ items }: { items: NonNullable<ChatMessage["todos"]> }) {
  const { t } = useTranslation();
  const done = items.filter((item) => item.status === "completed").length;
  return (
    <section data-testid="todo-list" aria-label={t("workspace.chat.todos.label")} className="my-3 overflow-hidden rounded-xl surface-card">
      <header className="flex items-center justify-between border-b border-line bg-hover/40 px-3.5 py-2 text-xs text-muted">
        <span>{t("workspace.chat.todos.label")}</span>
        <span className="tabular-nums">{t("workspace.chat.todos.progress", { done, total: items.length })}</span>
      </header>
      <ul className="divide-y divide-line">
        {items.map((item) => {
          const Icon = TODO_ICONS[item.status];
          return (
            <li key={item.id} data-status={item.status} className="flex items-start gap-2 px-3 py-2 text-[13px]">
              <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", TODO_TONE[item.status], item.status === "in_progress" && "animate-spin")} />
              <span className={cn("min-w-0 flex-1", (item.status === "completed" || item.status === "skipped") && "text-muted line-through")}>{item.text}</span>
              <span className={cn("shrink-0 text-xs", TODO_TONE[item.status])}>{t(`workspace.chat.todos.${item.status}`)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Reasoning, narration and tool steps leading up to the answer. Collapsed by default. */
function Process({
  parts,
  m,
  live,
  onOpenFile,
  sessionId,
}: {
  parts: Part[];
  m: ChatMessage;
  live: boolean;
  onOpenFile: (path: string) => void;
  sessionId: string;
}) {
  const { t } = useTranslation();
  const hasQuota = parts.some((p) => p.type === "quota");
  const quotaInterrupted = parts.some((p) => p.type === "quota" && !p.retrying);
  const [open, setOpen] = useState(() => quotaInterrupted);
  const tools = parts.filter((p): p is ToolPart => p.type === "tool");
  const failed = tools.filter((p) => p.ok === false).length;
  const thought = parts.some((p) => p.type === "reasoning");
  const current = [...parts].reverse().find((p) => p.type === "tool" && !p.done) as ToolPart | undefined;
  const seconds = m.startedAt && m.endedAt ? Math.max(1, Math.round((m.endedAt - m.startedAt) / 1000)) : null;
  const hasPendingApproval = parts.some((p) => p.type === "approval" && !p.resolved);

  const summary = hasPendingApproval
    ? t("workspace.chat.approval.badge")
    : quotaInterrupted
      ? t("workspace.chat.quota.badge")
      : live
      ? current
        ? t(`workspace.chat.running.${current.tool}`, { title: current.title })
        : thought
          ? t("workspace.chat.thinking")
          : t("workspace.chat.working")
      : [
          thought ? (seconds ? t("workspace.chat.thoughtFor", { seconds }) : t("workspace.chat.thought")) : null,
          tools.length ? t("workspace.chat.steps", { count: tools.length }) : null,
          failed ? t("workspace.chat.failedSteps", { count: failed }) : null,
          hasQuota ? t("workspace.chat.quota.stepCount") : null,
        ]
          .filter(Boolean)
          .join(" · ") || t("workspace.chat.process");

  return (
    <div className="mb-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 pr-1.5 text-[13px] text-muted hover:text-fg"
      >
        {live ? (
          <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
        ) : (
          <Brain aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="truncate">{summary}</span>
        <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="mt-1.5 ml-1.5 space-y-2 border-l border-border pl-3.5">
          {parts.map((p, i) =>
            p.type === "reasoning" ? (
              <div key={i} data-selectable className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted italic">
                {p.text.trim()}
              </div>
            ) : p.type === "text" ? (
              <Markdown key={i} text={p.text} onOpenFile={onOpenFile} className="text-[13px] text-muted" />
            ) : p.type === "warning" ? (
              <div key={i} className="rounded-md border border-warning/40 bg-warning/10 p-2.5 text-[12px] text-warning dark:text-warning font-medium">
                ⚠️ {p.message}
              </div>
            ) : p.type === "quota" ? (
              <div
                key={i}
                className="rounded-md border border-danger/40 bg-danger/10 p-2.5 text-[12px] text-danger dark:text-danger"
              >
                <div className="flex items-center justify-between font-medium">
                  <span className="flex items-center gap-1.5">
                    <CircleAlert className="size-3.5 text-danger" />
                    <span>{p.retrying ? t("workspace.chat.quota.retrying") : t("workspace.chat.quota.interrupted")}</span>
                  </span>
                  {p.resetAt && (
                    <span className="font-mono text-[11px] text-subtle">
                      {t("workspace.chat.quota.resetAt", { time: p.resetAt })}
                    </span>
                  )}
                </div>
                <div className="mt-1 font-mono text-[11.5px] whitespace-pre-wrap break-all opacity-90" data-selectable>
                  {p.raw}
                </div>
              </div>
            ) : p.type === "approval" ? (
              <ApprovalCard key={p.id || i} p={p} m={m} sessionId={sessionId} />
            ) : (
              <ToolRow key={p.id || i} p={p} m={m} />
            ),
          )}
        </div>
      )}
    </div>
  );
}

const TOOL_ICONS: Record<ToolKind, typeof Terminal> = {
  command: Terminal,
  read: FileText,
  search: Search,
  edit: FilePen,
  web: Globe,
  agent: Bot,
  other: Wrench,
};

function ToolRow({ p, m }: { p: ToolPart; m: ChatMessage }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const openFile = useOpenFile(m);
  const Icon = TOOL_ICONS[p.tool];
  const isAgent = p.tool === "agent";
  const expandable = isAgent || !!p.output || !!p.detail;

  return (
    <div className="text-xs">
      <div className="flex min-w-0 items-center gap-1.5 text-muted">
        <button
          type="button"
          disabled={!expandable}
          aria-expanded={expandable ? open : undefined}
          onClick={() => setOpen(!open)}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 text-left transition-colors",
            expandable ? "cursor-pointer hover:text-fg" : "cursor-default"
          )}
        >
          <Icon aria-hidden className={cn("size-3.5 shrink-0", isAgent && "text-accent")} />
          <span className={cn("shrink-0", isAgent ? "font-semibold text-accent" : "text-subtle")}>
            {t(`workspace.chat.tools.${p.tool}`)}
          </span>
          <span className="truncate font-mono" title={p.title}>
            {p.title}
          </span>
          {isAgent && (
            <span className="shrink-0 text-[10px] text-muted rounded bg-base px-1 border border-border">
              {open ? t("executionBoard.agentClickCollapse") : t("executionBoard.agentClickExpand")}
            </span>
          )}
        </button>
        {p.files.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => openFile(f)}
            className="shrink-0 rounded px-1 font-mono text-accent hover:bg-hover"
          >
            {f.split("/").pop()}
          </button>
        ))}
        {!p.done ? (
          <Loader2 aria-label={t("workspace.chat.toolRunning")} className="size-3.5 shrink-0 animate-spin" />
        ) : p.ok === false ? (
          <CircleX aria-label={t("workspace.chat.toolFailed")} className="size-3.5 shrink-0 text-danger" />
        ) : p.ok === true ? (
          <CircleCheck aria-label={t("workspace.chat.toolOk")} className="size-3.5 shrink-0 text-success" />
        ) : null}
      </div>
      {open && (
        <div className="mt-1 ml-5 space-y-1">
          {p.detail && <p className="whitespace-pre-wrap break-words text-subtle">{p.detail}</p>}
          {p.output ? (
            <pre
              data-selectable
              className="max-h-72 overflow-auto rounded-md bg-sidebar px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-muted border border-border/50"
            >
              {formatToolOutput(p.output, m.debugRoute?.actualProvider ?? m.provider)}
            </pre>
          ) : isAgent ? (
            <p className="italic text-subtle text-[11px] py-1">
              {!p.done
                ? t("executionBoard.agentRunningHint")
                : t("executionBoard.agentDoneEmpty")}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

const CHANGE_ICONS = { added: FilePlus2, modified: FilePen, deleted: FileMinus2 };

/** "Created / edited / deleted" cards for the files a turn changed; each opens the preview. */
function FileList({ files, onOpen }: { files: FileChange[]; onOpen: (f: FileChange) => void }) {
  const { t } = useTranslation();
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <section aria-label={t("workspace.chat.files.label")} className="mt-3 overflow-hidden rounded-xl surface-card">
      <header className="flex items-center justify-between border-b border-line bg-hover/40 px-3.5 py-2 text-xs text-muted">
        <span>{t("workspace.chat.files.summary", { count: files.length })}</span>
        <Counts add={add} del={del} />
      </header>
      <ul className="divide-y divide-line">
        {files.map((f) => {
          const Icon = CHANGE_ICONS[f.change];
          const name = f.path.split(/[\\/]/).pop() ?? f.path;
          const dir = f.path.slice(0, f.path.length - name.length);
          return (
            <li key={f.absPath}>
              <button
                type="button"
                onClick={() => onOpen(f)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-hover"
              >
                <Icon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0",
                    f.change === "added" && "text-success",
                    f.change === "deleted" && "text-danger",
                    f.change === "modified" && "text-warning",
                  )}
                />
                <span className="shrink-0 text-muted">{t(`workspace.chat.files.${f.change}`)}</span>
                <span className="min-w-0 truncate" title={f.path}>
                  <span className="font-medium">{name}</span>
                  {dir && <span className="ml-1.5 font-mono text-xs text-subtle">{dir}</span>}
                </span>
                <span className="ml-auto shrink-0">
                  <Counts add={f.additions} del={f.deletions} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Counts({ add, del }: { add: number; del: number }) {
  const { t } = useTranslation();
  if (add === 0 && del === 0) return null;
  return (
    <span className="font-mono text-xs tabular-nums" aria-label={t("workspace.chat.files.lines", { add, del })}>
      <span className="text-success">+{add}</span> <span className="text-danger">−{del}</span>
    </span>
  );
}

/** Banner showing parallel subagents and queued tasks when plan execution is running. */
function PlanSubagentsBanner({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const pipeline = useExecution((s) => s.pipelines[sessionId]);
  const pauseExecution = useExecution((s) => s.pauseExecution);
  const resumeExecution = useExecution((s) => s.resumeExecution);
  const updateTaskState = useExecution((s) => s.updateTaskState);
  const setWorkspaceTab = useUi((s) => s.setWorkspaceTab);
  const [collapsed, setCollapsed] = useState(false);

  if (!pipeline || !pipeline.tasks || pipeline.tasks.length === 0) return null;

  const runningTasks = pipeline.tasks.filter((t) => pipeline.taskStates[t.id] === "RUNNING");
  const verifyingTasks = pipeline.tasks.filter((t) => pipeline.taskStates[t.id] === "VERIFYING");
  const interruptedTasks = pipeline.tasks.filter((t) => pipeline.taskStates[t.id] === "INTERRUPTED");
  const blockedTasks = pipeline.tasks.filter((t) => pipeline.taskStates[t.id] === "BLOCKED");
  const pendingTasks = pipeline.tasks.filter((t) => pipeline.taskStates[t.id] === "PENDING" || !pipeline.taskStates[t.id]);
  const doneTasks = pipeline.tasks.filter((t) => pipeline.taskStates[t.id] === "DONE");
  const isPaused = pipeline.status === "PAUSED";
  const isInterrupted = pipeline.status === "INTERRUPTED";
  const isAllDone = doneTasks.length === pipeline.tasks.length;

  const statusLabel = isAllDone
    ? t("executionBoard.statusAllDone")
    : isInterrupted
      ? t("executionBoard.statusInterrupted")
      : isPaused
        ? t("executionBoard.statusPaused")
        : blockedTasks.length > 0
          ? t("executionBoard.statusBlocked", { count: blockedTasks.length })
          : t("executionBoard.statusRunning", {
              count: runningTasks.length + verifyingTasks.length,
            });

  const handleRetryTask = (task: TaskItem) => {
    updateTaskState(sessionId, task.id, "READY", t("executionBoard.logRetry"));
    void dispatchReadyTasks(sessionId, { only: [task.id] }).catch((err) => {
      console.error(`[Conversation] retry task ${task.id} failed:`, err);
    });
  };

  const handleContinueTask = (task: TaskItem) => {
    void continueTask(sessionId, task.id).catch((err) => {
      console.error(`[Conversation] continue task ${task.id} failed:`, err);
    });
  };

  return (
    <section
      aria-label={t("executionBoard.ariaLabel")}
      className="mx-auto my-3 max-w-3xl overflow-hidden rounded-xl surface-card"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2">
          <Bot className="size-4 text-muted" />
          <span className="font-semibold text-fg">{t("executionBoard.title")}</span>
          <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent">
            {statusLabel}
          </span>
          <span className="font-mono text-[11px] text-subtle">
            {t("executionBoard.completedCount", {
              done: doneTasks.length,
              total: pipeline.tasks.length,
            })}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {!isAllDone && isInterrupted && (
            <button
              type="button"
              onClick={() => void continueInterrupted(sessionId)}
              className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-hover hover:text-fg"
            >
              <Play className="size-3 text-success" />
              <span>{t("executionBoard.continueAll")}</span>
            </button>
          )}
          {!isAllDone && !isInterrupted && runningTasks.length + verifyingTasks.length > 0 && (
            <button
              type="button"
              onClick={() => void interruptExecution(sessionId)}
              className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-hover hover:text-fg"
            >
              <Square className="size-3 text-danger" />
              <span>{t("executionBoard.interrupt")}</span>
            </button>
          )}
          {!isAllDone && !isInterrupted && (
            <button
              type="button"
              onClick={() => (isPaused ? resumeExecution(sessionId) : pauseExecution(sessionId))}
              className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-hover hover:text-fg"
            >
              {isPaused ? <Play className="size-3 text-success" /> : <Pause className="size-3 text-warning" />}
              <span>{isPaused ? t("executionBoard.resume") : t("executionBoard.pauseDispatch")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setWorkspaceTab("pipeline")}
            className="inline-flex items-center gap-1 rounded border border-border bg-base px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-hover hover:text-fg"
          >
            <ExternalLink className="size-3" />
            <span>{t("executionBoard.viewPipelineDag")}</span>
          </button>

          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-subtle hover:bg-hover hover:text-fg"
          >
            <ChevronRight className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")} />
            <span>{collapsed ? t("executionBoard.expandBoard") : t("executionBoard.collapse")}</span>
          </button>
        </div>
      </header>

      {!collapsed && (
        <div className="divide-y divide-line p-1">
          {runningTasks.length > 0 && (
            <div className="space-y-1 p-2">
              <div className="flex items-center gap-1 px-1 text-[11px] font-semibold text-accent">
                <Loader2 className="size-3 animate-spin" />
                <span>{t("executionBoard.sectionRunning", { count: runningTasks.length })}</span>
              </div>
              <div className="space-y-1.5">
                {runningTasks.map((task) => (
                  <TaskAgentRow
                    key={task.id}
                    task={task}
                    state="RUNNING"
                    logs={pipeline.taskLogs[task.id] ?? []}
                    startedAt={pipeline.taskStartedAt?.[task.id]}
                    endedAt={pipeline.taskEndedAt?.[task.id]}
                  />
                ))}
              </div>
            </div>
          )}

          {verifyingTasks.length > 0 && (
            <div className="space-y-1 p-2">
              <div className="flex items-center gap-1 px-1 text-[11px] font-semibold text-indigo-400">
                <ShieldCheck className="size-3 animate-pulse" />
                <span>{t("executionBoard.sectionVerifying", { count: verifyingTasks.length })}</span>
              </div>
              <div className="space-y-1.5">
                {verifyingTasks.map((task) => (
                  <TaskAgentRow
                    key={task.id}
                    task={task}
                    state="VERIFYING"
                    logs={pipeline.taskLogs[task.id] ?? []}
                    startedAt={pipeline.taskStartedAt?.[task.id]}
                    endedAt={pipeline.taskEndedAt?.[task.id]}
                  />
                ))}
              </div>
            </div>
          )}

          {blockedTasks.length > 0 && (
            <div className="space-y-1 p-2">
              <div className="flex items-center gap-1 px-1 text-[11px] font-semibold text-rose-400">
                <CircleX className="size-3" />
                <span>{t("executionBoard.sectionBlocked", { count: blockedTasks.length })}</span>
              </div>
              <div className="space-y-1.5">
                {blockedTasks.map((task) => (
                  <TaskAgentRow
                    key={task.id}
                    task={task}
                    state="BLOCKED"
                    logs={pipeline.taskLogs[task.id] ?? []}
                    startedAt={pipeline.taskStartedAt?.[task.id]}
                    endedAt={pipeline.taskEndedAt?.[task.id]}
                    onRetry={() => handleRetryTask(task)}
                  />
                ))}
              </div>
            </div>
          )}

          {interruptedTasks.length > 0 && (
            <div className="space-y-1 p-2">
              <div className="flex items-center gap-1 px-1 text-[11px] font-semibold text-warning">
                <CircleAlert className="size-3" />
                <span>{t("executionBoard.sectionInterrupted", { count: interruptedTasks.length })}</span>
              </div>
              <div className="space-y-1.5">
                {interruptedTasks.map((task) => (
                  <TaskAgentRow
                    key={task.id}
                    task={task}
                    state="INTERRUPTED"
                    logs={pipeline.taskLogs[task.id] ?? []}
                    startedAt={pipeline.taskStartedAt?.[task.id]}
                    endedAt={pipeline.taskEndedAt?.[task.id]}
                    onRetry={() => handleContinueTask(task)}
                  />
                ))}
              </div>
            </div>
          )}

          {pendingTasks.length > 0 && (
            <div className="space-y-1 p-2">
              <div className="flex items-center gap-1 px-1 text-[11px] font-medium text-subtle">
                <Clock className="size-3" />
                <span>{t("executionBoard.sectionPending", { count: pendingTasks.length })}</span>
              </div>
              <div className="space-y-1.5">
                {pendingTasks.map((task) => (
                  <TaskAgentRow
                    key={task.id}
                    task={task}
                    state="PENDING"
                    logs={pipeline.taskLogs[task.id] ?? []}
                  />
                ))}
              </div>
            </div>
          )}

          {doneTasks.length > 0 && (
            <div className="space-y-1 p-2">
              <div className="flex items-center gap-1 px-1 text-[11px] font-medium text-success">
                <CircleCheck className="size-3" />
                <span>{t("executionBoard.sectionDone", { count: doneTasks.length })}</span>
              </div>
              <div className="space-y-1.5">
                {doneTasks.map((task) => (
                  <TaskAgentRow
                    key={task.id}
                    task={task}
                    state="DONE"
                    logs={pipeline.taskLogs[task.id] ?? []}
                    startedAt={pipeline.taskStartedAt?.[task.id]}
                    endedAt={pipeline.taskEndedAt?.[task.id]}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function formatTaskDuration(startedAt?: number, endedAt?: number): string | null {
  if (!startedAt) return null;
  const elapsed = (endedAt || Date.now()) - startedAt;
  if (elapsed < 0) return null;
  const totalSec = Math.floor(elapsed / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return `${sec}s`;
  return `${min}m ${sec}s`;
}

function TaskAgentRow({
  task,
  state,
  logs,
  startedAt,
  endedAt,
  onRetry,
}: {
  task: TaskItem;
  state: "RUNNING" | "PENDING" | "DONE" | "INTERRUPTED" | "VERIFYING" | "BLOCKED" | "READY";
  logs: string[];
  startedAt?: number;
  endedAt?: number;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const modelLabel = useModelLabel();
  const mName = task.assigned_model ?? null;
  const modelRef = mName ? parseSpec(mName) : null;
  const durationText = formatTaskDuration(startedAt, endedAt);
  const latestLog = logs.length > 0 ? logs[logs.length - 1] : null;

  return (
    <div className="rounded-lg bg-hover/40 p-2.5 text-xs transition-colors hover:bg-hover/70">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {state === "RUNNING" ? (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent">
              <Loader2 className="size-3.5 animate-spin" />
            </div>
          ) : state === "VERIFYING" ? (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-400">
              <ShieldCheck className="size-3.5 animate-pulse" />
            </div>
          ) : state === "DONE" ? (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-success/15 text-success">
              <CircleCheck className="size-3.5" />
            </div>
          ) : state === "BLOCKED" ? (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-rose-500/15 text-rose-400">
              <CircleX className="size-3.5" />
            </div>
          ) : state === "INTERRUPTED" ? (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning">
              <CircleAlert className="size-3.5" />
            </div>
          ) : state === "READY" ? (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-sky-500/15 text-sky-400">
              <Play className="size-3" />
            </div>
          ) : (
            <div className="flex size-5 shrink-0 items-center justify-center rounded-md bg-hover text-subtle">
              <Clock className="size-3.5" />
            </div>
          )}

          <div className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
            <span className="font-mono text-subtle shrink-0">{task.id}</span>
            <span className="truncate font-medium text-fg">{task.title}</span>
            <span className="shrink-0 rounded bg-hover px-1 py-0.5 text-[10px] text-subtle">
              {task.domain}
            </span>
            {state === "VERIFYING" && (
              <span className="shrink-0 rounded bg-indigo-500/20 px-1 py-0.5 text-[10px] font-medium text-indigo-400">
                {t("executionBoard.badgeVerifying")}
              </span>
            )}
            {state === "READY" && (
              <span className="shrink-0 rounded bg-sky-500/20 px-1 py-0.5 text-[10px] font-medium text-sky-400">
                {t("executionBoard.badgeReady")}
              </span>
            )}
            {state === "BLOCKED" && (
              <span className="shrink-0 rounded bg-rose-500/20 px-1 py-0.5 text-[10px] font-medium text-rose-400">
                {t("executionBoard.badgeBlocked")}
              </span>
            )}
            {state === "INTERRUPTED" && (
              <span className="shrink-0 rounded bg-warning/20 px-1 py-0.5 text-[10px] font-medium text-warning">
                {t("executionBoard.badgeInterrupted")}
              </span>
            )}
          </div>

          {durationText && (
            <span
              className="shrink-0 font-mono text-[11px] tabular-nums text-subtle"
              title={t("executionBoard.durationTitle")}
            >
              {durationText}
            </span>
          )}

          <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted hover:text-fg">
            {expanded ? t("executionBoard.collapseLogs") : t("executionBoard.viewDetails")}
          </span>
        </button>

        {(state === "INTERRUPTED" || state === "BLOCKED") && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
          >
            <Play className="size-3" />
            <span>{state === "BLOCKED" ? t("executionBoard.rerun") : t("executionBoard.continue")}</span>
          </button>
        )}

        {mName && (
          <div className="flex shrink-0 items-center gap-1 rounded border border-border/60 bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-subtle">
            {modelRef?.provider ? (
              <ProviderLogo id={modelRef.provider} name={providerDisplayName(modelRef.provider)} className="size-4 rounded bg-transparent [&>*]:size-3.5" />
            ) : <Bot className="size-3 text-accent shrink-0" />}
            <span title={modelLabel(mName)} className="truncate max-w-[130px]">{modelLabel(mName)}</span>
          </div>
        )}
      </div>

      {!expanded && latestLog && (state === "RUNNING" || state === "VERIFYING" || state === "BLOCKED") && (
        <div className="mt-1.5 flex items-center gap-1.5 pl-7 text-[11px] text-muted truncate">
          <Terminal className="size-3 shrink-0 text-accent/80" />
          <span className="truncate font-mono">{renderLogMsg(latestLog)}</span>
        </div>
      )}

      {expanded && (
        <div className="mt-2 ml-7 space-y-1.5 pt-1 border-t border-border/40 text-[11px]">
          {task.goal && (
            <p className="text-muted leading-relaxed">
              <span className="font-semibold text-fg">{t("executionBoard.taskGoal")} </span>
              {task.goal}
            </p>
          )}
          {task.depends_on && task.depends_on.length > 0 && (
            <p className="text-subtle font-mono">
              {t("executionBoard.dependsOn", { deps: task.depends_on.join(", ") })}
            </p>
          )}
          {task.acceptance?.commands && task.acceptance.commands.length > 0 && (
            <div className="text-subtle font-mono">
              {t("executionBoard.acceptanceCommands", {
                commands: task.acceptance.commands.join(" · "),
              })}
            </div>
          )}

          {logs.length > 0 && (
            <pre
              data-selectable
              className="max-h-56 overflow-auto rounded-md bg-sidebar px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted border border-border/50"
            >
              {renderLogMsgs(logs)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
