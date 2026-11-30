import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateReadoutNarrative } from "../src/narrative.js";
import type { ScopeResult } from "../src/contract.js";
import type { ScopeReporterManifest } from "../src/reporter-contract.js";

const scope = JSON.parse(await readFile(
  new URL("./fixtures/scope-grader/scope-result.v3.json", import.meta.url),
  "utf8",
)) as ScopeResult;

const workingDirectory = join(process.cwd(), ".test-work", "narrative");

afterEach(async () => {
  await rm(workingDirectory, { recursive: true, force: true });
});

function atif(message: string) {
  return {
    schema_version: "ATIF-v1.8",
    agent: { name: "copilot-sdk", version: "unknown" },
    steps: [{ step_id: 1, source: "agent" as const, message, extra: { vally: { skill_activation: { name: "skill" } } } }],
  };
}

function manifest(): ScopeReporterManifest {
  const baseline = { id: "baseline", name: "baseline", harness: "sdk", model: "claude-sonnet-5", extensions: [], isBaseline: true, environment: {} };
  const target = { id: "target", name: "target", harness: "sdk", model: "claude-sonnet-5", extensions: ["skill"], isBaseline: false, environment: {} };
  return {
    schemaVersion: "1.0",
    createdAt: "2026-09-11T00:00:00.000Z",
    updatedAt: "2026-09-11T00:00:00.000Z",
    status: "completed",
    finalization: { status: "pending" },
    provenance: {
      graderContract: "ScopeResult/3.0",
      readoutPolicy: "2026-09-11",
      pricingPolicy: "2026-09-11",
      pricingSource: "https://example.test",
      pricingSha256: "fixture",
    },
    expected: { totalItems: 2, itemIds: ["baseline-item", "target-item"], missingCount: 0 },
    diagnostics: { duplicateItemIds: [], missingItemIds: [], messages: [] },
    profiles: [baseline, target],
    trials: [{
      itemId: "baseline-item",
      runId: "baseline-run",
      evalName: "eval",
      evalFilePath: "eval.yaml",
      variant: "baseline",
      stimulusName: "task",
      instruction: "do it",
      trialIndex: 0,
      totalTrials: 1,
      status: "success",
      durationMs: 1,
      profile: baseline,
      criteria: [],
      graderConfig: {},
      trajectoryMetadata: {},
      artifactRefs: [],
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 },
      scope: structuredClone(scope),
      atif: atif("baseline-evidence"),
    }, {
      itemId: "target-item",
      runId: "target-run",
      evalName: "eval",
      evalFilePath: "eval.yaml",
      variant: "target",
      stimulusName: "task",
      instruction: "do it",
      trialIndex: 0,
      totalTrials: 1,
      status: "success",
      durationMs: 1,
      profile: target,
      criteria: [],
      graderConfig: {},
      trajectoryMetadata: {},
      artifactRefs: [],
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 },
      scope: structuredClone(scope),
      atif: atif("target-evidence"),
    }],
  };
}

describe("generateReadoutNarrative", () => {
  const narrative = {
    keyFinding: "Finding",
    criteriaAnalysis: "Analysis",
    profileNarratives: { baseline: "Baseline narrative", target: "Target narrative" },
    actionNarrative: "No extension needed",
    summaryNarrative: "Summary",
    profileVerdicts: { baseline: "Baseline verdict", target: "Target verdict" },
    actions: { fix: [], create: [], constraints: [] },
  };
  const constraint = (stepId: number) => ({
    priority: 1,
    rootCause: "StaleTrainingData",
    runs: { passed: 1, total: 1 },
    description: "d",
    affected: "idiomaticUse",
    evidence: [{ runId: "target-run", stepId }],
  });

  it("gives Vally's read-only judge the trial files and each run's ATIF trajectory, then shuts it down", async () => {
    const shutdown = vi.fn();
    const judge = vi.fn(async (options: any) => {
      expect(options.userMessage).toContain('"baselineProfileId": "baseline"');
      expect(options.userMessage).toContain('"file": "trials-1.json"');
      expect(options.userMessage).not.toContain("baseline-evidence");
      expect(options.userMessage).toContain('"instruction": "do it"');
      expect(options.systemMessage).toContain("no target-profile change is recommended");
      expect(options.systemMessage).toContain("applicable gate below 100%");
      expect(options.workspace.evidenceFiles).toEqual([
        join(workingDirectory, "trials-1.json"),
        join(workingDirectory, "trials-2.json"),
        join(workingDirectory, "trajectory-1.json"),
        join(workingDirectory, "trajectory-2.json"),
      ]);
      const baselineFile = JSON.parse(await readFile(join(workingDirectory, "trials-1.json"), "utf8"));
      expect(baselineFile).toMatchObject({ profileId: "baseline", trials: [{ runId: "baseline-run", trajectoryFile: "trajectory-1.json" }] });
      expect(JSON.stringify(baselineFile)).not.toContain("baseline-evidence");
      expect(JSON.parse(await readFile(join(workingDirectory, "trajectory-1.json"), "utf8")).steps[0].message).toBe("baseline-evidence");
      expect(options.tool.parameters.safeParse({ keyFinding: "Finding" }).success).toBe(false);
      return { args: narrative, latencyMs: 1, remindersUsed: 0 };
    });

    const result = await generateReadoutNarrative(manifest(), {
      model: "judge",
      workingDirectory,
      llmClientFactory: async () => ({ judge, shutdown }) as never,
    });

    expect(result.keyFinding).toBe("Finding");
    expect(judge).toHaveBeenCalledWith(expect.objectContaining({ model: "judge" }));
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it("rejects action evidence citing a step missing from that run's trajectory", async () => {
    let schema: any;
    await generateReadoutNarrative(manifest(), {
      model: "judge",
      workingDirectory,
      llmClientFactory: async () => ({
        judge: async (options: any) => {
          schema = options.tool.parameters;
          return { args: narrative, latencyMs: 1, remindersUsed: 0 };
        },
        shutdown: vi.fn(),
      }) as never,
    });

    const withConstraint = (stepId: number) => ({ ...narrative, actions: { ...narrative.actions, constraints: [constraint(stepId)] } });
    expect(schema.safeParse(withConstraint(1)).success).toBe(true);
    expect(schema.safeParse(withConstraint(2)).error.message).toContain("Run target-run has no trajectory step 2");
  });

  it("requires an action or an explanation for a target extension that runs didn't use", async () => {
    let schema: any;
    const unusedManifest = manifest();
    unusedManifest.trials[1]!.atif!.steps[0]!.extra = {};
    await generateReadoutNarrative(unusedManifest, {
      model: "judge",
      workingDirectory,
      llmClientFactory: async () => ({
        judge: async (options: any) => {
          schema = options.tool.parameters;
          expect(options.userMessage).toContain('"extension": "skill"');
          return { args: { ...narrative, actionNarrative: "The skill isn't relevant to this task." }, latencyMs: 1, remindersUsed: 0 };
        },
        shutdown: vi.fn(),
      }) as never,
    });

    expect(schema.safeParse(narrative).error.message).toContain("Target runs didn't use skill");
    expect(schema.safeParse({ ...narrative, actionNarrative: "The skill isn't relevant to this task." }).success).toBe(true);
  });

  it("rejects fix actions that target an asset outside the configured ownership list", async () => {
    let schema: any;
    await generateReadoutNarrative(manifest(), {
      model: "judge",
      workingDirectory,
      owned: ["mcp:learn", "https://learn.microsoft.com/"],
      llmClientFactory: async () => ({
        judge: async (options: any) => {
          schema = options.tool.parameters;
          expect(options.userMessage).toContain('"ownedAssets": [\n    "mcp:learn"');
          return { args: narrative, latencyMs: 1, remindersUsed: 0 };
        },
        shutdown: vi.fn(),
      }) as never,
    });

    const withFix = (fixTarget: string) => ({
      ...narrative,
      actions: { ...narrative.actions, fix: [{ ...constraint(1), affected: undefined, fixTarget }] },
    });
    expect(schema.safeParse(withFix("mcp:learn search tool description")).success).toBe(true);
    expect(schema.safeParse(withFix("https://Learn.microsoft.com/en-us/entra/identity-platform/access-tokens")).success).toBe(true);
    expect(schema.safeParse(withFix("mcp:learning")).error.message).toContain("mcp:learning isn't an owned asset");
    expect(schema.safeParse(withFix("https://github.com/panva/jose")).success).toBe(false);
  });
});
