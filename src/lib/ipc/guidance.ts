import { invoke } from "./transport";

export type GuidanceKind = "memory" | "skill";
export type GuidanceScope = "global" | "project";

export interface GuidanceEntry {
  id: string;
  kind: GuidanceKind;
  title: string;
  description: string;
  body: string;
}

export async function guidanceHome(): Promise<string> {
  return invoke<string>("guidance_home");
}

export async function listGuidance(scope: GuidanceScope, cwd: string | null, kind: GuidanceKind): Promise<GuidanceEntry[]> {
  return invoke<GuidanceEntry[]>("list_guidance", { scope, cwd, kind });
}

export async function saveGuidance(input: {
  scope: GuidanceScope;
  cwd: string | null;
  kind: GuidanceKind;
  id: string | null;
  title: string;
  description: string;
  body: string;
}): Promise<GuidanceEntry> {
  return invoke<GuidanceEntry>("save_guidance", input);
}

export async function deleteGuidance(scope: GuidanceScope, cwd: string | null, kind: GuidanceKind, id: string): Promise<void> {
  await invoke("delete_guidance", { scope, cwd, kind, id });
}
