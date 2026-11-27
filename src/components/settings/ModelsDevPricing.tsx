import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Loader2, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, SettingRow } from "../ui";

interface PricingStatus {
  lastAttempt: number | null;
  lastSuccess: number | null;
  refreshFailed: boolean;
}

export function ModelsDevPricing() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<PricingStatus>();
  const [refreshing, setRefreshing] = useState(false);
  const [readFailed, setReadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const subscription = listen<PricingStatus>("models-dev-pricing-updated", ({ payload }) => {
      if (active) {
        setStatus(payload);
        setReadFailed(false);
      }
    });
    void subscription
      .then(() => invoke<PricingStatus>("get_models_dev_pricing"))
      .then(value => { if (active) setStatus(previous => previous ?? value); })
      .catch(() => { if (active) setReadFailed(true); });
    return () => {
      active = false;
      void subscription.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);

  async function refresh() {
    setRefreshing(true);
    setReadFailed(false);
    try {
      setStatus(await invoke<PricingStatus>("refresh_models_dev_pricing"));
    } catch {
      setReadFailed(true);
    } finally {
      setRefreshing(false);
    }
  }

  const lastSuccess = status?.lastSuccess == null
    ? null
    : new Date(status.lastSuccess * 1000).toLocaleString(i18n.language);

  return (
    <Card>
      <SettingRow title={t("pricing.source")} description={t("pricing.sourceHelp")}>
        <div className="flex flex-col items-end gap-2">
          <Button onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
            {t("pricing.refresh")}
          </Button>
          <div role="status" className="text-right text-xs text-muted">
            {status && <p>{lastSuccess ? t("pricing.lastSuccess", { time: lastSuccess }) : t("pricing.noCache")}</p>}
            {status?.refreshFailed && <p className="text-warning">{t(lastSuccess ? "pricing.refreshFailedCached" : "pricing.refreshFailedEmpty")}</p>}
            {readFailed && !status?.refreshFailed && <p className="text-warning">{t("pricing.statusUnavailable")}</p>}
          </div>
        </div>
      </SettingRow>
    </Card>
  );
}
