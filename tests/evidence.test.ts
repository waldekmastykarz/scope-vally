import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { indexWorkspace, preserveTrajectory } from "../src/evidence.js";

const roots: string[] = [];

async function fixtureRoot(): Promise<string> {
  const root = join(process.cwd(), ".test-work", crypto.randomUUID());
  roots.push(root);
  await mkdir(root, { recursive: true });
  return root;
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function trajectory(root: string) {
  return {
    id: "live-session",
    stimulus: { name: "fixture", prompt: "Create answer.txt" },
    events: [
      { type: "user_message", data: { content: "Create answer.txt" } },
      { type: "assistant_message", data: { content: "Created answer.txt" } },
    ],
    metrics: {
      tokenUsage: {
        inputTokens: 10,
        outputTokens: 4,
        totalTokens: 14,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
        callCount: 1,
        cost: { provider: "github-copilot", unit: "nano-aiu", amount: 25 },
        byModel: { judge: { inputTokens: 10, outputTokens: 4, callCount: 1 } },
      },
      toolCallCount: 0,
      toolCallBreakdown: {},
      simulatedToolCallCount: 0,
      skillActivationCount: 0,
      skillActivationBreakdown: {},
      turnCount: 1,
      wallTimeMs: 100,
      errorCount: 0,
    },
    output: "Created answer.txt",
    workDir: root,
    artifactDir: join(root, "artifacts"),
    metadata: { model: "judge", skillsLoaded: [], executor: "copilot-sdk", sessionID: "live-session" },
  };
}

describe("preserveTrajectory", () => {
  it("preserves the trajectory as ATIF with its hash and usage", async () => {
    const root = await fixtureRoot();
    const result = await preserveTrajectory(trajectory(root) as never, join(root, "scope-output"));

    expect(result.atif).toMatchObject({ schema_version: "ATIF-v1.8", session_id: "live-session" });
    expect(result.references[0]).toMatchObject({ kind: "trajectory", path: result.trajectoryPath });
    const written = await readFile(result.trajectoryPath, "utf8");
    expect(JSON.parse(written)).toEqual(result.atif);
    expect(result.atifSha256).toBe(createHash("sha256").update(written).digest("hex"));
    expect(result.usage).toEqual({
      requests: 1,
      promptTokens: 10,
      completionTokens: 4,
      cachedTokens: 3,
      cost: { provider: "github-copilot", unit: "nano-aiu", amount: 25 },
    });
  });

  it("preserves Vally's inline workspace patch", async () => {
    const root = await fixtureRoot();
    const patch = "diff --git a/a.py b/a.py\n+print('ready')\n";
    const result = await preserveTrajectory(
      { ...trajectory(root), workspacePatch: patch } as never,
      join(root, "scope-output"),
    );

    const reference = result.references.find((item) => item.kind === "diff");
    expect(result.patch).toBe(patch);
    expect(await readFile(reference!.path!, "utf8")).toBe(patch);
  });

  it("preserves a Vally diff sidecar", async () => {
    const root = await fixtureRoot();
    const patch = "diff --git a/a.py b/a.py\n+print('ready')\n";
    await writeFile(join(root, "captured.patch"), patch);
    const result = await preserveTrajectory(
      { ...trajectory(root), diffPath: "captured.patch" } as never,
      join(root, "scope-output"),
      root,
    );

    expect(result.patch).toBe(patch);
    expect(result.references.some((item) => item.kind === "diff")).toBe(true);
  });

  it("surfaces Vally workspace patch capture failures", async () => {
    const root = await fixtureRoot();
    await expect(
      preserveTrajectory(
        { ...trajectory(root), workspacePatchCaptureError: "git diff failed" } as never,
        join(root, "scope-output"),
      ),
    ).rejects.toThrow("Vally could not capture the workspace diff: git diff failed");
  });
});

describe("indexWorkspace", () => {
  it("lists every regular file, including build output, without following symlinks", async () => {
    const root = await fixtureRoot();
    const workspace = join(root, "workspace");
    await mkdir(join(workspace, "dist"), { recursive: true });
    await mkdir(join(workspace, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(workspace, "index.ts"), "export {};\n");
    await writeFile(join(workspace, "dist", "index.js"), "export {};\n");
    await writeFile(join(workspace, "node_modules", "pkg", "index.js"), "");
    await writeFile(join(root, "outside.txt"), "secret");
    await symlink(join(root, "outside.txt"), join(workspace, "link.txt"));

    const result = await indexWorkspace(workspace, join(root, "index.txt"));

    expect(result.files).toEqual(["dist/index.js", "index.ts", "node_modules/pkg/index.js"]);
    const index = await readFile(result.indexPath, "utf8");
    expect(index).toContain("dist/index.js\t11");
    expect(index).not.toContain("link.txt");
  });
});
