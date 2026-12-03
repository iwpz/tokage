import { progressReportRequest } from "../lib/compactContext";
import { handoffSource } from "../lib/handoff";
import { legacyContextInputRequest } from "../lib/contextInputs";
import { acceptCompact, compactRequestKey, compactStartupKey, validatePendingCompact, type PendingCompact } from "../lib/contextPending";
import { prepareCompactTurn, queueCompactTurn, undoQueuedCompact, failCompactTurn, settleContextSavings, type CompactIntent } from "../lib/ipc";
import { demoConfig, demoIdentity } from "../lib/demoIdentity";
import { create } from "zustand";
import type { DebugRoute } from "../lib/debugProviderTypes";
import { debugConfig, plannedDebugRoute } from "../lib/debugProvider";
import { reconcileModel } from "../lib/modelReconcile";
import { canResumeNativeThread, type NativeThread } from "../lib/nativeSessionResume";
import {
  askYesNo,
  cancelChatTurn,
  getRepoDigest,
  ignoreTokageDir,
  onChatEvent,
  onChatEnded,
  inTauri, inServer,
  renderPlanningPrompt,
  resolveApproval as resolveApprovalIpc,
  ensureProjectContext,
  resolveSessionPlanFile,
  tokageDirExists,
  startChatTurn,
  type ChatEvent,
  type FileChangeKind,
  type ProviderId,
  type TodoItem,
  type ToolKind,
  type TurnMode,
  type UserDecision,
} from "../lib/ipc";
import i18n from "../i18n";
import { resolvePlanningDomains } from "../lib/planningDomains";
import { findModel, refKey, resolveVariant, selectableGroups, structuredModelCatalog, type ModelOptions, type ModelRef } from "../lib/models";
import {
  buildHandoffCarrierPrefix,
  buildLocalHandoffDocument,
  buildModelHandoffGenerationPrompt,
  collectSessionHandoffSnapshot,
  composeFinalModelHandoffDocument,
  getReadySmartHandoffMessage,
  getUnsentModelSwitchMessage,
  isSmartHandoffGenerating,
  modelSwitchDelivered,
  type ModelSwitchInfo,
  type SessionHandoffSnapshot,
} from "../lib/modelHandoff";
import { authLayers, chatAuthMode } from "./auth";
import { useProjects } from "./projects";
import { useProviders } from "./providers";
import { useSettings, type RequestMode } from "./settings";

export interface FileChange {
  path: string;
  absPath: string;
  /** Tokage's copy when the file lives outside the project. */
  previewPath?: string | null;
  change: FileChangeKind;
  diff: string | null;
  additions: number;
  deletions: number;
}

export interface ToolPart {
  type: "tool";
  id: string;
  tool: ToolKind;
  title: string;
  detail: string | null;
  /** null while running, or when the CLI doesn't say. */
  ok: boolean | null;
  done: boolean;
  output: string | null;
  /** Files this step changed. */
  files: string[];
}

export interface ApprovalPart {
  type: "approval";
  id: string;
  turnId?: string;
  toolId: string | null;
  command: string;
  level: string;
  reason: string;
  resolved: boolean;
  decision?: string;
}

export interface QuotaPart {
  type: "quota";
  raw: string;
  resetAt?: string | null;
  retrying: boolean;
}

/** Assistant reply content, in the order the CLI produced it. */
export type Part =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "warning"; message: string }
  | ToolPart
  | ApprovalPart
  | QuotaPart;

export interface ChatMessage {
  /** Stable native execution identity, separate from the UI message ID. */
  turnId?:string;
  recovered?:boolean;
  recoveredRawInput?:boolean;
  /** Local application notice; never a model response. */
  origin?: "tokage";
  id: string;
  role: "user" | "assistant";
  /** User: the prompt. Assistant: all reply text, for history replay. */
  text: string;
  /** Assistant only: how the turn ran. `auto` records that Tokage picked mode and model. */
  mode?: TurnMode;
  auto?: boolean;
  provider?: ProviderId;
  /** Assistant only: the picked model (merged key), for continuing on the same model. */
  ref?: ModelRef;
  model?: string;
  modelName?: string;
  /** Frozen concrete startup parameters; absent legacy records cannot authorize compaction continuity. */
  variant?: SendArgs["variant"];
  /** Report provenance and baseline captured before this extra model turn. */
  contextReport?: {sourceTurnId:string; requestId:string; baselineParams:import("../lib/contextPlanDefaults").ResolvedInWindowContextParams};
  /** Carrier receipt; completed means the turn completed, not verified native compression. */
  compactAction?: { actionId:number; method:"instruction"|"fresh"|"native"; state:"starting"|"running"|"completed"|"failed"|"cancelled"|"unknown"; preparedPayload?:string;nativeCostUsd?:number|null;nativeConfirmed?:boolean;requestMessageId?:string;failureReceipt?:"pending"|"saved"|"error";recovery?:"queued"|"ignored" };
  /** Single-model switch notice and optional smart handoff data. */
  modelSwitch?: ModelSwitchInfo;
  /** Previous model for a reviewed direct handoff on this turn. */
  handoffFrom?: ModelRef;
  /** ID of the smart handoff message carried by this assistant turn. */
  handoffCarrierMessageId?: string;
  /** Model the CLI reported running (resolved alias, or the pick of its auto router). */
  reportedModel?: string;
  /** Per-message durable identity; never inferred from the conversation current thread. */
  nativeThreadId?: string;
  nativeThreadSessionId?: string;
  debugRoute?: DebugRoute;
  /** Working directory of the turn (project or session worktree); root for file previews. */
  cwd?: string;
  parts?: Part[];
  /** Latest change per path; diffs are cumulative over the turn. */
  files?: FileChange[];
  /** Latest checklist for this turn. A new event replaces the list. */
  todos?: TodoItem[];
  status?: "streaming" | "done" | "error" | "cancelled" | "waiting_approval";
  /** Plan turns: where Tokage saved the plan (relative to `cwd`) and its version. */
  plan?: { path: string; version: number } | null;
  /** Plan turns: saving the plan failed. */
  planError?: string;
  error?: string;
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
    apiCalls?: number | null;
    contextTokens?: number | null;
    costUsd?: number | null;
    premiumRequests?: number | null;
    credits?: number | null;
    source?: "STRUCTURED" | "STDOUT_REGEX" | "ESTIMATED";
  };
  startedAt?: number;
  endedAt?: number;
}

/** A message typed while a turn runs; sent when the session is free (or right away on demand). */
export interface QueuedMessage {
  id: string;
  text: string;
  /** Composer mode when it was queued; mode and model are resolved when it is sent. */
  mode: RequestMode;
  createdAt: number;
}

export interface Conversation {
  directTip?:string|null;
  recoveryError?:string;
  recoveryUnresolved?:boolean;
  recoveredStartup?:{ref:ModelRef;variant:SendArgs["variant"]};
  /** Undefined inherits the new-session pick; null requests stable automatic routing. */
  directModel?: ModelRef | null;
  directHandoff?: {target:ModelRef; brief:string; sourceMessageId:string};
  linkedFrom?: {sessionId:string; kind:"plan-upgrade"};
  /** Explicit acceptance owned by this conversation; never copied to forks. */
  pendingCompact?: PendingCompact;
  /** Auto dismissal lasts until a new completed source turn; never copied to forks. */
  autoCompactDismissedTurnId?: string;
  messages: ChatMessage[];
  /** Waiting messages, oldest first. */
  queue?: QueuedMessage[];
  /** CLI session for the model that ran the last turn; reused only for that same model. */
  thread: NativeThread | null;
  /** Allowed command patterns for this session (P2.m3). */
  sessionAllowed?: string[];
  /**
   * Single-model mode lock for this session: planning + all task execution use this model.
   * Set when a turn is dispatched with RequestMode `"fixed"`; cleared on non-fixed dispatch.
   */
  lockedModel?: ModelRef | null;
}

export interface SendArgs {
  sessionId: string;
  cwd: string;
  text: string;
  mode: TurnMode;
  auto: boolean;
  ref: ModelRef;
  /** Concrete CLI id and parameters for the chosen options. */
  variant: { id: string; effort: string | null; fast: boolean; tier: string | null };
  modelName: string;
  /**
   * F16.b: when true (default for plan first turns), wrap `text` with
   * `renderPlanningPrompt` + RepoDigest. Set false for repair / replan prompts
   * that are already fully framed.
   */
  framePlanningPrompt?: boolean;
  /** Text sent to the CLI ahead of `text`; the conversation still shows only `text`. */
  promptPrefix?: string;
  /** One-off question: starts a fresh CLI session and leaves the session's own thread alone. */
  isolated?: boolean;
  /** Internal approval/repair follow-ups must never consume a queued user action. */
  skipContextAction?: boolean;
  contextReport?: ChatMessage["contextReport"];
  skipGenerateReport?: boolean;
  delegatedEvidence?: boolean;
}

/** Composer slots that can hold a manual model pick (includes single-model mode). */
export type ModelPickSlot = TurnMode | "fixed";

interface ChatState {
  conversations: Record<string, Conversation>;
  /** Manual model overrides per mode; null means "use the recommendation". */
  picks: Record<ModelPickSlot, ModelRef | null>;
  setPick: (mode: ModelPickSlot, ref: ModelRef | null) => void;
  setDirectModel: (sessionId: string, ref: ModelRef | null) => void;
  acceptDirectHandoff: (sessionId:string,target:ModelRef,brief:string,sourceMessageId:string)=>void;
  /** Lock / clear the session's single-model assignment. */
  setLockedModel: (sessionId: string, ref: ModelRef | null) => void;
  /** Effort / context / thinking / fast per model (`refKey`), shared by both modes. */
  modelOptions: Record<string, ModelOptions>;
  setModelOptions: (ref: ModelRef, options: ModelOptions) => void;
  queueCompact: (sessionId:string, intent:CompactIntent, automatic?:boolean) => Promise<void>;
  cancelCompact: (sessionId:string) => Promise<void>;
  retryCompactReceipt:(sessionId:string,messageId:string)=>Promise<void>;
  recoverCompactFailure:(sessionId:string,messageId:string,choice:"queue"|"ignore")=>void;
  recordDirectModelSwitch: (
    sessionId: string,
    args: { fromRef: ModelRef; fromModelName?: string; toRef: ModelRef; toModelName?: string },
  ) => void;
  clearUnsentDirectSwitch: (sessionId: string) => void;
  /** Drop a switch that has not been sent and keep the previous model session. */
  cancelUnsentModelSwitch: (sessionId: string) => void;
  updateModelSwitchTarget: (sessionId: string, toRef: ModelRef, toModelName?: string) => void;
  startSmartModelHandoff: (args: {
    sessionId: string;
    cwd: string;
    fromRef: ModelRef;
    fromModelName?: string;
    toRef: ModelRef;
    toModelName?: string;
  }) => Promise<void>;
  switchHandoffToLocal: (sessionId: string, messageId?: string, reason?: string) => Promise<void>;
  send: (args: SendArgs) => Promise<void>;
  cancel: (sessionId: string) => Promise<void>;
  resolveApproval: (sessionId: string, approvalId: string, decision: UserDecision) => Promise<void>;
  /** `front` puts it back at the head (a send that could not start). */
  enqueue: (sessionId: string, text: string, mode: RequestMode, front?: boolean) => void;
  updateQueued: (sessionId: string, id: string, text: string) => void;
  /** Takes a message out of the queue and returns it. */
  takeQueued: (sessionId: string, id: string) => QueuedMessage | null;
  removeSession: (sessionId: string) => void;
  postSystemMessage: (sessionId: string, text: string) => void;
  /**
   * Copies a finished conversation to a new session. With `nativeFork` the next turn branches
   * the CLI session (keeps its prompt cache); otherwise it starts fresh with the history replayed.
   */
  forkConversation: (sourceId: string, targetId: string, nativeFork: boolean) => void;
}

const EMPTY: Conversation = { messages: [], thread: null };
const uid = () => crypto.randomUUID();

/** Diffs above this are dropped from storage; the preview reads the file instead. */
const DIFF_KEEP = 256 * 1024;

/** Session reservations for context report, queue and carrier preparation. */
const contextReporting = new Set<string>();
const compactPreparing = new Set<string>();
const compactQueuing = new Set<string>();
const compactQueueCompletion = new Map<string,Promise<void>>();
const compactQueueEpoch = new Map<string,number>();
const turns = new Map<string, { sessionId: string; messageId: string; ref: ModelRef; isolated?: boolean; compactActionId?:number; handoffMessageId?: string; directSwitchMessageId?: string; switchDividerMessageId?: string }>();
const handoffTurns = new Map<
  string,
  {
    sessionId: string;
    messageId: string;
    snapshot: SessionHandoffSnapshot;
    streamedText: string;
  }
>();

/** Called after a turn finishes cleanly, so the queue can move on. Errors and stops pause it. */
let onTurnDone: ((sessionId: string) => void) | null = null;
export function setTurnDoneListener(fn: (sessionId: string) => void) {
  onTurnDone = fn;
}

/** Appends streamed text to the last part when it has the same type. */
function appendText(parts: Part[], type: "reasoning" | "text", text: string): Part[] {
  const last = parts[parts.length - 1];
  if (last?.type === type) return [...parts.slice(0, -1), { type, text: last.text + text }];
  return [...parts, { type, text }];
}

/** Applies one streamed event to the assistant message. */
export function reduceChatMessage(m: ChatMessage, e: ChatEvent, sessionId?: string): ChatMessage {
  const parts = m.parts ?? [];
  switch (e.kind) {
    case "debugRoute":
      return { ...m, debugRoute: e, cwd: e.workdir ?? m.cwd };
    case "thread":
      return {...m,nativeThreadId:e.id,nativeThreadSessionId:sessionId};
    case "model":
      // Remember what an alias resolved to (`opus` → the full name) for the pickers.
      if (!m.debugRoute && m.provider && m.model) {
        const r = reconcileModel(m.provider, m.model, e.name);
        if (r.kind === "resolved") useSettings.getState().recordObservedModel(m.provider, m.model, e.name);
      }
      return { ...m, reportedModel: e.name };
    case "reasoning":
      return { ...m, parts: appendText(parts, "reasoning", e.text) };
    case "text":
      return { ...m, text: m.text + e.text, parts: appendText(parts, "text", e.text) };
    case "toolStart":
      return {
        ...m,
        parts: [
          ...parts,
          { type: "tool", id: e.id, tool: e.tool, title: e.title, detail: e.detail, ok: null, done: false, output: null, files: [] },
        ],
      };
    case "toolEnd":
      return {
        ...m,
        parts: parts.map((p) => (p.type === "tool" && p.id === e.id ? { ...p, ok: e.ok, done: true, output: e.output } : p)),
      };
    case "todoList":
      return { ...m, todos: e.items };
    case "fileChange": {
      const change: FileChange = {
        path: e.path,
        absPath: e.absPath,
        previewPath: e.previewPath,
        change: e.change,
        diff: e.diff && e.diff.length <= DIFF_KEEP ? e.diff : null,
        additions: e.additions,
        deletions: e.deletions,
      };
      const files = m.files ?? [];
      const prev = files.find((f) => f.absPath === e.absPath);
      // A file created this turn stays "added" however often it is edited afterwards.
      if (prev?.change === "added" && change.change === "modified") change.change = "added";
      return {
        ...m,
        files: prev ? files.map((f) => (f === prev ? change : f)) : [...files, change],
        parts: e.toolId
          ? parts.map((p) =>
              p.type === "tool" && p.id === e.toolId && !p.files.includes(e.path) ? { ...p, files: [...p.files, e.path] } : p,
            )
          : parts,
      };
    }
    case "approvalRequest":
      return {
        ...m,
        status: "waiting_approval",
        parts: [
          ...parts,
          {
            type: "approval",
            id: e.id,
            turnId: e.turnId,
            toolId: e.toolId,
            command: e.command,
            level: e.level,
            reason: e.reason,
            resolved: false,
          },
        ],
      };
    case "approvalResolved":
      return {
        ...m,
        parts: parts.map((p) =>
          p.type === "approval" && p.id === e.id ? { ...p, resolved: true, decision: e.decision } : p,
        ),
      };
    case "warning":
      return {
        ...m,
        parts: [...parts, { type: "warning", message: e.message }],
      };
    case "quota":
      return {
        ...m,
        parts: [
          ...parts,
          {
            type: "quota",
            raw: e.raw,
            resetAt: e.resetAt,
            retrying: e.retrying,
          },
        ],
      };
    default:
      return m;
  }
}

/** Asks once per project whether `.tokage/` goes into `.gitignore` (P1.m6e). */
async function askGitignore(projectId: string, root: string) {
  const s = useSettings.getState();
  if (projectId in s.tokageGitignore) return;
  const yes = await askYesNo(i18n.t("workspace.tokageDir.ask"), i18n.t("workspace.tokageDir.title"));
  useSettings.getState().set("tokageGitignore", { ...useSettings.getState().tokageGitignore, [projectId]: yes });
  if (yes) await ignoreTokageDir(root);
}

/** Steps still marked running when the turn stopped. */
const settleTools = (parts: Part[] | undefined) =>
  parts?.map((p) => (p.type === "tool" && !p.done ? { ...p, done: true } : p));

export const useChat = create<ChatState>()(
  (set, get) => {
    const patch = (sessionId: string, messageId: string, fn: (m: ChatMessage) => ChatMessage) =>
      set((s) => {
        const conv = s.conversations[sessionId];
        if (!conv) return s;
        return {
          conversations: {
            ...s.conversations,
            [sessionId]: { ...conv, messages: conv.messages.map((m) => (m.id === messageId ? fn(m) : m)) },
          },
        };
      });

    const noteCompact = (sessionId:string, messageId:string, key:"workspace.context.nativeConfirmed"|"workspace.context.nativeCompleted"|"workspace.context.turnCompleted"|"workspace.context.turnFailed"|"workspace.context.turnCancelled"|"workspace.context.receiptFailed") => {
      if (get().conversations[sessionId]?.messages.some(m=>m.id===messageId)) get().postSystemMessage(sessionId,i18n.t(key));
    };
    const markCompactFailed = async (sessionId:string, messageId:string, actionId:number, cancelledBeforeSend:boolean) => {
      const receipt=get().conversations[sessionId]?.messages.find(m=>m.id===messageId)?.compactAction;
      if(receipt?.failureReceipt==="pending") return;
      patch(sessionId,messageId,m=>({...m,compactAction:m.compactAction?{...m.compactAction,failureReceipt:"pending"}:undefined}));
      try {
        await failCompactTurn(actionId,messageId,cancelledBeforeSend);
        patch(sessionId,messageId,m=>({...m,compactAction:m.compactAction?{...m.compactAction,failureReceipt:"saved"}:undefined}));
      } catch(error) {
        patch(sessionId,messageId,m=>({...m,compactAction:m.compactAction?{...m.compactAction,failureReceipt:"error"}:undefined}));
        console.warn("[context] failed to update action:",error);
        noteCompact(sessionId,messageId,"workspace.context.receiptFailed");
      }
    };

    const finalizeLocalHandoff = (
      sessionId: string,
      messageId: string,
      snapshot: SessionHandoffSnapshot,
      fallbackReason?: string,
    ) => {
      const document = buildLocalHandoffDocument(snapshot);
      patch(sessionId, messageId, (m) =>
        m.modelSwitch
          ? {
              ...m,
              modelSwitch: {
                ...m.modelSwitch,
                handoff: {
                  status: "ready",
                  source: "tokage_local",
                  document,
                  fallbackReason,
                },
              },
            }
          : m,
      );
    };

    const handle = (e: ChatEvent) => {
      const handoffTurn = handoffTurns.get(e.turnId);
      if (handoffTurn) {
        const { sessionId, messageId, snapshot } = handoffTurn;
        switch (e.kind) {
          case "text":
            handoffTurn.streamedText += e.text;
            patch(sessionId, messageId, (m) =>
              m.modelSwitch?.handoff?.status === "generating"
                ? {
                    ...m,
                    modelSwitch: {
                      ...m.modelSwitch,
                      handoff: {
                        ...m.modelSwitch.handoff,
                        document: handoffTurn.streamedText,
                      },
                    },
                  }
                : m,
            );
            break;
          case "approvalRequest":
          case "quota":
            if (e.kind === "quota" && e.retrying) break;
            handoffTurns.delete(e.turnId);
            void cancelChatTurn(e.turnId).catch(() => {});
            finalizeLocalHandoff(
              sessionId,
              messageId,
              snapshot,
              e.kind === "quota" ? e.raw : i18n.t("workspace.handoff.fallbackApprovalReason"),
            );
            break;
          case "done":
            handoffTurns.delete(e.turnId);
            if (handoffTurn.streamedText.trim()) {
              const document = composeFinalModelHandoffDocument(handoffTurn.streamedText, snapshot);
              patch(sessionId, messageId, (m) =>
                m.modelSwitch
                  ? {
                      ...m,
                      modelSwitch: {
                        ...m.modelSwitch,
                        handoff: {
                          status: "ready",
                          source: "model",
                          document,
                        },
                      },
                    }
                  : m,
              );
            } else {
              finalizeLocalHandoff(sessionId, messageId, snapshot, i18n.t("workspace.handoff.emptyModelOutput"));
            }
            break;
          case "error":
            handoffTurns.delete(e.turnId);
            finalizeLocalHandoff(sessionId, messageId, snapshot, e.message);
            break;
          default:
            break;
        }
        return;
      }

      const turn = turns.get(e.turnId);
      if (!turn) return;
      const { sessionId, messageId } = turn;
      switch (e.kind) {
        case "thread":
          patch(sessionId,messageId,m=>reduceChatMessage(m,e,sessionId));
          if (turn.isolated) break;
          set((s) => {
            const conv = s.conversations[sessionId] ?? EMPTY;
            return {
              conversations: { ...s.conversations, [sessionId]: { ...conv, thread: { ref: turn.ref, id: e.id, mode: conv.messages.find((m) => m.id === messageId)?.mode } } },
            };
          });
          break;
        case "approvalRequest":
          patch(sessionId, messageId, (m) => {
            const updated = reduceChatMessage(m, e);
            return {
              ...updated,
              parts: settleTools(updated.parts),
            };
          });
          break;
        case "contextCompact":
          patch(sessionId,messageId,m=>({...m,compactAction:m.compactAction?{...m.compactAction,nativeCostUsd:typeof e.receipt.costUsd==="number" && Number.isFinite(e.receipt.costUsd) && e.receipt.costUsd>=0 ? e.receipt.costUsd : null,nativeConfirmed:e.confirmed}:undefined}));
          if(e.confirmed) noteCompact(sessionId,messageId,"workspace.context.nativeConfirmed");
          break;
        case "done": {
          const waitingApproval=get().conversations[sessionId]?.messages.find(m=>m.id===messageId)?.parts?.some(p=>p.type==="approval"&&!p.resolved);
          turns.delete(e.turnId);
          patch(sessionId, messageId, (m) => ({
            ...m,
            status: waitingApproval ? "waiting_approval" : "done",
            compactAction: m.compactAction ? {...m.compactAction,state:"completed"} : undefined,
            endedAt: Date.now(),
            parts: settleTools(m.parts),
            usage: {
              input: e.inputTokens,
              output: e.outputTokens,
              cacheRead: e.cacheReadTokens,
              cacheWrite: e.cacheWriteTokens,
              apiCalls: e.apiCalls,
              contextTokens: e.contextTokens,
              costUsd: e.costUsd,
              premiumRequests: e.premiumRequests,
              credits: e.credits,
              source: e.source,
            },
          }));
          if(turn.compactActionId != null) {
            const action=get().conversations[sessionId]?.messages.find(m=>m.id===messageId)?.compactAction;
            noteCompact(sessionId,messageId,action?.method==="native" && action.nativeConfirmed?"workspace.context.nativeCompleted":"workspace.context.turnCompleted");
            const cost=action?.method==="native" ? (action.nativeConfirmed && e.costUsd!=null && action.nativeCostUsd!=null ? e.costUsd+action.nativeCostUsd : null) : e.costUsd ?? null;
            void settleContextSavings(turn.compactActionId,messageId,cost).catch(error=>{
              console.warn("[context] failed to save savings:",error);
              noteCompact(sessionId,messageId,"workspace.context.receiptFailed");
            });
          }
          if(!waitingApproval && !get().conversations[sessionId]?.messages.find(m=>m.id===messageId)?.contextReport) {
            onTurnDone?.(sessionId);
            void savePlan(sessionId, messageId);
          }
          break;
        }
        case "error":
          turns.delete(e.turnId);
          if (turn.handoffMessageId) {
            patch(sessionId, turn.handoffMessageId, (m) =>
              m.modelSwitch?.handoff ? { ...m, modelSwitch: { ...m.modelSwitch, handoff: { ...m.modelSwitch.handoff, status: "ready" } } } : m,
            );
          }
          patch(sessionId, messageId, (m) => ({
            ...m,
            status: "error",
            compactAction: m.compactAction ? {...m.compactAction,state:"failed"} : undefined,
            error: e.message,
            endedAt: Date.now(),
            parts: settleTools(m.parts),
          }));
          if(turn.compactActionId != null) {
            markCompactFailed(sessionId,messageId,turn.compactActionId,false);
            noteCompact(sessionId,messageId,"workspace.context.turnFailed");
          }
          break;
        default:
          patch(sessionId, messageId, (m) => reduceChatMessage(m, e));
      }
    };
    void onChatEvent(handle);
    void onChatEnded(event=>{
      const turn=turns.get(event.turnId);
      if(!turn)return;
      const message=get().conversations[turn.sessionId]?.messages.find(m=>m.id===turn.messageId);
      // Approval is a paused user decision, even after its CLI window exits.
      if(message?.status==="waiting_approval")turns.delete(event.turnId);
    });

    /** After a Plan turn: bootstrap `.tokage` context only (M7b).
     *  Durable plan writes go through `persist_plan`; do not dual-write `<id>.md`. */
    const savePlan = async (sessionId: string, messageId: string) => {
      const m = get().conversations[sessionId]?.messages.find((x) => x.id === messageId);
      if (!m || m.mode !== "plan" || !m.cwd || !m.text.trim()) return;
      const project = useProjects.getState().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
      try {
        const first = !(await tokageDirExists(m.cwd));
        await ensureProjectContext(m.cwd);
        const path = await resolveSessionPlanFile(m.cwd, sessionId);
        if (path) patch(sessionId, messageId, (x) => ({ ...x, plan: { path, version: x.plan?.version ?? 1 } }));
        if (first && project && !demoIdentity(sessionId) && useSettings.getState().debugProvider.output !== "mock") await askGitignore(project.id, project.path);
      } catch (err) {
        patch(sessionId, messageId, (x) => ({ ...x, planError: String(err) }));
      }
    };

    const planFileForTurn = async (cwd: string, sessionId: string, conv: Conversation) =>
      (await resolveSessionPlanFile(cwd, sessionId)) ??
      [...conv.messages].reverse().find((m) => m.plan && m.cwd === cwd)?.plan?.path ??
      null;

    const setQueue = (sessionId: string, fn: (q: QueuedMessage[]) => QueuedMessage[]) =>
      set((s) => {
        const conv = s.conversations[sessionId] ?? EMPTY;
        return { conversations: { ...s.conversations, [sessionId]: { ...conv, queue: fn(conv.queue ?? []) } } };
      });

    return {
      conversations: {},
      picks: { plan: null, direct: null, fixed: null },

      setPick: (mode, ref) => set((s) => ({ picks: { ...s.picks, [mode]: ref } })),
      setDirectModel: (sessionId,ref) => set(s=>({conversations:{...s.conversations,[sessionId]:{...(s.conversations[sessionId]??EMPTY),directModel:ref,directHandoff:undefined,...(ref?{recoveredStartup:undefined}:{})}}})),
      acceptDirectHandoff:(sessionId,target,brief,sourceMessageId)=>set(s=>{
        const conv=s.conversations[sessionId];
        if(!conv||conv.pendingCompact||isStreaming(conv)||conv.messages.some(m=>m.status==="waiting_approval")||handoffSource(conv)!==sourceMessageId||!brief.trim())throw new Error(i18n.t("workspace.direct.handoffStale"));
        return {conversations:{...s.conversations,[sessionId]:{...conv,directModel:target,recoveredStartup:undefined,directHandoff:{target,brief,sourceMessageId}}}};
      }),
      setLockedModel: (sessionId, ref) =>
        set((s) => {
          const conv = s.conversations[sessionId] ?? EMPTY;
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: { ...conv, lockedModel: ref },
            },
          };
        }),
      modelOptions: {},
      setModelOptions: (ref, options) =>
        set((s) => ({ modelOptions: { ...s.modelOptions, [refKey(ref)]: options } })),

      retryCompactReceipt:async(sessionId,messageId)=>{
        const message=get().conversations[sessionId]?.messages.find(m=>m.id===messageId);
        if(!message?.compactAction || !["failed","cancelled"].includes(message.compactAction.state)) throw new Error(i18n.t("workspace.context.recoveryUnavailable"));
        await markCompactFailed(sessionId,messageId,message.compactAction.actionId,false);
      },
      recoverCompactFailure:(sessionId,messageId,choice)=>{
        const conv=get().conversations[sessionId],index=conv?.messages.findIndex(m=>m.id===messageId) ?? -1;
        const message=conv?.messages[index],action=message?.compactAction;
        if(!conv || !action || !["failed","cancelled"].includes(action.state) || action.failureReceipt!=="saved" || action.recovery) throw new Error(i18n.t("workspace.context.recoveryUnavailable"));
        if(choice==="queue") {
          if(conv.pendingCompact || contextReporting.has(sessionId) || compactQueuing.has(sessionId) || compactPreparing.has(sessionId) || conv.messages.some(m=>m.status==="streaming" || m.status==="waiting_approval")) throw new Error(i18n.t("workspace.context.recoveryBusy"));
          const original=action.requestMessageId ? conv.messages.find(m=>m.id===action.requestMessageId) : conv.messages[index-1];
          if(original?.role!=="user" || original.origin==="tokage" || !original.text.trim() || !message.mode) throw new Error(i18n.t("workspace.context.recoveryUnavailable"));
          patch(sessionId,messageId,m=>({...m,compactAction:{...action,recovery:"queued"}}));
          get().enqueue(sessionId,original.text,message.mode,true);
        } else {patch(sessionId,messageId,m=>({...m,compactAction:{...action,recovery:"ignored"}}));}
      },

      recordDirectModelSwitch: (sessionId, { fromRef, fromModelName, toRef, toModelName }) => {
        if (get().conversations[sessionId]?.pendingCompact) {
          void get().cancelCompact(sessionId).catch(() => {});
        }
        set((s) => {
          const conv = s.conversations[sessionId] ?? EMPTY;
          const existing = getUnsentModelSwitchMessage(conv);
          const switchInfo: ModelSwitchInfo = {
            kind: "direct",
            fromRef,
            fromModelName,
            toRef,
            toModelName,
          };
          const messages = existing
            ? conv.messages.map((m) => (m.id === existing.id ? { ...m, modelSwitch: switchInfo } : m))
            : [
                ...conv.messages,
                {
                  origin: "tokage" as const,
                  id: uid(),
                  role: "assistant" as const,
                  text: "",
                  status: "done" as const,
                  startedAt: Date.now(),
                  modelSwitch: switchInfo,
                },
              ];
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: { ...conv, lockedModel: toRef, messages },
            },
          };
        });
      },

      clearUnsentDirectSwitch: (sessionId) => {
        const existing = getUnsentModelSwitchMessage(get().conversations[sessionId]);
        if (existing?.modelSwitch?.kind === "direct" && !modelSwitchDelivered(existing.modelSwitch)) {
          get().cancelUnsentModelSwitch(sessionId);
        }
      },

      cancelUnsentModelSwitch: (sessionId) => {
        const existing = getUnsentModelSwitchMessage(get().conversations[sessionId]);
        if (!existing?.modelSwitch || modelSwitchDelivered(existing.modelSwitch)) return;
        const fromRef = existing.modelSwitch.fromRef;
        for (const [turnId, handoffTurn] of [...handoffTurns]) {
          if (handoffTurn.sessionId !== sessionId || handoffTurn.messageId !== existing.id) continue;
          handoffTurns.delete(turnId);
          void cancelChatTurn(turnId).catch(() => {});
        }
        set((s) => {
          const conv = s.conversations[sessionId];
          if (!conv) return s;
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: {
                ...conv,
                lockedModel: fromRef,
                messages: conv.messages.filter((message) => message.id !== existing.id),
              },
            },
          };
        });
      },

      updateModelSwitchTarget: (sessionId, toRef, toModelName) => {
        set((s) => {
          const conv = s.conversations[sessionId];
          if (!conv) return s;
          const existing = getUnsentModelSwitchMessage(conv);
          if (!existing?.modelSwitch) return s;
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: {
                ...conv,
                lockedModel: toRef,
                messages: conv.messages.map((m) =>
                  m.id === existing.id && m.modelSwitch
                    ? { ...m, modelSwitch: { ...m.modelSwitch, toRef, toModelName } }
                    : m,
                ),
              },
            },
          };
        });
      },

      startSmartModelHandoff: async ({ sessionId, cwd, fromRef, fromModelName, toRef, toModelName }) => {
        if (get().conversations[sessionId]?.pendingCompact) {
          await get().cancelCompact(sessionId).catch(() => {});
        }
        // Cancel any in-flight handoff turn for this session first
        for (const [turnId, ht] of [...handoffTurns]) {
          if (ht.sessionId === sessionId) {
            handoffTurns.delete(turnId);
            void cancelChatTurn(turnId).catch(() => {});
          }
        }
        const convBefore = get().conversations[sessionId] ?? EMPTY;
        const existing = getUnsentModelSwitchMessage(convBefore);
        const messageId = existing?.id ?? uid();
        const turnId = uid();
        const switchInfo: ModelSwitchInfo = {
          kind: "smart",
          fromRef,
          fromModelName,
          toRef,
          toModelName,
          handoff: {
            status: "generating",
            source: "model",
            document: "",
            reportTurnId: turnId,
          },
        };
        set((s) => {
          const conv = s.conversations[sessionId] ?? EMPTY;
          const messages = existing
            ? conv.messages.map((m) => (m.id === messageId ? { ...m, modelSwitch: switchInfo } : m))
            : [
                ...conv.messages,
                {
                  origin: "tokage" as const,
                  id: messageId,
                  role: "assistant" as const,
                  text: "",
                  status: "done" as const,
                  startedAt: Date.now(),
                  modelSwitch: switchInfo,
                },
              ];
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: { ...conv, lockedModel: toRef, messages },
            },
          };
        });

        const conv = get().conversations[sessionId] ?? EMPTY;
        const snapshot = await collectSessionHandoffSnapshot({
          conv,
          sessionId,
          cwd,
          fromRef,
          fromModelName,
          toRef,
          toModelName,
        });

        const project = useProjects.getState().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
        if (project && project.trusted !== true) {
          finalizeLocalHandoff(sessionId, messageId, snapshot, i18n.t("settings.cli.trust.blocked"));
          return;
        }

        // Resolve outgoing model's variant and last turn mode
        const lastAssistant = [...conv.messages]
          .reverse()
          .find(
            (m) =>
              m.origin !== "tokage" &&
              !m.modelSwitch &&
              m.role === "assistant" &&
              (m.ref?.provider ?? m.provider) === fromRef.provider &&
              (m.ref?.model ?? m.model) === fromRef.model,
          );
        const turnMode: TurnMode = lastAssistant?.mode ?? "direct";
        let variant = lastAssistant?.variant;
        if (!variant) {
          const providers = useProviders.getState().providers;
          const {
            providerEnabled,
            providerTrust,
            blockedModels,
            modelBanningLevel,
            modelProviderPreferences,
            modelChannelAccess,
          } = useSettings.getState();
          const groups = selectableGroups(
            providers,
            providerEnabled,
            providerTrust,
            "direct",
            blockedModels,
            modelBanningLevel,
            modelProviderPreferences,
            modelChannelAccess,
          );
          const catalogModel = findModel(groups, fromRef);
          variant = catalogModel
            ? resolveVariant(catalogModel, get().modelOptions[refKey(fromRef)])
            : { id: fromRef.model, effort: null, fast: false, tier: null };
        }

        const sameModel = canResumeNativeThread(conv.thread, fromRef, turnMode);
        const resume = sameModel ? conv.thread!.id : null;
        const fork = sameModel && !!conv.thread!.fork;
        const history = conv.messages
          .filter((m) => m.origin !== "tokage" && !m.modelSwitch && m.text && m.status !== "streaming")
          .map((m) => ({ role: m.role, text: m.text }));
        const executionSource = demoConfig(sessionId, useSettings.getState().demoChunkDelayMs) ?? debugConfig();
        const planFile = await planFileForTurn(cwd, sessionId, conv);
        const providerInfo = useProviders.getState().providers.find((p) => p.id === fromRef.provider);
        const authMode = chatAuthMode(authLayers(project?.id ?? null, sessionId), providerInfo);

        handoffTurns.set(turnId, {
          sessionId,
          messageId,
          snapshot,
          streamedText: "",
        });

        try {
          await startChatTurn({
            turnId,
            cwd,
            prompt: buildModelHandoffGenerationPrompt(snapshot),
            debug: executionSource,
            mode: turnMode,
            phase: "CONTEXT",
            authMode,
            provider: fromRef.provider,
            model: variant.id,
            effort: variant.effort,
            fast: variant.fast,
            tier: variant.tier,
            history: resume ? [] : history,
            resume,
            fork,
            planFile,
            sessionId,
            projectId: project?.id,
            sessionAllowed: conv.sessionAllowed ?? [],
            timeoutTier: "STANDARD",
            timeoutMultiplier: useSettings.getState().timeoutMultiplier ?? 1.0,
            trusted:
              project?.trusted === true
                ? Object.entries(useSettings.getState().providerTrust)
                    .filter(([, v]) => v)
                    .map(([k]) => k as ProviderId)
                : [],
          });
        } catch (err) {
          if (handoffTurns.has(turnId)) {
            handoffTurns.delete(turnId);
            finalizeLocalHandoff(sessionId, messageId, snapshot, String(err));
          }
        }
      },

      switchHandoffToLocal: async (sessionId, messageId, reason) => {
        for (const [turnId, ht] of [...handoffTurns]) {
          if (ht.sessionId === sessionId && (!messageId || ht.messageId === messageId)) {
            handoffTurns.delete(turnId);
            void cancelChatTurn(turnId).catch(() => {});
            finalizeLocalHandoff(
              sessionId,
              ht.messageId,
              ht.snapshot,
              reason ?? i18n.t("workspace.handoff.switchedToLocalReason"),
            );
            return;
          }
        }
        const conv = get().conversations[sessionId];
        if (!conv) return;
        const target = messageId
          ? conv.messages.find((m) => m.id === messageId)
          : getUnsentModelSwitchMessage(conv);
        if (!target?.modelSwitch) return;
        const project = useProjects.getState().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
        const snapshot = await collectSessionHandoffSnapshot({
          conv,
          sessionId,
          cwd: project?.path ?? null,
          fromRef: target.modelSwitch.fromRef,
          fromModelName: target.modelSwitch.fromModelName,
          toRef: target.modelSwitch.toRef,
          toModelName: target.modelSwitch.toModelName,
        });
        finalizeLocalHandoff(
          sessionId,
          target.id,
          snapshot,
          reason ?? i18n.t("workspace.handoff.switchedToLocalReason"),
        );
      },

      queueCompact: async (sessionId,intent,automatic=false) => {
        if(contextReporting.has(sessionId) || compactQueuing.has(sessionId) || compactPreparing.has(sessionId)) return;
        const conv=get().conversations[sessionId];
        const settings=useSettings.getState();
        if(!conv || conv.pendingCompact || settings.contextMode==="off" || settings.debugProvider.output!=="off" || demoIdentity(sessionId)) return;
        if(automatic && (settings.contextMode!=="auto" || conv.autoCompactDismissedTurnId===intent.scope.turnId)) return;
        if(useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted!==true) throw new Error(i18n.t("contextPendingErr.trustRequired"));
        const request=legacyContextInputRequest(conv,settings.cacheAware,settings.contextMinSaving,sessionId);
        if(!request) throw new Error(i18n.t("contextPendingErr.currentContextUnavailable"));
        const epoch=compactQueueEpoch.get(sessionId) ?? 0;
        compactQueuing.add(sessionId);
        let finishQueue!:()=>void;
        compactQueueCompletion.set(sessionId,new Promise<void>(resolve=>{finishQueue=resolve;}));
        let actionId:number|undefined;
        try {
          const {resolveContextInputs}=await import("../lib/ipc");
          const inputs=await resolveContextInputs(request);
          if(JSON.stringify(inputs.compactIntent)!==JSON.stringify(intent)) throw new Error(i18n.t("contextPendingErr.suggestionChanged"));
          if(automatic && inputs.automaticQueueSuppressed) return;
          const source=conv.messages.find(m=>m.id===intent.scope.turnId);
          if(!source?.variant) throw new Error(i18n.t("contextPendingErr.startupMissing"));
          const accepted=acceptCompact(request,inputs);
          actionId=await queueCompactTurn(request,intent,automatic);
          const current=get().conversations[sessionId], live=useSettings.getState();
          const latest=legacyContextInputRequest(current,live.cacheAware,live.contextMinSaving,sessionId);
          if(!current || current.pendingCompact || !latest || compactRequestKey(latest)!==accepted.requestKey ||
             (compactQueueEpoch.get(sessionId) ?? 0)!==epoch || live.contextMode==="off" || live.debugProvider.output!=="off" ||
             useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted!==true ||
             (automatic && (live.contextMode!=="auto" || current.autoCompactDismissedTurnId===intent.scope.turnId))) {
            await undoQueuedCompact(actionId,sessionId); return;
          }
          const pendingCompact={...accepted,actionId,automatic,startupKey:compactStartupKey(source.variant),cwd:source.cwd};
          set(s=>({conversations:{...s.conversations,[sessionId]:{...s.conversations[sessionId],pendingCompact}}}));
          get().postSystemMessage(sessionId,i18n.t(automatic?"workspace.context.autoQueued":"workspace.context.queued"));
        } finally {compactQueuing.delete(sessionId);compactQueueCompletion.delete(sessionId);finishQueue();}
      },
      cancelCompact: async sessionId => {
        compactQueueEpoch.set(sessionId,(compactQueueEpoch.get(sessionId) ?? 0)+1);
        const conv=get().conversations[sessionId];
        if(!conv) return;
        const pending=conv.pendingCompact;
        const source=pending?.intent.scope.turnId ?? [...conv.messages].reverse().find(m=>m.role==="assistant" && m.endedAt!=null)?.id;
        set(s=>({conversations:{...s.conversations,[sessionId]:{...s.conversations[sessionId],pendingCompact:undefined,autoCompactDismissedTurnId:source}}}));
        if(!pending) return;
        try {
          if(pending.actionId!=null && !compactPreparing.has(sessionId)) await undoQueuedCompact(pending.actionId,sessionId);
          get().postSystemMessage(sessionId,i18n.t("workspace.context.queueCancelled"));
        } catch(error) {
          get().postSystemMessage(sessionId,i18n.t("workspace.context.receiptFailed"));
          throw error;
        }
      },
      send: async ({
        sessionId,
        cwd,
        text,
        mode,
        auto,
        ref,
        variant,
        modelName,
        framePlanningPrompt,
        promptPrefix,
        isolated,
        skipContextAction,
        contextReport,
        skipGenerateReport,
        delegatedEvidence,
      }) => {
        if((contextReporting.has(sessionId) || isSmartHandoffGenerating(get().conversations[sessionId])) && !contextReport) {
          if (delegatedEvidence) throw new Error(i18n.t("delegation.forwardFailed"));
          get().enqueue(sessionId,text,mode);return;
        }
        const readyHandoffBefore = !isolated && !skipContextAction && !contextReport
          ? getReadySmartHandoffMessage(get().conversations[sessionId])
          : null;
        if(!readyHandoffBefore && !get().conversations[sessionId]?.directHandoff && !contextReport && !skipGenerateReport && !isolated && !skipContextAction && !promptPrefix && useSettings.getState().contextGenerateReport && useSettings.getState().contextMode!=="off") {
          await compactQueueCompletion.get(sessionId);
          const before=get().conversations[sessionId], settings=useSettings.getState();
          if(before && useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted===true && !before.messages.some(m=>m.status==="streaming" || m.status==="waiting_approval") &&
             (before.pendingCompact || settings.contextMode==="auto") && settings.debugProvider.output==="off" && !demoIdentity(sessionId)) {
            const request=legacyContextInputRequest(before,settings.cacheAware,settings.contextMinSaving,sessionId);
            const source=before.messages.find(m=>m.id===request?.retention?.turnId);
            if(request && source && !source.contextReport && source.variant && source.model===variant.id && source.cwd===cwd &&
               compactStartupKey(source.variant)===compactStartupKey(variant) && canResumeNativeThread(before.thread,ref,mode) && !before.thread?.fork &&
               before.autoCompactDismissedTurnId!==source.id) {
              let started=true;
              contextReporting.add(sessionId);
              const decisionEpoch=compactQueueEpoch.get(sessionId) ?? 0;
              try {
                const {resolveContextInputs}=await import("../lib/ipc");
                const inputs=await resolveContextInputs(request);
                if(before.pendingCompact) validatePendingCompact(before.pendingCompact,request,ref.provider,variant.id,mode);
                if(inputs.warmNow && !inputs.automaticQueueSuppressed && inputs.compactIntent?.nextTurn.type==="FRESH_WINDOW_BRIEF" &&
                   inputs.cooldown.known && !inputs.preview.cooldownBlocked && (inputs.preview.cooldownRemainingTurns ?? 0)===0 &&
                   ["COMPACT","FRESH"].includes(inputs.preview.recommendedAction) && !inputs.compactIntent.retained.progress?.modelReport) {
                  const authorized=useSettings.getState();
                  if((compactQueueEpoch.get(sessionId) ?? 0)!==decisionEpoch || !authorized.contextGenerateReport || authorized.contextMode==="off" ||
                     ((before.pendingCompact?.automatic ?? true) && authorized.contextMode!=="auto") || authorized.debugProvider.output!=="off" || useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted!==true ||
                     compactRequestKey(legacyContextInputRequest(get().conversations[sessionId],authorized.cacheAware,authorized.contextMinSaving,sessionId)!)!==compactRequestKey(request)) throw new Error(i18n.t("contextPendingErr.reportAuthChanged"));
                  const automatic=before.pendingCompact?.automatic ?? true;
                  const epoch=decisionEpoch+(before.pendingCompact ? 1 : 0);
                  if(before.pendingCompact) await get().cancelCompact(sessionId);
                  const launchSettings=useSettings.getState();
                  if((compactQueueEpoch.get(sessionId) ?? 0)!==epoch || !launchSettings.contextGenerateReport || launchSettings.contextMode==="off" ||
                     (automatic && launchSettings.contextMode!=="auto") || launchSettings.debugProvider.output!=="off" ||
                     useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted!==true) throw new Error(i18n.t("contextPendingErr.reportLaunchCancelled"));
                  const requestId=uid();
                  let unsubscribe=()=>{};
                  const completed=new Promise<void>((resolve,reject)=>{
                    unsubscribe=useChat.subscribe(state=>{
                      const conv=state.conversations[sessionId];
                      if(!conv) {reject(new Error(i18n.t("contextPendingErr.sessionRemoved")));return;}
                      const report=conv.messages.find(m=>m.contextReport?.requestId===requestId);
                      if(report?.status==="done" && report.endedAt!=null && !report.error) resolve();
                      else if(report && (report.error || ["error","cancelled","waiting_approval"].includes(report.status ?? ""))) reject(new Error(report.error || i18n.t("contextPendingErr.reportStopped")));
                    });
                  });
                  // Attach a handler before launch: synchronous mocked/live completion
                  // or launch failure must never produce an unhandled rejection.
                  void completed.catch(()=>{});
                  try {
                    await get().send({sessionId,cwd,text:progressReportRequest(useSettings.getState().contextTuning?.reportTokenLimit??300),mode,auto:false,ref,variant,modelName,
                      framePlanningPrompt:false,skipContextAction:true,
                      contextReport:{sourceTurnId:source.id,requestId,baselineParams:inputs.params}});
                    await completed;
                  } finally {unsubscribe();}
                  const live=useSettings.getState(),current=get().conversations[sessionId];
                  if((compactQueueEpoch.get(sessionId) ?? 0)!==epoch || !live.contextGenerateReport || live.contextMode==="off" ||
                     (automatic && live.contextMode!=="auto") || live.debugProvider.output!=="off" ||
                     useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted!==true) throw new Error(i18n.t("contextPendingErr.handoffAuthChanged"));
                  const next=legacyContextInputRequest(current,live.cacheAware,live.contextMinSaving,sessionId);
                  if(!next) throw new Error(i18n.t("contextPendingErr.reportWindowUnavailable"));
                  const fresh=await resolveContextInputs(next);
                  if(!fresh.compactIntent || fresh.compactIntent.nextTurn.type!=="FRESH_WINDOW_BRIEF" || !["COMPACT","FRESH"].includes(fresh.preview.recommendedAction)) throw new Error(i18n.t("contextPendingErr.recChangedAfterReport"));
                  if((compactQueueEpoch.get(sessionId) ?? 0)!==epoch || !useSettings.getState().contextGenerateReport) throw new Error(i18n.t("contextPendingErr.handoffCancelled"));
                  contextReporting.delete(sessionId);
                  const queueReport=get().queueCompact(sessionId,fresh.compactIntent,automatic);
                  contextReporting.add(sessionId);
                  await queueReport;
                  if((compactQueueEpoch.get(sessionId) ?? 0)!==epoch || !useSettings.getState().contextGenerateReport) {
                    await get().cancelCompact(sessionId);
                    throw new Error(i18n.t("contextPendingErr.handoffCancelled"));
                  }
                  if(!get().conversations[sessionId]?.pendingCompact) throw new Error(i18n.t("contextPendingErr.reportNotQueued"));
                  contextReporting.delete(sessionId);started=false;
                  await get().send({sessionId,cwd,text,mode,auto,ref,variant,modelName,framePlanningPrompt,promptPrefix,isolated,skipContextAction,skipGenerateReport:true});
                  return;
                }
              } catch(error) {
                if(!get().conversations[sessionId]) return;
                get().enqueue(sessionId,text,mode,true);
                get().postSystemMessage(sessionId,`${i18n.t("workspace.context.prepareFailed")} ${String(error)}`);return;
              } finally {if(started)contextReporting.delete(sessionId);}
            }
          }
        }
        // Auto is opt-in and applies only to ordinary user sends. It never
        // launches a report/model just because the preview changed.
        if(!readyHandoffBefore && !get().conversations[sessionId]?.directHandoff && !isolated && !skipContextAction && !promptPrefix && useSettings.getState().contextMode==="auto") {
          await compactQueueCompletion.get(sessionId);
          const before=get().conversations[sessionId], settings=useSettings.getState();
          if(before && !before.pendingCompact && settings.debugProvider.output==="off" && !demoIdentity(sessionId)) {
            const request=legacyContextInputRequest(before,settings.cacheAware,settings.contextMinSaving,sessionId);
            if(request && before.autoCompactDismissedTurnId!==request.retention?.turnId) {
              try {
                const {resolveContextInputs}=await import("../lib/ipc");
                const inputs=await resolveContextInputs(request);
                if(!inputs.automaticQueueSuppressed && ["COMPACT","FRESH"].includes(inputs.preview.recommendedAction) && inputs.cooldown.known && !inputs.preview.cooldownBlocked &&
                   (inputs.preview.cooldownRemainingTurns ?? 0)===0 && inputs.compactIntent && (inputs.compactIntent.nextTurn.type!=="NATIVE_COMMAND" || inputs.compactIntent.nextTurn.transportReady) && (inputs.preview.recommendedAction!=="FRESH" || inputs.compactIntent.action==="FRESH")) {
                  await get().queueCompact(sessionId,inputs.compactIntent,true);
                  await compactQueueCompletion.get(sessionId);
                }
              } catch(error) {
                get().enqueue(sessionId,text,mode,true);
                get().postSystemMessage(sessionId,`${i18n.t("workspace.context.prepareFailed")} ${String(error)}`);return;
              }
            }
          }
        }
        let conv = get().conversations[sessionId] ?? EMPTY;
        const handoff=!isolated&&!contextReport&&mode==="direct"?conv.directHandoff:undefined;
        if(handoff && (handoff.target.provider!==ref.provider||handoff.target.model!==ref.model||handoff.sourceMessageId!==handoffSource(conv)||conv.pendingCompact))throw new Error(i18n.t("workspace.direct.handoffStale"));
        const readyHandoffMsg = !isolated && !skipContextAction && !contextReport
          ? getReadySmartHandoffMessage(conv)
          : null;
        const handoffPrefix =
          readyHandoffMsg?.modelSwitch?.handoff
            ? buildHandoffCarrierPrefix(
                readyHandoffMsg.modelSwitch.handoff.document,
                readyHandoffMsg.modelSwitch.handoff.source,
                readyHandoffMsg.modelSwitch.fromModelName,
              )
            : null;
        const effectivePromptPrefix = handoffPrefix
          ? promptPrefix
            ? `${handoffPrefix}\n\n---\n\n${promptPrefix}`
            : handoffPrefix
          : promptPrefix;
        const assistantId=uid();
        let compactDraft:Awaited<ReturnType<typeof prepareCompactTurn>>|null=null;
        if(conv.pendingCompact && !readyHandoffMsg && !isolated && !skipContextAction) {
          try {
            const settings=useSettings.getState();
            if(settings.contextMode==="off" || (conv.pendingCompact.automatic && settings.contextMode!=="auto") || settings.debugProvider.output!=="off" || demoIdentity(sessionId)) throw new Error(i18n.t("contextPendingErr.compactionDisabled"));
            const owner=useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId));
            if(owner?.trusted!==true) throw new Error(i18n.t("contextPendingErr.trustRequired"));
            const request=legacyContextInputRequest(conv,settings.cacheAware,settings.contextMinSaving,sessionId);
            validatePendingCompact(conv.pendingCompact,request,ref.provider,variant.id,mode);
            const source=conv.messages.find(m=>m.id===conv.pendingCompact!.intent.scope.turnId);
            if(!source?.variant || compactStartupKey(variant)!==conv.pendingCompact.startupKey || compactStartupKey(source.variant)!==conv.pendingCompact.startupKey || conv.pendingCompact.cwd!==cwd || source.model!==variant.id || !canResumeNativeThread(conv.thread,ref,mode) || conv.thread?.fork || source.cwd!==cwd || promptPrefix) throw new Error(i18n.t("contextPendingErr.modelOrModeChanged"));
            // Reserve this session before awaiting IPC; concurrent sends cannot consume the same intent.
            if(compactPreparing.has(sessionId)) throw new Error(i18n.t("contextPendingErr.alreadyPreparing"));
            compactPreparing.add(sessionId);
            try {
              compactDraft=await prepareCompactTurn(request!,conv.pendingCompact.intent,text,assistantId,conv.pendingCompact.actionId);
              if(get().conversations[sessionId]?.pendingCompact!==conv.pendingCompact || (conv.pendingCompact.automatic && useSettings.getState().contextMode!=="auto") || compactRequestKey(legacyContextInputRequest(get().conversations[sessionId],useSettings.getState().cacheAware,useSettings.getState().contextMinSaving,sessionId)!)!==conv.pendingCompact.requestKey || useSettings.getState().contextMode==="off" || useSettings.getState().debugProvider.output!=="off" || useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted!==true) throw new Error(i18n.t("contextPendingErr.changedWhilePreparing"));
            } finally {compactPreparing.delete(sessionId);}
          } catch(error) {
            if(compactDraft?.actionId != null) {
              try { await failCompactTurn(compactDraft.actionId,assistantId,true); }
              catch(receiptError) { console.warn("[context] failed to update action:",receiptError); get().postSystemMessage(sessionId,i18n.t("workspace.context.receiptFailed")); }
            }
            get().enqueue(sessionId,text,mode,true);
            get().postSystemMessage(sessionId,`${i18n.t("workspace.context.prepareFailed")} ${String(error)}`);
            return;
          }
        }
        // Preserve unrelated diagnostic/UI writes made while prepare was awaiting IPC.
        if(compactDraft) conv=get().conversations[sessionId];
        const history = conv.messages
          .filter((m) => m.origin !== "tokage" && !m.modelSwitch && m.text && m.status !== "streaming")
          .map((m) => ({ role: m.role, text: m.text }));
        const requireFreshWindow = !!compactDraft?.requireNewWindow || !!readyHandoffMsg || !!handoff;
        const sameModel = !requireFreshWindow && !isolated && canResumeNativeThread(conv.thread, ref, mode);
        const resume = sameModel ? conv.thread!.id : null;
        const fork = sameModel && !!conv.thread!.fork;
        const turnId = uid();
        const executionSource = demoConfig(sessionId, useSettings.getState().demoChunkDelayMs) ?? debugConfig();
        // Later turns, on any CLI, are pointed at the structured plan when present.
        const planFile = await planFileForTurn(cwd, sessionId, conv);
        const userMessageId=uid();
        const handoffSourceMessage = handoff ? conv.messages.find(m => m.id === handoff.sourceMessageId) : undefined;
        const handoffFrom = handoffSourceMessage?.ref;
        const commitModelSwitch = !isolated && !contextReport && !skipContextAction;
        const pendingSwitch = commitModelSwitch ? getUnsentModelSwitchMessage(conv) : null;
        const directSwitchId = pendingSwitch?.modelSwitch?.kind === "direct" && !modelSwitchDelivered(pendingSwitch.modelSwitch)
          ? pendingSwitch.id
          : undefined;
        const switchDivider: ChatMessage | null = handoff && handoffFrom && !directSwitchId ? {
          origin: "tokage",
          id: uid(),
          role: "assistant",
          text: "",
          status: "done",
          startedAt: Date.now(),
          modelSwitch: {
            kind: "direct",
            fromRef: handoffFrom,
            fromModelName: handoffSourceMessage?.modelName ?? handoffSourceMessage?.model,
            toRef: ref,
            toModelName: modelName,
            delivered: true,
          },
        } : null;
        const assistant: ChatMessage = {
          turnId,
          id: assistantId,
          handoffFrom,
          role: "assistant",
          text: "",
          mode,
          auto,
          provider: ref.provider,
          ref,
          model: variant.id,
          modelName,
          variant: {...variant},
          contextReport,
          handoffCarrierMessageId: readyHandoffMsg?.id,
          compactAction: compactDraft ? {actionId:compactDraft.actionId,requestMessageId:userMessageId,method:compactDraft.nativeCommand?"native":compactDraft.requireNewWindow?"fresh":"instruction",state:"starting",preparedPayload:compactDraft.nativeCommand ?? compactDraft.contextPrefix} : undefined,
          cwd,
          parts: [],
          files: [],
          status: "streaming",
          debugRoute: plannedDebugRoute(ref.provider, variant.id, cwd, executionSource),
          startedAt: Date.now(),
        };
        turns.set(turnId, {
          sessionId,
          messageId: assistant.id,
          ref,
          isolated,
          compactActionId: compactDraft?.actionId,
          handoffMessageId: readyHandoffMsg?.id,
          directSwitchMessageId: directSwitchId,
          switchDividerMessageId: switchDivider?.id,
        });
        set((s) => ({
          conversations: {
            ...s.conversations,
            [sessionId]: {
              ...conv,
              pendingCompact: isolated || skipContextAction ? conv.pendingCompact : undefined,
              messages: [
                ...conv.messages.map((m) => {
                  if (readyHandoffMsg && m.id === readyHandoffMsg.id && m.modelSwitch?.handoff) {
                    return {
                      ...m,
                      modelSwitch: {
                        ...m.modelSwitch,
                        toRef: ref,
                        toModelName: modelName,
                        delivered: true,
                        handoff: { ...m.modelSwitch.handoff, status: "sent" as const },
                      },
                    };
                  }
                  if (directSwitchId && m.id === directSwitchId && m.modelSwitch) {
                    return {
                      ...m,
                      modelSwitch: { ...m.modelSwitch, toRef: ref, toModelName: modelName, delivered: true },
                    };
                  }
                  return m;
                }),
                ...(switchDivider ? [switchDivider] : []),
                { id: userMessageId, role: "user", text },
                assistant,
              ],
            },
          },
        }));
        // Trust follows the project the session belongs to (its worktree lives elsewhere).
        const project = useProjects.getState().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
        const providerInfo = useProviders.getState().providers.find((p) => p.id === ref.provider);
        const authMode = chatAuthMode(authLayers(project?.id ?? null, sessionId), providerInfo);

        // Accepted retained material is sent through the normal turn and permission path.
        let prompt = compactDraft?.nativeCommand
          ? text
          : compactDraft
            ? `${compactDraft.contextPrefix}\n\n---\n\n${text}`
            : effectivePromptPrefix
              ? `${effectivePromptPrefix}\n\n---\n\n${text}`
              : text;
        if(handoff)prompt=`${handoff.brief}\n\n## Current user request\n${text}`;

        // F16.b: Plan first turn — inject RepoDigest + format spec via planning crate.
        const shouldFramePlan =
          mode === "plan" && !resume && framePlanningPrompt !== false;
        if (shouldFramePlan) {
          try {
            const digest = await getRepoDigest(cwd);
            prompt = await renderPlanningPrompt({
              userRequest: compactDraft ? text : prompt,
              repoDigest: digest.markdown,
              domains: resolvePlanningDomains(),
              models: structuredModelCatalog(sessionId),
            });
            if(compactDraft) prompt=`${compactDraft.contextPrefix}\n\n---\n\n${prompt}`;
          } catch (err) {
            console.warn("[chat] renderPlanningPrompt failed, sending raw request:", err);
          }
        }

        try {
          if (compactDraft) {
            const current = get().conversations[sessionId];
            const stillTrusted = useProjects.getState().projects.find(p=>p.sessions.some(s=>s.id===sessionId))?.trusted===true;
            if (!turns.has(turnId)) return;
            if (!stillTrusted || useSettings.getState().contextMode==="off" || useSettings.getState().debugProvider.output!=="off" || current?.thread?.id!==conv.thread?.id || !current.messages.some(m=>m.id===assistantId && m.status==="streaming")) throw new Error(i18n.t("contextPendingErr.authChangedBeforeLaunch"));
          }
          await startChatTurn({
            directTip:conv.directTip,
            conversation:mode==="direct"?{
              userMessageId,assistantMessageId:assistant.id,userText:text,ref,
              projectPath:project?.path??cwd,
              sessionTitle:project?.sessions.find(s=>s.id===sessionId)?.title??text.split("\n")[0].slice(0,60),
              worktree:project?.sessions.find(s=>s.id===sessionId)?.worktree,
              isolated,contextReport,handoffFrom,
            }:undefined,
            turnId,
            cwd,
            prompt,
            debug: executionSource,
            mode,
            contextCompact:compactDraft?.nativeCommand ?? undefined,
            phase:contextReport?"CONTEXT":delegatedEvidence?"DIRECT":undefined,
            authMode,
            provider: ref.provider,
            model: variant.id,
            effort: variant.effort,
            fast: variant.fast,
            tier: variant.tier,
            history: isolated || requireFreshWindow ? [] : history,
            resume,
            fork,
            planFile,
            sessionId,
            projectId: project?.id,
            sessionAllowed: conv.sessionAllowed ?? [],
            timeoutTier: mode === "plan" ? "PLANNING" : "AGENT",
            idleTimeoutSecs: useSettings.getState().agentIdleTimeoutMin * 60,
            hardTimeoutSecs: useSettings.getState().agentHardTimeoutMin * 60,
            timeoutMultiplier: useSettings.getState().timeoutMultiplier ?? 1.0,
            // CLIs only receive trust inside a workspace Tokage itself is allowed in.
            trusted:
              project?.trusted === true
                ? Object.entries(useSettings.getState().providerTrust)
                    .filter(([, v]) => v)
                    .map(([k]) => k as ProviderId)
                : [],
          });
          if(mode==="direct"&&(inTauri || inServer)&&executionSource?.output!=="mock"&&!demoIdentity(sessionId))set(s=>({conversations:{...s.conversations,[sessionId]:{...s.conversations[sessionId],directTip:turnId}}}));
          if(handoff)set(s=>({conversations:{...s.conversations,[sessionId]:{...s.conversations[sessionId],directHandoff:undefined}}}));
          if (compactDraft && turns.has(turnId)) patch(sessionId,assistant.id,m=>({...m,compactAction:m.compactAction?{...m.compactAction,state:"running"}:undefined}));
        } catch (err) {
          const turn=turns.get(turnId);
          if (!turn) return;
          turns.delete(turnId);
          if (turn.handoffMessageId) {
            patch(sessionId, turn.handoffMessageId, (m) =>
              m.modelSwitch?.handoff ? { ...m, modelSwitch: { ...m.modelSwitch, delivered: false, handoff: { ...m.modelSwitch.handoff, status: "ready" } } } : m,
            );
          }
          if (turn.directSwitchMessageId) {
            patch(sessionId, turn.directSwitchMessageId, (m) =>
              m.modelSwitch ? { ...m, modelSwitch: { ...m.modelSwitch, delivered: false } } : m,
            );
          }
          if (turn.switchDividerMessageId) {
            set((s) => {
              const current = s.conversations[sessionId];
              if (!current) return s;
              return { conversations: { ...s.conversations, [sessionId]: { ...current, messages: current.messages.filter((m) => m.id !== turn.switchDividerMessageId) } } };
            });
          }
          patch(sessionId, assistant.id, (m) => ({ ...m, status: "error", compactAction:m.compactAction?{...m.compactAction,state:"failed"}:undefined, error: String(err), endedAt: Date.now() }));
          if(turn?.compactActionId != null) {markCompactFailed(sessionId,assistant.id,turn.compactActionId,false);noteCompact(sessionId,assistant.id,"workspace.context.turnFailed");}
          if (delegatedEvidence) throw err;
        }
      },

      cancel: async (sessionId) => {
        compactQueueEpoch.set(sessionId,(compactQueueEpoch.get(sessionId) ?? 0)+1);
        for (const [turnId, ht] of [...handoffTurns]) {
          if (ht.sessionId !== sessionId) continue;
          handoffTurns.delete(turnId);
          try {
            await cancelChatTurn(turnId);
          } catch {
            // Fall back to local extraction even if cancelling the CLI turn failed
          }
          finalizeLocalHandoff(sessionId, ht.messageId, ht.snapshot, i18n.t("workspace.handoff.switchedToLocalReason"));
        }
        for (const [turnId, t] of [...turns]) {
          if (t.sessionId !== sessionId) continue;
          try {
            // Wait until the CLI process group has exited (F2.c/F2.e) before marking stopped.
            await cancelChatTurn(turnId);
            if(!turns.has(turnId)) continue;
            turns.delete(turnId);
            if (t.handoffMessageId) {
              patch(sessionId, t.handoffMessageId, (m) =>
                m.modelSwitch?.handoff ? { ...m, modelSwitch: { ...m.modelSwitch, handoff: { ...m.modelSwitch.handoff, status: "ready" } } } : m,
              );
            }
            patch(sessionId, t.messageId, (m) => ({
              ...m,
              status: "cancelled",
              compactAction: m.compactAction ? {...m.compactAction,state:"cancelled"} : undefined,
              endedAt: Date.now(),
              parts: settleTools(m.parts),
            }));
            if(t.compactActionId != null) {markCompactFailed(sessionId,t.messageId,t.compactActionId,false);noteCompact(sessionId,t.messageId,"workspace.context.turnCancelled");}
          } catch (err) {
            patch(sessionId, t.messageId, (m) => ({
              ...m,
              error: i18n.t("workspace.chat.cancelFailed", { detail: String(err) }),
            }));
          }
        }
      },

      resolveApproval: async (sessionId, approvalId, decision) => {
        const conv = get().conversations[sessionId];
        if (!conv) return;
        const msg = conv.messages.find((m) => m.parts?.some((p) => p.type === "approval" && p.id === approvalId));
        const apr = msg?.parts?.find((p): p is ApprovalPart => p.type === "approval" && p.id === approvalId);
        if (!apr || apr.resolved) return;

        const project = useProjects.getState().projects.find((p) => p.sessions.some((x) => x.id === sessionId));
        try {
          await resolveApprovalIpc({
            id: approvalId,
            sessionId,
            turnId: apr.turnId,
            toolId: apr.toolId,
            command: apr.command,
            decision,
            pattern: apr.command,
            projectId: project?.id,
          });
        } catch (err) {
          console.error("Failed to record approval:", err);
          throw err;
        }

        const sessionAllowed = [...(conv.sessionAllowed ?? [])];
        if (decision === "allow_session" || decision === "allow_project") {
          if (!sessionAllowed.includes(apr.command)) {
            sessionAllowed.push(apr.command);
          }
        }

        set((s) => {
          const c = s.conversations[sessionId];
          if (!c) return s;
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: {
                ...c,
                sessionAllowed,
                messages: c.messages.map((m) => {
                  if(!m.parts?.some(p=>p.type==="approval"&&p.id===approvalId))return m;
                  const parts = m.parts?.map((p) =>
                    p.type === "approval" && p.id === approvalId ? { ...p, resolved: true, decision } : p,
                  );
                  const hasOtherPending = parts?.some((p) => p.type === "approval" && !p.resolved);
                  return {
                    ...m,
                    parts,
                    status: hasOtherPending ? ("waiting_approval" as const) : ("done" as const),
                  };
                }),
              },
            },
          };
        });

        // Resume execution per docs/11 §4.3
        if (msg && msg.ref && msg.cwd) {
          const resumePrompt =
            decision === "deny"
              ? `User denied command: ${apr.command}. Please continue without running this command or find an alternative approach.`
              : `User approved command: ${apr.command}. Please execute it now.`;

          await get().send({
            sessionId,
            cwd: msg.cwd,
            text: resumePrompt,
            skipContextAction:true,
            mode: msg.mode ?? "direct",
            auto: msg.auto ?? false,
            ref: msg.ref,
            variant: msg.variant ?? {
              id: msg.model ?? "",
              effort: null,
              fast: false,
              tier: null,
            },
            modelName: msg.modelName ?? msg.model ?? "",
          });
        }
      },

      enqueue: (sessionId, text, mode, front) =>
        setQueue(sessionId, (q) => {
          const item = { id: uid(), text, mode, createdAt: Date.now() };
          return front ? [item, ...q] : [...q, item];
        }),

      updateQueued: (sessionId, id, text) =>
        setQueue(sessionId, (q) => q.map((x) => (x.id === id ? { ...x, text } : x))),

      takeQueued: (sessionId, id) => {
        const item = get().conversations[sessionId]?.queue?.find((x) => x.id === id) ?? null;
        if (item) setQueue(sessionId, (q) => q.filter((x) => x.id !== id));
        return item;
      },

      forkConversation: (sourceId, targetId, nativeFork) =>
        set((s) => {
          const src = s.conversations[sourceId] ?? EMPTY;
          const messages = src.messages
            .filter((m) => m.status !== "streaming")
            .map((m) => ({ ...m, id: uid() }));
          const thread = nativeFork && src.thread ? { ...src.thread, fork: true } : null;
          return { conversations: { ...s.conversations, [targetId]: { messages, thread, queue: [] } } };
        }),

      removeSession: (sessionId) =>
        set((s) => {
          const { [sessionId]: _, ...rest } = s.conversations;
          return { conversations: rest };
        }),

      postSystemMessage: (sessionId, text) =>
        set((s) => {
          const conv = s.conversations[sessionId] ?? EMPTY;
          const sysMsg: ChatMessage = {
            origin: "tokage",
            id: uid(),
            role: "assistant",
            text,
            status: "done",
            startedAt: Date.now(),
            parts: [{ type: "text", text }],
          };
          return {
            conversations: {
              ...s.conversations,
              [sessionId]: { ...conv, messages: [...conv.messages, sysMsg] },
            },
          };
        }),
    };
  },
);

/** v1 (localStorage `tokage.chat` version 1) kept tool steps as `{ label, ok }` beside the text. */
export function upgradeV1Message(m: ChatMessage): ChatMessage {
  const old = m as ChatMessage & { tools?: { label: string; ok: boolean | null }[] };
  if (m.role !== "assistant" || m.parts) return m;
  const tools: Part[] = (old.tools ?? []).map((t, i) => ({
    type: "tool",
    id: `v1-${i}`,
    tool: t.label.startsWith("edit ") ? "edit" : "command",
    title: t.label.replace(/^edit /, ""),
    detail: null,
    ok: t.ok,
    done: true,
    output: null,
    files: [],
  }));
  const { tools: _, ...rest } = old;
  return { ...rest, parts: [...tools, ...(m.text ? [{ type: "text" as const, text: m.text }] : [])], files: [] };
}

/** A turn still streaming when the app closed can never finish; mark it on load. */
export function settleOnLoad(c: Conversation): Conversation {
  return {
    ...c,
    // Pending acceptance is deliberately in-memory, including the localStorage fallback.
    pendingCompact: undefined,
    autoCompactDismissedTurnId:undefined,
    queue:c.queue?.map(item=>item.mode==="auto"?{...item,mode:"direct" as const}:item),
    messages: (c.messages ?? []).map((original) => {
      const m=original.compactAction && ["failed","cancelled"].includes(original.compactAction.state) && original.compactAction.failureReceipt!=="saved"
        ? {...original,compactAction:{...original.compactAction,failureReceipt:"error" as const}} : original;
      return m.status === "streaming" || m.status === "waiting_approval" ? { ...m, status: "error" as const, error: i18n.t("workspace.direct.interrupted"), compactAction:m.compactAction?{...m.compactAction,state:"unknown" as const}:undefined, parts: settleTools(m.parts) } : m;
    }),
  };
}

export function isStreaming(conv: Conversation | undefined) {
  return !!conv?.messages?.some((m) => m.status === "streaming");
}

/** The assistant message of the running turn, if any. */
export function streamingMessage(conv: Conversation | undefined) {
  return conv?.messages.find((m) => m.status === "streaming") ?? null;
}

const NO_QUEUE: QueuedMessage[] = [];
export const queueOf = (conv: Conversation | undefined) => conv?.queue ?? NO_QUEUE;

/** Stable empty messages — never `?? []` inside a Zustand selector (v5 identity loop). */
const NO_MESSAGES: ChatMessage[] = [];
export const messagesOf = (conv: Conversation | undefined) => conv?.messages ?? NO_MESSAGES;

/**
 * Splits a reply into the work leading up to the answer (reasoning, narration, tool steps)
 * and the answer itself: the text after the last step.
 */
export function splitReply(parts: Part[]): { process: Part[]; answer: string } {
  let cut = parts.length;
  while (cut > 0 && parts[cut - 1].type === "text") cut--;
  return {
    process: parts.slice(0, cut),
    answer: parts
      .slice(cut)
      .map((p) => (p.type === "text" ? p.text : ""))
      .join(""),
  };
}
