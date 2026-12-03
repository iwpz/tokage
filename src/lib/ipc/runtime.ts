/** Provider, storage, proxy, usage, and retention IPC wrappers. */

import i18n from "../../i18n";
import { debugConfig } from "../debugProvider";
import { inTauri, invoke } from "./transport";
import { MOCK_PROVIDERS, mockDetectedSlot, mockMeltListeners, mockRecoverListeners } from "./mock";
import type { ApprovalRecord, Authorization, AuthorizeRequest, ChatLogRow, CommandPolicy, CommandRule, CommandRuleChange, DailyUsagePoint, GlobalProxyConfig, OnlineUsagePermission, PlanBudgetCheckResult, ProjectExportData, ProviderDetected, ProviderHealthRow, ProviderMeltedEvent, ProviderProxyStatus, ProviderRecoveredEvent, ProviderUtilizationProjection, ProxyTestResult, ResolveApprovalRequest, StoredSnapshot, SystemProxyResponse, UsageDashboard, UsageRevisions, WriteBatch } from "./types";
import type { AccountUsageResult, ProviderId, ProviderInfo } from "./providerTypes";

export async function getDebugProviderCatalog(): Promise<ProviderInfo[]> {
  if (!inTauri) return (await import("../debugProvider")).builtinDebugCatalog();
  return invoke<ProviderInfo[]>("get_debug_provider_catalog");
}

/** Fires once per CLI as soon as its probe finishes during `refreshProviders`. */
export async function onProviderDetected(cb: (e: ProviderDetected) => void): Promise<() => void> {
  if (!inTauri) {
    mockDetectedSlot.current = cb;
    return () => {
      mockDetectedSlot.current = null;
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<ProviderDetected>("provider-detected", (e) => cb(e.payload));
}

/** Rescans every whitelisted CLI. Results stream via `onProviderDetected`; the full list resolves at the end. */
export async function refreshProviders(
  scanId: string,
  customPaths: Partial<Record<ProviderId, string>>,
): Promise<ProviderInfo[]> {
  if (!inTauri) {
    // Browser preview: stagger results to mimic probes finishing at different times.
    for (const [i, provider] of MOCK_PROVIDERS.entries()) {
      setTimeout(() => mockDetectedSlot.current?.({ scanId, provider }), 300 + i * 250);
    }
    await new Promise((r) => setTimeout(r, 300 + MOCK_PROVIDERS.length * 250));
    return MOCK_PROVIDERS;
  }
  return invoke<ProviderInfo[]>("refresh_providers", { scanId, customPaths });
}

/** Re-detects one CLI only; the backend patches its cached list too. */
export async function refreshProvider(id: ProviderId, customPath?: string): Promise<ProviderInfo> {
  if (!inTauri) {
    await new Promise((r) => setTimeout(r, 600));
    const found = MOCK_PROVIDERS.find((p) => p.id === id);
    if (!found) throw new Error(`Unknown provider: ${id}`);
    return found;
  }
  return invoke<ProviderInfo>("refresh_provider", { id, customPath: customPath?.trim() || null });
}

/** Explicit BYOK authentication check; sends one small Gemini prompt. */
export async function verifyAntigravityApiKey(): Promise<ProviderInfo> {
  if (!inTauri) throw new Error("API key verification requires the desktop app");
  return invoke<ProviderInfo>("verify_antigravity_api_key");
}

export async function verifyReasonixApiKey(model?: string): Promise<ProviderInfo> {
  if (!inTauri) throw new Error("API key verification requires the desktop app");
  return invoke<ProviderInfo>("verify_reasonix_api_key", { model: model ?? null });
}

export async function reloadShellEnv(): Promise<void> {
  if (!inTauri) return;
  await invoke("reload_shell_env");
}

export const storageLoad = () => invoke<StoredSnapshot>("storage_load");

export const storageWrite = (batch: WriteBatch, waitForCommit = false) =>
  invoke<void>("storage_write", { batch, waitForCommit });

export const storageImport = (batch: WriteBatch) => invoke<void>("storage_import", { batch });

export async function getCommandPolicy(): Promise<CommandPolicy> {
  if (!inTauri) return { pack: { read_only: [], sensitive: [], forbidden: [], forbidden_paths: [] }, rules: [] };
  return invoke<CommandPolicy>("get_command_policy");
}

/** Applies one rule change and returns all rules. Rejects rules that would allow a forbidden command. */
export async function updateCommandRules(change: CommandRuleChange): Promise<CommandRule[]> {
  if (!inTauri) throw new Error("Command rules need the desktop app");
  return invoke<CommandRule[]>("update_command_rules", { change });
}

/** The mode's decision for a command or file edit; `full_auto` needs a sandboxed CLI. */
export async function authorizeCommand(request: AuthorizeRequest): Promise<Authorization> {
  if (!inTauri) throw new Error("Command classification needs the desktop app");
  return invoke<Authorization>("authorize_command", { request });
}

export async function listApprovals(sessionId?: string | null): Promise<ApprovalRecord[]> {
  if (!inTauri) return [];
  return invoke<ApprovalRecord[]>("list_approvals", { sessionId });
}

export async function resolveApproval(request: ResolveApprovalRequest): Promise<void> {
  if (!inTauri) return;
  await invoke("resolve_approval", { request });
}

export async function getProxyConfig(): Promise<GlobalProxyConfig> {
  if (!inTauri) {
    return {
      mode: "cli_own",
      upstream: null,
      no_proxy: "localhost,127.0.0.1,::1",
      ca_file: null,
      local_relay: false,
      per_cli: {},
    };
  }
  return invoke<GlobalProxyConfig>("get_proxy_config");
}

export async function saveProxyConfig(config: GlobalProxyConfig): Promise<void> {
  if (!inTauri) return;
  await invoke("save_proxy_config", { config });
}

export async function getSystemProxy(): Promise<SystemProxyResponse> {
  if (!inTauri) return { upstream: null, noProxy: null };
  return invoke<SystemProxyResponse>("get_system_proxy");
}

export async function testProxyConnection(
  provider?: ProviderId,
  endpoint?: string,
  config?: GlobalProxyConfig
): Promise<ProxyTestResult> {
  if (!inTauri) {
    return {
      success: true,
      endpoint: endpoint || "https://api.openai.com",
      latency_ms: 120,
      message: "HTTP 200 (mock)",
    };
  }
  return invoke<ProxyTestResult>("test_proxy_connection", { provider, endpoint, config });
}

export async function getAllProviderProxyStatuses(): Promise<ProviderProxyStatus[]> {
  if (!inTauri) return [];
  return invoke<ProviderProxyStatus[]>("get_all_provider_proxy_statuses");
}

export async function recoverProviderHealth(
  providerName: string,
  newStatus?: string
): Promise<void> {
  if (!inTauri) return;
  return invoke<void>("recover_provider_health_cmd", {
    providerName,
    newStatus: newStatus ?? null,
  });
}

export async function listProviderHealth(): Promise<ProviderHealthRow[]> {
  if (!inTauri) return [];
  return invoke<ProviderHealthRow[]>("list_provider_health_cmd");
}

/** F15.e: circuit breaker tripped (`provider-melted`). */
export async function onProviderMelted(
  cb: (e: ProviderMeltedEvent) => void,
): Promise<() => void> {
  if (!inTauri) {
    mockMeltListeners.add(cb);
    return () => {
      mockMeltListeners.delete(cb);
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<ProviderMeltedEvent>("provider-melted", (e) => cb(e.payload));
}

/** F15.e: circuit breaker recovered (`provider-recovered`). */
export async function onProviderRecovered(
  cb: (e: ProviderRecoveredEvent) => void,
): Promise<() => void> {
  if (!inTauri) {
    mockRecoverListeners.add(cb);
    return () => {
      mockRecoverListeners.delete(cb);
    };
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<ProviderRecoveredEvent>("provider-recovered", (e) => cb(e.payload));
}

export async function getOnlineUsagePermission(): Promise<OnlineUsagePermission> {
  if (!inTauri) return { allowOnlineUsageQuery: false, generation: 0 };
  return invoke<OnlineUsagePermission>("get_online_usage_permission");
}

export async function setOnlineUsagePermission(allowed: boolean): Promise<OnlineUsagePermission> {
  if (!inTauri) throw new Error("Online usage permission requires the native application");
  return invoke<OnlineUsagePermission>("set_online_usage_permission", { allowed });
}

export async function onOnlineUsagePermissionChanged(handler: (state: OnlineUsagePermission) => void): Promise<() => void> {
  if (!inTauri) return Promise.resolve(() => {});
  const { listen } = await import("@tauri-apps/api/event");
  return listen<OnlineUsagePermission>("online-usage-permission-changed", (event) => handler(event.payload));
}

/** Explicit quota refresh; native installation-local consent is required. */
export async function queryProviderQuota(provider: ProviderId, automatic = false): Promise<AccountUsageResult> {
  if (!inTauri) return { status: "DISABLED", identityKey: null, identityGeneration: null, latestSuccess: null, fromCache: false, attemptedAt: Date.now() / 1000, nextRetryAt: null, error: null };
  return invoke<AccountUsageResult>("query_provider_quota", { provider, automatic });
}

export async function onUsageBindingInvalidated(handler: (revisions: UsageRevisions) => void): Promise<() => void> {
  if (!inTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<UsageRevisions>("usage-binding-invalidated", (event) => handler(event.payload));
}

export async function getProviderUsageState(provider: ProviderId): Promise<AccountUsageResult | null> {
  if (!inTauri) return null;
  return invoke<AccountUsageResult>("get_provider_usage_state", { provider });
}

export async function getProviderUtilizationNow(
  provider: ProviderId,
  equivCostSinceLast: number = 0.0
): Promise<ProviderUtilizationProjection> {
  if (!inTauri) {
    return {
      provider,
      utilizationPct: 15.0,
      source: "Estimated",
      quotaEquivCostUsd: 0.15,
    };
  }
  return invoke<ProviderUtilizationProjection>("get_provider_utilization_now_cmd", {
    provider,
    equivCostSinceLast,
  });
}

export async function checkPlanBudgetOverrun(
  estCostUsd: number,
  currentActualCostUsd: number,
  planBudgetUsd?: number,
  repairCostUsd?: number,
  pauseOnOverrun?: boolean,
): Promise<PlanBudgetCheckResult> {
  const pauseSoft = pauseOnOverrun ?? true;
  const repair = repairCostUsd ?? 0;
  if (!inTauri) {
    const is50PctOverrun = estCostUsd > 0 && currentActualCostUsd > estCostUsd * 1.5;
    const isRepairOverrun = estCostUsd > 0 && repair > estCostUsd * 0.3;
    const isRedlineExceeded = (planBudgetUsd ?? 0) > 0 && currentActualCostUsd >= (planBudgetUsd ?? 0);
    return {
      estCostUsd,
      actualCostUsd: currentActualCostUsd,
      repairCostUsd: repair,
      overrunRatio: estCostUsd > 0 ? (currentActualCostUsd - estCostUsd) / estCostUsd : 0,
      is50PctOverrun,
      isRepairOverrun,
      isRedlineExceeded,
      shouldPauseQueue: isRedlineExceeded || (pauseSoft && (is50PctOverrun || isRepairOverrun)),
      message: isRedlineExceeded
        ? i18n.t("mock.budget.exceeded")
        : isRepairOverrun
          ? i18n.t("mock.budget.repair30")
          : is50PctOverrun
            ? i18n.t("mock.budget.over50")
            : i18n.t("mock.budget.ok"),
    };
  }
  return invoke<PlanBudgetCheckResult>("check_plan_budget_overrun_cmd", {
    estCostUsd,
    currentActualCostUsd,
    planBudgetUsd: planBudgetUsd ?? null,
    repairCostUsd: repairCostUsd ?? null,
    pauseOnOverrun: pauseOnOverrun ?? null,
  });
}

export async function getUsageDashboard(
  range: "today" | "7d" | "30d" = "7d"
): Promise<UsageDashboard> {
  if (!inTauri) {
    const today = new Date();
    const daysCount = 365;
    const dailyUsageMock: DailyUsagePoint[] = Array.from({ length: daysCount }, (_, i) => {
      const d = new Date(today);
      d.setDate(d.getDate() - (daysCount - 1 - i));
      const dateStr = d.toISOString().slice(0, 10);
      const isWeekend = d.getDay() === 0 || d.getDay() === 6;
      const hasActivity = !isWeekend || i % 6 === 0;
      if (!hasActivity) {
        return {
          date: dateStr,
          totalTokens: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          equivCostUsd: 0,
        };
      }
      const factor = isWeekend ? 0.3 : (0.4 + ((i * 7) % 11) / 10);
      const input = Math.round(35000 * factor);
      const cacheRead = Math.round(160000 * factor);
      const cacheWrite = Math.round(11000 * factor);
      const output = Math.round(14000 * factor);
      const totalTokens = input + cacheRead + cacheWrite + output;

      const m1Input = Math.round(input * 0.75);
      const m1Read = Math.round(cacheRead * 0.75);
      const m1Write = Math.round(cacheWrite * 0.75);
      const m1Output = Math.round(output * 0.75);
      const m1Total = m1Input + m1Read + m1Write + m1Output;
      const m1Cost = Number((0.17 * factor).toFixed(3));
      const m1Equiv = Number((0.32 * factor).toFixed(3));

      const m2Input = input - m1Input;
      const m2Read = cacheRead - m1Read;
      const m2Write = cacheWrite - m1Write;
      const m2Output = output - m1Output;
      const m2Total = m2Input + m2Read + m2Write + m2Output;
      const m2Cost = Number((0.05 * factor).toFixed(3));
      const m2Equiv = Number((0.10 * factor).toFixed(3));

      return {
        date: dateStr,
        totalTokens,
        inputTokens: input,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        outputTokens: output,
        costUsd: Number((0.22 * factor).toFixed(3)),
        equivCostUsd: Number((0.42 * factor).toFixed(3)),
        models: [
          {
            modelId: "claude-3-7-sonnet",
            provider: "CLAUDE_CODE",
            totalTokens: m1Total,
            inputTokens: m1Input,
            cacheReadTokens: m1Read,
            cacheWriteTokens: m1Write,
            outputTokens: m1Output,
            costUsd: m1Cost,
            equivCostUsd: m1Equiv,
          },
          {
            modelId: "claude-3-5-haiku",
            provider: "CLAUDE_CODE",
            totalTokens: m2Total,
            inputTokens: m2Input,
            cacheReadTokens: m2Read,
            cacheWriteTokens: m2Write,
            outputTokens: m2Output,
            costUsd: m2Cost,
            equivCostUsd: m2Equiv,
          },
        ],
      };
    });

    return {
      range,
      providers: [
        {
          provider: "CLAUDE_CODE",
          billing: "UNKNOWN",
          isGateway: true,
          customEndpoint: "https://api.openai-proxy.internal/v1",
          usagePct: 0.42,
          usagePctSource: "SNAPSHOT",
          cacheHitRate: 88.5,
          status: "READY",
          spentUsd: 1.25,
          equivCostUsd: 2.10,
          models: [
            {
              modelId: "claude-3-7-sonnet",
              inputTokens: 185000,
              cacheReadTokens: 1240000,
              cacheWriteTokens: 95000,
              outputTokens: 72000,
              costUsd: 1.05,
              equivCostUsd: 1.75,
              calls: 42,
            },
            {
              modelId: "claude-3-5-haiku",
              inputTokens: 65000,
              cacheReadTokens: 420000,
              cacheWriteTokens: 30000,
              outputTokens: 28000,
              costUsd: 0.20,
              equivCostUsd: 0.35,
              calls: 18,
            },
          ],
        },
        {
          provider: "CODEX_CLI",
          billing: "SUBSCRIPTION",
          usagePct: 0.18,
          usagePctSource: "SNAPSHOT",
          cacheHitRate: 91.0,
          status: "READY",
          spentUsd: 0.45,
          equivCostUsd: 0.85,
          models: [
            {
              modelId: "gpt-4o",
              inputTokens: 92000,
              cacheReadTokens: 710000,
              cacheWriteTokens: 45000,
              outputTokens: 38000,
              costUsd: 0.45,
              equivCostUsd: 0.85,
              calls: 24,
            },
          ],
        },
        {
          provider: "CURSOR_CLI",
          billing: "SUBSCRIPTION",
          usagePct: 0.25,
          usagePctSource: "ESTIMATED",
          cacheHitRate: 75.0,
          status: "READY",
          models: [
            {
              modelId: "claude-3-5-sonnet",
              inputTokens: 60000,
              cacheReadTokens: 450000,
              cacheWriteTokens: 35000,
              outputTokens: 25000,
              costUsd: 0.35,
              equivCostUsd: 0.60,
              calls: 15,
            },
          ],
        },
        {
          provider: "AIDER",
          billing: "PAY_AS_YOU_GO",
          cacheHitRate: 0.0,
          status: "READY",
          spentUsd: 0.31,
          models: [
            {
              modelId: "deepseek/deepseek-chat",
              inputTokens: 120000,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 45000,
              costUsd: 0.31,
              equivCostUsd: 0.31,
              calls: 9,
            },
          ],
        },
      ],
      quality: {
        firstPassRate: 0.91,
        samples: 45, legacyUnverifiedSamples: 0, unknownTimeSamples: 0, observations: [],
        matrix: [
          { model: "claude-3-7-sonnet", domain: "architecture", tasks: 8, firstPassRate: 0.95 },
          { model: "claude-3-7-sonnet", domain: "backend-api", tasks: 12, firstPassRate: 0.92 },
          { model: "gpt-4o", domain: "frontend-ui", tasks: 10, firstPassRate: 0.88 },
          { model: "claude-3-5-haiku", domain: "testing", tasks: 15, firstPassRate: 0.93 },
        ],
      },
      savings: {
        totalUsd: 12.4,
        byKind: {
          ASSIGNMENT: 8.5,
          CONTEXT: 2.7,
          DIRECT: 1.2,
        },
        referenceModel: "claude-3-7-sonnet",
      },
      costSplit: {
        planningUsd: 0.85,
        executionUsd: 4.20,
        repairUsd: 0.35,
      },
      tokenSeries: [
        { bucket: "10-01", provider: "CLAUDE_CODE", input: 120000, cacheRead: 850000, cacheWrite: 65000, output: 45000 },
        { bucket: "10-02", provider: "CLAUDE_CODE", input: 95000, cacheRead: 720000, cacheWrite: 50000, output: 38000 },
        { bucket: "10-03", provider: "CODEX_CLI", input: 80000, cacheRead: 610000, cacheWrite: 40000, output: 32000 },
        { bucket: "10-04", provider: "CLAUDE_CODE", input: 140000, cacheRead: 980000, cacheWrite: 75000, output: 52000 },
        { bucket: "10-05", provider: "CURSOR_CLI", input: 60000, cacheRead: 450000, cacheWrite: 35000, output: 25000 },
      ],
      dailyUsage: dailyUsageMock,
    };
  }
  return invoke<UsageDashboard>("get_usage_dashboard", { range });
}

export async function settlePlanSavings(
  planId: number,
  userOverride?: string
): Promise<number | null> {
  if (debugConfig().output === "mock") return null;
  if (!inTauri) return 1;
  return invoke<number | null>("settle_plan_savings_cmd", {
    planId,
    userOverride: userOverride ?? null,
  });
}

export async function recordSavingsEvent(params: {
  sessionId?: string;
  planId?: number;
  kind: "ASSIGNMENT" | "CONTEXT" | "DIRECT";
  refId?: string;
  baselineUsd: number;
  actualUsd?: number;
  detailJson?: string;
}): Promise<number> {
  const source = params.sessionId ? (await import("../debugProvider")).debugSessionConfig(params.sessionId)?.output ?? debugConfig().output : debugConfig().output;
  if (source !== "off") return 0;
  if (!inTauri) return 1;
  return invoke<number>("record_savings_event_cmd", {
    sessionId: params.sessionId ?? null,
    planId: params.planId ?? null,
    kind: params.kind,
    refId: params.refId ?? null,
    baselineUsd: params.baselineUsd,
    actualUsd: params.actualUsd ?? null,
    detailJson: params.detailJson ?? null,
  });
}

export async function getChatLogs(
  attemptId: string,
  afterId?: number,
  limit?: number
): Promise<ChatLogRow[]> {
  if (!inTauri) return [];
  return invoke<ChatLogRow[]>("get_chat_logs_cmd", {
    attemptId,
    afterId: afterId ?? null,
    limit: limit ?? null,
  });
}

export async function searchChatLogs(
  query: string,
  sessionId?: string,
  limit?: number
): Promise<ChatLogRow[]> {
  if (!inTauri) return [];
  return invoke<ChatLogRow[]>("search_chat_logs_cmd", {
    query,
    sessionId: sessionId ?? null,
    limit: limit ?? null,
  });
}

export async function cleanupRetentionRecords(): Promise<[number, number]> {
  if (!inTauri) return [0, 0];
  return invoke<[number, number]>("cleanup_retention_records_cmd");
}

export async function exportProjectData(projectId: string): Promise<ProjectExportData> {
  if (!inTauri) {
    return {
      project: { id: projectId, name: "Mock Project", localPath: "/mock", position: 0, expanded: true },
      sessions: [],
      chatLogs: [],
      exportedAt: new Date().toISOString(),
    };
  }
  return invoke<ProjectExportData>("export_project_data_cmd", { projectId });
}

export async function clearProjectRecords(projectId: string): Promise<[number, number]> {
  if (!inTauri) return [0, 0];
  return invoke<[number, number]>("clear_project_records_cmd", { projectId });
}
