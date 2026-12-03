import { useCallback, type SetStateAction } from "react";
import { create } from "zustand";
import type { RequestMode } from "../stores/settings";

export type ComposerMode = Exclude<RequestMode, "auto">;
type Draft = { text: string; mode?: ComposerMode };

// Keep unsent text in memory while its owner visits settings or another workspace tab.
const useDrafts = create<Record<string, Draft>>(() => ({}));

export function updateComposerDraft(key: string, update: SetStateAction<string>, mode?: ComposerMode) {
  const drafts = useDrafts.getState();
  const saved = drafts[key];
  const current = saved?.text ?? "";
  const next = typeof update === "function" ? update(current) : update;
  const nextMode = mode ?? saved?.mode;
  if (next === current && (!next || saved?.mode === nextMode)) return;
  if (next) {
    useDrafts.setState({ [key]: { text: next, mode: nextMode } });
  } else {
    const remaining = { ...drafts };
    delete remaining[key];
    useDrafts.setState(remaining, true);
  }
}

export function useComposerDraft(key: string) {
  const draft = useDrafts(state => state[key]);
  const setText = useCallback((update: SetStateAction<string>, mode?: ComposerMode) => updateComposerDraft(key, update, mode), [key]);
  return [draft?.text ?? "", setText, draft?.mode] as const;
}

export function restoreComposerDraft(key: string, text: string, mode: ComposerMode) {
  if (!useDrafts.getState()[key]) updateComposerDraft(key, text, mode);
}
