import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  deleteGuidance,
  guidanceHome,
  inTauri, inServer,
  listGuidance,
  saveGuidance,
  type GuidanceEntry,
  type GuidanceKind,
  type GuidanceScope,
} from "../../lib/ipc";
import { sessionCwd, useProjects } from "../../stores/projects";
import { Button, Card, Segmented } from "../ui";

const fieldClass = "w-full rounded-md border border-border bg-base px-2.5 py-1.5 text-[13px] text-fg focus:border-accent focus:outline-hidden";

function joinPath(parent: string, name: string) {
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return `${parent.replace(/[\\/]+$/, "")}${sep}${name}`;
}

type Draft = { kind: GuidanceKind; id: string | null; title: string; description: string; body: string };

const emptyDraft = (kind: GuidanceKind): Draft => ({ kind, id: null, title: "", description: "", body: "" });

export function GuidanceSettings() {
  const { t } = useTranslation();
  const project = useProjects((s) => s.projects.find((item) => item.id === s.activeProjectId) ?? null);
  const sessionId = useProjects((s) => s.activeSessionId);
  const projectPath = project ? sessionCwd(project, sessionId) || project.path : "";
  const [scope, setScope] = useState<GuidanceScope>("global");
  const [home, setHome] = useState("");
  const [memories, setMemories] = useState<GuidanceEntry[]>([]);
  const [skills, setSkills] = useState<GuidanceEntry[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const cwd = scope === "project" ? projectPath : null;

  useEffect(() => {
    let active = true;
    setError("");
    if (!(inTauri || inServer) || (scope === "project" && !projectPath)) {
      setMemories([]);
      setSkills([]);
      return;
    }
    void (async () => {
      try {
        const [homePath, memory, skill] = await Promise.all([
          guidanceHome(),
          listGuidance(scope, cwd, "memory"),
          listGuidance(scope, cwd, "skill"),
        ]);
        if (!active) return;
        setHome(homePath);
        setMemories(memory);
        setSkills(skill);
      } catch (err) {
        if (active) setError(t("settings.guidance.loadFailed", { error: err instanceof Error ? err.message : String(err) }));
      }
    })();
    return () => {
      active = false;
    };
  }, [scope, cwd, projectPath, t]);

  const reload = async () => {
    const [memory, skill] = await Promise.all([
      listGuidance(scope, cwd, "memory"),
      listGuidance(scope, cwd, "skill"),
    ]);
    setMemories(memory);
    setSkills(skill);
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      await saveGuidance({
        scope,
        cwd,
        kind: draft.kind,
        id: draft.id,
        title: draft.title,
        description: draft.description,
        body: draft.body,
      });
      setDraft(null);
      await reload();
    } catch (err) {
      setError(t("settings.guidance.saveFailed", { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (kind: GuidanceKind, id: string) => {
    if (!window.confirm(t("settings.guidance.confirmDelete"))) return;
    setError("");
    try {
      await deleteGuidance(scope, cwd, kind, id);
      if (draft?.id === id) setDraft(null);
      await reload();
    } catch (err) {
      setError(t("settings.guidance.saveFailed", { error: err instanceof Error ? err.message : String(err) }));
    }
  };

  const location = scope === "global" ? home : projectPath ? joinPath(projectPath, ".tokage") : "";

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-muted">{t("settings.guidance.intro")}</p>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <Segmented
            label={t("settings.guidance.scope")}
            value={scope}
            onChange={(value) => {
              setScope(value);
              setDraft(null);
            }}
            options={[
              { value: "global", label: t("settings.guidance.global") },
              { value: "project", label: t("settings.guidance.project") },
            ]}
          />
          {location && <p className="min-w-0 truncate font-mono text-[11px] text-subtle" title={location}>{t("settings.guidance.savedIn", { path: location })}</p>}
        </div>
      </Card>
      {scope === "project" && !projectPath ? (
        <p className="text-sm text-muted">{t("settings.guidance.noProject")}</p>
      ) : (
        <>
          <Collection
            kind="memory"
            title={t("settings.guidance.memory")}
            description={t("settings.guidance.memoryDesc")}
            items={memories}
            draft={draft}
            busy={busy}
            onDraft={setDraft}
            onSave={save}
            onDelete={(id) => void remove("memory", id)}
          />
          <Collection
            kind="skill"
            title={t("settings.guidance.skills")}
            description={t("settings.guidance.skillsDesc")}
            items={skills}
            draft={draft}
            busy={busy}
            onDraft={setDraft}
            onSave={save}
            onDelete={(id) => void remove("skill", id)}
          />
        </>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

function Collection({
  kind,
  title,
  description,
  items,
  draft,
  busy,
  onDraft,
  onSave,
  onDelete,
}: {
  kind: GuidanceKind;
  title: string;
  description: string;
  items: GuidanceEntry[];
  draft: Draft | null;
  busy: boolean;
  onDraft: (draft: Draft | null) => void;
  onSave: () => void | Promise<void>;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  const editing = draft?.kind === kind ? draft : null;
  const canSave = Boolean(editing?.title.trim()) && (kind === "memory" || Boolean(editing?.description.trim()));
  return (
    <Card className="p-4" divided={false}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-medium text-fg">{title}</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">{description}</p>
        </div>
        <Button size="sm" className="shrink-0" onClick={() => onDraft(emptyDraft(kind))}>
          {kind === "memory" ? t("settings.guidance.newMemory") : t("settings.guidance.newSkill")}
        </Button>
      </div>
      {editing && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void onSave();
          }}
        >
          <label className="block text-xs text-muted">
            {kind === "memory" ? t("settings.guidance.title") : t("settings.guidance.name")}
            <input className={`${fieldClass} mt-1`} value={editing.title} onChange={(event) => onDraft({ ...editing, title: event.target.value })} />
          </label>
          {kind === "skill" && (
            <label className="block text-xs text-muted">
              {t("settings.guidance.description")}
              <input className={`${fieldClass} mt-1`} value={editing.description} onChange={(event) => onDraft({ ...editing, description: event.target.value })} />
            </label>
          )}
          <label className="block text-xs text-muted">
            {t("settings.guidance.body")}
            <textarea className={`${fieldClass} mt-1 min-h-28`} value={editing.body} onChange={(event) => onDraft({ ...editing, body: event.target.value })} />
          </label>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={busy || !canSave}>{t("settings.guidance.save")}</Button>
            <Button size="sm" onClick={() => onDraft(null)}>{t("settings.guidance.cancel")}</Button>
          </div>
        </form>
      )}
      {items.length === 0 ? (
        <p className="mt-3 text-xs text-subtle">{t("settings.guidance.empty")}</p>
      ) : (
        <ul className="mt-3 divide-y divide-line" data-testid={`guidance-${kind}`}>
          {items.map((item) => (
            <li key={item.id} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium">{item.title}</div>
                {item.description && <div className="truncate text-xs text-muted">{item.description}</div>}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="ghost" onClick={() => onDraft({ kind, id: item.id, title: item.title, description: item.description, body: item.body })}>
                  {t("settings.guidance.edit")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onDelete(item.id)}>{t("settings.guidance.delete")}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
