import { createCopilotLlmClient, type LlmClient } from "@microsoft/vally";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { describeAtifStep, hasAtifStep, serializeAtif, type AtifTrajectory } from "./atif.js";
import { isOwnedAsset, ownedAssetList } from "./ownership.js";
import { profileLabels } from "./profile-label.js";
import { type UnusedExtension, unusedExtensions } from "./extension-usage.js";
import { emptyJudgeUsage, runReadOnlyJudge } from "./vally-judge.js";
import { usageCost } from "./pricing.js";
import { readoutComparison, type ReadoutNarrative, withGradedTrials } from "./readout.js";
import type { ScopeReporterManifest } from "./reporter-contract.js";

const NARRATIVE_TIMEOUT_MS = 1_200_000;
export const READOUT_SYNTHESIS_POLICY_VERSION = "2026-11-27.1" as const;

const evidenceSchema = z.object({
  runId: z.string(),
  stepId: z.number().int().positive().optional(),
  subagentTrajectoryId: z.string().min(1).optional(),
  criterionName: z.string().optional(),
  excerpt: z.string().optional(),
});
const runsSchema = z.object({ passed: z.number().int().nonnegative(), total: z.number().int().positive() });
const narrativeObjectSchema = z.object({
  keyFinding: z.string().min(1),
  criteriaAnalysis: z.string().min(1),
  profileNarratives: z.record(z.string(), z.string().min(1)),
  actionNarrative: z.string().min(1),
  summaryNarrative: z.string().min(1),
  profileVerdicts: z.record(z.string(), z.string().min(1)),
  actions: z.object({
    fix: z.array(z.object({
      priority: z.number().int().positive(),
      rootCause: z.string().min(1),
      runs: runsSchema,
      description: z.string().min(1),
      fixTarget: z.string().min(1),
      ownership: z.enum(["in_profile", "external_dependency"]).optional(),
      evidence: z.array(evidenceSchema),
    })),
    create: z.array(z.object({
      priority: z.number().int().positive(),
      gap: z.string().min(1),
      runs: runsSchema,
      whatToBuild: z.string().min(1),
      type: z.enum(["skill", "mcp_tool", "instructions", "docs"]).optional(),
      rationale: z.string().min(1),
      evidence: z.array(evidenceSchema),
    })),
    constraints: z.array(z.object({
      priority: z.number().int().positive(),
      rootCause: z.string().min(1),
      runs: runsSchema,
      description: z.string().min(1),
      affected: z.string().min(1),
      mitigation: z.string().optional(),
      evidence: z.array(evidenceSchema),
    })),
  }),
});

/** Rejects action evidence that cites a step missing from that run's ATIF trajectory, so the judge can correct it. */
function narrativeSchema(
  atifByRunId: Map<string, AtifTrajectory>,
  owned: readonly string[],
  unused: readonly UnusedExtension[],
) {
  return narrativeObjectSchema.superRefine((value, context) => {
    const actionText = JSON.stringify([value.actionNarrative, value.actions]).toLowerCase();
    for (const { extension } of unused) {
      if (!actionText.includes(extension.toLowerCase())) {
        context.addIssue({
          code: "custom",
          path: ["actions"],
          message: `Target runs didn't use ${extension}. Add an action for it, or explain in actionNarrative why it isn't relevant to the task.`,
        });
      }
    }
    if (owned.length > 0) {
      value.actions.fix.forEach((action, index) => {
        if (!isOwnedAsset(action.fixTarget, owned)) {
          context.addIssue({
            code: "custom",
            path: ["actions", "fix", index, "fixTarget"],
            message: `${action.fixTarget} isn't an owned asset. A fix must target one of ownedAssets; report a cause in another asset as a constraint.`,
          });
        }
      });
    }
    for (const section of ["fix", "create", "constraints"] as const) {
      value.actions[section].forEach((action, actionIndex) => {
        action.evidence.forEach((item, evidenceIndex) => {
          const path = ["actions", section, actionIndex, "evidence", evidenceIndex];
          if (item.subagentTrajectoryId !== undefined && item.stepId === undefined) {
            context.addIssue({ code: "custom", path, message: "subagentTrajectoryId requires stepId" });
            return;
          }
          if (item.stepId === undefined) return;
          const atif = atifByRunId.get(item.runId);
          const step = { stepId: item.stepId, subagentTrajectoryId: item.subagentTrajectoryId };
          if (!atif || !hasAtifStep(atif, step)) {
            context.addIssue({
              code: "custom",
              path,
              message: `Run ${item.runId} has no trajectory ${describeAtifStep(step)}`,
            });
          }
        });
      });
    }
  });
}

export interface NarrativeGenerationOptions {
  model: string;
  /** Assets the experiment owner can change; when set, fix actions may target only these assets. */
  owned?: string[];
  workingDirectory: string;
  targetProfileId?: string;
  llmClientFactory?: () => Promise<LlmClient>;
}

export async function generateReadoutNarrative(
  fullManifest: ScopeReporterManifest,
  options: NarrativeGenerationOptions,
): Promise<ReadoutNarrative> {
  const manifest = withGradedTrials(fullManifest);
  const comparison = readoutComparison(manifest, options.targetProfileId ? { targetProfileId: options.targetProfileId } : {});
  const { target, baseline } = comparison;
  const ownedAssets = ownedAssetList(options.owned);
  const targetTrials = manifest.trials.filter((trial) => trial.profile.id === target.id);
  const unused = unusedExtensions(target, targetTrials, ownedAssets);
  const profileAggregates = manifest.profiles.map((profile) => {
    const trials = manifest.trials.filter((trial) => trial.profile.id === profile.id);
    const selectQualified = trials.filter((trial) => trial.scope?.gates.select.state === "passed");
    const criterionNames = [...new Set(trials.flatMap((trial) => trial.scope?.criteria
      .filter((criterion) => criterion.classification !== "prerequisite")
      .map((criterion) => criterion.name) ?? []))];
    return {
      profileId: profile.id,
      totalRuns: trials.length,
      selectPassed: selectQualified.length,
      avgTokens: mean(trials.map((trial) => trial.usage.inputTokens + trial.usage.outputTokens)),
      avgCostUsd: trials.some((trial) => usageCost(profile.model, trial.usage) === undefined)
        ? null
        : mean(trials.map((trial) => usageCost(profile.model, trial.usage)!)),
      gates: Object.fromEntries((["select", "build", "test", "run"] as const).map((name) => {
        const applicable = trials.filter((trial) => trial.scope?.gates[name].state !== "inapplicable");
        return [name, applicable.length === 0 ? "N/A" : {
          passed: applicable.filter((trial) => trial.scope?.gates[name].state === "passed").length,
          total: applicable.length,
        }];
      })),
      criteria: criterionNames.map((name) => {
        const applicable = selectQualified.filter((trial) => trial.scope?.criteria
          .find((criterion) => criterion.name === name)?.state !== "inapplicable");
        const result = applicable.filter((trial) => trial.scope?.criteria
          .find((criterion) => criterion.name === name)?.state === "passed").length;
        return { name, passed: result, total: applicable.length };
      }),
    };
  });
  const baselineAggregate = profileAggregates.find((profile) => profile.profileId === baseline.id);
  const targetAggregate = profileAggregates.find((profile) => profile.profileId === target.id);
  const labels = profileLabels(manifest.profiles, manifest.trials);
  const trialFiles = manifest.profiles.map((profile, index) => ({ profileId: profile.id, file: `trials-${index + 1}.json` }));
  const atifByRunId = new Map(manifest.trials.flatMap((trial) => trial.atif ? [[trial.runId, trial.atif] as const] : []));
  const trajectoryFiles = new Map([...atifByRunId.keys()].map((runId, index) => [runId, `trajectory-${index + 1}.json`]));
  const payload = {
    instruction: manifest.trials[0]?.instruction,
    rubric: manifest.trials[0]?.criteria ?? [],
    graderConfig: manifest.trials[0]?.graderConfig ?? {},
    profiles: manifest.profiles.map(({ id, harness, model, extensions, environment }) => ({
      id, name: labels.get(id), harness, model, extensions, isBaseline: id === baseline.id, environment,
    })),
    baselineProfileId: baseline.id,
    baselineComparisons: comparison.profileResults.map((result) => ({
      profileId: result.profileId,
      name: labels.get(String(result.profileId)),
      isBaseline: result.profileId === baseline.id,
      score: result.score,
      deltaLift: result.deltaLift,
      avgCostUsd: result.avgCostUsd,
      deltaCostUsd: result.deltaCostUsd,
      tokens: result.tokens,
      deltaTokens: result.deltaTokens,
      ...("defects" in result ? { defects: result.defects, deltaDefects: result.deltaDefects } : {}),
    })),
    targetProfileId: target.id,
    ownedAssets,
    unusedExtensions: unused,
    targetRunCount: targetTrials.length,
    deterministicAggregates: profileAggregates,
    targetComparisons: targetAggregate?.criteria.map((criterion) => {
      const baselineCriterion = baselineAggregate?.criteria.find((candidate) => candidate.name === criterion.name);
      const targetRate = criterion.total === 0 ? undefined : criterion.passed / criterion.total;
      const baselineRate = !baselineCriterion || baselineCriterion.total === 0
        ? undefined
        : baselineCriterion.passed / baselineCriterion.total;
      const status = targetRate === 1 && baselineRate !== 1
        ? "addressed"
        : baselineRate != null && targetRate != null && targetRate > baselineRate
          ? "improved"
          : baselineRate != null && targetRate != null && targetRate < baselineRate
            ? "regressed"
            : "unchanged";
      return { criterion: criterion.name, status, baseline: baselineCriterion, target: criterion };
    }) ?? [],
    trialFiles,
  };
  await rm(options.workingDirectory, { recursive: true, force: true });
  await mkdir(options.workingDirectory, { recursive: true });
  for (const [index, profile] of manifest.profiles.entries()) {
    const trials = manifest.trials.filter((trial) => trial.profile.id === profile.id).map((trial) => ({
      runId: trial.runId,
      criteria: trial.scope?.criteria,
      gates: trial.scope?.gates,
      behaviors: trial.scope?.behaviorObservations,
      rootCauses: trial.scope?.rootCauses,
      outputMetrics: trial.scope?.outputMetrics,
      errors: trial.scope?.errors,
      artifactRefs: trial.artifactRefs,
      ...(trajectoryFiles.has(trial.runId) ? { trajectoryFile: trajectoryFiles.get(trial.runId) } : {}),
    }));
    await writeFile(
      join(options.workingDirectory, trialFiles[index]!.file),
      `${JSON.stringify({ profileId: profile.id, trials }, null, 2)}\n`,
    );
  }
  for (const [runId, file] of trajectoryFiles) {
    await writeFile(join(options.workingDirectory, file), serializeAtif(atifByRunId.get(runId)!));
  }
  const llm = await (options.llmClientFactory ?? createCopilotLlmClient)();
  try {
    return await runReadOnlyJudge(llm, {
      systemMessage: NARRATIVE_PROMPT,
      userMessage: JSON.stringify(payload, null, 2),
      toolName: "submit_scope_readout_narrative",
      toolDescription: "Submit Scope readout prose and target-profile interventions.",
      schema: narrativeSchema(atifByRunId, ownedAssets, unused),
      workingDirectory: options.workingDirectory,
      evidenceFiles: [
        ...trialFiles.map(({ file }) => join(options.workingDirectory, file)),
        ...[...trajectoryFiles.values()].map((file) => join(options.workingDirectory, file)),
      ],
      defaultTimeoutMs: NARRATIVE_TIMEOUT_MS,
    }, { model: options.model }, emptyJudgeUsage()) as ReadoutNarrative;
  } finally {
    await llm.shutdown();
  }
}

const NARRATIVE_PROMPT = `Create only the prose and Layer 3 interventions for a Scope structured readout.

Hard constraints:
- Never recompute or invent scores, pass rates, token counts, costs, or denominators.
- Synthesize experiment-wide patterns across every profile and run. Distinguish consistent behavior from isolated observations.
- baselineProfileId is the one baseline the experiment owner chose. Compare every profile with that baseline, never with another profile.
- In keyFinding, criteriaAnalysis, summaryNarrative, and actionNarrative, describe each profile's results as deltas against the baseline, named as the baseline. Take score, deltaLift (score difference, a decimal: 0.096 = +9.6 pp), deltaCostUsd, deltaTokens, and deltaDefects (relative change, a decimal) from baselineComparisons; a null delta means the comparison isn't available, so say so instead of estimating it.
- Compare the target with baseline using targetComparisons. Explain addressed, improved, unchanged, and regressed criteria where they affect the conclusion.
- In keyFinding, identify a tie when top deterministic outcomes are equal; do not select a winner without a measured difference.
- In prose, refer to a profile by its name, never by its id.
- In criteriaAnalysis, distinguish persistent failures across profiles, target improvements, target regressions, and universally passing criteria.
- For each profile narrative, state consistent behavior, skipped or misused extension points, and the execution outcome pattern. Use detailed per-trial evidence, not aggregate rates alone.
- Per-trial evidence for each profile is in the JSON file named in trialFiles, in your working directory. Read the target profile's file completely and read other profiles' files for comparative evidence.
- Each run's ATIF trajectory is in the file named by its trajectoryFile, in your working directory. Subagents are embedded in its subagent_trajectories array, each with its own trajectory_id and step_id sequence.
- When action evidence points to a trajectory step, cite stepId (the ATIF step_id), plus subagentTrajectoryId for a step in an embedded subagent trajectory.
- Layer 3 targets exactly targetProfileId. Every action evidence runId must belong to that profile's trial file.
- Count distinct affected target run IDs. Every runs.total must equal targetRunCount.
- Cover every non-prerequisite target criterion below 100% in an action or evidence-backed constraint. Include the exact criterion name in that item.
- Also turn wasted work in target runs into actions, even when every criterion passed: target root causes whose affectedDimensions include efficiency, such as reading wrong sources, guessing references, probing for CLI options or tools, or repeating work. Cite the wasted steps as evidence. In the description, say what the agent did unnecessarily and how many steps it took.
- Do not emit quality actions for criteria at 100%. An action for a passing criterion must address wasted work or an unused extension and cite it.
- unusedExtensions lists target extensions the agent didn't use, with the target runs where it didn't: no call to the MCP server's tools, or no activation or read of the skill. An available extension that goes unused is a finding even when every criterion passed. For each, add a fix action whose fixTarget starts with the extension, followed by what to change: for an MCP server, its server instructions and tool descriptions; for a skill, its description. Read what the agent did instead in those runs, and say which task wording or need the extension should match so agents choose it. Cite every listed run as evidence, with the step where the agent did the work the extension could have informed. Only when the extension is irrelevant to the task, skip the action and explain why in actionNarrative, naming the extension.
- When target root causes do not explain a failed criterion, inspect that target run's behaviors, ATIF trajectory, artifact references, and criterion evidence to derive an evidence-backed behavior chain and root cause.
- When ownedAssets isn't empty, it lists what the experiment owner can change: skill paths, mcp:<server> names, and URL prefixes of documentation. Every fix action's fixTarget must then start with an owned asset, optionally followed by a more specific location, such as a file in an owned skill or a page under an owned URL. When a root cause lies in an asset that isn't owned, report it as a constraint that names that asset; never propose a fix for it.
- Extend a relevant existing target artifact before proposing a new one. Use create only when evidence shows no suitable host exists.
- Every create item must explain in rationale why the target's existing artifacts are unsuitable.
- Treat StaleTrainingData as a condition an extension may mitigate. Route it to a target artifact fix or a create action unless supplied evidence proves authored content cannot mitigate it.
- If every target criterion is at 100%, no target run shows wasted work, and unusedExtensions is empty, return empty action arrays and state that no target-profile change is recommended. Do not say only "No extension needed."
- In that no-action narrative, disclose any applicable gate below 100% in either target or baseline and any gate whose applicability differs between them. Explain that these gate outcomes affect the profile score but do not justify a target-profile intervention unless supplied target evidence supports one.
- Use only supplied evidence. Do not infer a root cause from pass rates alone.
- Treat apparent contradictions between criterion verdicts and trajectory evidence as evaluation uncertainty; do not turn them into unsupported product recommendations.
- Use profile environment, grader configuration, and artifact references when deciding whether the target already has a suitable host for a fix.
- Keep Layer 3 target-only even when another profile has failures. Use other profiles only for comparative context.
- Write one concise verdict per profile including Select performance and the most important measured outcome.
- Keep profile narratives and verdicts keyed by exact profile IDs.
- Call submit_scope_readout_narrative exactly once.`;

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}
