/** Tauri IPC boundary. Implementations live under `./ipc/`; existing imports from `./ipc` keep working. */
export { hasBackend, inServer, inTauri, onHostEvent, prepareDebugWorkspace } from "./ipc/transport";
export type * from "./ipc/types";
export {
  emitMockChatEnded,
  emitMockProviderMelted,
  emitMockProviderRecovered,
  seedDemoBrowserFiles,
} from "./ipc/mock";
export * from "./ipc/git";
export * from "./ipc/guidance";
export * from "./ipc/chat";
export * from "./ipc/planning";
export * from "./ipc/runtime";
