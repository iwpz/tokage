import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useProviders } from "../stores/providers";
import { useSettings, type SettingsData } from "../stores/settings";
import { flush } from "./db";
import { resolveVariant, selectableGroups, type ModelGroup, type ModelRef } from "./models";
import type { ProviderId, ProviderInfo } from "./ipc";

export type DelegationStatus = "running" | "completed" | "stopped" | "failed" | "unknown";
export interface DelegationTask {
  title: string;
  scope: string;
  deliverable: string;
  modelId: string | null;
  reason: string;
}
export interface DelegationFinding {
  conclusion: string;
  evidence: string[];
  unconfirmed: string[];
}
export interface DelegationAttempt {
  id: string;
  model: ModelRef;
  status: DelegationStatus;
  actualModel?: string | null;
  error?: string | null;
  finding?: DelegationFinding | null;
  output?: string | null;
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number } | null;
}
export interface DelegationJob {
  task: DelegationTask;
  attempts: DelegationAttempt[];
}
export interface DelegationBatch {
  id: string;
  createdAt: number;
  cwd: string;
  prompt: string;
  candidates: ModelRef[];
  proposal: DelegationAttempt;
  tasks: DelegationTask[];
  jobs: DelegationJob[] | null;
}
export interface DelegationSelection {
  index: number;
  attemptId: string;
  task: DelegationTask;
  model: ModelRef;
}

const WORKERS = new Set<ProviderId>(["CLAUDE_CODE", "CODEX_CLI", "ANTIGRAVITY_CLI", "AIDER", "OPENCODE", "KIRO_CLI"]);
export const canProposeDelegation = (provider?: ProviderId) =>
  provider === "CLAUDE_CODE" || provider === "CODEX_CLI";

export function delegationModels(groups: ModelGroup[]) {
  return groups.flatMap(({ provider, models }) => {
    if (!WORKERS.has(provider.id) || provider.status !== "READY" || provider.debugVirtual ||
      (provider.id === "ANTIGRAVITY_CLI" && !["Gemini API key", "gateway"].includes(provider.authMethod ?? ""))) return [];
    return models.map((model) => ({
      ref: { provider: provider.id, model: resolveVariant(model).id },
      label: `${provider.name} · ${model.name}`,
    }));
  });
}

function liveModels(providers: ProviderInfo[], settings: SettingsData) {
  return delegationModels(selectableGroups(providers, settings.providerEnabled, settings.providerTrust, "direct",
    settings.blockedModels, settings.modelBanningLevel, settings.modelProviderPreferences,
    settings.modelChannelAccess, settings.customModels, settings.observedModels));
}

export function useDelegationModels() {
  return liveModels(useProviders((s) => s.providers), useSettings());
}

export const delegationKey = (model: ModelRef) => `${model.provider}:${model.model}`;
export const batchIsRunning = (batch: DelegationBatch) =>
  batch.proposal.status === "running" || !!batch.jobs?.some((job) => job.attempts.at(-1)?.status === "running");

const EMPTY: DelegationBatch[] = [];
export const useDirectDelegations = create<{ sessions: Record<string, DelegationBatch[]> }>(() => ({ sessions: {} }));
export const delegationsOf = (session: string) => useDirectDelegations.getState().sessions[session] ?? EMPTY;
export const useDelegations = (session: string) => useDirectDelegations(s => s.sessions[session] ?? EMPTY);

const requests = new Map<string, object>();

function update(sessionId: string, batch: DelegationBatch) {
  requests.delete(sessionId);
  useDirectDelegations.setState(({ sessions }) => {
    const rows = (sessions[sessionId] ?? EMPTY).filter((row) => row.id !== batch.id);
    return { sessions: { ...sessions, [sessionId]: [...rows, batch].sort((a, b) => a.createdAt - b.createdAt) } };
  });
}

export async function loadDelegations(sessionId: string) {
  const token = {};
  requests.set(sessionId, token);
  try {
    const batches = await invoke<DelegationBatch[]>("list_delegations", { sessionId });
    if (requests.get(sessionId) !== token) return;
    useDirectDelegations.setState(({ sessions }) => ({ sessions: { ...sessions, [sessionId]: batches } }));
  } finally {
    if (requests.get(sessionId) === token) requests.delete(sessionId);
  }
}

export async function proposeDelegation(sessionId: string, prompt: string, model: ModelRef) {
  await flush();
  const candidates = liveModels(useProviders.getState().providers, useSettings.getState()).map((model) => model.ref);
  const batch = await invoke<DelegationBatch>("propose_delegation", {
    input: { sessionId, batchId: crypto.randomUUID(), prompt, model, candidates },
  });
  update(sessionId, batch);
}

export async function startDelegation(sessionId: string, batchId: string, selections: DelegationSelection[], retryIndex?: number) {
  await flush();
  const batch = await invoke<DelegationBatch>("start_delegation", { input: { sessionId, batchId, selections, retryIndex } });
  update(sessionId, batch);
}

export async function stopDelegation(sessionId: string, batchId: string, index?: number) {
  await invoke("stop_delegation", { sessionId, batchId, index });
  await loadDelegations(sessionId);
}

export async function reconcileDelegation(sessionId: string, batchId: string, index?: number) {
  const batch = await invoke<DelegationBatch>("reconcile_delegation", { sessionId, batchId, index });
  update(sessionId, batch);
}

export function delegationReport(batch: DelegationBatch, selected: number[]) {
  const results = batch.jobs?.flatMap(({ task, attempts }, index) => {
    const attempt = attempts.at(-1);
    return selected.includes(index) && attempt?.status === "completed" && attempt.finding
      ? [{ task: task.title, ...attempt.finding }]
      : [];
  }) ?? [];
  return results.length ? JSON.stringify({ request: batch.prompt, findings: results }, null, 2) : null;
}
