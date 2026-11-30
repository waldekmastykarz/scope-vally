import { describe, expect, it } from "vitest";
import type { AtifTrajectory } from "../src/atif.js";
import { extensionUsed } from "../src/extension-usage.js";

const trajectory = (steps: unknown[], subagentSteps: unknown[] = []) => ({
  steps,
  subagent_trajectories: subagentSteps.length > 0 ? [{ trajectory_id: "worker", steps: subagentSteps }] : [],
}) as unknown as AtifTrajectory;
const call = (name: string, args: Record<string, unknown> = {}) =>
  ({ step_id: 1, source: "agent", message: "", tool_calls: [{ tool_call_id: "c", function_name: name, arguments: args }] });

describe("extensionUsed", () => {
  it("detects an MCP server by its tools' name prefix, including in subagents", () => {
    expect(extensionUsed("mcp:microsoft-learn", trajectory([call("bash")], [call("microsoft-learn-microsoft_docs_search")])))
      .toBe(true);
    expect(extensionUsed("mcp:microsoft-learn", trajectory([call("microsoft-learning-search"), call("web_fetch")])))
      .toBe(false);
  });

  it("detects a skill by its activation or a read of its files", () => {
    const activated = { step_id: 1, source: "system", message: "", extra: { vally: { skill_activation: { name: "entra-auth" } } } };
    expect(extensionUsed("./skills/entra-auth/", trajectory([activated]))).toBe(true);
    expect(extensionUsed("skills/entra-auth", trajectory([call("view", { path: "/repo/skills/entra-auth/SKILL.md" })]))).toBe(true);
    expect(extensionUsed("skills/entra-auth", trajectory([call("view", { path: "/repo/README.md" })]))).toBe(false);
  });
});
