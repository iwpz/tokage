import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../i18n/locales/en";
import type { ProviderInfo } from "../../lib/ipc";
import { canQueryUsage } from "../../lib/usagePolicy";
import { ProviderCard } from "./CliSettings";

vi.mock("react-i18next", async (original) => ({
  ...await original<typeof import("react-i18next")>(),
  useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) =>
    key.split(".").reduce((obj: any, part) => obj?.[part], en) ?? key }),
}));

const cli: ProviderInfo = {
  id: "CODEX_CLI", name: "Codex CLI", executable: "codex", featured: true, status: "READY",
  path: "/codex", version: "0.172.0", authMethod: "ChatGPT", models: [], modelGroups: [],
  modelsSource: null, guidance: [], account: { official: true, plan: "fixture-plan", billing: "SUBSCRIPTION", balance: null, endpoint: null, usage: null },
  installMethods: [], trustArgs: [], chat: true, adapter: null, directLimit: null,
  usageQuery: { state: "IDENTITY_REQUIRED", method: "CLI", authentication: "OFFICIAL_SUBSCRIPTION" },
};

function card(provider: ProviderInfo) {
  return renderToStaticMarkup(<ProviderCard provider={provider} removable={false} />);
}

describe("Codex account rows", () => {
  it("shows a bound official plan and separates the login, gateway and plan labels", () => {
    const provider: ProviderInfo = { ...cli, codexSource: { login: "CHAT_GPT", gateway: { kind: "openAi" } } };
    const html = card(provider);
    for (const label of ["Login status", "Signed in with ChatGPT", "Current gateway", ">OpenAI<", ">Plan<", "fixture-plan"])
      expect(html).toContain(label);
    expect(canQueryUsage(provider)).toBe(true);
  });

  it("keeps the plan unknown for gateways and for stale detections without source proof", () => {
    const gateway: ProviderInfo = { ...cli, codexSource: { login: "CHAT_GPT", gateway: { kind: "custom", provider: "work-gateway", endpoint: "http://localhost:8080" } } };
    expect(card(gateway)).toContain("work-gateway · http://localhost:8080");
    for (const provider of [gateway, cli]) {
      const html = card(provider);
      expect(html).toContain(">Unknown<");
      expect(html).not.toContain("fixture-plan");
      expect(canQueryUsage(provider)).toBe(false);
    }
  });

  it("identifies a configured key, an unsupported status probe and a gateway without OpenAI login separately", () => {
    for (const [login, label] of [
      ["API_KEY_CONFIGURED", "API key configured"], ["UNKNOWN", "Unknown"], ["NOT_REQUIRED", "OpenAI login not required"],
    ] as const) {
      const provider: ProviderInfo = { ...cli, authMethod: "sensitive-old-hint", codexSource: { login, gateway: null } };
      const html = card(provider);
      expect(html).toContain(label);
      expect(html).not.toContain("sensitive-old-hint");
      expect(html).not.toContain("fixture-plan");
      expect(canQueryUsage(provider)).toBe(false);
    }
  });
});
