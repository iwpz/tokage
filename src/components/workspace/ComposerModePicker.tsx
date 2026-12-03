import { useId, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePopover } from "../../lib/usePopover";

type Choice<T> = { value: T; label: string; description: string };

export function PlanResourceSelect({ value, disabled, onChange }: {
  value: "plan" | "fixed";
  disabled?: boolean;
  onChange: (value: "plan" | "fixed") => void;
}) {
  const { t } = useTranslation();
  return <select aria-label={t("workspace.composer.planResources")} value={value} disabled={disabled}
    onChange={event => onChange(event.target.value as "plan" | "fixed")}
    className="h-7 rounded-md bg-hover px-2 text-xs text-fg">
    <option value="plan">{t("workspace.composer.allocateResources")}</option>
    <option value="fixed">{t("workspace.composer.fixedResources")}</option>
  </select>;
}

export function ComposerModePicker<T extends string>({ selected, choices, disabled, onChange, children }: {
  selected: T;
  choices: Choice<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { open, setOpen, ref, triggerRef } = usePopover<HTMLDivElement>();
  const id = useId();
  const label = choices.find(choice => choice.value === selected)?.label;
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" ref={triggerRef} disabled={disabled} aria-expanded={open} aria-controls={id}
        aria-label={t("workspace.composer.currentMode", { mode: label })}
        onClick={() => setOpen(!open)}
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-fg hover:bg-hover focus-visible:outline-ring disabled:opacity-50">
        {label}<ChevronDown aria-hidden className="size-3 text-subtle" />
      </button>
      {open && <div id={id} role="group" aria-label={t("workspace.composer.mode")}
        className="absolute bottom-full left-0 z-30 mb-2 w-72 max-w-[calc(100vw-3rem)] rounded-xl surface-pop p-1">
        {choices.map(choice => <button key={choice.value} type="button" aria-pressed={selected === choice.value}
          disabled={disabled} onClick={() => {
            setOpen(false);
            triggerRef.current?.focus();
            if (choice.value !== selected) onChange(choice.value);
          }}
          className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover focus-visible:bg-hover">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-fg">{choice.label}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-muted">{choice.description}</span>
          </span>
          {selected === choice.value && <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />}
        </button>)}
        {children}
      </div>}
    </div>
  );
}
