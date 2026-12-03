import { describe, expect, it } from "vitest";
import type { Plan, TaskItem } from "./ipc";
import { plannerAllocation } from "./plannerAssignment";

function task(assigned_model?: string): TaskItem {
  return {
    id: "T1",
    title: "A",
    domain: "backend-api",
    goal: "a",
    depends_on: [],
    contracts: [],
    write_scope: ["src/a.ts"],
    deliverables: [],
    acceptance: { commands: [], criteria: [] },
    size: "S",
    difficulty: 1,
    assigned_model: assigned_model ?? null,
  };
}

function plan(assigned_model?: string): Plan {
  return {
    spec: { raw: "", goal: "", inScope: [], outOfScope: [], decisions: [] },
    contracts: [],
    tasks: [task(assigned_model)],
    notes: "",
    rawMarkdown: "",
  };
}

const installed = [{ provider: "CLAUDE_CODE", cliModelArg: "sonnet" }];

describe("plannerAllocation", () => {
  it("keeps a model the planner named from the installed catalog", () => {
    const result = plannerAllocation(plan("CLAUDE_CODE:sonnet"), installed);
    expect(result.allMeetThreshold).toBe(true);
    expect(result.assignments[0].cliModelArg).toBe("sonnet");
    expect(result.totalEstCostUsd).toBe(0);
  });

  it("does not invent a model when the plan omits one or names an unknown one", () => {
    expect(plannerAllocation(plan(), installed).allMeetThreshold).toBe(false);
    expect(plannerAllocation(plan("CODEX_CLI:gpt-5.6-sol"), installed).allMeetThreshold).toBe(false);
    expect(plannerAllocation(plan("CLAUDE_CODE:sonnet"), undefined).allMeetThreshold).toBe(false);
  });
});
