import { describe, expect, it } from "vitest";
import type { AtifTrajectory } from "../src/atif.js";
import { fetchedUrls, isOwnedAsset } from "../src/ownership.js";

describe("isOwnedAsset", () => {
  it("matches an owned asset and locations inside it on a boundary", () => {
    const owned = ["skills/learn", "mcp:learn", "https://learn.microsoft.com/en-us/entra"];
    expect(isOwnedAsset("./skills/learn/SKILL.md", owned)).toBe(true);
    expect(isOwnedAsset("mcp:learn microsoft_docs_search description", owned)).toBe(true);
    expect(isOwnedAsset("HTTPS://LEARN.MICROSOFT.COM/en-us/entra/identity-platform", owned)).toBe(true);
    expect(isOwnedAsset("skills/learning/SKILL.md", owned)).toBe(false);
    expect(isOwnedAsset("mcp:learn-extra", owned)).toBe(false);
    expect(isOwnedAsset("https://learn.microsoft.com/en-us/entra-old", owned)).toBe(false);
    expect(isOwnedAsset("/home/me/evals/skills/learn/SKILL.md", owned)).toBe(true);
    expect(isOwnedAsset("/home/me/evals/other-skills/learn", owned)).toBe(false);
  });
});

describe("fetchedUrls", () => {
  it("collects URL arguments from the trajectory and its subagents, ignoring code, commands, and loopback hosts", () => {
    const step = (arguments_: Record<string, unknown>) => ({
      step_id: 1,
      source: "agent",
      message: "",
      tool_calls: [{ tool_call_id: "call", function_name: "tool", arguments: arguments_ }],
    });
    const atif = {
      steps: [
        step({ url: "https://learn.microsoft.com/en-us/entra/access-tokens" }),
        step({ url: "http://localhost:3000/health" }),
        step({ command: "curl https://example.com/install.sh" }),
        step({ patch: "const issuer = 'https://login.microsoftonline.com/tenant/v2.0';" }),
      ],
      subagent_trajectories: [{ steps: [step({ request: { uri: "https://github.com/panva/jose" } })] }],
    } as unknown as AtifTrajectory;

    expect(fetchedUrls(atif)).toEqual([
      "https://learn.microsoft.com/en-us/entra/access-tokens",
      "https://github.com/panva/jose",
    ]);
  });
});
