import { useTranslation } from "react-i18next";
import {
  Activity,
  AlertOctagon,
  ArrowRight,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import type { TaskState } from "../../lib/ipc";
import { Badge } from "../ui";

export function TaskStateBadge({ state }: { state: TaskState }) {
  const { t } = useTranslation();
  switch (state) {
    case "PENDING":
      return (
        <Badge variant="muted" className="gap-1 text-[10px]">
          <Clock className="size-3 text-subtle" />
          {t("pipeline.statePending")}
        </Badge>
      );
    case "READY":
      return (
        <Badge variant="accent" className="gap-1 text-[10px]">
          <ArrowRight className="size-3 text-accent" />
          {t("pipeline.stateReady")}
        </Badge>
      );
    case "RUNNING":
      return (
        <Badge variant="accent" className="gap-1 text-[10px] animate-pulse">
          <Play className="size-3 fill-accent text-accent" />
          {t("pipeline.stateRunning")}
        </Badge>
      );
    case "VERIFYING":
      return (
        <Badge variant="warning" className="gap-1 text-[10px]">
          <Activity className="size-3" />
          {t("pipeline.stateVerifying")}
        </Badge>
      );
    case "DONE":
      return (
        <Badge variant="success" className="gap-1 text-[10px]">
          <CheckCircle2 className="size-3 text-success" />
          {t("pipeline.executionEnded")}
        </Badge>
      );
    case "REPAIRING":
      return (
        <Badge variant="warning" className="gap-1 text-[10px]">
          <RotateCcw className="size-3 text-warning" />
          {t("pipeline.stateRepairing")}
        </Badge>
      );
    case "BLOCKED":
      return (
        <Badge variant="danger" className="gap-1 text-[10px]">
          <AlertOctagon className="size-3 text-danger" />
          {t("pipeline.stateBlocked")}
        </Badge>
      );
    case "PAUSED_QUOTA":
      return (
        <Badge variant="danger" className="gap-1 text-[10px]">
          <Pause className="size-3 text-rose-400" />
          {t("pipeline.statePausedQuota")}
        </Badge>
      );
    case "WAITING_UPSTREAM":
      return (
        <Badge variant="muted" className="gap-1 text-[10px]">
          <Clock className="size-3 text-muted" />
          {t("pipeline.stateWaitingUpstream")}
        </Badge>
      );
    case "INTERRUPTED":
      return (
        <Badge variant="warning" className="gap-1 text-[10px]">
          <AlertOctagon className="size-3 text-warning" />
          {t("pipeline.stateInterrupted")}
        </Badge>
      );
    default:
      return <Badge variant="muted">{state}</Badge>;
  }
}
