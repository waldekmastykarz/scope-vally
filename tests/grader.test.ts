import { describe, expect, it, vi } from "vitest";
import type { ScopeGraderConfig } from "../src/config.js";
import type { ScopeCriterionResult, ScopeGateResult } from "../src/contract.js";
import { ScopeGrader, type ScopeGraderDependencies } from "../src/grader.js";

function config(criteria: ScopeGraderConfig["criteria"]): Record<string, unknown> {
  return { model: "judge", scenario_type: "code", criteria, behavior: { enabled: true } };
}

const prerequisites = [
  { name: "Select", classification: "prerequisite" as const, instructions: "right product" },
];

function resultFor(
  criterion: ScopeGraderConfig["criteria"][number],
  state: ScopeCriterionResult["state"] = "passed",
): ScopeCriterionResult {
  return { name: criterion.name, classification: criterion.classification, state, reason: state, evidence: [] };
}

function gate(name: "build" | "test" | "run", state: ScopeGateResult["state"] = "passed"): ScopeGateResult {
  return { name, state, reason: state, evidence: [] };
}

function dependencies(overrides: Partial<ScopeGraderDependencies> = {}) {
  const client = { start: vi.fn(), stop: vi.fn(), createSession: vi.fn() };
  const llm = { judge: vi.fn(), shutdown: vi.fn() };
  const workspaceFactory = {
    initialize: vi.fn(),
    create: vi.fn().mockResolvedValue("/isolated/execution-gates"),
  };
  const base: ScopeGraderDependencies = {
    clientFactory: () => client as never,
    llmClientFactory: vi.fn(async () => llm as never),
    indexWorkspace: vi.fn(async (root: string, indexPath: string) => ({ root, files: ["new.ts"], indexPath })),
    preserveEvidence: vi.fn().mockResolvedValue({
      trajectoryId: "trial", atif: { schema_version: "ATIF-v1.8", steps: [] }, atifSha256: "atif-hash",
      directory: "/artifacts/scope/evidence", trajectoryPath: "/artifacts/scope/evidence/trajectory.json",
      patch: "diff --git a/new.ts b/new.ts\n+export {};\n",
      references: [], usage: { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0 },
    }),
    createWorkspaceFactory: vi.fn(() => workspaceFactory as never),
    evaluateCriterion: vi.fn(async (_llm, _evidence, criterion) => resultFor(criterion)),
    evaluateGate: vi.fn(async (_client, _factory, name) => gate(name)),
    analyzeBehavior: vi.fn().mockResolvedValue({ behaviorObservations: [], rootCauses: [] }),
    ...overrides,
  };
  return { base, client, llm, workspaceFactory };
}

function input(configuration: Record<string, unknown>) {
  return {
    config: configuration,
    stimulus: { name: "task", prompt: "do it" },
    trajectory: { id: "trial", workDir: "/workspace", artifactDir: "/artifacts", stimulus: { prompt: "do it" } },
  } as never;
}

describe("ScopeGrader", () => {
  it("blocks quality criteria without judging them after failed Select", async () => {
    const evaluate = vi.fn(async (_client, _factory, criterion: ScopeGraderConfig["criteria"][number]) =>
      resultFor(criterion, criterion.classification === "prerequisite" ? "failed" : "passed"),
    );
    const { base } = dependencies({ evaluateCriterion: evaluate as never });
    const grader = new ScopeGrader(base);
    const result = await grader.grade(
      input(config([...prerequisites, { name: "Quality", classification: "idiomaticUse", instructions: "good" }]))
    );
    const scope = result.metadata?.scope as any;

    expect(evaluate).toHaveBeenCalledOnce();
    expect(scope.criteria[1]).toMatchObject({ name: "Quality", state: "prerequisite-blocked" });
    expect(scope.gates.select.state).toBe("failed");
    expect(scope.gates.build.state).toBe("failed");
    expect(base.evaluateGate).not.toHaveBeenCalled();
    expect(scope.eligibleForComparison).toBe(false);
    expect(base.analyzeBehavior).toHaveBeenCalledOnce();
    expect(result.passed).toBe(false);
  });

  it("passes shared criteria instructions to every criterion judge", async () => {
    const { base } = dependencies();
    const grader = new ScopeGrader(base);
    await grader.grade(input({
      ...config([...prerequisites, { name: "Quality", classification: "idiomaticUse", instructions: "good" }]),
      criteria_instructions: "shared rules",
    }));

    expect(base.evaluateCriterion).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(base.evaluateCriterion).mock.calls) {
      expect(call[4]).toBe("shared rules");
    }
  });

  it("evaluates Select before mechanical gates", async () => {
    const order: string[] = [];
    const evaluateCriterion = vi.fn(async (_llm, _evidence, criterion: ScopeGraderConfig["criteria"][number]) => {
      order.push(`criterion:${criterion.name}`);
      return resultFor(criterion);
    });
    const evaluateGate = vi.fn(async (_client, _factory, name: "build" | "test" | "run") => {
      order.push(`gate:${name}`);
      return gate(name);
    });
    const { base } = dependencies({ evaluateCriterion: evaluateCriterion as never, evaluateGate: evaluateGate as never });

    await new ScopeGrader(base).grade(input(config(prerequisites)));

    expect(order).toEqual(["criterion:Select", "gate:build", "gate:test", "gate:run"]);
  });

  it("uses one persistent isolated workspace for Build, Test, and Run", async () => {
    const executionWorkspace = "/isolated/execution-gates";
    const evaluateGate = vi.fn(async (_client, _factory, name: "build" | "test" | "run") =>
      gate(name, name === "test" ? "inapplicable" : "passed"),
    );
    const { base, workspaceFactory } = dependencies({ evaluateGate: evaluateGate as never });
    workspaceFactory.create.mockResolvedValue(executionWorkspace);

    await new ScopeGrader(base).grade(input(config(prerequisites)));

    expect(workspaceFactory.create).toHaveBeenCalledWith("execution-gates");
    expect(evaluateGate).toHaveBeenCalledTimes(3);
    expect(evaluateGate.mock.calls.every((call) => call[5] === executionWorkspace)).toBe(true);
  });

  it("derives code generation and defects from preserved deterministic evidence", async () => {
    const evaluateGate = vi.fn(async (_client, _factory, name: "build" | "test" | "run") => ({
      ...gate(name),
      defects: name === "build"
        ? { rawCount: 2, rootCauses: [{ category: "TS2322", count: 2, description: "Type mismatch" }] }
        : { rawCount: 0, rootCauses: [] },
    }));
    const { base } = dependencies({ evaluateGate: evaluateGate as never });

    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));

    expect(result.metadata?.scope).toMatchObject({
      outputMetrics: {
        codeGenerated: true,
        defects: {
          rawCount: 2,
          rootCauses: [{ category: "TS2322", count: 2, description: "Type mismatch" }],
        },
      },
    });
  });

  it("uses zero-exit Run semantics when no Run prompt is configured", async () => {
    const { base } = dependencies();

    await new ScopeGrader(base).grade(input(config(prerequisites)));

    expect(base.evaluateGate).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "run",
      undefined,
      "judge",
      "/isolated/execution-gates",
      {},
    );
  });

  it("passes Vally judge settings to every judge call", async () => {
    const { base } = dependencies();
    const controller = new AbortController();

    await new ScopeGrader(base).grade({
      ...(input({ ...config(prerequisites), reasoning_effort: "max" }) as object),
      judgeTimeoutMs: 45_000,
      signal: controller.signal,
    } as never);

    const options = { reasoningEffort: "max", turnTimeoutMs: 45_000, signal: controller.signal };
    expect(vi.mocked(base.evaluateCriterion).mock.calls[0]?.[5]).toEqual({ model: "judge", ...options });
    expect(vi.mocked(base.analyzeBehavior).mock.calls[0]?.[3]).toEqual({ model: "judge", ...options });
    expect(vi.mocked(base.evaluateGate).mock.calls.map((call) => call.at(-1))).toEqual([options, options, options]);
  });

  it("stops grading when the Vally scoring budget is aborted", async () => {
    const controller = new AbortController();
    const { base, llm } = dependencies({
      evaluateCriterion: vi.fn(async () => {
        controller.abort(new Error("scoring timeout"));
        throw new Error("scoring timeout");
      }),
    });

    const result = await new ScopeGrader(base).grade({
      ...(input(config([...prerequisites, { name: "Quality", classification: "idiomaticUse", instructions: "good" }])) as object),
      signal: controller.signal,
    } as never);
    const scope = result.metadata?.scope as any;

    expect(base.evaluateCriterion).toHaveBeenCalledOnce();
    expect(base.evaluateGate).not.toHaveBeenCalled();
    expect(base.analyzeBehavior).not.toHaveBeenCalled();
    expect(llm.shutdown).toHaveBeenCalledOnce();
    expect(result.status).toBe("error");
    expect(scope.errors).toEqual([
      { stage: "infrastructure", message: "Grading aborted before completion: scoring timeout" },
    ]);
  });

  it("records behavior analysis failures without invalidating the judge verdict", async () => {
    const { base } = dependencies({
      analyzeBehavior: vi.fn().mockRejectedValue(new Error("behavior unavailable")),
    });
    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));
    const scope = result.metadata?.scope as any;

    expect(result.status).toBe("success");
    expect(result.passed).toBe(true);
    expect(scope.errors[0]).toMatchObject({
      stage: "judge",
      affectsVerdict: false,
      message: "Behavior analysis failed: behavior unavailable",
    });
    expect(result.details?.find((detail) => detail.name === "scope/behavior")).toMatchObject({
      status: "error",
      evidence: "Behavior analysis failed: behavior unavailable",
    });
  });

  it("passes Vally's judge provider to every judge and redacts its credentials from gate session errors", async () => {
    const resolveJudgeProvider = vi.fn().mockResolvedValue({
      provider: { baseUrl: "https://judge.example.test", apiKey: "secret-key" },
      redact: (error: Error) => {
        error.message = error.message.replace("secret-key", "[REDACTED]");
      },
    });
    const evaluateGate = vi.fn(async (client: any, _factory, name: "build" | "test" | "run") => {
      if (name === "build") await client.createSession({});
      return gate(name);
    });
    const { base, client } = dependencies({
      resolveJudgeProvider: resolveJudgeProvider as never,
      evaluateGate: evaluateGate as never,
    });
    client.createSession.mockRejectedValue(new Error("401 for secret-key"));
    const spec = { baseUrl: "https://judge.example.test", apiKeyEnv: "KEY" };

    const result = await new ScopeGrader(base).grade(input({ ...config(prerequisites), provider: spec }));
    const scope = result.metadata?.scope as any;

    expect(resolveJudgeProvider).toHaveBeenCalledWith(spec);
    expect(vi.mocked(base.evaluateCriterion).mock.calls[0]?.[5]).toMatchObject({ provider: spec });
    expect(evaluateGate.mock.calls[0]?.at(-1)).toMatchObject({
      provider: { baseUrl: "https://judge.example.test", apiKey: "secret-key" },
    });
    expect(scope.gates.build.reason).toBe("401 for [REDACTED]");
  });

  it("reports an unresolvable judge provider as an infrastructure error", async () => {
    const { base } = dependencies({
      resolveJudgeProvider: vi.fn().mockRejectedValue(new Error("KEY is not set")) as never,
    });

    const result = await new ScopeGrader(base).grade(input({ ...config(prerequisites), provider: { baseUrl: "x" } }));

    expect(result.status).toBe("error");
    expect((result.metadata?.scope as any).errors[0]).toEqual({
      stage: "infrastructure",
      message: "Could not resolve the judge provider: KEY is not set",
    });
    expect(base.evaluateCriterion).not.toHaveBeenCalled();
  });

  it("shuts down Vally's judge client and starts no gate client when no gate needs a session", async () => {
    const { base, client, llm } = dependencies();
    await new ScopeGrader(base).grade(input(config(prerequisites)));
    expect(llm.shutdown).toHaveBeenCalledOnce();
    expect(client.start).not.toHaveBeenCalled();
    expect(client.stop).not.toHaveBeenCalled();
  });

  it("starts the gate client once for prompted gates and stops it after grading", async () => {
    const evaluateGate = vi.fn(async (gateClient: any, _factory, name: "build" | "test" | "run") => {
      await gateClient.createSession({});
      return gate(name);
    });
    const { base, client } = dependencies({ evaluateGate: evaluateGate as never });
    await new ScopeGrader(base).grade(input(config(prerequisites)));
    expect(client.start).toHaveBeenCalledOnce();
    expect(client.createSession).toHaveBeenCalledTimes(3);
    expect(client.stop).toHaveBeenCalledOnce();
  });

  it("gives read-only judges the indexed workspace snapshot and reports their usage and the ATIF hash", async () => {
    const evaluateCriterion = vi.fn(async (_llm, _evidence, criterion, _prompt, _shared, _options, usage) => {
      usage.calls++;
      usage.inputTokens += 100;
      return resultFor(criterion);
    });
    const { base, llm, workspaceFactory } = dependencies({ evaluateCriterion: evaluateCriterion as never });
    (workspaceFactory as any).snapshotPath = "/artifacts/scope/workspace-snapshot";

    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));

    expect(base.indexWorkspace).toHaveBeenCalledWith(
      "/artifacts/scope/workspace-snapshot",
      "/artifacts/scope/evidence/workspace-index.txt",
    );
    expect(evaluateCriterion.mock.calls[0]?.[0]).toBe(llm);
    expect(evaluateCriterion.mock.calls[0]?.[1]).toMatchObject({
      workingDirectory: "/artifacts/scope",
      workspace: { root: "/artifacts/scope/workspace-snapshot", files: ["new.ts"] },
    });
    expect(result.metadata?.scope).toMatchObject({
      judgeUsage: { calls: 1, inputTokens: 100, outputTokens: 0 },
      atifSha256: "atif-hash",
    });
  });

  it("places judge workspaces beside live workspaces when artifactDir is absent", async () => {
    const { base } = dependencies();
    const liveInput = input(config(prerequisites));
    delete liveInput.trajectory.artifactDir;

    await new ScopeGrader(base).grade(liveInput);

    expect(base.createWorkspaceFactory).toHaveBeenCalledWith(
      "/workspace",
      "/.scope-trial",
    );
  });

  it("blocks Test and Run when Build fails", async () => {
    const evaluateGate = vi.fn(async (_client, _factory, name: "build" | "test" | "run") =>
      gate(name, name === "build" ? "failed" : "passed"),
    );
    const { base } = dependencies({ evaluateGate: evaluateGate as never });
    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));
    const scope = result.metadata?.scope as any;

    expect(evaluateGate).toHaveBeenCalledOnce();
    expect(scope.gates.test.state).toBe("failed");
    expect(scope.gates.run.state).toBe("failed");
  });

  it("converts an inapplicable Build into a cascading failure", async () => {
    const evaluateGate = vi.fn(async (_client, _factory, name: "build" | "test" | "run") =>
      gate(name, name === "build" ? "inapplicable" : "passed"),
    );
    const { base } = dependencies({ evaluateGate: evaluateGate as never });
    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));
    const scope = result.metadata?.scope as any;

    expect(evaluateGate).toHaveBeenCalledOnce();
    expect(scope.gates.build).toMatchObject({
      state: "failed",
      reason: "Build is required for code scenarios: inapplicable",
    });
    expect(scope.gates.test.state).toBe("failed");
    expect(scope.gates.run.state).toBe("failed");
  });

  it("runs Run when Test is inapplicable", async () => {
    const evaluateGate = vi.fn(async (_client, _factory, name: "build" | "test" | "run") =>
      gate(name, name === "test" ? "inapplicable" : "passed"),
    );
    const { base } = dependencies({ evaluateGate: evaluateGate as never });
    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));
    const scope = result.metadata?.scope as any;

    expect(evaluateGate).toHaveBeenCalledTimes(3);
    expect(scope.gates.run.state).toBe("passed");
  });

  it("surfaces criterion judge errors without converting them to failures", async () => {
    const { base, llm } = dependencies({
      evaluateCriterion: vi.fn().mockRejectedValue(new Error("judge unavailable")),
    });
    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));
    const scope = result.metadata?.scope as any;

    expect(result.status).toBe("error");
    expect(result.passed).toBe(false);
    expect(scope.criteria[0].state).toBe("error");
    expect(scope.errors[0]).toMatchObject({ stage: "judge", criterion: "Select" });
    expect(llm.shutdown).toHaveBeenCalledOnce();
  });

  it("returns a distinct capture error when trajectory evidence cannot be preserved", async () => {
    const { base } = dependencies({
      preserveEvidence: vi.fn().mockRejectedValue(new Error("capture unavailable")),
    });
    const result = await new ScopeGrader(base).grade(input(config(prerequisites)));
    const scope = result.metadata?.scope as any;
    expect(result.status).toBe("error");
    expect(scope.errors[0]).toMatchObject({ stage: "capture", message: "capture unavailable" });
  });
});
