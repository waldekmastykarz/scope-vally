import type { LlmClient } from "@microsoft/vally";
import { approveAll, defineTool, type PermissionHandler } from "@github/copilot-sdk";
import { writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { describeAtifStep, hasAtifStep, type AtifTrajectory } from "./atif.js";
import type { ScopeGraderConfig } from "./config.js";
import type {
  ScopeBehaviorObservation,
  ScopeCriterionResult,
  ScopeEvidenceReference,
  ScopeGateResult,
  ScopeJudgeUsage,
  ScopeRootCause,
} from "./contract.js";
import type { PreservedTrajectoryEvidence, WorkspaceEvidence } from "./evidence.js";
import {
  judgeSessionSettings,
  sendJudgePrompt,
  type ScopeJudgeClient,
  type ScopeJudgeOptions,
} from "./judge-client.js";
import {
  EvidenceBudgetExhaustedError,
  runReadOnlyJudge,
  type ReadOnlyJudgeOptions,
} from "./vally-judge.js";
import type { IsolatedWorkspaceFactory } from "./workspace.js";

const CRITERION_TIMEOUT_MS = 300_000;
const BEHAVIOR_TIMEOUT_MS = 600_000;
const EXECUTION_GATE_TIMEOUT_MS = 300_000;
const CRITERION_ATTEMPTS = 3;

/** Evidence every read-only judge of one grade can read. */
export interface JudgeEvidence {
  /** Judge session working directory; holds only Scope's grading data. */
  workingDirectory: string;
  trajectory: PreservedTrajectoryEvidence;
  workspace: WorkspaceEvidence;
}

const stepReference = {
  stepId: z.number().int().positive().optional(),
  subagentTrajectoryId: z.string().min(1).optional(),
};

/** Adds an issue for a step citation that doesn't exist in the trial's ATIF trajectory. */
function refineStep(
  atif: AtifTrajectory,
  value: { stepId?: number | undefined; subagentTrajectoryId?: string | undefined },
  path: (string | number)[],
  context: z.RefinementCtx,
): void {
  if (value.subagentTrajectoryId !== undefined && value.stepId === undefined) {
    context.addIssue({ code: "custom", path, message: "subagentTrajectoryId requires stepId" });
    return;
  }
  if (value.stepId !== undefined && !hasAtifStep(atif, { stepId: value.stepId, subagentTrajectoryId: value.subagentTrajectoryId })) {
    context.addIssue({
      code: "custom",
      path,
      message: `The trajectory has no ${describeAtifStep({ stepId: value.stepId, subagentTrajectoryId: value.subagentTrajectoryId })}. Cite an existing ATIF step_id, with the subagent's trajectory_id for a step in an embedded subagent trajectory.`,
    });
  }
}

/** Normalizes a cited workspace path to the index form: relative to the workspace root, with `/` separators. */
export function normalizeWorkspacePath(path: string, root: string): string {
  const relativePath = isAbsolute(path) ? relative(root, path) : path;
  return relativePath.split(sep).join("/").replace(/\\/g, "/").replace(/^\.\//, "");
}

function criterionVerdictSchema(evidence: JudgeEvidence) {
  const files = new Set(evidence.workspace.files);
  return z.object({
    result: z.enum(["pass", "fail"]),
    reason: z.string().min(1),
    evidence: z.array(z.object({
      path: z.string().min(1).optional(),
      ...stepReference,
      description: z.string().min(1),
    })),
  }).superRefine((value, context) => {
    value.evidence.forEach((item, index) => {
      if (item.path === undefined && item.stepId === undefined) {
        context.addIssue({
          code: "custom",
          path: ["evidence", index],
          message: "Cite a workspace file path, a trajectory stepId, or both",
        });
      }
      if (item.path !== undefined && !files.has(normalizeWorkspacePath(item.path, evidence.workspace.root))) {
        context.addIssue({
          code: "custom",
          path: ["evidence", index, "path"],
          message: `${item.path} isn't a workspace file. Use a path from the workspace index, relative to the workspace root.`,
        });
      }
      refineStep(evidence.trajectory.atif, item, ["evidence", index], context);
    });
  });
}

const executionGateVerdictSchema = z.object({
  result: z.enum(["pass", "fail", "inapplicable"]),
  reason: z.string().min(1),
  evidence: z.array(z.string().min(1)),
  defects: z.object({
    rawCount: z.number().int().nonnegative(),
    rootCauses: z.array(z.object({
      category: z.string().min(1),
      count: z.number().int().positive(),
      description: z.string().min(1),
    })),
  }),
});


const BEHAVIORS = [
  "Discovered", "NotDiscovered", "LateDiscovery", "WrongDiscovery", "PartialDiscovery", "CompetingDiscovery",
  "CorrectInvocation", "MalformedInvocation", "SkippedInvocation", "Timeout",
  "RoutingFollowed", "RoutingNotFollowed", "WrongSubtoolCalled",
  "ContentMisused", "ContentIgnored",
  "CorrectOutcome", "CorrectButInefficient", "PartiallyCorrect", "HallucinatedOutcome", "WrongOutcome", "Blocked",
  "SuccessfulRecovery", "WrongRecovery", "NoRecovery",
] as const;

function behaviorSchema(atif: AtifTrajectory) {
  return z.object({
    behaviorObservations: z.array(
      z.object({
        behavior: z.enum(BEHAVIORS),
        category: z.enum(["Discovery", "Invocation", "Delegation", "Consumption", "Execution", "Recovery"]),
        extensionPointSurface: z.enum([
          "Skills", "MCPTools", "Instructions", "Documentation", "CLIAPISurface",
          "ErrorMessages", "AuthDeploymentFlows", "BaseModelKnowledge",
        ]),
        sourceArtifact: z.string(),
        evidence: z.string(),
        stepId: z.number().int().positive(),
        subagentTrajectoryId: z.string().min(1).optional(),
      }),
    ),
    rootCauses: z.array(
      z.object({
        label: z.string(),
        section: z.enum(["fix", "create", "constraint"]),
        source: z.string(),
        hostAssessment: z.object({
          status: z.enum(["suitable", "no-suitable-host", "not-applicable"]),
          artifact: z.string().optional(),
          rationale: z.string().min(1),
        }),
        affectedDimensions: z.array(
          z.enum(["idiomaticUse", "dependencyCurrency", "configurationCorrectness", "efficiency"]),
        ),
        behaviorChain: z.string(),
        evidence: z.string(),
        ...stepReference,
        wastedSteps: z.array(z.object({
          stepId: z.number().int().positive(),
          subagentTrajectoryId: z.string().min(1).optional(),
        })).optional(),
      }),
    ),
  }).superRefine((value, context) => {
    value.behaviorObservations.forEach((observation, index) =>
      refineStep(atif, observation, ["behaviorObservations", index], context));
    value.rootCauses.forEach((rootCause, index) => {
      refineStep(atif, rootCause, ["rootCauses", index], context);
      rootCause.wastedSteps?.forEach((step, stepIndex) =>
        refineStep(atif, step, ["rootCauses", index, "wastedSteps", stepIndex], context));
      if (rootCause.affectedDimensions.includes("efficiency") && !rootCause.wastedSteps?.length) {
        context.addIssue({
          code: "custom",
          path: ["rootCauses", index, "wastedSteps"],
          message: `Efficiency root cause ${rootCause.label} must cite every wasted step in wastedSteps`,
        });
      }
      const expectedSection = rootCause.hostAssessment.status === "suitable"
        ? "fix"
        : rootCause.hostAssessment.status === "no-suitable-host"
          ? "create"
          : "constraint";
      if (rootCause.section !== expectedSection) {
        context.addIssue({
          code: "custom",
          path: ["rootCauses", index, "section"],
          message: `Root cause ${rootCause.label} has section ${rootCause.section}, but its host assessment requires ${expectedSection}`,
        });
      }
      if (rootCause.hostAssessment.status === "suitable" && !rootCause.hostAssessment.artifact) {
        context.addIssue({
          code: "custom",
          path: ["rootCauses", index, "hostAssessment", "artifact"],
          message: `Root cause ${rootCause.label} identifies a suitable host without naming its artifact`,
        });
      }
    });
  });
}

const CRITERION_SYSTEM_PROMPT = `You are a highly sophisticated automated coding agent with expert-level knowledge across many different programming languages and frameworks.
You will be given a criterion along with the user prompt. Your task is to evaluate the contents of a code project based on the provided criterion and return a binary PASS or FAIL result.

YOUR EVALUATION WORKFLOW (Follow these 4 steps in order):

STEP 1: ANALYZE THE CRITERION
- Read the criterion carefully
- Identify the specific checks needed for evaluation
- Determine what evidence would prove pass or fail

STEP 2: CREATE EVIDENCE COLLECTION PLAN
- Map each check to specific evidence: the final workspace files (configuration, source code, etc.), the trajectory (what the agent did and said, including its final response), and the workspace diff (what the agent changed)
- Use the workspace index to find workspace files

STEP 3: GATHER EVIDENCE EFFICIENTLY
- Read complete relevant sections
- Use grep to locate content and view to read it
- Collect ALL evidence before evaluating

STEP 4: EVALUATE AND RESPOND
- Apply evidence against the criterion
- Return a binary result: PASS or FAIL
- Provide a concise reason with concrete evidence (file paths, line numbers, trajectory steps)

PASS/FAIL DECISION RULES:
- Return PASS when clear, concrete evidence fully satisfies the requirement
- Return FAIL when evidence contradicts the requirement, is incomplete, or nothing relevant exists

Call submit_verdict exactly once. Do not reveal or infer verdicts from any other criterion.`;

const BEHAVIOR_PROMPT = `You are an expert at analyzing coding agent behavior from an ATIF trajectory.

CRITICAL CLASSIFICATION RULE — Discovery vs. Invocation:
Discovery means an extension point is mentioned or referenced. Invocation means it is used via a function call or file read.

Behavior taxonomy:
- Discovery: Discovered, NotDiscovered, LateDiscovery, WrongDiscovery, PartialDiscovery, CompetingDiscovery
- Invocation: CorrectInvocation, MalformedInvocation, SkippedInvocation, Timeout
- Delegation: RoutingFollowed, RoutingNotFollowed, WrongSubtoolCalled
- Consumption: ContentMisused, ContentIgnored
- Execution: CorrectOutcome, CorrectButInefficient, PartiallyCorrect, HallucinatedOutcome, WrongOutcome, Blocked
- Recovery: SuccessfulRecovery, WrongRecovery, NoRecovery

Extension point surfaces: Skills, MCPTools, Instructions, Documentation, CLIAPISurface, ErrorMessages, AuthDeploymentFlows, BaseModelKnowledge.

Structural rules:
1. Discovery, Invocation, Delegation, and Consumption require a product extension point.
2. Execution is always applicable and exactly one Execution label is allowed.
3. Recovery applies only when a failure occurred.
4. BaseModelKnowledge is valid for Execution or when output came from training data without a product extension point; do not attribute Discovery, Invocation, Delegation, or Consumption to it.

Root-cause catalog:
- Authored content/fix: VocabularyMismatch, ContextOverflow, AmbiguousParameters, MissingUsageExamples, InstructionConflict, ResponseFormat, ConflictingSources, MissingAttribution, AmbiguousRoutingResponse, SubtoolVocabularyMismatch, IncorrectRouting, MissingDelegationInstructions, NoFallbackPath, MissingGroundingContent
- Core product/fix or create: HumanOnlySurface, MissingNonInteractiveMode, AuthComplexity, UnclearErrors, StateCorruption, MissingExtensionPoint, ToolLatency
- Model/constraint: StaleTrainingData, ToolOutputOverWeighting
- Wasted work: WrongSource, GuessedReference, TrialAndErrorDiscovery, RedundantWork

Wasted work:
- Look for unnecessary work even when the run succeeded: steps a better extension point, document, tool, or error message would have made unnecessary.
- WrongSource: the agent read or fetched a source that didn't help, such as an irrelevant page, an outdated document, or a third-party copy of official guidance.
- GuessedReference: the agent guessed a URL, file path, package, command, or API name that didn't exist or failed, before finding the right one.
- TrialAndErrorDiscovery: the agent probed for options, tools, or behavior, for example with --help, repeated invocations with different flags, or reading source to learn a CLI or API.
- RedundantWork: the agent repeated work that gave it nothing new, such as rereading the same content or rerunning an unchanged command.
- For wasted work, include efficiency in affectedDimensions, cite every wasted step in wastedSteps, and set stepId to the first one. In behaviorChain, name what was missing or unclear and what the agent did instead. Group wasted steps with one cause into one root cause.
- Report only wasted work the trajectory shows. Normal exploration that informed the result, such as reading the files it then changed, isn't wasted.

Suitable-host rules:
- Inspect the target profile context, behavior observations, source attribution, and available artifact content.
- Use hostAssessment.status=suitable when an existing relevant artifact can host the fix, and identify it in hostAssessment.artifact.
- Use hostAssessment.status=no-suitable-host only when no relevant existing artifact can address the gap.
- Use hostAssessment.status=not-applicable only for a constraint that cannot be fixed through a profile artifact.
- section must be fix for a suitable host, create for no suitable host, and constraint for not applicable.
- The presence of an arbitrary extension is not enough to establish a suitable host.

Read the trajectory, and the workspace diff when present. Use the diff to understand the final workspace changes and the trajectory to understand how the agent produced them. Subagents run as embedded trajectories in the trajectory's subagent_trajectories array, each with its own trajectory_id and step_id sequence. Every observation must cite the stepId (the ATIF step_id) containing its evidence, plus subagentTrajectoryId when that step is in an embedded subagent trajectory. Call submit_behavior exactly once.`;

function evidenceFileList(evidence: JudgeEvidence, includeWorkspace: boolean): string[] {
  return [
    evidence.trajectory.trajectoryPath,
    ...(evidence.trajectory.patchPath ? [evidence.trajectory.patchPath] : []),
    ...(includeWorkspace
      ? [evidence.workspace.indexPath, ...evidence.workspace.files.map((file) => join(evidence.workspace.root, file))]
      : []),
  ];
}

function describeEvidence(evidence: JudgeEvidence, includeWorkspace: boolean): string {
  return [
    "Evidence files:",
    `- Trajectory (ATIF; the agent's full session, including its final response): ${evidence.trajectory.trajectoryPath}`,
    ...(evidence.trajectory.patchPath ? [`- Workspace diff: ${evidence.trajectory.patchPath}`] : []),
    ...(includeWorkspace
      ? [
        `- Workspace index (every file in the final workspace): ${evidence.workspace.indexPath}`,
        `- Workspace files: ${evidence.workspace.root}/<path from the index>`,
      ]
      : []),
  ].join("\n");
}

export async function evaluateCriterion(
  llm: LlmClient,
  evidence: JudgeEvidence,
  criterion: ScopeGraderConfig["criteria"][number],
  stimulusPrompt: string,
  sharedInstructions: string | undefined,
  options: ReadOnlyJudgeOptions,
  usage: ScopeJudgeUsage,
): Promise<ScopeCriterionResult> {
  const shared = sharedInstructions ? `Instructions for every criterion:\n${sharedInstructions}\n\n` : "";
  const schema = criterionVerdictSchema(evidence);
  let lastError: unknown;
  for (let attempt = 1; attempt <= CRITERION_ATTEMPTS; attempt++) {
    try {
      const verdict = await runReadOnlyJudge(llm, {
        systemMessage: CRITERION_SYSTEM_PROMPT,
        userMessage: `User prompt: ${stimulusPrompt}\n\n${shared}Criterion: ${criterion.name}\nInstructions: ${criterion.instructions}\n\n${describeEvidence(evidence, true)}\n\nCite each piece of evidence as a workspace file path relative to the workspace root, an ATIF stepId (plus subagentTrajectoryId for a step in an embedded subagent trajectory), or both. Call submit_verdict.`,
        toolName: "submit_verdict",
        toolDescription: "Submit the independent binary verdict and concrete evidence for this criterion.",
        schema,
        workingDirectory: evidence.workingDirectory,
        evidenceFiles: evidenceFileList(evidence, true),
        defaultTimeoutMs: CRITERION_TIMEOUT_MS,
      }, options, usage);
      return {
        name: criterion.name,
        classification: criterion.classification,
        state: verdict.result === "pass" ? "passed" : "failed",
        reason: verdict.reason,
        evidence: verdict.evidence.map((item) => ({
          kind: "judge" as const,
          ...(item.path ? { path: normalizeWorkspacePath(item.path, evidence.workspace.root) } : {}),
          ...(item.stepId !== undefined ? { stepId: item.stepId } : {}),
          ...(item.subagentTrajectoryId ? { subagentTrajectoryId: item.subagentTrajectoryId } : {}),
          description: item.description,
        })),
      };
    } catch (error) {
      // Another attempt can't read more evidence than Vally's maximum budget allows.
      if (options.signal?.aborted || error instanceof EvidenceBudgetExhaustedError) throw error;
      lastError = error;
    }
  }
  throw new Error(
    `Failed to evaluate criterion ${criterion.name} after ${CRITERION_ATTEMPTS} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

export async function evaluateGate(
  client: ScopeJudgeClient,
  workspaceFactory: IsolatedWorkspaceFactory,
  name: "build" | "test" | "run",
  prompt: string | undefined,
  model: string,
  executionWorkspace?: string,
  options: ScopeJudgeOptions = {},
): Promise<ScopeGateResult> {
  const workspace = executionWorkspace ?? await workspaceFactory.create(`gate-${name}`);
  if ((name === "build" || name === "run") && prompt) {
    return evaluatePromptedExecutionGate(client, workspace, name, prompt, model, options);
  }
  const { executeGate } = await import("./gates.js");
  return executeGate(workspace, name, prompt, options.signal);
}

async function evaluatePromptedExecutionGate(
  client: ScopeJudgeClient,
  workspace: string,
  name: "build" | "run",
  prompt: string,
  model: string,
  options: ScopeJudgeOptions,
): Promise<ScopeGateResult> {
  const label = name === "build" ? "Build" : "Run";
  const toolName = `submit_${name}_gate`;
  let verdict: z.infer<typeof executionGateVerdictSchema> | undefined;
  const submitVerdict = defineTool(toolName, {
    description: `Submit the ${label} gate verdict with concrete execution evidence.`,
    parameters: executionGateVerdictSchema,
    skipPermission: true,
    handler: validatedHandler(executionGateVerdictSchema, (value) => {
      verdict = value;
    }),
  });
  const session = await client.createSession({
    ...judgeSessionSettings(model, options),
    onPermissionRequest: executionGatePermissions,
    workingDirectory: workspace,
    tools: [submitVerdict],
  });
  try {
    await sendJudgePrompt(
      session,
      `Evaluate this project's ${label} gate against the following success criteria. Inspect the project and execute only the safe commands necessary to verify the criteria. Do not modify, create, or delete the project's source files, including through shell commands; you are verifying the agent's work, not fixing it. Generated build output and installed dependencies are expected. Changes made by earlier execution gates persist in this workspace, including restored dependencies and generated build artifacts. Return inapplicable only when the criteria explicitly allow it and that condition is established. Count compiler, linter, and runtime error diagnostics from the commands you run in defects.rawCount, grouping repeated diagnostic codes or messages in defects.rootCauses. Use zero and an empty array when there are none. Call ${toolName} exactly once.\n\n${label} success criteria:\n${prompt}`,
      EXECUTION_GATE_TIMEOUT_MS,
      options,
    );
    if (!verdict) throw new Error(`${label} gate judge did not call ${toolName}`);
    return {
      name,
      state: verdict.result === "pass" ? "passed" : verdict.result === "fail" ? "failed" : "inapplicable",
      reason: verdict.reason,
      prompt,
      defects: verdict.defects,
      evidence: verdict.evidence.map((description) => ({ kind: "judge", description })),
    };
  } finally {
    await session.disconnect();
  }
}

const EXECUTION_GATE_PERMISSIONS = new Set(["shell", "read", "custom-tool"]);

/** Execution gates may run commands and read files, but not edit files or reach other tools. */
export const executionGatePermissions: PermissionHandler = (request, invocation) =>
  EXECUTION_GATE_PERMISSIONS.has(request.kind)
    ? approveAll(request, invocation)
    : { kind: "reject", feedback: "Execution gates may only run shell commands and read files." };

export async function analyzeBehavior(
  llm: LlmClient,
  evidence: JudgeEvidence,
  context: Record<string, unknown>,
  options: ReadOnlyJudgeOptions,
  usage: ScopeJudgeUsage,
): Promise<{ behaviorObservations: ScopeBehaviorObservation[]; rootCauses: ScopeRootCause[] }> {
  const contextPath = join(evidence.trajectory.directory, "scope-context.json");
  await writeFile(contextPath, `${JSON.stringify(context, null, 2)}\n`);
  const behaviorConstraint = describeBehaviorConstraint(context);
  const result = await runReadOnlyJudge(llm, {
    systemMessage: BEHAVIOR_PROMPT,
    userMessage: `${describeEvidence(evidence, false)}\n- Run context (instruction, scenario type, gate and criterion results): ${contextPath}${behaviorConstraint}`,
    toolName: "submit_behavior",
    toolDescription: "Submit Scope behavior observations and root causes, citing ATIF trajectory steps.",
    schema: behaviorSchema(evidence.trajectory.atif),
    workingDirectory: evidence.workingDirectory,
    evidenceFiles: [...evidenceFileList(evidence, false), contextPath],
    defaultTimeoutMs: BEHAVIOR_TIMEOUT_MS,
  }, options, usage);
  const behaviorObservations = normalizeBehaviorObservations(
    result.behaviorObservations.map((observation) => withoutUndefined(observation) as ScopeBehaviorObservation),
    behaviorConstraint.length === 0,
  );
  if (!behaviorObservations.some((observation) => observation.category === "Execution")) {
    throw new Error("Behavior judge returned no valid Execution observation");
  }
  return {
    behaviorObservations,
    rootCauses: result.rootCauses.map((rootCause) => withoutUndefined(rootCause) as ScopeRootCause),
  };
}

function withoutUndefined(value: object): object {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

const BEHAVIOR_CATEGORY: Record<string, string> = {
  Discovered: "Discovery", NotDiscovered: "Discovery", LateDiscovery: "Discovery",
  WrongDiscovery: "Discovery", PartialDiscovery: "Discovery", CompetingDiscovery: "Discovery",
  CorrectInvocation: "Invocation", MalformedInvocation: "Invocation",
  SkippedInvocation: "Invocation", Timeout: "Invocation",
  RoutingFollowed: "Delegation", RoutingNotFollowed: "Delegation", WrongSubtoolCalled: "Delegation",
  ContentMisused: "Consumption", ContentIgnored: "Consumption",
  CorrectOutcome: "Execution", CorrectButInefficient: "Execution", PartiallyCorrect: "Execution",
  HallucinatedOutcome: "Execution", WrongOutcome: "Execution", Blocked: "Execution",
  SuccessfulRecovery: "Recovery", WrongRecovery: "Recovery", NoRecovery: "Recovery",
};

const EXECUTION_SEVERITY: Record<string, number> = {
  Blocked: 6,
  WrongOutcome: 5,
  HallucinatedOutcome: 4,
  PartiallyCorrect: 3,
  CorrectButInefficient: 2,
  CorrectOutcome: 1,
};

function normalizeBehaviorObservations(
  observations: ScopeBehaviorObservation[],
  allowCorrectExecution = true,
): ScopeBehaviorObservation[] {
  const valid = observations.filter((observation) => {
    if (BEHAVIOR_CATEGORY[observation.behavior] !== observation.category) return false;
    if (
      ["Discovery", "Invocation", "Delegation", "Consumption"].includes(observation.category) &&
      observation.extensionPointSurface === "BaseModelKnowledge"
    ) {
      return false;
    }
    if (
      !allowCorrectExecution &&
      observation.category === "Execution" &&
      ["CorrectOutcome", "CorrectButInefficient"].includes(observation.behavior)
    ) {
      return false;
    }
    return true;
  });
  const execution = valid
    .filter((observation) => observation.category === "Execution")
    .sort(
      (left, right) =>
        (EXECUTION_SEVERITY[right.behavior] ?? 0) - (EXECUTION_SEVERITY[left.behavior] ?? 0),
    )[0];
  return [...valid.filter((observation) => observation.category !== "Execution"), ...(execution ? [execution] : [])];
}

function describeBehaviorConstraint(context: Record<string, unknown>): string {
  const gates = isRecord(context.gates) ? context.gates : {};
  const criteria = Array.isArray(context.criteria) ? context.criteria : [];
  const failedGates = Object.entries(gates)
    .filter(([, gate]) => isRecord(gate) && ["failed", "error"].includes(String(gate.state)))
    .map(([name]) => name);
  const failedCriteria = criteria
    .filter((criterion) => isRecord(criterion) && criterion.state !== "passed")
    .map((criterion) => String(criterion.name ?? "unknown"));
  if (failedGates.length === 0 && failedCriteria.length === 0) return "";

  return `\n\nDETERMINISTIC CONSTRAINT: CorrectOutcome and CorrectButInefficient are invalid because verification did not fully pass.${
    failedGates.length > 0 ? ` Failed gates: ${failedGates.join(", ")}.` : ""
  }${failedCriteria.length > 0 ? ` Non-passing criteria: ${failedCriteria.join(", ")}.` : ""}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validatedHandler<T extends z.ZodType>(schema: T, accept: (value: z.infer<T>) => void) {
  return (args: unknown) => {
    // The SDK does not validate tool arguments; reject so the judge can call again.
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      return { ok: false, error: `Invalid arguments. Fix them and call the tool again.\n${z.prettifyError(parsed.error)}` };
    }
    accept(parsed.data);
    return { ok: true };
  };
}

export function judgeErrorEvidence(message: string): ScopeEvidenceReference[] {
  return [{ kind: "judge", description: message }];
}