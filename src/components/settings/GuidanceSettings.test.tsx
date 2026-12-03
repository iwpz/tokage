// @vitest-environment happy-dom
import { beforeEach, it, expect, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GuidanceEntry, GuidanceKind } from "../../lib/ipc";

const store: Record<GuidanceKind, GuidanceEntry[]> = { memory: [], skill: [] };

vi.mock("../../lib/ipc", () => ({
  inTauri: true,
  inServer: false,
  guidanceHome: async () => "/Users/dev/.tokage",
  listGuidance: async (_scope: string, _cwd: string | null, kind: GuidanceKind) => store[kind],
  saveGuidance: async (input: { kind: GuidanceKind; id: string | null; title: string; description: string; body: string }) => {
    const entry: GuidanceEntry = {
      id: input.id ?? input.title,
      kind: input.kind,
      title: input.title,
      description: input.description,
      body: input.body,
    };
    store[input.kind] = [...store[input.kind].filter((item) => item.id !== entry.id), entry];
    return entry;
  },
  deleteGuidance: async (_scope: string, _cwd: string | null, kind: GuidanceKind, id: string) => {
    store[kind] = store[kind].filter((item) => item.id !== id);
  },
}));

import { GuidanceSettings } from "./GuidanceSettings";
import i18n from "../../i18n";

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  store.memory = [];
  store.skill = [];
  await i18n.changeLanguage("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

it("saves a global memory and lists it", async () => {
  await act(async () => {
    root.render(createElement(GuidanceSettings));
  });
  expect(host.textContent).toContain("/Users/dev/.tokage");
  const add = [...host.querySelectorAll("button")].find((button) => button.textContent === "New memory");
  await act(async () => {
    add?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const title = host.querySelector("input") as HTMLInputElement;
  const body = host.querySelector("textarea") as HTMLTextAreaElement;
  const setValue = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  await act(async () => {
    setValue(title, "Prefer small commits");
    setValue(body, "One change per commit.");
  });
  await act(async () => {
    host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.querySelector("[data-testid='guidance-memory']")?.textContent).toContain("Prefer small commits");
  await act(async () => root.unmount());
  host.remove();
});

it("asks for a project before editing that project's memory", async () => {
  await act(async () => {
    root.render(createElement(GuidanceSettings));
  });
  const project = [...host.querySelectorAll("button")].find((button) => button.textContent === "This project");
  await act(async () => {
    project?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(host.textContent).toContain("Open a project to edit its memory and skills.");
  await act(async () => root.unmount());
  host.remove();
});
