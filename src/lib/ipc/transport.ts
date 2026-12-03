/** Shared command boundary for the desktop window and `tokage serve`. */

import * as tauriCore from "@tauri-apps/api/core";
import { MOCK_WORKSPACE_COMMANDS, debugConfig } from "../debugProvider";

declare global {
  interface Window {
    __TOKAGE_SERVER__?: boolean;
  }
}

function runningInTauri(): boolean {
  try {
    const probe = tauriCore as { isTauri?: unknown };
    return typeof probe.isTauri === "function" && probe.isTauri();
  } catch {
    return false;
  }
}

export const inTauri = runningInTauri();

function tauriInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return tauriCore.invoke<T>(command, args);
}
export const inServer = typeof window !== "undefined" && window.__TOKAGE_SERVER__ === true;
export const hasBackend = inTauri || inServer;

const debugWorkspaces = new Map<string, Promise<string>>();
const hostListeners = new Map<string, Set<(payload: unknown) => void>>();
let hostSocket: WebSocket | null = null;
let hostReconnect: number | undefined;

export async function prepareDebugWorkspace(path: string): Promise<string> {
  if (!hasBackend) return path;
  let prepared = debugWorkspaces.get(path);
  if (!prepared) {
    prepared = invoke<string>("prepare_debug_workspace", { path });
    debugWorkspaces.set(path, prepared);
    prepared.catch(() => debugWorkspaces.delete(path));
  }
  return prepared;
}

/** Production desktop and the server page call HTTP. Vitest keeps the mocked Tauri invoke. */
function useHttp(): boolean {
  if (inServer) return true;
  if (!inTauri || typeof window === "undefined") return false;
  const { protocol, hostname, port } = window.location;
  return protocol === "tauri:" || hostname === "tauri.localhost" || port === "1420" || port === "8787";
}

function authToken(): string | null {
  try {
    return sessionStorage.getItem("tokage.token");
  } catch {
    return null;
  }
}

function apiUrl(path: string): string {
  if (inServer || typeof window === "undefined") return path;
  if (inTauri && window.location.port !== "1420") return `http://127.0.0.1:8787${path}`;
  return path;
}

function wsUrl(path: string): string {
  const http = apiUrl(path);
  const absolute = http.startsWith("http://") || http.startsWith("https://")
    ? http.replace(/^http/, "ws")
    : `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${path}`;
  const token = authToken();
  if (!token) return absolute;
  const url = new URL(absolute);
  url.searchParams.set("token", token);
  return url.toString();
}

function ensureHostSocket() {
  if (typeof WebSocket === "undefined") return;
  if (hostSocket && (hostSocket.readyState === WebSocket.OPEN || hostSocket.readyState === WebSocket.CONNECTING)) return;
  const socket = new WebSocket(wsUrl("/events"));
  hostSocket = socket;
  socket.onmessage = (ev) => {
    if (typeof ev.data !== "string") return;
    let message: { event?: string; payload?: unknown };
    try {
      message = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!message.event) return;
    const handlers = hostListeners.get(message.event);
    if (!handlers) return;
    for (const handler of [...handlers]) handler(message.payload);
  };
  socket.onclose = () => {
    if (hostSocket === socket) hostSocket = null;
    if ([...hostListeners.values()].some((handlers) => handlers.size > 0)) {
      window.clearTimeout(hostReconnect);
      hostReconnect = window.setTimeout(ensureHostSocket, 1000);
    }
  };
}

/** One event stream for chat, provider, usage, and pricing updates. */
export function onHostEvent<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  if (useHttp()) {
    let handlers = hostListeners.get(event);
    if (!handlers) {
      handlers = new Set();
      hostListeners.set(event, handlers);
    }
    const wrapped = (payload: unknown) => handler(payload as T);
    handlers.add(wrapped);
    ensureHostSocket();
    return Promise.resolve(() => handlers.delete(wrapped));
  }
  if (!inTauri) return Promise.resolve(() => {});
  return import("@tauri-apps/api/event").then(({ listen }) =>
    listen<T>(event, (message) => handler(message.payload)),
  );
}

/** The single IPC boundary covers every repository operation in mock mode. */
export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const config = debugConfig();
  if (hasBackend && config.output === "mock" && args && MOCK_WORKSPACE_COMMANDS.has(command)) {
    args = { ...args };
    for (const key of ["cwd", "workdir", "path", "root", "projectPath", "integrationRoot"]) {
      if (typeof args[key] === "string" && args[key]) args[key] = await prepareDebugWorkspace(args[key] as string);
    }
  }
  if (!useHttp()) return tauriInvoke<T>(command, args);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const token = authToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(apiUrl("/api/invoke"), {
    method: "POST",
    headers,
    body: JSON.stringify({ command, args: args ?? {} }),
  });
  const body = await response.json().catch(() => ({ ok: false, error: response.statusText || "Command failed" }));
  if (!body?.ok) throw new Error(typeof body?.error === "string" ? body.error : `Command failed: ${command}`);
  return body.value as T;
}
