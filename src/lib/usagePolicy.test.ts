import { expect, it } from "vitest";
import type { AccountUsageResult, AccountUsageSnapshot, ProviderInfo } from "./ipc";
import { canQueryUsage, matchesUsageBackend, usageDue } from "./usagePolicy";
import { applySourceLogin } from "./providerSourceLogin";

it("keeps the unified subscription separate from the legacy pool, a configured key and a custom gateway", () => {
  const subscription = { id: "CURSOR_CLI", cursorFamily: "unified", status: "READY", path: "/bin/grok",
    usageQuery: { state: "IDENTITY_REQUIRED", method: "CLI", authentication: "OFFICIAL_SUBSCRIPTION" },
    account: { official: true, billing: "SUBSCRIPTION" } } as ProviderInfo;
  const snapshot = (backend: string) => ({ scope: { backend } } as AccountUsageSnapshot);
  expect(canQueryUsage(subscription)).toBe(true);
  expect(matchesUsageBackend(subscription, snapshot("grok-build"))).toBe(true);
  expect(matchesUsageBackend(subscription, snapshot("cursor"))).toBe(false);
  expect(canQueryUsage({ ...subscription, account: null })).toBe(false);
  const proof = { sourceLogin: { path: subscription.path, status: "READY", account: subscription.account } } as AccountUsageResult;
  for (const account of [
    { ...subscription.account!, billing: "PAY_AS_YOU_GO" as const },
    { ...subscription.account!, official: false, endpoint: "http://localhost" },
  ]) {
    const current = { ...subscription, account };
    expect(canQueryUsage(current)).toBe(false);
    expect(applySourceLogin(current, proof)).toBe(current);
  }
});
it("queries Antigravity only for the Google subscription, not an API key or gateway", () => {
  const google = { id: "ANTIGRAVITY_CLI", status: "UNKNOWN_AUTH",
    usageQuery: { state: "IDENTITY_REQUIRED", method: "CLI", authentication: "OFFICIAL_SUBSCRIPTION" } } as ProviderInfo;
  expect(canQueryUsage(google)).toBe(true);
  expect(canQueryUsage({ ...google, status: "NEEDS_LOGIN" })).toBe(false);
  const account = { official: true, billing: "PAY_AS_YOU_GO" as const, endpoint: null, plan: null, balance: null, usage: null };
  expect(canQueryUsage({ ...google, status: "READY", account })).toBe(false);
  expect(canQueryUsage({ ...google, status: "READY", account: { ...account, official: false } })).toBe(false);
});
it("requires a supported source and separates named wallets from session login", () => {
  const p={status:"READY",usageQuery:{state:"IDENTITY_REQUIRED",method:"CLI",authentication:"OFFICIAL_SUBSCRIPTION"},account:{official:true,billing:"SUBSCRIPTION"}} as ProviderInfo;
  expect(canQueryUsage(p)).toBe(true);
  expect(canQueryUsage({...p,status:"NEEDS_LOGIN"})).toBe(false);
  expect(canQueryUsage({...p,usageQuery:{...p.usageQuery!,state:"IDENTITY_PENDING"}})).toBe(false);
  expect(canQueryUsage({...p,status:"NEEDS_LOGIN",usageQuery:{...p.usageQuery!,backend:"deepseek"},account:{...p.account!,official:false}})).toBe(true);
});
it("respects TTL, authentication blocks, retry-after and attempt spacing", () => {
  const now=1_000_000;
  expect(usageDue(undefined,now-1000,now)).toBe(false);
  expect(usageDue(undefined,0,now)).toBe(true);
  const r={status:"LATEST",latestSuccess:{validUntil:1100},attemptedAt:900,error:null,nextRetryAt:null} as AccountUsageResult;
  expect(usageDue(r,0,now)).toBe(false);
  expect(usageDue({...r,status:"FAILED",nextRetryAt:1200},0,now)).toBe(false);
  expect(usageDue({...r,status:"FAILED",error:"AUTHENTICATION"},0,now)).toBe(false);
  expect(usageDue({...r,status:"IDENTITY_UNKNOWN",attemptedAt:990},0,now)).toBe(false);
  expect(usageDue({...r,status:"EXPIRED",latestSuccess:{...r.latestSuccess!,validUntil:999}},0,now)).toBe(true);
});
