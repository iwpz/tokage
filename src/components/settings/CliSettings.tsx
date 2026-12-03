import { canQueryUsage, matchesUsageBackend } from "../../lib/usagePolicy";
import { usageView } from "../../lib/usageView";
import { formatModelName } from "../../lib/modelDisplay";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Ban, Check, ChevronDown, Copy, Info, Plus, RefreshCw, X } from "lucide-react";
import {
  inTauri, inServer,
  type Account,
  type Guidance,
  type InstallMethod,
  type ModelGroup,
  type ProviderInfo,
} from "../../lib/ipc";
import { cn } from "../../lib/cn";
import { AIDER_KEY_PROVIDERS, aiderKeySetupScript, aiderSetupPlatform, type AiderSetupPlatform } from "../../lib/aiderSetup";
import { isModelBlocked } from "../../lib/models";
import { useProviders } from "../../stores/providers";
import { useOnlineUsage } from "../../stores/onlineUsage";
import { useSettings } from "../../stores/settings";
import { CheckingBadge, StatusDot } from "../ProviderBadge";
import { ProviderLogo } from "../ProviderLogo";
import { SourceNotice } from "../SourceNotice";
import { Button, Card, IconButton, Switch } from "../ui";
import { CliQuota } from "./CliQuota";
import { CliUsage } from "./CliUsage";
import { CliWallet } from "./CliWallet";
import { ReasonixVerification } from "./ReasonixVerification";

/** Rescan button + last-scan time, rendered in the sticky settings header. */
export function CliSettingsActions() {
  const { t, i18n } = useTranslation();
  const { scanning, initializing, lastScan, refresh } = useProviders();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-xs text-subtle">
        {t("settings.cli.lastScan", {
          time: lastScan ? new Date(lastScan).toLocaleTimeString(i18n.language) : t("settings.cli.never"),
        })}
      </span>
      <Button onClick={() => void refresh()} disabled={scanning || initializing} className="shrink-0">
        <RefreshCw className={scanning ? "size-3.5 animate-spin" : "size-3.5"} />
        {scanning ? t("settings.cli.scanning") : t("settings.cli.refresh")}
      </Button>
    </div>
  );
}

/** Featured CLIs, CLIs the user added, and any other whitelisted CLI found on this machine. */
export function isProviderShown(p: ProviderInfo, added: string[]) {
  return p.featured || added.includes(p.id) || p.status !== "NOT_INSTALLED";
}

export function CliSettings() {
  const { t } = useTranslation();
  const consent = useOnlineUsage();
  useEffect(() => { void consent.load(); }, [consent.load]);
  const providers = useProviders((s) => s.realProviders);
  const added = useSettings((s) => s.providerAdded);
  const shown = providers.filter((p) => isProviderShown(p, added));
  const scanError = useProviders((s) => s.error);
  const addable = providers.filter((p) => !isProviderShown(p, added));

  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-4"><span className="text-[13px] font-medium">{t("settings.cli.onlineUsage.label")}</span>
        <Switch label={t("settings.cli.onlineUsage.label")} checked={consent.allowOnlineUsageQuery}
          disabled={!(inTauri || inServer) || !consent.ready || consent.busy}
          onChange={(allowed) => void consent.update(allowed)} /></div>
        <p className="mt-2 text-xs text-muted">{t("settings.cli.onlineUsage.desc")}</p>
        <p className="mt-2 text-xs text-subtle">{t("settings.cli.onlineUsage.manual")}</p>
        <details className="mt-2 text-xs text-muted"><summary>{t("settings.cli.onlineUsage.scopeTitle")}</summary>
          <p>{t("settings.cli.onlineUsage.scope")}</p>
        </details>
        {consent.error && <div className="mt-2">
          <p role="alert" className="text-xs text-danger">{consent.error}</p>
          <Button disabled={consent.busy} onClick={() => void (consent.ready ? consent.update(false) : consent.load())}>{t("storage.retry")}</Button>
        </div>}
      </Card>
      {scanError && <p role="alert" className="text-xs text-warning">{t("settings.cli.usage.lifecycle.detectionFailed")}</p>}
      <p className="text-[13px] leading-relaxed text-muted">{t("settings.cli.desc")}</p>
      {!(inTauri || inServer) && (
        <p role="note" className="rounded-lg bg-accent-soft px-3 py-2 text-xs text-fg">
          {t("settings.cli.browserMock")}
        </p>
      )}
      <div className="space-y-3">
        {shown.map((p) => (
          <ProviderCard key={p.id} provider={p} removable={added.includes(p.id) && p.status === "NOT_INSTALLED"} />
        ))}
      </div>
      {addable.length > 0 && <AddProvider options={addable} />}
    </div>
  );
}

/** Whitelist-only picker: users can add any supported CLI, never an arbitrary command. */
function AddProvider({ options }: { options: ProviderInfo[] }) {
  const { t } = useTranslation();
  const addProvider = useSettings((s) => s.addProvider);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3">
      <Plus aria-hidden className="size-4 text-muted" />
      <label htmlFor="add-cli" className="text-[13px] text-muted">
        {t("settings.cli.add")}
      </label>
      <select
        id="add-cli"
        value=""
        onChange={(e) => e.target.value && addProvider(e.target.value as ProviderInfo["id"])}
        className="h-8 min-w-48 rounded-md border border-border bg-elevated px-2 text-[13px] text-fg"
      >
        <option value="">{t("settings.cli.addPlaceholder")}</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <span className="text-xs text-subtle">{t("settings.cli.addHint")}</span>
    </div>
  );
}

export function ProviderCard({ provider: p, removable }: { provider: ProviderInfo; removable: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const enabled = useSettings((s) => s.providerEnabled[p.id] ?? true);
  const customPath = useSettings((s) => s.providerPaths[p.id] ?? "");
  const trusted = useSettings((s) => s.providerTrust[p.id] === true);
  const { setProviderEnabled, setProviderPath, removeProvider, setProviderTrust } = useSettings();
  const installed = p.status !== "NOT_INSTALLED";
  const checking = useProviders((s) => s.pending.includes(p.id));
  const scanning = useProviders((s) => s.scanning);
  const initializing = useProviders((s) => s.initializing);
  const refreshOne = useProviders((s) => s.refreshOne);
  const health = useProviders((s) => s.healthByProvider[p.id]);
  const melted = useProviders((s) => s.isMelted(p.id));
  const recover = useProviders((s) => s.recover);
  const quotaRefreshing = useProviders((s) => s.usagePending.includes(p.id));
  const queryResult = useProviders((s) => s.usageResults[p.id]);
  const quotaActive = useProviders((s) => s.usageActive.includes(p.id));
  const transportError = useProviders((s) => s.usageErrors[p.id]);
  const providerError = useProviders((s) => s.providerErrors[p.id]);
  const consent = useOnlineUsage();
  const usageState = usageView(p, queryResult, { detecting: checking || scanning, pending: quotaRefreshing, active: quotaActive, enabled, consentReady: consent.ready, allowed: consent.allowOnlineUsageQuery && !consent.busy, transportError });
  const displayedResult = queryResult && (!consent.allowOnlineUsageQuery || consent.busy || !enabled || checking || scanning || (p.status === "NEEDS_LOGIN" && !p.usageQuery?.backend)) ? { ...queryResult, status: "UNVERIFIED" as const } : queryResult;
  const showAccountUsage = (p.id !== "CODEX_CLI" && p.id !== "CURSOR_CLI") || canQueryUsage(p);
  const displayedUsage = showAccountUsage ? p.account?.usage : null;
  const refreshLabel = t(p.usageQuery?.backend === "deepseek" ? "settings.cli.refreshStatusWallet" : "settings.cli.refreshStatusUsage");
  const queryErrorLabel = queryResult?.error ? t(`settings.cli.usage.errors.${queryResult.error}`) : null;
  const verifyAntigravityKey = useProviders((s) => s.verifyAntigravityKey);
  const verifyReasonixKey = useProviders((s) => s.verifyReasonixKey);
  const verifyingModel = useProviders((s) => s.modelVerificationPending.includes(p.id));
  const customModels = useSettings((s) => s.customModels[p.id]);

  return (
    <Card divided={expanded}>
      <div className="flex items-center gap-2.5 px-4 py-2.5" data-cli-header>
        <IconButton
          label={`${t(expanded ? "settings.cli.collapse" : "settings.cli.expand")}: ${p.name}`}
          aria-expanded={expanded}
          aria-controls={`cli-details-${p.id}`}
          onClick={() => setExpanded((value) => !value)}
          className="-ml-1 size-7 shrink-0 rounded-sm"
        >
          <ChevronDown aria-hidden className={cn("size-3 transition-transform", !expanded && "-rotate-90")} />
        </IconButton>
        <ProviderLogo id={p.id} name={p.name} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 flex-1 break-words text-[13px] font-medium">{p.name}</span>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <StatusDot
              gateway={p.id !== "CODEX_CLI" && (p.authMethod === "gateway" || (p.account?.official === false && !!p.account.endpoint))}
              status={
                melted ? "MELTED" : installed && !enabled ? "DISABLED" : p.status
              }
              withLabel
            />
            {checking && <CheckingBadge />}
          </div>

        </div>

      </div>

      <div id={`cli-details-${p.id}`} hidden={!expanded} className="divide-y divide-border">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3" data-cli-actions>
          {melted && health && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-danger">
              <span>
                {t("topbar.meltedReason", {
                  reason: health.meltReason ?? "—",
                  until: health.meltedUntil
                    ? t("topbar.meltedUntil", { until: health.meltedUntil })
                    : "",
                })}
              </span>
              <button
                type="button"
                className="underline hover:text-fg"
                onClick={() => void recover(p.id)}
              >
                {t("topbar.recoverProvider")}
              </button>
            </div>
          )}
        {p.status === "UNKNOWN_AUTH" && p.id === "ANTIGRAVITY_CLI" && p.authMethod && (
          <Button variant="ghost" className="h-8 shrink-0 px-2 text-xs"
            disabled={checking || scanning || !(inTauri || inServer)}
            onClick={() => void verifyAntigravityKey()}>
            {t(p.authMethod === "Google account (ACP)" ? "settings.cli.verifyAntigravityLogin" : "settings.cli.verifyApiKey")}
          </Button>
        )}
        {installed && (
          <label className="flex items-center gap-2 text-xs"><span>{t("settings.cli.enabled")}</span><Switch label={`${t("settings.cli.enabled")}: ${p.name}`} checked={enabled} onChange={(v) => setProviderEnabled(p.id, v)} /></label>
        )}
        {removable && (
          <IconButton label={`${t("settings.cli.remove")}: ${p.name}`} onClick={() => removeProvider(p.id)}>
            <X className="size-4" />
          </IconButton>
        )}
        {usageState && <span role="status" className="text-xs text-subtle">{t(`settings.cli.usage.lifecycle.${usageState}`, { cli: p.name })}</span>}
        {providerError && <span role="status" className="text-xs text-warning">{t("settings.cli.usage.lifecycle.detectionFailed")}</span>}
        {queryErrorLabel && !quotaRefreshing && consent.allowOnlineUsageQuery && !consent.busy && enabled && <span role="status" className="text-xs text-warning">{t("settings.cli.usage.queryFailed", { category: queryErrorLabel })}</span>}
        <Button
          aria-label={`${refreshLabel}: ${p.name}`}
          onClick={() => void refreshOne(p.id)}
          disabled={initializing || checking || scanning || quotaRefreshing}
          className="h-8 text-xs"
        >
          <RefreshCw className={cn("size-3.5", (checking || quotaRefreshing) && "animate-spin")} />
          {refreshLabel}
        </Button>
        </div>
        {installed && (
          <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 px-4 py-4 text-xs sm:grid-cols-[7rem_minmax(0,1fr)] [&>dd]:min-w-0 [&>dd]:break-words">
            <dt className="text-subtle">{t("settings.cli.version")}</dt>
            <dd className="font-mono" data-selectable>{p.version ?? "—"}</dd>
            <dt className="text-subtle">{t("settings.cli.path")}</dt>
            <dd className="truncate font-mono" data-selectable>{p.path ?? "—"}</dd>
            {p.id === "CODEX_CLI" ? <CodexAccountRows provider={p} /> : p.cursorFamily === "unified" ? <GrokAccountRows provider={p} /> : <>
              <dt className="text-subtle">{t("settings.cli.auth")}</dt>
              <dd data-selectable><AccountLine authMethod={p.authMethod} account={p.account} /></dd>
            </>}
            {p.adapter && (
              <>
                <dt className="text-subtle">{t("settings.cli.caps.label")}</dt>
                <dd>
                  <div className="flex flex-wrap gap-1.5">
                    {p.adapter.caps.map((cap) => {
                      const isSecurity = [
                        "OS_SANDBOX",
                        "OWN_SANDBOX",
                        "NATIVE_WORKSPACE_SANDBOX",
                        "READ_ONLY_MODE",
                        "WRITE_SCOPE",
                        "APPROVAL_CALLBACK",
                        "TOOL_RULES",
                        "DENIAL_EVENT",
                        "SHELL_WRAP",
                      ].includes(cap);
                      const label = t(`settings.cli.caps.${cap}`, cap);
                      const desc = t(`settings.cli.caps.${cap}_DESC`, "");
                      return (
                        <span
                          key={cap}
                          title={desc ? `${label} (${cap})\n${desc}` : cap}
                          className={cn(
                            "inline-flex cursor-help items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
                            isSecurity
                              ? "border-success/25 bg-success/10 text-success dark:text-success"
                              : "border-border bg-subtle/10 text-fg hover:bg-hover",
                          )}
                        >
                          {isSecurity && <span className="size-1.5 rounded-full bg-success" />}
                          <span>{label}</span>
                        </span>
                      );
                    })}
                  </div>
                </dd>
              </>
            )}
            {p.id === "REASONIX" && <>
              <dt className="text-subtle">{t("settings.cli.modelVerification.title")}</dt>
              <dd><ReasonixVerification proof={p.modelVerification}
                models={[...new Set([...p.models.map((m) => m.id), ...(customModels ?? [])])]}
                busy={verifyingModel} disabled={!(inTauri || inServer) || initializing || scanning || checking}
                error={providerError} onVerify={verifyReasonixKey} /></dd>
            </>}
            {p.usageQuery?.backend === "deepseek" && <>
              <dt className="text-subtle">{t("settings.cli.wallet.title")}</dt>
              <dd><CliWallet result={displayedResult} provider={p.id} /></dd>
            </>}
            {showAccountUsage && queryResult?.latestSuccess && matchesUsageBackend(p, queryResult.latestSuccess) && !p.usageQuery?.backend && <>
              <dt className="text-subtle">{t("settings.cli.usage.label")}</dt>
              <dd><CliQuota result={displayedResult!} /></dd>
            </>}
            {displayedUsage && p.account?.official && !queryResult?.latestSuccess && (
              <>
                <dt className="text-subtle">{t("settings.cli.usage.label")}</dt>
                <dd>
                  <CliUsage usage={displayedUsage} />
                  <p className="text-xs text-subtle">{t("settings.cli.usage.legacy")}</p>
                </dd>
              </>
            )}
            <dt className="text-subtle">{t("settings.cli.models")}</dt>
            <dd>
              {p.modelGroups.length === 0 ? (
                "—"
              ) : (
                <>
                  <ul className="flex flex-wrap gap-1">
                    {p.modelGroups.map((g) => (
                      <ModelChip key={g.key} group={g} />
                    ))}
                  </ul>
                  <p className="mt-1 text-subtle">
                    {[
                      p.modelsSource && t(`settings.cli.modelsSource.${p.modelsSource}`),
                      p.models.length > p.modelGroups.length &&
                        t("settings.cli.modelsMerged", { variants: p.models.length, groups: p.modelGroups.length }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </>
              )}
              {p.chat && <CustomModels provider={p} />}
            </dd>
          </dl>
        )}

        {p.guidance.map((g) => (
          <GuidanceRow key={g.code} guidance={g} providerId={p.id} values={{ version: p.version ?? "", versions: p.adapter?.versions ?? "" }} />
        ))}
        {p.status === "NOT_INSTALLED" && <InstallMethods methods={p.installMethods} />}

        {installed && p.chat && (
          <div className="px-4 py-3 text-xs">
            <div className="text-fg">{t("settings.cli.directLimit.label")}</div>
            <p className={cn("mt-0.5", p.directLimit ? "text-warning" : "text-subtle")} data-selectable>
              {p.directLimit
                ? t(`settings.cli.directLimit.${p.directLimit.code}`, {
                    detail: p.directLimit.code === "CURSOR_UNSAFE_PERMISSIONS" ? p.directLimit.detail.join(", ") : "",
                  })
                : t("settings.cli.directLimit.none")}
            </p>
          </div>
        )}

        {installed && (
          <div className="flex flex-wrap items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1 text-xs">
              <div className="text-fg">{t("settings.cli.trust.label")}</div>
              <p className="mt-0.5 text-subtle">{t("settings.cli.trust.desc")}</p>
              <p className="mt-0.5 text-subtle">
                {p.trustArgs.length > 0 ? (
                  <>
                    {t("settings.cli.trust.flags", { args: "" })}
                    <code className="font-mono" data-selectable>{p.trustArgs.join(" ")}</code>
                  </>
                ) : (
                  t("settings.cli.trust.noFlags")
                )}
              </p>
            </div>
            <Switch
              label={`${t("settings.cli.trust.label")}: ${p.name}`}
              checked={trusted}
              onChange={(v) => setProviderTrust(p.id, v)}
            />
          </div>
        )}

        <div className="px-4 py-3">
          <label className="block text-xs text-subtle" htmlFor={`path-${p.id}`}>
            {t("settings.cli.customPath")}
          </label>
          <input
            id={`path-${p.id}`}
            value={customPath}
            onChange={(e) => setProviderPath(p.id, e.target.value)}
            placeholder={t("settings.cli.customPathPlaceholder")}
            spellCheck={false}
            className="mt-1.5 h-8 w-full rounded-md border border-border bg-bg px-2 font-mono text-xs text-fg placeholder:text-subtle"
          />
        </div>

        {installed && p.id === "CLAUDE_CODE" && (
          <ClaudeStatuslineGuide account={p.account} />
        )}
      </div>
    </Card>
  );
}

const STATUSLINE_SH_SCRIPT = `#!/usr/bin/env bash
# Read Claude Code status line json payload from stdin
input=$(cat)
# Atomically cache for Tokage to inspect
echo "$input" > ~/.claude/tokage_statusline.json
# Fall back or print custom status if desired`;

const SETTINGS_JSON_SNIPPET = `{
  "statusLine": {
    "type": "command",
    "command": "bash ~/.claude/statusline.sh"
  }
}`;

/** Model ids the CLI's catalog doesn't list (e.g. a full Claude model name), added by hand. */
function CustomModels({ provider: p }: { provider: ProviderInfo }) {
  const { t } = useTranslation();
  const list = useSettings((s) => s.customModels[p.id]) ?? [];
  const addCustomModel = useSettings((s) => s.addCustomModel);
  const removeCustomModel = useSettings((s) => s.removeCustomModel);
  const [draft, setDraft] = useState("");
  const add = () => {
    addCustomModel(p.id, draft);
    setDraft("");
  };
  return (
    <div className="mt-2">
      <div className="text-subtle">{t("settings.cli.customModels.label")}</div>
      {list.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-1">
          {list.map((m) => (
            <li key={m} className="inline-flex items-center gap-1 rounded bg-hover px-1.5 py-0.5 font-mono text-[11px] text-fg">
              {formatModelName(m)}
              <button
                type="button"
                aria-label={t("settings.cli.customModels.remove", { model: m })}
                onClick={() => removeCustomModel(p.id, m)}
                className="text-muted hover:text-fg"
              >
                <X aria-hidden className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex items-center gap-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && draft.trim() && add()}
          placeholder={t("settings.cli.customModels.placeholder")}
          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-base px-2 font-mono text-[11px] text-fg"
        />
        <Button size="sm" variant="secondary" disabled={!draft.trim()} onClick={add}>
          {t("settings.cli.customModels.add")}
        </Button>
      </div>
      <p className="mt-1 text-subtle">{t("settings.cli.customModels.hint")}</p>
    </div>
  );
}

function ClaudeStatuslineGuide({ account }: { account: Account | null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const isCacheActive = account?.usage?.source === "STATUSLINE_CACHE";

  return (
    <div className="border-t border-border px-4 py-3 text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-medium text-fg">{t("settings.cli.statusline.title")}</span>
          <span
            className={cn(
              "inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium",
              isCacheActive ? "bg-success/10 text-success" : "bg-muted/10 text-subtle",
            )}
          >
            {isCacheActive ? t("settings.cli.statusline.active") : t("settings.cli.statusline.notConfigured")}
          </span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setOpen(!open)}
          className="h-6 text-[11px] text-subtle hover:text-fg"
        >
          {open ? t("settings.cli.statusline.hideGuide") : t("settings.cli.statusline.showGuide")}
        </Button>
      </div>

      <p className="mt-1 text-subtle">{t("settings.cli.statusline.desc")}</p>

      {open && (
        <div className="mt-3 space-y-3 rounded-md bg-hover/50 p-3">
          <div>
            <div className="font-medium text-fg">{t("settings.cli.statusline.step1")}</div>
            <p className="mt-0.5 text-subtle">{t("settings.cli.statusline.step1Desc")}</p>
            <div className="mt-1.5">
              <CopyableCommand command={STATUSLINE_SH_SCRIPT} />
            </div>
          </div>

          <div>
            <div className="font-medium text-fg">{t("settings.cli.statusline.step2")}</div>
            <p className="mt-0.5 text-subtle">{t("settings.cli.statusline.step2Desc")}</p>
            <div className="mt-1.5">
              <CopyableCommand command={SETTINGS_JSON_SNIPPET} />
            </div>
          </div>

          <p className="text-[11px] text-muted">{t("settings.cli.statusline.note")}</p>
        </div>
      )}
    </div>
  );
}

function CodexAccountRows({ provider }: { provider: ProviderInfo }) {
  const { t } = useTranslation();
  const source = provider.codexSource;
  const gateway = source?.gateway;
  const unknown = t("settings.cli.codexSource.unknown");
  const plan = gateway?.kind === "openAi" && source?.login === "CHAT_GPT" && provider.account?.official
    ? provider.account.plan : null;
  let route = unknown;
  if (gateway?.kind === "openAi") route = "OpenAI";
  if (gateway?.kind === "custom") {
    route = [gateway.provider, gateway.endpoint].filter(Boolean).join(" · ") || t("settings.cli.codexSource.custom");
  }
  return <>
    <dt className="text-subtle">{t("settings.cli.codexSource.login")}</dt>
    <dd className="flex items-center gap-1.5" data-selectable>
      <span>{t(`settings.cli.codexSource.state.${source?.login ?? "UNKNOWN"}`)}</span>
      <SourceNotice variant="popover" />
    </dd>
    <dt className="text-subtle">{t("settings.cli.codexSource.gateway")}</dt>
    <dd data-selectable>{route}</dd>
    <dt className="text-subtle">{t("settings.cli.codexSource.plan")}</dt>
    <dd data-selectable>{plan || unknown}</dd>
  </>;
}

function GrokAccountRows({ provider }: { provider: ProviderInfo }) {
  const { t } = useTranslation();
  const unknown = t("settings.cli.codexSource.unknown");
  const method = provider.authMethod;
  const login = method?.endsWith("_API_KEY")
    ? t("settings.cli.grokKeyConfigured", { key: method })
    : method === "Cursor account" ? t("settings.cli.codexSource.state.SIGNED_IN")
    : method || (provider.status === "NEEDS_LOGIN" ? t("settings.cli.codexSource.state.SIGNED_OUT") : unknown);
  const account = provider.account;
  return <>
    <dt className="text-subtle">{t("settings.cli.codexSource.login")}</dt>
    <dd data-selectable>{login}</dd>
    <dt className="text-subtle">{t("settings.cli.codexSource.gateway")}</dt>
    <dd data-selectable>{account?.endpoint || (account?.official ? "Grok Build" : unknown)}</dd>
    <dt className="text-subtle">{t("settings.cli.codexSource.plan")}</dt>
    <dd data-selectable>{account?.official && account.billing === "SUBSCRIPTION" && account.plan || unknown}</dd>
  </>;
}

/** Auth method plus billing channel: subscription / pay-as-you-go, plan, custom endpoint. */
function AccountLine({ authMethod, account: a }: { authMethod: string | null; account: Account | null }) {
  const { t } = useTranslation();
  if (!a) {
    if (!authMethod) return <>—</>;
    return (
      <span className="inline-flex items-center gap-1.5">
        <span>{authMethod}</span>
        <SourceNotice variant="popover" />
      </span>
    );
  }
  const parts = [
    authMethod,
    a.billing !== "UNKNOWN" && t(`settings.cli.billing.${a.billing}`),
    a.balance && t("settings.cli.balance", { balance: a.balance }),
    a.plan && !a.balance && t("settings.cli.plan", { plan: a.plan }),
  ].filter(Boolean);
  return (
    <span>
      <span className="inline-flex items-center gap-1.5">
        <span>{parts.join(" · ") || "—"}</span>
        <SourceNotice variant="popover" />
      </span>
      {!a.official && (
        <span className="mt-0.5 block text-subtle">
          {t("settings.cli.customEndpoint", { host: a.endpoint ?? "?" })}
        </span>
      )}
    </span>
  );
}

/**
 * One merged model, by name only. Models that merge several CLI ids get an info button
 * that opens a panel listing them; it stays open until closed so the ids can be copied.
 */
function ModelChip({ group: g }: { group: ModelGroup }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const blockedModels = useSettings((s) => s.blockedModels);
  const modelChannelAccess = useSettings((s) => s.modelChannelAccess);
  const toggleBlockedModel = useSettings((s) => s.toggleBlockedModel);
  const ids = g.variants.map((v) => v.id);
  const multi = ids.length > 1;
  const panelId = `model-ids-${g.key}`;
  const isBlocked =
    isModelBlocked(g.key, blockedModels, undefined, "off", undefined, modelChannelAccess) ||
    isModelBlocked(g.name, blockedModels, undefined, "off", undefined, modelChannelAccess) ||
    ids.some((id) => isModelBlocked(id, blockedModels, undefined, "off", undefined, modelChannelAccess));

  return (
    <li
      className={cn(
        "relative inline-flex items-center gap-1 rounded py-0.5 pr-1 pl-1.5 text-[11px] transition-colors",
        isBlocked
          ? "border border-danger/30 bg-danger/10 text-danger opacity-75"
          : "bg-hover text-fg",
      )}
    >
      <span
        title={multi ? (isBlocked ? t("settings.planning.modelBlocked") : undefined) : ids[0]}
        className={cn(!multi && "pr-0.5", isBlocked && "line-through opacity-80")}
      >
        {formatModelName(g.name)}
      </span>
      {multi && (
        <button
          type="button"
          aria-label={t("settings.cli.showIds", { name: formatModelName(g.name) })}
          title={t("settings.cli.showIds", { name: formatModelName(g.name) })}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            "inline-flex size-4 items-center justify-center rounded text-subtle hover:bg-active hover:text-fg",
            open && "bg-active text-fg",
          )}
        >
          <Info aria-hidden className="size-3" />
        </button>
      )}
      <button
        type="button"
        aria-label={isBlocked ? t("settings.planning.unblockModel") : t("settings.planning.blockModel")}
        title={isBlocked ? t("settings.planning.unblockModel") : t("settings.planning.blockModel")}
        onClick={() => toggleBlockedModel(g.key)}
        className={cn(
          "inline-flex size-4 items-center justify-center rounded transition-colors",
          isBlocked
            ? "text-danger hover:bg-danger/20"
            : "text-subtle hover:bg-active hover:text-danger",
        )}
      >
        <Ban aria-hidden className="size-3" />
      </button>
      {multi && open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={t("settings.cli.modelIdsOf", { name: formatModelName(g.name) })}
          className="absolute top-full left-0 z-20 mt-1 w-72 rounded-xl surface-pop animate-pop-in p-2 text-xs text-fg"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        >
          <div className="mb-1.5 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{t("settings.cli.modelIdsOf", { name: formatModelName(g.name) })}</span>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5"
              onClick={async () => {
                await navigator.clipboard.writeText(ids.join("\n"));
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? t("settings.cli.copied") : t("settings.cli.copy")}
            </Button>
            <IconButton label={t("settings.cli.close")} className="size-6" onClick={() => setOpen(false)}>
              <X className="size-3.5" />
            </IconButton>
          </div>
          <ul data-selectable className="max-h-56 overflow-y-auto rounded-md bg-hover px-2 py-1.5 font-mono leading-5 select-text">
            {ids.map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

/** Install commands for this platform, one tab per method. Copy only; never executed. */
function InstallMethods({ methods }: { methods: InstallMethod[] }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const current = methods[Math.min(index, methods.length - 1)];
  if (!current) return null;

  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="w-16 shrink-0 text-xs text-subtle">{t("settings.cli.install")}</span>
        <div role="tablist" aria-label={t("settings.cli.installVia")} className="flex flex-wrap gap-1">
          {methods.map((m, i) => (
            <button
              key={m.kind}
              type="button"
              role="tab"
              aria-selected={m === current}
              onClick={() => setIndex(i)}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs",
                m === current ? "bg-active text-fg" : "text-muted hover:bg-hover hover:text-fg",
                !m.available && m !== current && "opacity-60",
              )}
            >
              {t(`settings.cli.kinds.${m.kind}`)}
              {m.recommended && <span className="text-[10px] text-accent">★</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex items-start gap-3">
        <span className="w-16 shrink-0" />
        <div className="min-w-0 flex-1">
          <CopyableCommand command={current.command} />
          <p className="mt-1.5 text-xs text-subtle">
            {[
              current.recommended && t("settings.cli.recommended"),
              current.requires && t("settings.cli.requires", { what: current.requires }),
              !current.available && t("settings.cli.toolMissing", { tool: t(`settings.cli.kinds.${current.kind}`) }),
              t("settings.cli.copyOnly"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>
    </div>
  );
}

function CopyableCommand({ command }: { command: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2">
      <pre
        data-selectable
        className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-md bg-hover px-2 py-1.5 font-mono text-xs"
      >
        {command}
      </pre>
      <Button
        size="sm"
        variant="ghost"
        onClick={async () => {
          await navigator.clipboard.writeText(command);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {copied ? t("settings.cli.copied") : t("settings.cli.copy")}
      </Button>
    </div>
  );
}

const GUIDANCE_TONE: Record<Guidance["code"], "warn" | "info"> = {
  INSTALL: "info",
  LOGIN: "warn",
  SET_API_KEY: "warn",
  ANTIGRAVITY_API_KEY_REQUIRED: "warn",
  VERIFY_EXECUTABLE: "info",
  VERIFY_LOGIN: "info",
  MODEL_VERIFICATION_REQUIRED: "info",
  MODEL_VERIFICATION_EXPIRED: "info",
  MODEL_VERIFICATION_CHANGED: "info",
  MODEL_VERIFICATION_REJECTED: "warn",
  THIRD_PARTY_BACKEND: "info",
  NO_MODELS: "warn",
  TIMEOUT: "warn",
  UNSUPPORTED_VERSION: "warn",
};

/** One "what to do next" line, with a copyable command when there is one. */
function GuidanceRow({ guidance: g, values, providerId }: { guidance: Guidance; providerId: string; values: { version: string; versions: string } }) {
  const { t } = useTranslation();
  const tone = GUIDANCE_TONE[g.code];
  const Icon = tone === "warn" ? AlertTriangle : Info;
  return (
    <div className="px-4 py-3">
      <p className={cn("flex items-start gap-2 text-xs", tone === "warn" ? "text-warning" : "text-muted")}>
        <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
        <span>{t(`settings.cli.guidance.${g.code}`, values)}</span>
      </p>
      {providerId === "AIDER" && g.code === "SET_API_KEY" ? <AiderKeySetup /> : g.command && (
        <div className="mt-2 pl-5.5">
          <CopyableCommand command={g.command} />
        </div>
      )}
    </div>
  );
}

function AiderKeySetup() {
  const { t } = useTranslation();
  const [platform, setPlatform] = useState<AiderSetupPlatform>(aiderSetupPlatform);
  const [key, setKey] = useState<typeof AIDER_KEY_PROVIDERS[number]["key"]>("DEEPSEEK_API_KEY");
  return (
    <div className="mt-3 space-y-3 pl-5.5 text-xs">
      <p className="text-muted">{t("settings.cli.aiderSetup.intro")}</p>
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2">
          {t("settings.cli.aiderSetup.service")}
          <select className="rounded border border-border bg-hover px-2 py-1" value={key} onChange={(e) => setKey(e.target.value as typeof key)}>
            {AIDER_KEY_PROVIDERS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">
          {t("settings.cli.aiderSetup.platform")}
          <select className="rounded border border-border bg-hover px-2 py-1" value={platform} onChange={(e) => setPlatform(e.target.value as AiderSetupPlatform)}>
            <option value="macos">macOS · zsh / Bash</option>
            <option value="linux">Linux · sh / Bash</option>
            <option value="windows">Windows · PowerShell</option>
          </select>
        </label>
      </div>
      <CopyableCommand command={aiderKeySetupScript(platform, key)} />
      <ol className="list-decimal space-y-1 pl-4 text-muted">
        <li>{t("settings.cli.aiderSetup.run")}</li>
        <li>{t("settings.cli.aiderSetup.edit", { placeholder: `YOUR_${key}`, key })}</li>
        <li>{t("settings.cli.aiderSetup.rescan")}</li>
      </ol>
    </div>
  );
}
