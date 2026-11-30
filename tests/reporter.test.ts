import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atifSha256, toAtif } from "../src/atif.js";
import type { ScopeResult } from "../src/contract.js";
import { generateReadoutNarrative } from "../src/narrative.js";

vi.mock("../src/narrative.js", () => ({
  READOUT_SYNTHESIS_POLICY_VERSION: "test-policy",
  generateReadoutNarrative: vi.fn(async (manifest: any) => ({
    keyFinding: "Synthesized finding",
    criteriaAnalysis: "Synthesized criteria analysis",
    profileNarratives: Object.fromEntries(manifest.profiles.map((profile: any) => [
      profile.id,
      `Synthesized behavior for ${profile.name}`,
    ])),
    actionNarrative: "No extension needed",
    summaryNarrative: "Synthesized summary",
    profileVerdicts: Object.fromEntries(manifest.profiles.map((profile: any) => [
      profile.id,
      `Synthesized verdict for ${profile.name}`,
    ])),
    actions: { fix: [], create: [], constraints: [] },
  })),
}));

import {
  ScopeExperimentReporter,
  finalizeScopeReadout,
  finalizeScopeReadoutFromJsonl,
} from "../src/reporter.js";

const testRoot = join(process.cwd(), ".test-work", "scope-reporter");
const scopeFixture = JSON.parse(await readFile(
  new URL("./fixtures/scope-grader/scope-result.v3.json", import.meta.url),
  "utf8",
)) as ScopeResult;

beforeEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
  await mkdir(testRoot, { recursive: true });
});

afterEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

function item(id: string, variant: string, skills: string[] = []) {
  return {
    id,
    evalName: "scope-fixture",
    evalFilePath: "tests/fixtures/scope-grader/eval.yaml",
    variant,
    model: "claude-sonnet-5",
    stimulus: {
      name: "scope-fixture",
      prompt: "Create answer.txt",
      environment: { skills },
    },
    trialIndex: 0,
    totalTrials: 1,
    run: {
      executor: { name: "copilot-sdk" },
      graderConfigs: [{
        type: "scope",
        config: {
          criteria: [{
            name: "Uses the requested text format",
            classification: "prerequisite",
            instructions: "Use text.",
          }],
        },
      }],
    },
  } as never;
}

function result(id: string) {
  return {
    itemId: id,
    durationMs: 1_000,
    status: "success",
    grade: { metadata: { scope: structuredClone(scopeFixture) } },
    trajectory: {
      id: `trajectory-${id}`,
      stimulus: { name: "scope-fixture", prompt: "Create answer.txt" },
      workDir: "/workspace",
      output: "done",
      metadata: { model: "claude-sonnet-5", executor: "copilot-sdk", sessionID: `session-${id}` },
      metrics: {
        tokenUsage: {
          inputTokens: 1_000,
          outputTokens: 100,
          cacheReadTokens: 100,
          cacheWriteTokens: 50,
          callCount: 1,
        },
      },
      events: [
        { type: "skill_activation", data: { name: "learn" } },
        { type: "tool_call", data: { toolName: "write", toolCallId: "call-1", arguments: {} } },
      ],
    },
  } as never;
}

describe("ScopeExperimentReporter", () => {
  it("collects out-of-order immutable results and finalizes a schema-valid readout", async () => {
    const readoutDirectory = join(testRoot, "readout");
    const sessionLogsDirectory = join(testRoot, "session-logs");
    const reporter = new ScopeExperimentReporter({ outputDirectory: readoutDirectory, baselineVariant: "bare" });
    const bare = item("item-bare", "bare");
    const learn = item("item-learn", "learn", ["learn"]);
    for (const [itemId, variant] of [["item-bare", "bare"], ["item-learn", "learn"]]) {
      const trialDirectory = join(sessionLogsDirectory, variant, "scope-fixture", "scope-fixture", "claude-sonnet-5", "0");
      await mkdir(trialDirectory, { recursive: true });
      await writeFile(join(trialDirectory, "metadata.json"), JSON.stringify({ trialId: itemId }), "utf8");
    }
    await reporter.onRunStart({ totalItems: 2, evals: [], workers: 2 } as never);
    await reporter.onTrialStart(bare);
    await reporter.onTrialStart(learn);
    const learnResult = result("item-learn");
    await reporter.onTrialResult({ item: learn, result: learnResult });
    learnResult.trajectory.events.length = 0;
    await reporter.onTrialResult({ item: bare, result: result("item-bare") });
    await reporter.onRunComplete(
      { evals: [], passed: true, hadExecutionErrors: false },
      { sessionLogsDir: sessionLogsDirectory },
      "completed",
    );

    const manifest = JSON.parse(await readFile(join(readoutDirectory, "scope-readout.manifest.json"), "utf8"));
    expect(manifest.finalization.status).toBe("succeeded");
    expect(manifest.provenance.synthesis).toEqual({ model: "claude-opus-5.5", policy: "test-policy" });
    expect(manifest.trials.map((trial: any) => trial.itemId)).toEqual(["item-bare", "item-learn"]);
    expect(manifest.trials[1].atif.steps.some((step: any) => step.tool_calls?.length === 1)).toBe(true);
    expect(manifest.diagnostics.messages).toEqual([]);
    expect(manifest.trials[1].profile.environment).toEqual({ skills: ["learn"] });
    expect(manifest.trials[1].graderConfig).toHaveProperty("criteria.0.instructions", "Use text.");
    const readout = JSON.parse(await readFile(join(readoutDirectory, "readout.json"), "utf8"));
    expect(readout).toHaveProperty("actionList");
    expect(readout.scorecard.keyFinding).toBe("Synthesized finding");
    expect(readout.runs[1].metadata.environment).toEqual({ skills: ["learn"] });
    expect(readout.runs[1].metadata.criterionEvidence).toHaveProperty("Uses the requested text format");
    expect(readout.runs.map((run: any) => run.trajectoryRef)).toEqual([
      "../session-logs/bare/scope-fixture/scope-fixture/claude-sonnet-5/0/trajectory.json",
      "../session-logs/learn/scope-fixture/scope-fixture/claude-sonnet-5/0/trajectory.json",
    ]);
  });

  it("uses the experiment baseline and records run provenance from Vally", async () => {
    const reporter = new ScopeExperimentReporter();
    await reporter.onRunStart({
      totalItems: 2,
      evals: [],
      workers: 1,
      runId: "run-123",
      experiment: { name: "skills", baseline: "bare", vary: ["/environment/skills"] },
    } as never);
    await reporter.onTrialResult({ item: item("item-bare", "bare"), result: result("item-bare") });
    await reporter.onTrialResult({ item: item("item-learn", "learn"), result: result("item-learn") });

    const manifest = reporter.createManifest();

    expect(manifest.provenance.runId).toBe("run-123");
    expect(manifest.provenance.experiment).toEqual({ name: "skills", baseline: "bare", vary: ["/environment/skills"] });
    expect(manifest.trials.map((trial) => trial.profile.isBaseline)).toEqual([true, false]);
  });

  it("lets an explicit baseline override the experiment baseline", async () => {
    const reporter = new ScopeExperimentReporter({ baselineVariant: "learn" });
    await reporter.onRunStart({
      totalItems: 1,
      evals: [],
      workers: 1,
      experiment: { name: "skills", baseline: "bare", vary: [] },
    } as never);
    await reporter.onTrialResult({ item: item("item-learn", "learn"), result: result("item-learn") });

    expect(reporter.createManifest().trials[0]?.profile.isBaseline).toBe(true);
  });

  it("records duplicate results and cancellation as a failed finalization sidecar", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    const bare = item("item-bare", "bare");
    await reporter.onRunStart({ totalItems: 2, evals: [], workers: 1 } as never);
    await reporter.onTrialStart(bare);
    await reporter.onTrialResult({ item: bare, result: result("item-bare") });
    await reporter.onTrialResult({ item: bare, result: result("item-bare") });
    await reporter.onRunComplete({ evals: [], passed: false, hadExecutionErrors: false }, { sessionLogsDir: testRoot }, "cancelled");

    const manifest = JSON.parse(await readFile(join(testRoot, "scope-readout.manifest.json"), "utf8"));
    expect(manifest.status).toBe("cancelled");
    expect(manifest.expected.missingCount).toBe(1);
    expect(manifest.diagnostics.duplicateItemIds).toEqual(["item-bare"]);
    expect(manifest.finalization).toMatchObject({ status: "failed", error: "Cannot finalize cancelled experiment" });
  });

  it("replays persisted JSONL using sidecar profile metadata", async () => {
    const collectionDir = join(testRoot, "collection");
    const replayDir = join(testRoot, "replay");
    const reporter = new ScopeExperimentReporter({ outputDirectory: collectionDir, baselineVariant: "bare" });
    const bare = item("item-bare", "bare");
    await reporter.onRunStart({ totalItems: 1, evals: [], workers: 1 } as never);
    await reporter.onTrialResult({ item: bare, result: result("item-bare") });
    const manifest = reporter.createManifest("collecting");
    const manifestPath = join(collectionDir, "input-manifest.json");
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
    const jsonlPath = join(collectionDir, "results.jsonl");
    await writeFile(jsonlPath, `${JSON.stringify({
      type: "trial-result",
      itemId: "item-bare",
      evalName: "scope-fixture",
      evalFilePath: "tests/fixtures/scope-grader/eval.yaml",
      variant: "bare",
      model: "claude-sonnet-5",
      stimulus: "scope-fixture",
      status: "success",
      durationMs: 1_000,
      gradeResult: { metadata: { scope: scopeFixture } },
      trajectory: {
        id: "trajectory-item-bare",
        stimulus: { prompt: "Create answer.txt" },
        metrics: { tokenUsage: { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 100, cacheWriteTokens: 50, callCount: 1 } },
        events: [{ type: "tool_call" }],
      },
    })}\n`, "utf8");

    const finalized = await finalizeScopeReadoutFromJsonl(jsonlPath, manifestPath, { outputDirectory: replayDir });
    expect(finalized.status).toBe("succeeded");
    const readout = JSON.parse(await readFile(finalized.readoutPath!, "utf8"));
    expect(readout).toHaveProperty("runs.0.id", "trajectory-item-bare");
    expect(readout).toHaveProperty("runs.0.metadata.graderConfig.criteria.0.instructions", "Use text.");
  });

  it("records a diagnostic when the reporter's ATIF differs from the one the judges cited", async () => {
    const reporter = new ScopeExperimentReporter();
    await reporter.onRunStart({ totalItems: 2, evals: [], workers: 1 } as never);
    const matching = result("item-bare");
    matching.grade.metadata.scope.atifSha256 = atifSha256(await toAtif(matching.trajectory));
    await reporter.onTrialResult({ item: item("item-bare", "bare"), result: matching });
    const differing = result("item-learn");
    differing.grade.metadata.scope.atifSha256 = "stale";
    await reporter.onTrialResult({ item: item("item-learn", "learn"), result: differing });

    expect(reporter.createManifest().diagnostics.messages).toEqual([
      "The ATIF trajectory of item-learn differs from the one its judges cited; step citations may not resolve",
    ]);
  });

  it("persists schema-validation failures instead of throwing them away", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    const bare = item("item-bare", "bare");
    await reporter.onRunStart({ totalItems: 1, evals: [], workers: 1 } as never);
    await reporter.onTrialResult({ item: bare, result: result("item-bare") });
    const manifest = reporter.createManifest("completed");
    manifest.trials[0]!.runId = 42 as never;
    await writeFile(join(testRoot, "readout.json"), "stale", "utf8");

    const finalized = await finalizeScopeReadout(manifest, { outputDirectory: testRoot });
    expect(finalized).toMatchObject({ status: "failed" });
    expect(finalized.error).toMatch(/^Readout schema validation failed/);
    const persisted = JSON.parse(await readFile(finalized.manifestPath, "utf8"));
    expect(persisted.finalization.status).toBe("failed");
    await expect(readFile(join(testRoot, "readout.json"), "utf8")).rejects.toThrow();
  });

  it("reports cost as unavailable instead of failing for a model without pricing", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    await reporter.onRunStart({ totalItems: 2, evals: [], workers: 1 } as never);
    await reporter.onTrialResult({ item: item("item-bare", "bare"), result: result("item-bare") });
    await reporter.onTrialResult({ item: item("item-learn", "learn", ["learn"]), result: result("item-learn") });
    const manifest = reporter.createManifest("completed");
    const learn = manifest.trials.find((trial) => trial.variant === "learn")!;
    learn.profile.model = "unpriced-model";
    manifest.profiles = manifest.profiles.map((profile) => profile.id === learn.profile.id ? learn.profile : profile);

    const finalized = await finalizeScopeReadout(manifest, { outputDirectory: testRoot });

    expect(finalized.status).toBe("succeeded");
    const readout = JSON.parse(await readFile(finalized.readoutPath!, "utf8"));
    const results = readout.scorecard.profileResults;
    expect(results.find((row: any) => row.profileId === learn.profile.id)).toMatchObject({ avgCostUsd: null, deltaCostUsd: null });
    expect(results.find((row: any) => row.profileId !== learn.profile.id).avgCostUsd).toBeGreaterThan(0);
    const persisted = JSON.parse(await readFile(finalized.manifestPath, "utf8"));
    expect(persisted.diagnostics.messages).toEqual([]);
    expect(persisted.finalization.warnings).toContain(
      `No pricing for model unpriced-model; cost for profile ${learn.profile.id} is reported as unavailable`,
    );
  });

  it("prices each request at the model that served it, choosing the context tier per request", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    await reporter.onRunStart({ totalItems: 2, evals: [], workers: 1 } as never);
    await reporter.onTrialResult({ item: item("item-bare", "bare"), result: result("item-bare") });
    const autoItem = item("item-auto", "auto") as any;
    autoItem.model = "auto";
    const autoResult = result("item-auto") as any;
    const call = (model: string) => ({
      type: "token_usage",
      data: { model, inputTokens: 200_000, outputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    autoResult.trajectory.events.push(call("gpt-6.1-terra"), call("gpt-6.1-terra"));
    await reporter.onTrialResult({ item: autoItem, result: autoResult });

    const manifest = reporter.createManifest("completed");
    const finalized = await finalizeScopeReadout(manifest, { outputDirectory: testRoot });

    expect(finalized).toMatchObject({ status: "succeeded", warnings: [] });
    const readout = JSON.parse(await readFile(finalized.readoutPath!, "utf8"));
    const autoProfile = manifest.profiles.find((profile) => profile.model === "auto")!;
    const autoRow = readout.scorecard.profileResults.find((row: any) => row.profileId === autoProfile.id);
    // Default-tier GPT-6.1 Terra rates: each request is below 272K input tokens, though the trial isn't.
    expect(autoRow.avgCostUsd).toBeCloseTo(2 * (200_000 * 1 + 1_000 * 5) / 1_000_000, 8);

    const unpriced = structuredClone(manifest);
    unpriced.trials.find((trial) => trial.profile.id === autoProfile.id)!.usage.calls![1]!.model = "unlisted-model";
    const withWarning = await finalizeScopeReadout(unpriced, { outputDirectory: testRoot });
    expect(withWarning.warnings).toEqual([
      `No pricing for model unlisted-model; cost for profile ${autoProfile.id} is reported as unavailable`,
    ]);
  });

  it("uses what Copilot billed for each request and flags costs mixed with list prices", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    await reporter.onRunStart({ totalItems: 2, evals: [], workers: 1 } as never);
    await reporter.onTrialResult({ item: item("item-bare", "bare"), result: result("item-bare") });
    const autoItem = item("item-auto", "auto") as any;
    autoItem.model = "auto";
    const autoResult = result("item-auto") as any;
    const billed = {
      type: "token_usage",
      data: {
        model: "gpt-6.1-terra",
        inputTokens: 10_000,
        outputTokens: 100,
        cost: { provider: "github-copilot", unit: "nano-aiu", amount: 700_000_000 },
      },
    };
    autoResult.trajectory.events.push(billed, billed);
    await reporter.onTrialResult({ item: autoItem, result: autoResult });

    const manifest = reporter.createManifest("completed");
    const finalized = await finalizeScopeReadout(manifest, { outputDirectory: testRoot });

    expect(finalized.status).toBe("succeeded");
    expect(finalized.warnings).toEqual([expect.stringMatching(/^Costs combine what Copilot billed with list prices/)]);
    const readout = JSON.parse(await readFile(finalized.readoutPath!, "utf8"));
    expect(readout.metadata.costSource).toBe("mixed");
    const autoProfile = manifest.profiles.find((profile) => profile.model === "auto")!;
    // 2 × 0.7 AI credits at $0.01 per credit.
    expect(readout.scorecard.profileResults.find((row: any) => row.profileId === autoProfile.id).avgCostUsd)
      .toBeCloseTo(0.014, 10);
  });

  it("leaves errored runs out of the comparison and warns, failing only when a profile has no graded run", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    await reporter.onRunStart({ totalItems: 4, evals: [], workers: 1 } as never);
    const trial = (id: string, variant: string, index: number, skills: string[] = []) => {
      const value = item(id, variant, skills) as any;
      value.trialIndex = index;
      value.totalTrials = 2;
      return value;
    };
    await reporter.onTrialResult({ item: trial("bare-0", "bare", 0), result: result("bare-0") });
    await reporter.onTrialResult({ item: trial("bare-1", "bare", 1), result: result("bare-1") });
    await reporter.onTrialResult({ item: trial("learn-0", "learn", 0, ["learn"]), result: result("learn-0") });
    const errored = { ...(result("learn-1") as any), status: "error", error: "Session disconnected", grade: undefined };
    await reporter.onTrialResult({ item: trial("learn-1", "learn", 1, ["learn"]), result: errored });

    const manifest = reporter.createManifest("completed");
    const finalized = await finalizeScopeReadout(manifest, { outputDirectory: testRoot });

    expect(finalized.status).toBe("succeeded");
    expect(finalized.warnings).toEqual([
      "1 of 2 runs of learn errored and are left out of the comparison (Session disconnected)",
      "Profiles are compared on different numbers of runs (bare: 2, learn: 1), so their results are less comparable",
    ]);
    const readout = JSON.parse(await readFile(finalized.readoutPath!, "utf8"));
    expect(readout.metadata.runsPerProfile).toBe(2);
    const learn = manifest.profiles.find((profile) => profile.name === "learn")!;
    expect(readout.scorecard.profileResults.find((row: any) => row.profileId === learn.id).runIds).toHaveLength(1);

    const allErrored = structuredClone(manifest);
    allErrored.trials.filter((entry) => entry.profile.id === learn.id).forEach((entry) => delete entry.scope);
    const failed = await finalizeScopeReadout(allErrored, { outputDirectory: testRoot });
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("No run has a Scope grade for profile") });
  });

  it("reads reporter options from .vally.yaml metadata, with explicit options taking precedence", async () => {
    const reporter = new ScopeExperimentReporter({ judgeModel: "env-model" });
    const metadataDirectory = join(testRoot, "from-metadata");
    await reporter.onRunStart({
      totalItems: 1,
      evals: [],
      workers: 1,
      experiment: { name: "skills", baseline: "bare", vary: [] },
      metadata: { scope: { readout_output: metadataDirectory, baseline_variant: "learn", readout_model: "metadata-model" } },
    } as never);
    await reporter.onTrialResult({ item: item("item-learn", "learn"), result: result("item-learn") });

    expect(reporter.createManifest().trials[0]?.profile.isBaseline).toBe(true);
    await reporter.onRunComplete({ evals: [], passed: true, hadExecutionErrors: false }, {}, "completed");
    const manifest = JSON.parse(await readFile(join(metadataDirectory, "scope-readout.manifest.json"), "utf8"));
    expect(manifest.provenance.synthesis.model).toBe("env-model");
  });

  it("fails finalization with the reason when metadata.scope is invalid", async () => {
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot });
    await reporter.onRunStart({
      totalItems: 1,
      evals: [],
      workers: 1,
      metadata: { scope: { readout_ouput: "typo" } },
    } as never);
    await reporter.onTrialResult({ item: item("item-bare", "bare"), result: result("item-bare") });
    await reporter.onRunComplete({ evals: [], passed: true, hadExecutionErrors: false }, {}, "completed");

    const manifest = JSON.parse(await readFile(join(testRoot, "scope-readout.manifest.json"), "utf8"));
    expect(manifest.finalization.status).toBe("failed");
    expect(manifest.finalization.error).toMatch(/^Invalid \.vally\.yaml metadata\.scope:.*readout_ouput/s);
    await expect(readFile(join(testRoot, "readout.json"), "utf8")).rejects.toThrow();
  });

  it("fails finalization when experiment-level synthesis fails", async () => {
    vi.mocked(generateReadoutNarrative).mockRejectedValueOnce(new Error("synthesis unavailable"));
    const reporter = new ScopeExperimentReporter({ outputDirectory: testRoot, baselineVariant: "bare" });
    const bare = item("item-bare", "bare");
    await reporter.onRunStart({ totalItems: 1, evals: [], workers: 1 } as never);
    await reporter.onTrialResult({ item: bare, result: result("item-bare") });

    await reporter.onRunComplete(
      { evals: [], passed: true, hadExecutionErrors: false },
      { sessionLogsDir: testRoot },
      "completed",
    );

    const manifest = JSON.parse(await readFile(join(testRoot, "scope-readout.manifest.json"), "utf8"));
    expect(manifest.finalization).toMatchObject({ status: "failed", error: "synthesis unavailable" });
    await expect(readFile(join(testRoot, "readout.json"), "utf8")).rejects.toThrow();

    const resynthesized = await finalizeScopeReadout(join(testRoot, "scope-readout.manifest.json"), {
      outputDirectory: testRoot,
      owned: ["mcp:learn"],
    });
    expect(resynthesized.status).toBe("succeeded");
    expect(vi.mocked(generateReadoutNarrative)).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ owned: ["mcp:learn"] }),
    );
    const rebuilt = JSON.parse(await readFile(join(testRoot, "scope-readout.manifest.json"), "utf8"));
    expect(rebuilt.finalization.status).toBe("succeeded");
    expect(rebuilt.diagnostics.messages).not.toContain("synthesis unavailable");
  });
});
