import { create } from "zustand";
import {
  getProviderUtilizationNow,
  getProviderUsageState,
  onUsageBindingInvalidated,
  type AccountUsageResult,
  type UsageRevisions,
  getDebugProviderCatalog,
  listProviderHealth,
  onProviderDetected,
  onProviderMelted,
  onProviderRecovered,
  queryProviderQuota,
  recoverProviderHealth,
  refreshProvider,
  verifyAntigravityApiKey,
  verifyReasonixApiKey,
  refreshProviders,
  type ProviderHealthRow,
  type ProviderId,
  type ProviderInfo,
  type ProviderMeltedEvent,
  type ProviderRecoveredEvent,
} from "../lib/ipc";
import { createUsageQueue } from "../lib/usageQueue";
import { canQueryUsage, matchesUsageBackend } from "../lib/usagePolicy";
import { applySourceLogin } from "../lib/providerSourceLogin";
import { useOnlineUsage } from "./onlineUsage";
import { useSettings } from "./settings";
import { builtinDebugCatalog, debugCatalogOverlay } from "../lib/debugProvider";

interface ProvidersState {
  /** Last known results; restored from cache on startup, then replaced row by row. */
  providers: ProviderInfo[];
  /** Actual installation/authentication state, unaffected by debug catalogs. */
  realProviders: ProviderInfo[];
  debugCatalog: ProviderInfo[];
  /** provider_health rows keyed by provider name (F15.e). */
  healthByProvider: Record<string, ProviderHealthRow>;
  scanning: boolean;
  /** CLIs whose fresh result hasn't arrived yet in the current scan. */
  pending: ProviderId[];
  lastScan: number | null;
  initialized: boolean;
  initializing: boolean;
  /** The first probe after launch may repeat a Google ACP check. Later scans use that result. */
  startupProbeDone: boolean;
  usageVersions: Partial<Record<ProviderId, number>>;
  usageRevisions: UsageRevisions;
  providerErrors: Partial<Record<ProviderId, string>>;
  usageErrors: Partial<Record<ProviderId, string>>;
  usageResults: Partial<Record<ProviderId, AccountUsageResult>>;
  usagePending: ProviderId[];
  /** Explicit token-consuming verification, separate from ordinary status detection. */
  modelVerificationPending: ProviderId[];
  usageActive: ProviderId[];
  error: string | null;
  /** Startup: show the cached list immediately, then rescan in the background. */
  load: () => Promise<void>;
  syncUsage: (ids: ProviderId[]) => Promise<void>;
  refresh: () => Promise<void>;
  /** Re-detects one CLI only (its card's refresh button); the rest stay as they are. */
  refreshOne: (id: ProviderId) => Promise<void>;
  /** Merge a health row from list / melt / recover events. */
  upsertHealth: (row: ProviderHealthRow) => void;
  applyMelted: (e: ProviderMeltedEvent) => void;
  applyRecovered: (e: ProviderRecoveredEvent) => void;
  /** Manual recover from melt badge (F15.e). */
  recover: (providerName: string) => Promise<void>;
  /** Refresh quota for one CLI (settings page). */
  refreshQuota: (id: ProviderId, automatic?: boolean) => Promise<void>;
  verifyAntigravityKey: () => Promise<boolean>;
  verifyReasonixKey: (model?: string) => Promise<void>;
  /** True when provider is MELTED (not selectable). HALF_OPEN remains runnable for probe. */
  isMelted: (providerName: string) => boolean;
  healthOf: (providerName: string) => ProviderHealthRow | undefined;
}

let unlisten: Promise<() => void> | null = null;
let usageUnlisten: Promise<() => void> | null = null;
let healthUnlisten: Promise<() => void> | null = null;
let currentScan: string | null = null;
let scanBaseline: ProviderInfo[] = [];
let holdCachedLogin = false;

/** A cold Antigravity probe means this process has not repeated the ACP check yet. Keep the last ready login on screen. */
export function cachedAntigravityStatus(baseline: readonly ProviderInfo[], incoming: ProviderInfo, enabled: boolean): ProviderInfo {
  if (!enabled || incoming.id !== "ANTIGRAVITY_CLI" || incoming.status !== "UNKNOWN_AUTH" || incoming.authMethod !== "Google account (ACP)") return incoming;
  const previous = baseline.find((provider) => provider.id === incoming.id);
  if (!previous || previous.status !== "READY" || previous.authMethod !== incoming.authMethod || previous.path !== incoming.path) return incoming;
  return previous;
}
const usageQueue = createUsageQueue();
let loadFlight: Promise<void> | null = null;
let scanFlight: Promise<void> | null = null;
const revisionOf = (v: UsageRevisions, id: ProviderId) => Math.max(v.all, v.providers[id] ?? 0);
/** State restoration never overwrites a newer observation in the same identity generation. */
function acceptUsage(previous: AccountUsageResult | undefined, next: AccountUsageResult): boolean {
  if (!previous) return true;
  const a = previous.identityGeneration ?? 0, b = next.identityGeneration ?? 0;
  if (a === b && previous.stateRevision != null && next.stateRevision != null && previous.stateRevision !== next.stateRevision) {
    return next.stateRevision > previous.stateRevision;
  }
  return b > a || (b === a && next.attemptedAt >= previous.attemptedAt && !(next.status === "UNVERIFIED" && previous.status === "LATEST"));
}
export const useProviders = create<ProvidersState>()((set, get) => ({
  providers: [],
  realProviders: [],
  debugCatalog: builtinDebugCatalog(),
  healthByProvider: {},
  scanning: false,
  pending: [],
  lastScan: null,
  usagePending: [], usageActive: [], usageResults: {}, modelVerificationPending: [],
  initialized: false, initializing: false, startupProbeDone: false,
  usageVersions: {}, usageRevisions: { all: 0, providers: {} }, providerErrors: {}, usageErrors: {},
  error: null,

  isMelted: (providerName) => get().healthByProvider[providerName]?.status === "MELTED",

  healthOf: (providerName) => get().healthByProvider[providerName],

  upsertHealth: (row) =>
    set((s) => ({
      healthByProvider: { ...s.healthByProvider, [row.providerName]: row },
    })),

  applyMelted: (e) =>
    set((s) => {
      const prev = s.healthByProvider[e.provider];
      const row: ProviderHealthRow = {
        providerName: e.provider,
        position: prev?.position ?? 0,
        status: "MELTED",
        cliVersion: prev?.cliVersion ?? null,
        infoJson: prev?.infoJson ?? "{}",
        meltReason: e.reason,
        meltedUntil: e.until,
        consecutiveFails: prev?.consecutiveFails ?? 0,
        updatedAt: new Date().toISOString(),
      };
      return { healthByProvider: { ...s.healthByProvider, [e.provider]: row } };
    }),

  applyRecovered: (e) =>
    set((s) => {
      const prev = s.healthByProvider[e.provider];
      const row: ProviderHealthRow = {
        providerName: e.provider,
        position: prev?.position ?? 0,
        status: "READY",
        cliVersion: prev?.cliVersion ?? null,
        infoJson: prev?.infoJson ?? "{}",
        meltReason: null,
        meltedUntil: null,
        consecutiveFails: 0,
        updatedAt: new Date().toISOString(),
      };
      return { healthByProvider: { ...s.healthByProvider, [e.provider]: row } };
    }),

  recover: async (providerName) => {
    await recoverProviderHealth(providerName, "READY");
    get().applyRecovered({ provider: providerName, reason: null, until: null });
  },

  refreshQuota: async (id, automatic = false) => {
    if (get().usagePending.includes(id) || useSettings.getState().providerEnabled[id] === false) return;
    const sourcePath = useSettings.getState().providerPaths[id];
    const version = get().usageVersions[id] ?? 0;
    set((s) => ({ usagePending: [...s.usagePending, id], usageErrors: { ...s.usageErrors, [id]: undefined } }));
    let release: (() => void) | undefined;
    let consentGeneration: number | undefined;
    try {
      await useOnlineUsage.getState().load();
      const consent = useOnlineUsage.getState();
      consentGeneration = consent.generation;
      if (!consent.ready || !consent.allowOnlineUsageQuery || consent.busy) return;
      release = await usageQueue.acquire();
      const current = useOnlineUsage.getState();
      if ((get().usageVersions[id] ?? 0) !== version || !current.allowOnlineUsageQuery || current.busy || current.generation !== consent.generation || useSettings.getState().providerEnabled[id] === false || useSettings.getState().providerPaths[id] !== sourcePath) return;
      set((s) => ({ usageActive: [...s.usageActive, id] }));
      const result = await queryProviderQuota(id, automatic);
      const latest = useOnlineUsage.getState();
      if ((get().usageVersions[id] ?? 0) !== version || !latest.allowOnlineUsageQuery || latest.busy || latest.generation !== consent.generation || useSettings.getState().providerEnabled[id] === false || useSettings.getState().providerPaths[id] !== sourcePath) return;
      set((s) => {
        if (!acceptUsage(s.usageResults[id], result)) return {};
        // Projection for existing dispatch consumers. Card presentation uses the typed result.
        const snapshot = result.latestSuccess;
        const identityChanged = ["IDENTITY_CHANGED", "IDENTITY_UNKNOWN", "UNVERIFIED"].includes(result.status);
        const realProviders = s.realProviders.map((original) => {
          const p = original.id === id ? applySourceLogin(original, result) : original;
          if (p.id !== id || !p.account || p.usageQuery?.backend) return p;
          if (p.id === "CURSOR_CLI" && (!canQueryUsage(p) || (snapshot && !matchesUsageBackend(p, snapshot)))) {
            return { ...p, account: { ...p.account, usage: null, balance: null } };
          }
          const quantities = snapshot?.quantities?.filter((q) => q.unit === "currency" && q.remaining != null) ?? [];
          return { ...p, account: { ...p.account,
            usage: identityChanged ? null : snapshot?.display ?? p.account.usage,
            balance: identityChanged ? null : quantities.length ? quantities.map((q) => `${q.currency} ${q.remaining}`).join(" · ") : p.account.balance,
          } };
        });
        return { usageResults: { ...s.usageResults, [id]: result }, realProviders,
          providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider) };
      });
      await getProviderUtilizationNow(id, 0).catch(() => {});
    } catch (e) {
      const current = useOnlineUsage.getState();
      if ((get().usageVersions[id] ?? 0) === version && current.allowOnlineUsageQuery && !current.busy && current.generation === consentGeneration && useSettings.getState().providerPaths[id] === sourcePath) set((s) => ({ usageErrors: { ...s.usageErrors, [id]: String(e) } }));
    } finally {
      release?.();
      set((s) => ({ usagePending: s.usagePending.filter((p) => p !== id), usageActive: s.usageActive.filter((p) => p !== id) }));
    }
  },

  verifyAntigravityKey: async () => {
    const id = "ANTIGRAVITY_CLI" as const;
    if (get().scanning || get().pending.includes(id)) return false;
    set((s) => ({ providerErrors: { ...s.providerErrors, [id]: undefined }, pending: [...s.pending, id] }));
    try {
      const info = await verifyAntigravityApiKey();
      set((s) => {
        const realProviders = s.realProviders.some((p) => p.id === id)
          ? s.realProviders.map((p) => p.id === id ? info : p) : [...s.realProviders, info];
        return { realProviders, providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider) };
      });
      return true;
    } catch (e) {
      set((s) => ({ providerErrors: { ...s.providerErrors, [id]: String(e) } }));
      return false;
    } finally {
      set((s) => ({ pending: s.pending.filter((p) => p !== id) }));
    }
  },

  verifyReasonixKey: async (model) => {
    const id = "REASONIX" as const;
    if (get().scanning || get().pending.includes(id)) return;
    const sourcePath = useSettings.getState().providerPaths[id];
    const sourceVersion = get().usageVersions[id] ?? 0;
    const currentSource = () => useSettings.getState().providerPaths[id] === sourcePath && (get().usageVersions[id] ?? 0) === sourceVersion;
    const publish = (info: ProviderInfo) => {
      if (!currentSource()) return;
      set((s) => {
        const realProviders = s.realProviders.some((p) => p.id === id)
          ? s.realProviders.map((p) => p.id === id ? info : p) : [...s.realProviders, info];
        return { realProviders, providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider) };
      });
    };
    set((s) => ({ providerErrors: { ...s.providerErrors, [id]: undefined }, pending: [...s.pending, id], modelVerificationPending: [...s.modelVerificationPending, id] }));
    try {
      publish(await verifyReasonixApiKey(model));
    } catch (e) {
      // A rejected key must not leave a previous Ready row on screen. Status detection sends no prompt.
      if (currentSource()) {
        try { publish(await refreshProvider(id, sourcePath)); } catch { /* keep prior evidence; expose the verification failure */ }
        if (currentSource()) set((s) => ({ providerErrors: { ...s.providerErrors, [id]: String(e) } }));
      }
    } finally {
      set((s) => ({ pending: s.pending.filter((p) => p !== id), modelVerificationPending: s.modelVerificationPending.filter((p) => p !== id) }));
    }
  },

  syncUsage: async (ids) => {
    await Promise.all(ids.map(async (id) => {
      const version = get().usageVersions[id] ?? 0;
      const result = await getProviderUsageState(id).catch(() => null);
      if (result && (get().usageVersions[id] ?? 0) === version) set((s) => {
        if (!acceptUsage(s.usageResults[id], result)) return {};
        const realProviders = s.realProviders.map((p) => p.id === id ? applySourceLogin(p, result) : p);
        return { usageResults: { ...s.usageResults, [id]: result }, realProviders,
          providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider) };
      });
    }));
  },

  load: () => {
    if (get().initialized) return Promise.resolve();
    if (loadFlight) return loadFlight;
    set({ initializing: true, error: null });
    loadFlight = (async () => {
    await useOnlineUsage.getState().load();
    usageUnlisten ??= onUsageBindingInvalidated((revisions) => {
      const affected: ProviderId[] = [];
      set((s) => {
      const usageVersions = { ...s.usageVersions }, usageResults = { ...s.usageResults };
      const ids = new Set([...s.realProviders.map((p) => p.id), ...Object.keys(usageResults) as ProviderId[]]);
      for (const id of ids) {
        if (revisionOf(revisions, id) <= revisionOf(s.usageRevisions, id)) continue;
        affected.push(id);
        usageVersions[id] = (usageVersions[id] ?? 0) + 1;
        const prior = usageResults[id];
        if (prior) usageResults[id] = { ...prior, status: "UNVERIFIED", identityKey: null, fromCache: !!prior.latestSuccess };
      }
      return { usageRevisions: { all: Math.max(s.usageRevisions.all, revisions.all), providers: Object.fromEntries([...new Set([...Object.keys(s.usageRevisions.providers), ...Object.keys(revisions.providers)])].map((id) => [id, Math.max(s.usageRevisions.providers[id as ProviderId] ?? 0, revisions.providers[id as ProviderId] ?? 0)])) }, usageVersions, usageResults };
      });
      void get().syncUsage(affected);
    }).catch((e) => { usageUnlisten = null; throw e; });
    await usageUnlisten;
    // Wire melt/recover listeners once.
    healthUnlisten ??= (async () => {
      const offMelt = await onProviderMelted((e) => {
        get().applyMelted(e);
        void import("../lib/taskRunner").then((m) => m.onProviderMeltedEvent(e));
      });
      const offRec = await onProviderRecovered((e) => {
        get().applyRecovered(e);
        void import("../lib/taskRunner").then((m) => m.onProviderRecoveredEvent(e));
      });
      return () => {
        offMelt();
        offRec();
      };
    })();
    await healthUnlisten;

    try {
      const rows = await listProviderHealth();
      const map: Record<string, ProviderHealthRow> = {};
      for (const r of rows) map[r.providerName] = r;
      set({ healthByProvider: map });
    } catch {
      /* empty until first melt */
    }

    try {
      const debugCatalog = await getDebugProviderCatalog();
      set({ debugCatalog, providers: debugCatalogOverlay(get().realProviders, debugCatalog, useSettings.getState().debugProvider) });
    } catch { /* bundled catalog remains available offline */ }
    await get().syncUsage(get().realProviders.map((p) => p.id));
    await get().refresh();
    })().then(() => { set({ initialized: true }); }).catch((e) => { set({ error: String(e) }); }).finally(() => {
      loadFlight = null;
      set({ initializing: false });
    });
    return loadFlight;
  },

  refresh: () => {
    if (!get().initialized && !get().initializing) return get().load();
    if (scanFlight) return scanFlight;
    scanFlight = (async () => {
    const scanId = crypto.randomUUID();
    currentScan = scanId;
    scanBaseline = get().realProviders;
    holdCachedLogin = !get().startupProbeDone;
    const show = (provider: ProviderInfo) => holdCachedLogin
      ? cachedAntigravityStatus(scanBaseline, provider, useSettings.getState().providerEnabled.ANTIGRAVITY_CLI !== false)
      : provider;
    unlisten ??= onProviderDetected(({ scanId: id, provider }) => {
      if (id !== currentScan) return;
      const shown = holdCachedLogin
        ? cachedAntigravityStatus(scanBaseline, provider, useSettings.getState().providerEnabled.ANTIGRAVITY_CLI !== false)
        : provider;
      set((s) => {
        const i = s.realProviders.findIndex((p) => p.id === shown.id);
        const realProviders =
          i === -1 ? [...s.realProviders, shown] : s.realProviders.map((p, j) => (j === i ? shown : p));
        return { realProviders, providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider), pending: s.pending.filter((p) => p !== shown.id) };
      });
    });
    await unlisten;

    set((s) => ({ scanning: true, error: null, pending: s.providers.map((p) => p.id) }));
    let recheck: ProviderInfo | undefined;
    try {
      // The final list is authoritative: registry order, and drops CLIs removed from the whitelist.
      // The first probe after launch keeps a cached Google login until its background check finishes.
      const detected = await refreshProviders(scanId, useSettings.getState().providerPaths);
      if (currentScan === scanId) {
        const providers = detected.map(show);
        const agy = detected.find((provider) => provider.id === "ANTIGRAVITY_CLI");
        if (holdCachedLogin && agy?.status === "UNKNOWN_AUTH" && agy.authMethod === "Google account (ACP)" && useSettings.getState().providerEnabled.ANTIGRAVITY_CLI !== false) recheck = agy;
        set({ realProviders: providers, providers: debugCatalogOverlay(providers, get().debugCatalog, useSettings.getState().debugProvider), lastScan: Date.now(), startupProbeDone: true });
        await get().syncUsage(providers.map((p) => p.id));
      }
    } catch (e) {
      set({ error: String(e) });
    } finally {
      if (currentScan === scanId) {
        currentScan = null;
        holdCachedLogin = false;
        set({ scanning: false, pending: [] });
      }
    }
    if (recheck) {
      const fallback = recheck;
      void get().verifyAntigravityKey().then((ok) => {
        if (ok !== false) return;
        set((s) => {
          const current = s.realProviders.find((provider) => provider.id === fallback.id);
          if (!current || current.status !== "READY" || current.path !== fallback.path || current.authMethod !== fallback.authMethod) return {};
          const realProviders = s.realProviders.map((provider) => provider.id === fallback.id ? fallback : provider);
          return { realProviders, providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider) };
        });
      });
    }
    })().catch((e) => { set({ error: String(e), scanning: false, pending: [] }); }).finally(() => { scanFlight = null; });
    return scanFlight;
  },

  refreshOne: async (id) => {
    let updated: ProviderInfo | undefined;
    if (get().scanning || get().pending.includes(id)) return;
    set((s) => ({ providerErrors: { ...s.providerErrors, [id]: undefined }, pending: [...s.pending, id] }));
    try {
      const info = await refreshProvider(id, useSettings.getState().providerPaths[id]);
      updated = info;
      set((s) => { const realProviders = s.realProviders.map((p) => p.id === id ? info : p); return { realProviders, providers: debugCatalogOverlay(realProviders, s.debugCatalog, useSettings.getState().debugProvider) }; });
    } catch (e) {
      set((s) => ({ providerErrors: { ...s.providerErrors, [id]: String(e) } }));
    } finally {
      set((s) => ({ pending: s.pending.filter((p) => p !== id) }));
    }
    if (updated) await get().syncUsage([id]);
    const consent = useOnlineUsage.getState();
    if (updated && canQueryUsage(updated) && consent.ready && consent.allowOnlineUsageQuery && !consent.busy) await get().refreshQuota(id);
  },
}));

// Debug overlays do not authorize online queries.
useSettings.subscribe((s, prev) => {
  if (s.debugProvider !== prev.debugProvider) {
    const store = useProviders.getState();
    useProviders.setState({ providers: debugCatalogOverlay(store.realProviders, store.debugCatalog, s.debugProvider) });
  }
});

// Evidence expires without network traffic even while the normal five-minute scanner is idle.
let reasonixExpiry: ReturnType<typeof setTimeout> | undefined;
useProviders.subscribe((state, previous) => {
  const row = state.realProviders.find((p) => p.id === "REASONIX");
  const before = previous.realProviders.find((p) => p.id === "REASONIX");
  if (row === before) return;
  clearTimeout(reasonixExpiry);
  const proof = row?.modelVerification;
  if (!row || proof?.state !== "VALID" || proof.expiresAt == null || !["READY", "UNSUPPORTED_VERSION"].includes(row.status)) return;
  reasonixExpiry = setTimeout(() => {
    const store = useProviders.getState();
    const current = store.realProviders.find((p) => p.id === "REASONIX");
    if (current?.modelVerification !== proof || !["READY", "UNSUPPORTED_VERSION"].includes(current.status)) return;
    const realProviders = store.realProviders.map((p) => p !== current ? p : {
      ...p, status: "UNKNOWN_AUTH" as const,
      modelVerification: { ...proof, state: "EXPIRED" as const },
      guidance: [...(p.guidance ?? []).filter((g) => !["MODEL_VERIFICATION_REQUIRED", "MODEL_VERIFICATION_CHANGED", "MODEL_VERIFICATION_EXPIRED"].includes(g.code)),
        { code: "MODEL_VERIFICATION_EXPIRED" as const, command: null }],
    });
    useProviders.setState({ realProviders, providers: debugCatalogOverlay(realProviders, store.debugCatalog, useSettings.getState().debugProvider) });
  }, Math.min(2_147_483_647, Math.max(0, proof.expiresAt * 1000 - Date.now())));
});
