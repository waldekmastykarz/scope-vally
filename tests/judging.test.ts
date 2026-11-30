import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@github/copilot-sdk", () => ({
  approveAll: vi.fn(),
  defineTool: (name: string, config: Record<string, unknown>) => ({ name, ...config }),
}));

import { approveAll } from "@github/copilot-sdk";
import type { ScopeGraderConfig } from "../src/config.js";
import { indexWorkspace, preserveTrajectory } from "../src/evidence.js";
import { analyzeBehavior, evaluateCriterion, evaluateGate, type JudgeEvidence } from "../src/judging.js";
import { emptyJudgeUsage, EvidenceBudgetExhaustedError, MAX_EVIDENCE_BUDGET } from "../src/vally-judge.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function vallyTrajectory(workDir: string) {
  return {
    id: "trial-1",
    stimulus: { name: "create-file", prompt: "Create answer.txt" },
    events: [
      { type: "user_message", data: { content: "Create answer.txt" } },
      {
        type: "tool_call",
        data: { toolName: "task", toolCallId: "call-1", arguments: { prompt: "Create it" }, launchedAgentIds: ["worker-1"] },
      },
      { type: "assistant_message", agentId: "worker-1", data: { content: "Created answer.txt" } },
      { type: "tool_result", data: { toolName: "task", toolCallId: "call-1", success: true, result: "Done" } },
    ],
    metrics: {
      tokenUsage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, callCount: 1 },
      toolCallCount: 1, turnCount: 1, wallTimeMs: 1, errorCount: 0,
    },
    output: "Created answer.txt",
    workDir,
    workspacePatch: "diff --git a/answer.txt b/answer.txt\n+ready\n",
    metadata: { model: "agent", executor: "copilot-sdk", sessionID: "session-1" },
  };
}

/** Real evidence: an ATIF trajectory with an embedded subagent, a patch, and an indexed workspace. */
async function judgeEvidence(): Promise<JudgeEvidence> {
  const root = join(process.cwd(), ".test-work", crypto.randomUUID());
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "src"), { recursive: true });
  await writeFile(join(workspace, "answer.txt"), "ready\n");
  await writeFile(join(workspace, "src", "index.ts"), "export {};\n");
  const trajectory = await preserveTrajectory(vallyTrajectory(workspace) as never, root);
  return {
    workingDirectory: join(root, "scope"),
    trajectory,
    workspace: await indexWorkspace(workspace, join(trajectory.directory, "workspace-index.txt")),
  };
}

type JudgeOptions = { tool: { parameters: { safeParse(value: unknown): { success: boolean; data?: unknown } } } } & Record<string, any>;

/** Fake Vally judge client: like Vally, it accepts the first submission that passes the tool schema. */
function fakeLlm(...submissions: Array<unknown | Error>) {
  const judge = vi.fn(async (options: JudgeOptions) => {
    for (const submission of submissions) {
      if (submission instanceof Error) throw submission;
      const parsed = options.tool.parameters.safeParse(submission);
      if (parsed.success) return { args: parsed.data, tokenUsage: { inputTokens: 100, outputTokens: 10, model: "judge" }, latencyMs: 1, remindersUsed: 0 };
    }
    throw new Error(`Judge did not invoke ${options.tool.name}`);
  });
  return { judge, shutdown: vi.fn() };
}

const criterion: ScopeGraderConfig["criteria"][number] = { name: "Writes the answer", classification: "prerequisite", instructions: "answer.txt contains ready" };

describe("criterion judge", () => {
  it("judges each criterion independently from the trajectory, diff, and every workspace file", async () => {
    const evidence = await judgeEvidence();
    const llm = fakeLlm({
      result: "pass",
      reason: "answer.txt contains ready",
      evidence: [
        { path: "answer.txt", stepId: 2, description: "The file and the delegation that wrote it" },
        { stepId: 1, subagentTrajectoryId: "worker-1", description: "The subagent created the file" },
        { path: `${evidence.workspace.root}/src/index.ts`, description: "Absolute paths are normalized" },
      ],
    });
    const usage = emptyJudgeUsage();

    const result = await evaluateCriterion(llm as never, evidence, criterion, "Create answer.txt", "shared rules", { model: "judge" }, usage);

    expect(result).toMatchObject({ name: "Writes the answer", state: "passed" });
    expect(result.evidence).toEqual([
      { kind: "judge", path: "answer.txt", stepId: 2, description: "The file and the delegation that wrote it" },
      { kind: "judge", stepId: 1, subagentTrajectoryId: "worker-1", description: "The subagent created the file" },
      { kind: "judge", path: "src/index.ts", description: "Absolute paths are normalized" },
    ]);
    const options = llm.judge.mock.calls[0]![0];
    expect(options.workspace).toEqual({
      workingDirectory: evidence.workingDirectory,
      evidenceFiles: [
        evidence.trajectory.trajectoryPath,
        evidence.trajectory.patchPath,
        evidence.workspace.indexPath,
        join(evidence.workspace.root, "answer.txt"),
        join(evidence.workspace.root, "src/index.ts"),
      ],
      budget: MAX_EVIDENCE_BUDGET,
    });
    expect(options.userMessage).toContain("Instructions for every criterion:\nshared rules\n\nCriterion: Writes the answer");
    expect(usage).toEqual({ calls: 1, inputTokens: 100, outputTokens: 10 });
  });

  it("rejects citations that don't resolve, so the judge can correct them", async () => {
    const evidence = await judgeEvidence();
    const valid = { result: "fail", reason: "missing", evidence: [{ path: "answer.txt", description: "file" }] };
    const llm = fakeLlm(
      { ...valid, evidence: [{ path: "missing.txt", description: "file" }] },
      { ...valid, evidence: [{ stepId: 99, description: "step" }] },
      { ...valid, evidence: [{ stepId: 1, subagentTrajectoryId: "worker-2", description: "step" }] },
      { ...valid, evidence: [{ description: "no location" }] },
      valid,
    );

    const result = await evaluateCriterion(llm as never, evidence, criterion, "task", undefined, { model: "judge" }, emptyJudgeUsage());

    const schema = llm.judge.mock.calls[0]![0].tool.parameters as any;
    expect(schema.safeParse({ ...valid, evidence: [{ stepId: 99, description: "step" }] }).error.message).toContain("no step 99");
    expect(result).toMatchObject({ state: "failed", evidence: [{ path: "answer.txt" }] });
  });

  it("retries a failed judge call up to three times", async () => {
    const evidence = await judgeEvidence();
    const unavailable = fakeLlm(new Error("judge unavailable"));

    await expect(evaluateCriterion(unavailable as never, evidence, criterion, "task", undefined, { model: "judge" }, emptyJudgeUsage()))
      .rejects.toThrow("after 3 attempts: judge unavailable");
    expect(unavailable.judge).toHaveBeenCalledTimes(3);
  });

  it("doesn't retry a judge that exhausted the maximum evidence budget", async () => {
    const evidence = await judgeEvidence();
    const llm = { judge: vi.fn(async () => ({
      args: { result: "pass", reason: "partial", evidence: [] },
      tokenUsage: { inputTokens: 5, outputTokens: 1, model: "judge" },
      latencyMs: 1,
      remindersUsed: 0,
      evidenceUsage: { toolCalls: 500, chars: 4_000_000, budgetExhausted: true },
    })), shutdown: vi.fn() };
    const usage = emptyJudgeUsage();

    await expect(evaluateCriterion(llm as never, evidence, criterion, "task", undefined, { model: "judge" }, usage))
      .rejects.toBeInstanceOf(EvidenceBudgetExhaustedError);
    expect(llm.judge).toHaveBeenCalledOnce();
    expect(usage.calls).toBe(1);
  });

  it("passes Vally's judge settings and stops retrying once the scoring budget is aborted", async () => {
    const evidence = await judgeEvidence();
    const controller = new AbortController();
    const llm = { judge: vi.fn(async () => {
      controller.abort(new Error("scoring timeout"));
      throw new Error("aborted");
    }), shutdown: vi.fn() };
    const provider = { baseUrl: "https://judge.example.test", apiKeyEnv: "KEY" };

    await expect(evaluateCriterion(llm as never, evidence, criterion, "task", undefined, {
      model: "judge", reasoningEffort: "max", provider, turnTimeoutMs: 12_000, signal: controller.signal,
    }, emptyJudgeUsage())).rejects.toThrow("aborted");

    expect(llm.judge).toHaveBeenCalledOnce();
    expect(llm.judge.mock.calls[0]![0]).toMatchObject({
      model: "judge", reasoningEffort: "max", provider, timeoutMs: 12_000, signal: controller.signal,
    });
  });

  it("uses Scope's criterion timeout and omits unset judge settings", async () => {
    const evidence = await judgeEvidence();
    const llm = fakeLlm({ result: "pass", reason: "ok", evidence: [] });

    await evaluateCriterion(llm as never, evidence, criterion, "task", undefined, { model: "judge" }, emptyJudgeUsage());

    const options = llm.judge.mock.calls[0]![0];
    expect(options.timeoutMs).toBe(300_000);
    expect(options).not.toHaveProperty("reasoningEffort");
    expect(options).not.toHaveProperty("provider");
  });
});

describe("prompted Run gate", () => {
  it("applies explicit success criteria through a structured workspace judge", async () => {
    const disconnect = vi.fn();
    const client = {
      createSession: vi.fn(async (sessionConfig: Record<string, any>) => ({
        sendAndWait: async () => {
          await sessionConfig.tools[0].handler({
            result: "inapplicable",
            reason: "No safe offline path exists",
            evidence: ["The entry point requires live credentials before startup"],
            defects: {
              rawCount: 1,
              rootCauses: [{ category: "AUTH", count: 1, description: "Credentials are required" }],
            },
          });
        },
        disconnect,
      })),
    };

    const result = await evaluateGate(
      client as never,
      { create: vi.fn().mockResolvedValue("/isolated/run") } as never,
      "run",
      "Use an offline path; otherwise report inapplicable.",
      "judge",
    );

    expect(result).toMatchObject({
      state: "inapplicable",
      reason: "No safe offline path exists",
      prompt: "Use an offline path; otherwise report inapplicable.",
      defects: { rawCount: 1 },
    });
    expect(client.createSession).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: "/isolated/run",
      model: "judge",
    }));
    expect(disconnect).toHaveBeenCalledOnce();
    const permissions = client.createSession.mock.calls[0]![0].onPermissionRequest;
    vi.mocked(approveAll).mockReturnValue({ kind: "approve-once" });
    expect(permissions({ kind: "shell" }, {})).toEqual({ kind: "approve-once" });
    expect(permissions({ kind: "read" }, {})).toEqual({ kind: "approve-once" });
    for (const kind of ["write", "url", "mcp", "memory"]) {
      expect(permissions({ kind }, {})).toMatchObject({ kind: "reject" });
    }
    expect(approveAll).toHaveBeenCalledTimes(2);
  });

  it("reuses a persistent execution workspace created before Build", async () => {
    const workspaceFactory = { create: vi.fn() };
    const client = {
      createSession: vi.fn(async (sessionConfig: Record<string, any>) => ({
        sendAndWait: async ({ prompt }: { prompt: string }) => {
          expect(prompt).toContain("Changes made by earlier execution gates persist");
          await sessionConfig.tools[0].handler({
            result: "pass",
            reason: "Used the dependencies restored during Build",
            evidence: ["The persisted virtual environment provided the imported package"],
            defects: { rawCount: 0, rootCauses: [] },
          });
        },
        disconnect: vi.fn(),
      })),
    };

    const result = await evaluateGate(
      client as never,
      workspaceFactory as never,
      "run",
      "Run the offline entry point.",
      "judge",
      "/isolated/execution-gates",
    );

    expect(result.state).toBe("passed");
    expect(workspaceFactory.create).not.toHaveBeenCalled();
    expect(client.createSession).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: "/isolated/execution-gates",
    }));
  });
});

describe("prompted Build gate", () => {
  it("restores packages and compiles through a structured workspace judge", async () => {
    const disconnect = vi.fn();
    const client = {
      createSession: vi.fn(async (sessionConfig: Record<string, any>) => ({
        sendAndWait: async ({ prompt }: { prompt: string }) => {
          expect(prompt).toContain("Build success criteria");
          expect(prompt).toContain("submit_build_gate");
          await sessionConfig.tools[0].handler({
            result: "pass",
            reason: "Package restoration and compilation succeeded",
            evidence: ["pip install and compileall exited with code 0"],
            defects: { rawCount: 0, rootCauses: [] },
          });
        },
        disconnect,
      })),
    };

    const result = await evaluateGate(
      client as never,
      { create: vi.fn().mockResolvedValue("/isolated/build") } as never,
      "build",
      "Restore packages, then compile all Python files.",
      "judge",
    );

    expect(result).toMatchObject({
      name: "build",
      state: "passed",
      reason: "Package restoration and compilation succeeded",
      prompt: "Restore packages, then compile all Python files.",
      defects: { rawCount: 0 },
    });
    expect(client.createSession).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: "/isolated/build",
      model: "judge",
    }));
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe("behavior judge", () => {
  const observation = {
    behavior: "CorrectOutcome",
    category: "Execution",
    extensionPointSurface: "BaseModelKnowledge",
    sourceArtifact: "trajectory.json",
    evidence: "The subagent created the file.",
    stepId: 1,
    subagentTrajectoryId: "worker-1",
  };
  const rootCause = {
    label: "MissingUsageExamples",
    section: "fix",
    source: "skills/create/SKILL.md",
    hostAssessment: { status: "suitable", artifact: "skills/create/SKILL.md", rationale: "The skill covers this task" },
    affectedDimensions: ["idiomaticUse"],
    behaviorChain: "No example → guessed format",
    evidence: "The agent guessed the format.",
    stepId: 2,
  };

  it("reads only the trajectory, diff, and run context, and accepts steps that exist", async () => {
    const evidence = await judgeEvidence();
    const llm = fakeLlm({ behaviorObservations: [observation], rootCauses: [rootCause] });
    const usage = emptyJudgeUsage();

    const result = await analyzeBehavior(llm as never, evidence, { instruction: "task" }, { model: "judge" }, usage);

    expect(result.behaviorObservations).toEqual([observation]);
    expect(result.rootCauses).toEqual([rootCause]);
    expect(llm.judge.mock.calls[0]![0].workspace.evidenceFiles).toEqual([
      evidence.trajectory.trajectoryPath,
      evidence.trajectory.patchPath,
      join(evidence.trajectory.directory, "scope-context.json"),
    ]);
    expect(usage.calls).toBe(1);
  });

  it("rejects citations of missing steps and inconsistent host assessments, so the judge can correct them", async () => {
    const evidence = await judgeEvidence();
    const llm = fakeLlm({ behaviorObservations: [observation], rootCauses: [] });
    await analyzeBehavior(llm as never, evidence, {}, { model: "judge" }, emptyJudgeUsage());
    const schema = llm.judge.mock.calls[0]![0].tool.parameters as any;

    expect(schema.safeParse({ behaviorObservations: [{ ...observation, stepId: 9 }], rootCauses: [] }).error.message)
      .toContain("no subagent worker-1 step 9");
    expect(schema.safeParse({ behaviorObservations: [], rootCauses: [{ ...rootCause, section: "create" }] }).error.message)
      .toContain("host assessment requires fix");
  });

  it("requires efficiency root causes to cite wasted steps that exist", async () => {
    const evidence = await judgeEvidence();
    const llm = fakeLlm({ behaviorObservations: [observation], rootCauses: [] });
    await analyzeBehavior(llm as never, evidence, {}, { model: "judge" }, emptyJudgeUsage());
    const schema = llm.judge.mock.calls[0]![0].tool.parameters as any;
    const wasted = { ...rootCause, label: "GuessedReference", affectedDimensions: ["efficiency"] };

    expect(schema.safeParse({ behaviorObservations: [], rootCauses: [wasted] }).error.message)
      .toContain("must cite every wasted step");
    expect(schema.safeParse({ behaviorObservations: [], rootCauses: [{ ...wasted, wastedSteps: [{ stepId: 9 }] }] }).success)
      .toBe(false);
    expect(schema.safeParse({ behaviorObservations: [], rootCauses: [{ ...wasted, wastedSteps: [{ stepId: 2 }] }] }).success)
      .toBe(true);
  });

  it("rejects a correct execution label when deterministic verification failed", async () => {
    const evidence = await judgeEvidence();
    const llm = fakeLlm({ behaviorObservations: [observation], rootCauses: [] });

    await expect(analyzeBehavior(llm as never, evidence, {
      gates: { build: { state: "failed" } },
      criteria: [{ name: "Select", state: "passed" }],
    }, { model: "judge" }, emptyJudgeUsage())).rejects.toThrow("no valid Execution observation");
    expect(llm.judge.mock.calls[0]![0].userMessage).toContain("CorrectOutcome and CorrectButInefficient are invalid");
    expect(llm.judge.mock.calls[0]![0].userMessage).toContain("Failed gates: build");
  });
});
