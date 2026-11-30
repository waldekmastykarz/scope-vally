import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { ScopeResult } from "../src/contract.js";
import { calculateModelCost } from "../src/pricing.js";
import { buildReadout, validateReadoutSchema } from "../src/readout.js";
import type {
  ScopeReporterManifest,
  ScopeReporterProfile,
  ScopeReporterTrial,
} from "../src/reporter-contract.js";

const scopeFixture = JSON.parse(await readFile(
  new URL("./fixtures/scope-grader/scope-result.v3.json", import.meta.url),
  "utf8",
)) as ScopeResult;

const criteria = [
  { name: "Uses the requested text format", classification: "prerequisite" },
  { name: "Contains no unrelated output", classification: "idiomaticUse" },
];

function profile(id: string, isBaseline: boolean): ScopeReporterProfile {
  return {
    id,
    name: id,
    harness: "copilot-sdk",
    model: "Claude Sonnet 5",
    extensions: isBaseline ? [] : ["learn"],
    isBaseline,
    environment: {},
  };
}

function trial(
  itemId: string,
  trialProfile: ScopeReporterProfile,
  select: "passed" | "failed",
  inputTokens: number,
  quality: "passed" | "failed" | "prerequisite-blocked" = "passed",
): ScopeReporterTrial {
  const scope = structuredClone(scopeFixture);
  scope.trajectoryId = `trajectory-${itemId}`;
  scope.gates.select.state = select;
  scope.eligibleForComparison = select === "passed";
  scope.outputMetrics = {
    codeGenerated: true,
    defects: {
      rawCount: quality === "failed" ? 2 : 0,
      rootCauses: quality === "failed"
        ? [{ category: "TS2322", count: 2, description: "Type mismatch" }]
        : [],
    },
  };
  scope.criteria.push({
    name: "Contains no unrelated output",
    classification: "idiomaticUse",
    state: quality,
    reason: quality,
    evidence: [],
  });
  return {
    itemId,
    runId: `run-${itemId}`,
    evalName: "Scope fixture",
    evalFilePath: "fixtures/eval.yaml",
    variant: trialProfile.name,
    stimulusName: "scope-fixture",
    instruction: "Create answer.txt",
    trialIndex: 0,
    totalTrials: 2,
    status: "success",
    durationMs: 1_000,
    profile: trialProfile,
    criteria,
    graderConfig: { model: "judge", scenario_type: "code", criteria },
    trajectoryMetadata: { os: "macOS", reasoningEffort: "high" },
    scope,
    trajectoryRef: `trajectory-${itemId}`,
    artifactRefs: scope.artifacts,
    usage: {
      inputTokens,
      outputTokens: 100,
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
      requests: 1,
    },
    atif: {
      schema_version: "ATIF-v1.8",
      agent: { name: "copilot-sdk", version: "unknown" },
      steps: [{
        step_id: 1,
        source: "agent",
        message: "",
        tool_calls: [{ tool_call_id: "c1", function_name: "create", arguments: {} }],
        extra: { vally: { skill_activation: { name: "learn" } } },
      }],
      subagent_trajectories: [{
        schema_version: "ATIF-v1.8",
        trajectory_id: "worker-1",
        agent: { name: "copilot-sdk", version: "unknown" },
        steps: [{ step_id: 1, source: "agent", message: "", tool_calls: [{ tool_call_id: "c2", function_name: "bash", arguments: {} }] }],
      }],
    },
  };
}

function manifest(trials: ScopeReporterTrial[]): ScopeReporterManifest {
  return {
    schemaVersion: "1.0",
    createdAt: "2026-09-11T00:00:00.000Z",
    updatedAt: "2026-09-11T00:00:00.000Z",
    status: "completed",
    finalization: { status: "pending" },
    provenance: {
      graderContract: "ScopeResult/2.0",
      readoutPolicy: "2026-09-11",
      pricingPolicy: "2026-09-11",
      pricingSource: "https://example.test/pricing",
      pricingSha256: "fixture",
    },
    expected: { totalItems: trials.length, itemIds: trials.map(({ itemId }) => itemId), missingCount: 0 },
    diagnostics: { duplicateItemIds: [], missingItemIds: [], messages: [] },
    profiles: [...new Map(trials.map(({ profile }) => [profile.id, profile])).values()],
    trials,
  };
}

describe("Scope readout", () => {
  it("matches the authoritative schema and excludes failed Select runs only from deltas", async () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const readout = buildReadout(manifest([
      trial("bare-pass", bare, "passed", 1_000),
      trial("bare-select-fail", bare, "failed", 20_000),
      trial("learn-pass-1", extension, "passed", 2_000),
      trial("learn-pass-2", extension, "passed", 4_000),
    ]), { targetProfileId: extension.id }) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    const bareResult = readout.scorecard.profileResults.find((result: any) => result.profileId === bare.id);
    const extensionResult = readout.scorecard.profileResults.find((result: any) => result.profileId === extension.id);
    expect(bareResult.select).toEqual({ passed: 1, total: 2 });
    expect(bareResult.score).toBeLessThan(extensionResult.score);
    expect(extensionResult.deltaTokens).toBe(2_000);
    expect(readout.behaviorAnalysis.profiles[0].behaviors[0].rate.total).toBe(2);
    expect(extensionResult.requests).toBe(2);
    expect(extensionResult.codeGenerationRate).toBe(1);
    expect(extensionResult.defects).toBe(0);
    expect(readout.runs[0].metadata).toMatchObject({
      graderConfig: { model: "judge" },
      trajectory: { os: "macOS", reasoningEffort: "high" },
    });
    expect(readout.runs[0].metadata).toHaveProperty("criterionEvidence.Uses the requested text format");
  });

  it("scores every run so that pooling a profile's runs reproduces its score", async () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const judgeError = trial("learn-judge-error", extension, "passed", 1_000);
    judgeError.scope!.criteria.at(-1)!.state = "error";
    judgeError.scope!.gates.build.state = "failed";
    const qualityFail = trial("learn-quality-fail", extension, "passed", 1_000, "failed");
    qualityFail.scope!.rootCauses = [{
      label: "MissingOutputConstraint",
      section: "fix",
      source: "learn/SKILL.md",
      hostAssessment: { status: "suitable", artifact: "learn/SKILL.md", rationale: "The skill covers this task." },
      affectedDimensions: ["idiomaticUse"],
      behaviorChain: "The skill omitted the output constraint.",
      evidence: "The workspace contained unrelated output.",
      stepId: 1,
    }];
    const readout = buildReadout(manifest([
      trial("bare-pass", bare, "passed", 1_000),
      trial("bare-select-fail", bare, "failed", 1_000, "prerequisite-blocked"),
      trial("bare-quality-fail", bare, "passed", 1_000, "failed"),
      trial("learn-pass", extension, "passed", 1_000),
      judgeError,
      qualityFail,
    ]), { targetProfileId: extension.id }) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    const quality = new Set(readout.metadata.criteria
      .filter((criterion: any) => criterion.classification !== "prerequisite")
      .map((criterion: any) => criterion.name));
    const checks = (run: any) => {
      const gates = Object.values(run.results.gates).map((gate: any) => gate.status)
        .filter((status) => status === "pass" || status === "fail");
      const criteria = Object.entries(run.results.criteriaResults)
        .filter(([name, result]: [string, any]) => quality.has(name) && result.result !== "skipped")
        .map(([, result]: [string, any]) => result.result);
      const statuses = [...gates, ...criteria];
      return { passes: statuses.filter((status) => status === "pass").length, total: statuses.length };
    };
    for (const run of readout.runs) {
      const { passes, total } = checks(run);
      expect(run.results.score).toBe(total === 0 ? 0 : passes / total);
    }
    for (const result of readout.scorecard.profileResults) {
      const pooled = readout.runs.filter((run: any) => run.profileId === result.profileId).map(checks);
      const passes = pooled.reduce((sum: number, run: any) => sum + run.passes, 0);
      const total = pooled.reduce((sum: number, run: any) => sum + run.total, 0);
      expect(result.score).toBeCloseTo(passes / total, 12);
    }
  });

  it("makes the only profile the baseline when the experiment configures none", async () => {
    const only = profile("only", false);
    const readout = buildReadout(manifest([trial("only", only, "passed", 1_000)])) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(readout.metadata.profiles).toMatchObject([{ id: only.id, isBaseline: true }]);
    expect(readout.scorecard.profileResults[0].deltaLift).toBeNull();
  });

  it("describes results as deltas against the configured baseline", () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const readout = buildReadout(manifest([
      trial("bare-pass", bare, "passed", 1_000, "failed"),
      trial("learn-pass", extension, "passed", 1_000),
    ]), { targetProfileId: extension.id }) as any;
    const lift = readout.scorecard.profileResults.find((result: any) => result.profileId === extension.id).deltaLift;
    const pp = `+${Math.round(lift * 1000) / 10} pp`;
    const baselineName = readout.metadata.profiles.find((item: any) => item.isBaseline).name;

    for (const text of [readout.scorecard.keyFinding, readout.summary.narrative, readout.actionList.narrative]) {
      expect(text).toContain(`baseline ${baselineName}`);
      expect(text).toContain(pp);
    }
    expect(readout.scorecard.criteriaAnalysis).toContain(`baseline ${baselineName}`);
    expect(readout.scorecard.criteriaAnalysis).toContain("improves Contains no unrelated output");
  });

  it("counts quality criteria blocked by Select as failed in readout runs", () => {
    const bare = profile("bare", true);
    const readout = buildReadout(manifest([
      trial("bare-pass", bare, "passed", 1_000),
      trial("bare-select-fail", bare, "failed", 1_000, "prerequisite-blocked"),
    ])) as any;

    const blocked = readout.runs.find((run: any) => run.id === "run-bare-select-fail");
    expect(blocked.results.criteriaResults["Contains no unrelated output"].result).toBe("fail");
    expect(readout.scorecard.profileResults[0].qualityScore).toBe(0.5);
  });

  it("reports defect averages and Select-qualified defect deltas", () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const bareFailed = trial("bare-failed", bare, "passed", 1_000, "failed");
    const bareSelectFailed = trial("bare-select", bare, "failed", 1_000, "failed");
    bareSelectFailed.scope!.outputMetrics!.defects.rawCount = 20;
    const extensionFailed = trial("learn-failed", extension, "passed", 1_000, "failed");
    extensionFailed.scope!.outputMetrics!.defects.rawCount = 1;
    extensionFailed.scope!.rootCauses = [{
      label: "MissingUsageExamples",
      section: "fix",
      source: "learn/SKILL.md",
      hostAssessment: { status: "suitable", artifact: "learn/SKILL.md", rationale: "The existing skill covers this task." },
      affectedDimensions: ["idiomaticUse"],
      behaviorChain: "The skill omitted the required output constraint.",
      evidence: "The generated workspace contained unrelated output.",
      stepId: 1,
    }];
    const extensionPassed = trial("learn-pass", extension, "passed", 1_000);

    const readout = buildReadout(manifest([
      bareFailed,
      bareSelectFailed,
      extensionFailed,
      extensionPassed,
    ]), { targetProfileId: extension.id }) as any;
    const bareResult = readout.scorecard.profileResults.find((result: any) => result.profileId === bare.id);
    const extensionResult = readout.scorecard.profileResults.find((result: any) => result.profileId === extension.id);

    expect(bareResult.defects).toBe(11);
    expect(extensionResult.defects).toBe(0.5);
    expect(extensionResult.deltaDefects).toBe(-0.75);
    expect(readout.runs.find((run: any) => run.id === "run-learn-failed").results.defects.rawCount).toBe(1);
  });

  it("reports an all-inapplicable Test gate as N/A without reducing reliability", async () => {
    const bare = profile("bare", true);
    const trials = [
      trial("bare-1", bare, "passed", 1_000),
      trial("bare-2", bare, "passed", 1_000),
    ];
    for (const item of trials) {
      item.scope!.gates.build.state = "passed";
      item.scope!.gates.test.state = "inapplicable";
      item.scope!.gates.run.state = "passed";
    }

    const readout = buildReadout(manifest(trials)) as any;
    const result = readout.scorecard.profileResults[0];

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(result.test).toBe("N/A");
    expect(result.reliabilityScore).toBe(1);
  });

  it("uses only applicable runs in a mixed gate denominator", () => {
    const bare = profile("bare", true);
    const applicable = trial("bare-applicable", bare, "passed", 1_000);
    const inapplicable = trial("bare-inapplicable", bare, "passed", 1_000);
    applicable.scope!.gates.test.state = "passed";
    inapplicable.scope!.gates.test.state = "inapplicable";

    const readout = buildReadout(manifest([applicable, inapplicable])) as any;

    expect(readout.scorecard.profileResults[0].test).toEqual({ passed: 1, total: 1 });
  });

  it("rejects duplicate and missing trial results", () => {
    const bare = profile("bare", true);
    const invalid = manifest([trial("one", bare, "passed", 1_000)]);
    invalid.expected = { totalItems: 2, itemIds: ["one", "two"], missingCount: 1 };
    invalid.diagnostics.duplicateItemIds = ["one"];

    expect(() => buildReadout(invalid)).toThrow(/Duplicate trial results/);
  });

  it("prices uncached, cached, cache-write, and output tokens without charging cache writes as input", () => {
    expect(calculateModelCost("claude-sonnet-5", {
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
    })).toBeCloseTo(0.002845, 8);
  });

  it("aggregates target-only actions by distinct affected run", async () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const bareTrial = trial("bare", bare, "passed", 1_000);
    const failed = trial("learn", extension, "passed", 1_000, "failed");
    failed.scope!.rootCauses = [{
      label: "MissingUsageExamples",
      section: "fix",
      source: "learn/SKILL.md",
      hostAssessment: { status: "suitable", artifact: "learn/SKILL.md", rationale: "The existing skill covers this task." },
      affectedDimensions: ["idiomaticUse"],
      behaviorChain: "The skill omitted the required output constraint.",
      evidence: "The generated workspace contained an unrelated file.",
      stepId: 1,
    }, {
      label: "MissingUsageExamples",
      section: "fix",
      source: "learn/SKILL.md",
      hostAssessment: { status: "suitable", artifact: "learn/SKILL.md", rationale: "The existing skill covers this task." },
      affectedDimensions: ["idiomaticUse"],
      behaviorChain: "The skill omitted the required output constraint.",
      evidence: "The same run confirms the missing guidance.",
      stepId: 1,
      subagentTrajectoryId: "worker-1",
    }];

    const readout = buildReadout(manifest([bareTrial, failed]), { targetProfileId: extension.id }) as any;
    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(readout.actionList.fix).toHaveLength(1);
    expect(readout.actionList.fix[0]).toMatchObject({
      priority: 1,
      rootCause: "MissingUsageExamples",
      runs: { passed: 1, total: 1 },
      fixTarget: "learn/SKILL.md",
    });
    expect(readout.actionList.fix[0].description).toContain("Contains no unrelated output");
    expect(readout.actionList.fix[0].evidence.every((entry: any) => entry.runId === "run-learn")).toBe(true);
    expect(readout.actionList.fix[0].evidence.map(({ stepId, subagentTrajectoryId }: any) => ({ stepId, subagentTrajectoryId })))
      .toEqual([{ stepId: 1, subagentTrajectoryId: undefined }, { stepId: 1, subagentTrajectoryId: "worker-1" }]);
    const run = readout.runs.find((entry: any) => entry.id === "run-learn");
    expect(run.results.criteriaResults["Uses the requested text format"]).toMatchObject({ trajectoryRef: "answer.txt", stepId: 2 });
    expect(run.results.behaviorObservations[0]).toMatchObject({ stepId: 2 });
    expect(run.results.behaviorObservations[0]).not.toHaveProperty("turnNumber");
  });

  it("turns wasted work into actions even when every criterion passes", async () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const passing = trial("learn", extension, "passed", 1_000);
    const wastedCause = {
      label: "GuessedReference",
      section: "fix" as const,
      source: "learn/SKILL.md",
      hostAssessment: { status: "suitable" as const, artifact: "learn/SKILL.md", rationale: "The skill links the docs." },
      affectedDimensions: ["efficiency" as const],
      behaviorChain: "The skill doesn't link the token validation page, so the agent guessed URLs.",
      evidence: "Two fetches returned 404.",
      stepId: 1,
      wastedSteps: [{ stepId: 1 }, { stepId: 2 }],
    };
    passing.scope!.rootCauses = [wastedCause, {
      ...wastedCause,
      label: "MissingUsageExamples",
      affectedDimensions: ["idiomaticUse"],
      wastedSteps: undefined,
    }];

    const readout = buildReadout(manifest([trial("bare", bare, "passed", 1_000), passing]), { targetProfileId: extension.id }) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(readout.actionList.fix).toHaveLength(1);
    expect(readout.actionList.fix[0]).toMatchObject({ rootCause: "GuessedReference", fixTarget: "learn/SKILL.md" });
    expect(readout.actionList.fix[0].description).toContain("Wasted 2 steps across 1 run.");
    expect(readout.actionList.fix[0].evidence.map((entry: any) => entry.stepId)).toEqual([1, 2]);
    const run = readout.runs.find((entry: any) => entry.id === "run-learn");
    expect(run.results.rootCauses[0].wastedSteps).toEqual([{ stepId: 1 }, { stepId: 2 }]);
  });

  it("recommends a fix for an owned target extension that runs didn't use, and requires the readout to address it", async () => {
    const bare = profile("bare", true);
    const extension = { ...profile("learn", false), extensions: ["mcp:microsoft-learn"] };
    const unused = trial("learn", extension, "passed", 1_000);
    const input = manifest([trial("bare", bare, "passed", 1_000), unused]);

    const readout = buildReadout(input, { targetProfileId: extension.id, owned: ["mcp:microsoft-learn"] }) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(readout.actionList.fix).toEqual([expect.objectContaining({
      rootCause: "UnusedExtension",
      runs: { passed: 1, total: 1 },
      fixTarget: "mcp:microsoft-learn server instructions and tool descriptions",
    })]);
    const silent = { keyFinding: "k", criteriaAnalysis: "c", profileNarratives: {}, actionNarrative: "Nothing to change.",
      summaryNarrative: "s", profileVerdicts: {}, actions: { fix: [], create: [], constraints: [] } };
    expect(() => buildReadout(input, { targetProfileId: extension.id, narrative: silent }))
      .toThrow("does not address unused target extension: mcp:microsoft-learn");
    expect(() => buildReadout(input, { targetProfileId: extension.id, owned: ["https://learn.microsoft.com/"], narrative: silent }))
      .not.toThrow();
  });

  it("reports a fix cause outside the configured ownership list as a constraint", async () => {
    const bare = profile("bare", true);
    const extension = profile("learn", false);
    const failed = trial("learn", extension, "passed", 1_000, "failed");
    failed.scope!.rootCauses = [{
      label: "OutdatedSample",
      section: "fix",
      source: "https://github.com/panva/jose/blob/main/docs/jwks.md",
      affectedDimensions: ["idiomaticUse"],
      behaviorChain: "The agent copied an outdated sample.",
      evidence: "The fetched page used a deprecated API.",
      stepId: 1,
    }];
    const input = manifest([trial("bare", bare, "passed", 1_000), failed]);

    const owned = buildReadout(input, { targetProfileId: extension.id, owned: ["learn", "https://learn.microsoft.com/"] }) as any;
    await expect(validateReadoutSchema(owned)).resolves.toBeUndefined();
    expect(owned.metadata.ownedAssets).toEqual(["learn", "https://learn.microsoft.com/"]);
    expect(owned.actionList.fix).toEqual([]);
    expect(owned.actionList.constraints[0].description)
      .toContain("Lies in https://github.com/panva/jose/blob/main/docs/jwks.md, which isn't owned.");

    const unrestricted = buildReadout(input, { targetProfileId: extension.id }) as any;
    expect(unrestricted.metadata).not.toHaveProperty("ownedAssets");
    expect(unrestricted.actionList.fix).toHaveLength(1);
  });

  it("compares profiles that differ by model and selects the target by profile name", async () => {
    const modelProfile = (name: string, model: string, isBaseline: boolean): ScopeReporterProfile => ({
      ...profile(`eval.yaml--task--${name}--copilot-sdk--${model}`, isBaseline),
      name,
      model,
      extensions: [],
    });
    const opus = modelProfile("claude-opus-5.5", "claude-opus-5.5", true);
    const sol = modelProfile("gpt-6.1-sol", "gpt-6.1-sol", false);
    const astra = modelProfile("gpt-6-astra", "gpt-6-astra", false);
    const trials = [
      trial("astra", astra, "passed", 1_000),
      trial("opus", opus, "passed", 1_000),
      trial("sol", sol, "passed", 1_000),
    ];

    const readout = buildReadout(manifest(trials), { targetProfileId: "gpt-6.1-sol" }) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(readout.metadata.model).toBe("claude-opus-5.5");
    expect(readout.metadata.profiles.map((item: any) => item.model).sort())
      .toEqual(["claude-opus-5.5", "gpt-6-astra", "gpt-6.1-sol"]);
    expect(readout.scorecard.profileResults).toHaveLength(3);
    expect(() => buildReadout(manifest(trials))).toThrow(/target is ambiguous/);
    expect(() => buildReadout(manifest(trials), { targetProfileId: "gpt-5.6-sol" }))
      .toThrow(/Unknown target profile/);
  });

  it("labels profiles by model and extensions instead of generated variant names", async () => {
    const variant = (name: string, model: string, extensions: string[], isBaseline = false): ScopeReporterProfile => ({
      ...profile(`eval.yaml--task--${name}--copilot-sdk--${model}`, isBaseline),
      name,
      model,
      extensions,
    });
    const profiles = [
      variant("model=gpt-6.1-terra,mcp=bare", "gpt-6.1-terra", [], true),
      variant("model=claude-sonnet-5.5,mcp=with-learn-mcp", "claude-sonnet-5.5", ["mcp:microsoft-learn", "./skills/entra-auth/"]),
      variant("model=auto,mcp=bare", "auto", []),
      variant("first", "unlisted-model", []),
      variant("second", "unlisted-model", []),
    ];
    const trials = profiles.map((entry, index) => trial(`item-${index}`, entry, "passed", 1_000));
    trials[2]!.trajectoryMetadata = { modelDisplayName: "auto [gpt-6.1-terra]" };

    const readout = buildReadout(manifest(trials), { targetProfileId: profiles[1]!.id }) as any;

    await expect(validateReadoutSchema(readout)).resolves.toBeUndefined();
    expect(profiles.map(({ id }) => readout.metadata.profiles.find((entry: any) => entry.id === id).name)).toEqual([
      "GPT-6.1 Terra",
      "Claude Sonnet 5.5 + microsoft-learn MCP + entra-auth skill",
      "Auto (GPT-6.1 Terra)",
      "Unlisted-model (first)",
      "Unlisted-model (second)",
    ]);
    expect(readout.runs.find((run: any) => run.profileId === profiles[2]!.id).name).toBe("Scope fixture - Auto (GPT-6.1 Terra)");
  });

  it("rejects incompatible groups and ambiguous baselines", () => {
    const first = profile("first", false);
    const second = profile("second", false);
    const mismatched = trial("second", second, "passed", 1_000);
    mismatched.stimulusName = "different-task";

    expect(() => buildReadout(manifest([trial("first", first, "passed", 1_000), mismatched])))
      .toThrow(/exactly one compatible/);
    expect(() => buildReadout(manifest([
      trial("first", first, "passed", 1_000),
      trial("second", second, "passed", 1_000),
    ]))).toThrow(/exactly one baseline profile/);
  });

  it("rejects more than one baseline profile", () => {
    expect(() => buildReadout(manifest([
      trial("first", profile("first", true), "passed", 1_000),
      trial("second", profile("second", true), "passed", 1_000),
    ]))).toThrow(/exactly one baseline profile.*found 2/);
  });

  it("rejects Create actions without an explicit no-suitable-host assessment", () => {
    const target = profile("target", true);
    const failed = trial("target", target, "passed", 1_000, "failed");
    failed.scope!.rootCauses = [{
      label: "MissingExtensionPoint",
      section: "create",
      source: "missing-guidance",
      affectedDimensions: ["idiomaticUse"],
      behaviorChain: "The target lacks guidance.",
      evidence: "No relevant artifact was found.",
    }];

    expect(() => buildReadout(manifest([failed]))).toThrow(/no-suitable-host assessment/);
  });
});
