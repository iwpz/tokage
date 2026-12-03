import { useCallback, type SetStateAction } from "react";
import { create } from "zustand";

// Keep unsent text in memory while its owner visits settings or another workspace tab.
const useDrafts = create<Record<string, string>>(() => ({}));

export function updateComposerDraft(key: string, update: SetStateAction<string>) {
  const drafts = useDrafts.getState();
  const current = drafts[key] ?? "";
  const next = typeof update === "function" ? update(current) : update;
  if (next === current) return;
  if (next) {
    useDrafts.setState({ [key]: next });
  } else {
    const remaining = { ...drafts };
    delete remaining[key];
    useDrafts.setState(remaining, true);
  }
}

export function useComposerDraft(key: string) {
  const text = useDrafts(state => state[key] ?? "");
  const setText = useCallback((update: SetStateAction<string>) => updateComposerDraft(key, update), [key]);
  return [text, setText] as const;
}
