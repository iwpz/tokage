/** Shared Tauri invoke boundary used by every IPC wrapper. */

import { invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";
import { MOCK_WORKSPACE_COMMANDS, debugConfig } from "../debugProvider";

export const inTauri = isTauri();

const debugWorkspaces = new Map<string, Promise<string>>();

export async function prepareDebugWorkspace(path: string): Promise<string> {
  if (!inTauri) return path;
  let prepared = debugWorkspaces.get(path);
  if (!prepared) {
    prepared = invoke<string>("prepare_debug_workspace", { path });
    debugWorkspaces.set(path, prepared);
    prepared.catch(() => debugWorkspaces.delete(path));
  }
  return prepared;
}

/** The single IPC boundary covers every repository operation in mock mode. */
export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const config = debugConfig();
  if (inTauri && config.output === "mock" && args && MOCK_WORKSPACE_COMMANDS.has(command)) {
    args = { ...args };
    for (const key of ["cwd", "workdir", "path", "root", "projectPath", "integrationRoot"]) {
      if (typeof args[key] === "string" && args[key]) args[key] = await prepareDebugWorkspace(args[key] as string);
    }
  }
  return tauriInvoke<T>(command, args);
}
