import { describe, expect, it } from "vitest";
import { atifSha256, toAtif } from "../src/atif.js";

const trajectory = {
  id: "trial-1",
  stimulus: { name: "task", prompt: "Create hello.txt" },
  events: [
    { type: "user_message", data: { content: "Create hello.txt" } },
    { type: "assistant_message", data: { content: "Done" } },
  ],
  metrics: { tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, callCount: 1 } },
  output: "Done",
  workDir: "/tmp/live-workspace",
  metadata: { model: "agent", executor: "copilot-sdk", sessionID: "session-1" },
};

describe("toAtif", () => {
  it("produces the same ATIF for the grading and the reporting copy of a trajectory", async () => {
    const graded = {
      ...trajectory,
      workspacePatch: "diff --git a/hello.txt b/hello.txt\n+hi\n",
      diff: "diff --git a/hello.txt b/hello.txt\n+hi\n",
      artifactDir: "/tmp/artifacts",
    };
    const reported = { ...trajectory, workDir: "/recovered/workspace" };

    const atif = await toAtif(graded as never);

    expect(atifSha256(atif)).toBe(atifSha256(await toAtif(reported as never)));
    expect(JSON.stringify(atif)).not.toContain("hello.txt b/hello.txt");
    expect(JSON.stringify(atif)).not.toContain("/tmp/");
  });
});
