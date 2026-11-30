import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type { FormatsPlugin } from "ajv-formats";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ScopeCriterionResult, ScopeRootCause } from "./contract.js";
import { countAtifToolCalls, describeAtifStep } from "./atif.js";
import { isOwnedAsset, ownedAssetList } from "./ownership.js";
import { type UnusedExtension, unusedExtensions } from "./extension-usage.js";
import { combinedCostSource, usageCost } from "./pricing.js";
import { profileLabels } from "./profile-label.js";
import type {
  ScopeReporterCriterion,
  ScopeReporterManifest,
  ScopeReporterProfile,
  ScopeReporterTrial,
} from "./reporter-contract.js";

const POLICY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "references");
const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020").default as typeof Ajv2020Class;
const addFormats = require("ajv-formats").default as FormatsPlugin;

export interface ReadoutNarrative {
  keyFinding: string;
  criteriaAnalysis: string;
  profileNarratives: Record<string, string>;
  actionNarrative: string;
  summaryNarrative: string;
  profileVerdicts: Record<string, string>;
  actions: {
    fix: unknown[];
    create: unknown[];
    constraints: unknown[];
  };
}

export interface ReadoutBuildOptions {
  targetProfileId?: string;
  narrative?: ReadoutNarrative;
  /** Assets the experiment owner can change; when set, fix actions may target only these assets. */
  owned?: string[];
}

/** The profiles of a readout, its single baseline and Layer 3 target, and every profile's deterministic comparison with the baseline. */
export interface ReadoutComparison {
  trials: ScopeReporterTrial[];
  profiles: ScopeReporterProfile[];
  baseline: ScopeReporterProfile;
  target: ScopeReporterProfile;
  criteria: ScopeReporterCriterion[];
  profileResults: Array<Record<string, unknown>>;
  labels: Map<string, string>;
}

export function readoutComparison(
  manifest: ScopeReporterManifest,
  options: Pick<ReadoutBuildOptions, "targetProfileId"> = {},
): ReadoutComparison {
  assertCompleteManifest(manifest);
  const sorted = gradedTrials(manifest).sort((left, right) => left.itemId.localeCompare(right.itemId));
  const groups = groupTrials(sorted);
  if (groups.size !== 1) {
    throw new Error(`Scope readout requires exactly one compatible scenario/agent group; found ${groups.size}: ${[...groups.keys()].join("; ")}`);
  }
  const trials = [...groups.values()][0];
  if (!trials) throw new Error("Scope readout has no trials");
  const profileTrials = groupBy(trials, (trial) => trial.profile.id);
  const profiles = uniqueProfiles(trials);
  const baseline = resolveBaseline(profiles);
  const target = selectTarget(profiles, baseline, options.targetProfileId);
  const criteria = assertConsistentRubric(trials);
  const profileResults = profiles.map((profile) => profileResult(
    profile,
    profileTrials.get(profile.id) ?? [],
    profile.id === baseline.id ? undefined : profileTrials.get(baseline.id),
    criteria,
  ));
  return { trials, profiles, baseline, target, criteria, profileResults, labels: profileLabels(profiles, trials) };
}

/**
 * The baseline is the profile the experiment owner chose in the experiment configuration. A readout with a single
 * profile has nothing else to compare with, so that profile is its baseline.
 */
export function resolveBaseline(profiles: ScopeReporterProfile[]): ScopeReporterProfile {
  const baselines = profiles.filter((profile) => profile.isBaseline);
  if (baselines.length === 1) return baselines[0]!;
  if (baselines.length === 0 && profiles.length === 1) return profiles[0]!;
  throw new Error(
    `Scope readout requires exactly one baseline profile, chosen with the experiment's baseline (or baseline_variant); found ${baselines.length}` +
    (baselines.length > 1 ? `: ${baselines.map((profile) => profile.id).join(", ")}` : ""),
  );
}

export function buildReadout(manifest: ScopeReporterManifest, options: ReadoutBuildOptions = {}): Record<string, unknown> {
  const { trials: groupTrialsValue, profiles, baseline, target, criteria, profileResults, labels } =
    readoutComparison(manifest, options);
  const profileTrials = groupBy(groupTrialsValue, (trial) => trial.profile.id);
  const ownedAssets = ownedAssetList(options.owned);
  const unused = unusedExtensions(target, profileTrials.get(target.id) ?? [], ownedAssets);
  const deterministicActions = aggregateActions(profileTrials.get(target.id) ?? [], criteria, ownedAssets, unused);
  const narrative = options.narrative ??
    deterministicNarrative(profiles, profileTrials, profileResults, criteria, target, baseline, labels, deterministicActions);
  const actions = normalizeActionArithmetic(narrative.actions, profileTrials.get(target.id) ?? [], criteria);
  const readout = {
    metadata: buildMetadata(manifest.createdAt, groupTrialsValue, profiles, baseline, criteria, ownedAssets, labels),
    scorecard: {
      keyFinding: narrative.keyFinding,
      criteriaAnalysis: narrative.criteriaAnalysis,
      profileResults,
      criteriaBreakdowns: profiles.flatMap((profile) => {
        const scoped = profileTrials.get(profile.id) ?? [];
        return scoped.some(selectPassed) ? [criteriaBreakdown(profile.id, scoped, criteria)] : [];
      }),
    },
    behaviorAnalysis: {
      profiles: profiles.map((profile) => ({
        profileId: profile.id,
        narrative: narrative.profileNarratives[profile.id] ?? "No behavior narrative was generated.",
        behaviors: aggregateBehaviors(profileTrials.get(profile.id) ?? []),
      })),
    },
    actionList: {
      narrative: narrative.actionNarrative,
      fix: actions.fix,
      create: actions.create,
      constraints: actions.constraints,
    },
    summary: {
      narrative: narrative.summaryNarrative,
      profileVerdicts: profiles.map((profile) => ({
        profileId: profile.id,
        verdict: narrative.profileVerdicts[profile.id] ?? "No verdict was generated.",
      })),
    },
    runs: groupTrialsValue.map((trial) => toReadoutRun(trial, labels, criteria)),
  };
  validateReadout(readout);
  validateActionCoverage(readout, target, profileTrials.get(target.id) ?? [], criteria, unused);
  validateFixOwnership(readout, ownedAssets);
  return readout;
}

export async function loadReadoutSchema(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(POLICY_ROOT, "readout.schema.json"), "utf8")) as Record<string, unknown>;
}

export async function validateReadoutSchema(readout: unknown): Promise<void> {
  const schema = await loadReadoutSchema();
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  if (!validate(readout)) {
    throw new Error(`Readout schema validation failed: ${JSON.stringify(validate.errors)}`);
  }
}

function validateReadout(readout: Record<string, unknown>): void {
  if (!readout.metadata || !readout.scorecard || !readout.behaviorAnalysis || !readout.actionList) {
    throw new Error("Readout is missing a required layer");
  }
}

export function assertCompleteManifest(manifest: ScopeReporterManifest): void {
  if (manifest.status !== "completed") throw new Error(`Cannot finalize ${manifest.status} experiment`);
  if (manifest.diagnostics.duplicateItemIds.length > 0) {
    throw new Error(`Duplicate trial results: ${manifest.diagnostics.duplicateItemIds.join(", ")}`);
  }
  if (manifest.expected.missingCount > 0 || manifest.diagnostics.missingItemIds.length > 0) {
    throw new Error(`Experiment is partial: ${manifest.expected.missingCount} trial result(s) missing`);
  }
  const graded = new Set(gradedTrials(manifest).map((trial) => trial.profile.id));
  const ungraded = [...new Set(manifest.trials.map((trial) => trial.profile.id))].filter((id) => !graded.has(id));
  if (ungraded.length > 0) {
    throw new Error(`No run has a Scope grade for profile ${ungraded.join(", ")}; every run errored or wasn't graded`);
  }
}

/** Runs with a Scope grade. Runs that errored or weren't graded are left out of the comparison. */
export function gradedTrials(manifest: ScopeReporterManifest): ScopeReporterTrial[] {
  return manifest.trials.filter((trial) => trial.scope);
}

/** The manifest with only its graded runs, for everything that compares or synthesizes runs. */
export function withGradedTrials(manifest: ScopeReporterManifest): ScopeReporterManifest {
  return { ...manifest, trials: gradedTrials(manifest) };
}

/** Warnings about runs left out of the comparison, and about profiles that end up with different numbers of runs. */
export function ungradedRunWarnings(manifest: ScopeReporterManifest): string[] {
  const warnings: string[] = [];
  const gradedCounts = new Map<string, number>();
  for (const profile of manifest.profiles) {
    const trials = manifest.trials.filter((trial) => trial.profile.id === profile.id);
    const ungraded = trials.filter((trial) => !trial.scope);
    gradedCounts.set(profile.name, trials.length - ungraded.length);
    if (ungraded.length === 0) continue;
    const reason = ungraded.find((trial) => trial.error)?.error ?? "no Scope grade";
    warnings.push(`${ungraded.length} of ${trials.length} runs of ${profile.name} errored and are left out of the comparison (${reason})`);
  }
  if (new Set(gradedCounts.values()).size > 1) {
    const counts = [...gradedCounts].map(([name, count]) => `${name}: ${count}`).join(", ");
    warnings.push(`Profiles are compared on different numbers of runs (${counts}), so their results are less comparable`);
  }
  return warnings;
}

function groupTrials(trials: ScopeReporterTrial[]): Map<string, ScopeReporterTrial[]> {
  return groupBy(trials, (trial) => [trial.evalFilePath, trial.stimulusName, trial.profile.harness].join(" | "));
}

export function findProfile(profiles: ScopeReporterProfile[], requested: string): ScopeReporterProfile {
  const byId = profiles.find((profile) => profile.id === requested);
  if (byId) return byId;
  const byName = profiles.filter((profile) => profile.name === requested);
  if (byName.length === 1) return byName[0]!;
  throw new Error(byName.length === 0
    ? `Unknown target profile: ${requested}`
    : `Target profile name is ambiguous: ${requested}; use a profile ID`);
}

function selectTarget(
  profiles: ScopeReporterProfile[],
  baseline: ScopeReporterProfile,
  requested?: string,
): ScopeReporterProfile {
  if (requested) return findProfile(profiles, requested);
  if (profiles.length === 1) return profiles[0]!;
  const alternatives = profiles.filter((profile) => profile.id !== baseline.id);
  if (alternatives.length === 1) return alternatives[0]!;
  throw new Error(`Layer 3 target is ambiguous; choose one of: ${alternatives.map((profile) => profile.id).join(", ")}`);
}

function assertConsistentRubric(trials: ScopeReporterTrial[]): ScopeReporterCriterion[] {
  const canonical = JSON.stringify(trials[0]?.criteria ?? []);
  if (trials.some((trial) => JSON.stringify(trial.criteria) !== canonical)) {
    throw new Error("Cannot pool trials with different Scope rubrics");
  }
  return trials[0]?.criteria ?? [];
}

function buildMetadata(
  createdAt: string,
  trials: ScopeReporterTrial[],
  profiles: ScopeReporterProfile[],
  baseline: ScopeReporterProfile,
  criteria: ScopeReporterCriterion[],
  ownedAssets: readonly string[],
  labels: Map<string, string>,
): Record<string, unknown> {
  const first = trials[0]!;
  return {
    title: first.evalName,
    date: createdAt.slice(0, 10),
    scenarioType: first.scope!.scenarioType,
    // Planned runs; a profile can have fewer when runs errored (see profileResults[].runIds).
    runsPerProfile: Math.max(...trials.map((trial) => trial.totalTrials)),
    model: baseline.model,
    harness: baseline.harness,
    instruction: first.instruction,
    profiles: profiles.map((profile) => ({
      id: profile.id,
      name: labels.get(profile.id) ?? profile.name,
      harness: profile.harness,
      model: profile.model,
      extensions: profile.extensions,
      isBaseline: profile.id === baseline.id,
    })),
    criteria,
    costSource: combinedCostSource(trials.map((trial) => trial.usage)),
    ...(ownedAssets.length > 0 ? { ownedAssets: [...ownedAssets] } : {}),
  };
}

function profileResult(
  profile: ScopeReporterProfile,
  trials: ScopeReporterTrial[],
  baselineTrials: ScopeReporterTrial[] | undefined,
  criteria: ScopeReporterCriterion[],
): Record<string, unknown> {
  const gateNames = ["select", "build", "test", "run"] as const;
  const gates = Object.fromEntries(gateNames.map((name) => {
    const counted = trials.map((trial) => gateStatus(trial.scope!.gates[name].state)).filter(isCountedGate);
    return [name, counted.length === 0
      ? "N/A"
      : { passed: counted.filter((status) => status === "pass").length, total: counted.length }];
  }));
  const counts = trials.map((trial) => runCheckCounts(trial, criteria));
  const gatePasses = sum(counts.map((count) => count.gatePasses));
  const gateTotal = sum(counts.map((count) => count.gateChecks));
  const criterionPasses = sum(counts.map((count) => count.criterionPasses));
  const criterionTotal = sum(counts.map((count) => count.criterionChecks));
  const allChecks = gateTotal + criterionTotal;
  const allTokens = trials.map(totalTokens);
  const avgCost = pricedMean(trials);
  const allDefects = trials.map(defectCount);
  const comparable = trials.filter(selectPassed);
  const baselineComparable = baselineTrials?.filter(selectPassed);
  const score = allChecks === 0 ? 0 : (gatePasses + criterionPasses) / allChecks;
  const result: Record<string, unknown> = {
    profileId: profile.id,
    runIds: trials.map((trial) => trial.runId),
    score,
    qualityScore: criterionTotal === 0 ? 0 : criterionPasses / criterionTotal,
    reliabilityScore: gateTotal === 0 ? 0 : gatePasses / gateTotal,
    deltaLift: baselineTrials ? score - profileScore(baselineTrials, criteria) : null,
    deltaTokens: baselineTrials ? delta(mean(comparable.map(totalTokens)), mean(baselineComparable!.map(totalTokens)), true) : null,
    deltaDefects: baselineTrials
      ? relativeDelta(mean(comparable.map(defectCount)), mean(baselineComparable!.map(defectCount)))
      : null,
    tokens: Math.round(mean(allTokens) ?? 0),
    avgCostUsd: avgCost === null ? null : avgCost ?? 0,
    deltaCostUsd: baselineTrials ? delta(pricedMean(comparable) ?? undefined, pricedMean(baselineComparable!) ?? undefined) : null,
    requests: round(mean(trials.map(toolCallCount)) ?? 0, 1),
    ...(trials[0]?.scope?.scenarioType === "code" ? {
      defects: round(mean(allDefects) ?? 0, 1),
      codeGenerationRate: trials.filter((trial) => trial.scope!.outputMetrics?.codeGenerated === true).length /
        trials.length,
    } : {}),
    select: gates.select,
    ...gates,
  };
  return result;
}

function profileScore(trials: ScopeReporterTrial[], criteria: ScopeReporterCriterion[]): number {
  return Number(profileResult(trials[0]!.profile, trials, undefined, criteria).score);
}

interface RunCheckCounts {
  gatePasses: number;
  gateChecks: number;
  criterionPasses: number;
  criterionChecks: number;
}

/**
 * The checks a run contributes to its score, read from the statuses the readout reports for it: gates that pass or
 * fail, and quality (non-prerequisite) criteria that pass or fail. Pooling these over a profile's runs gives its score.
 */
function runCheckCounts(trial: ScopeReporterTrial, criteria: ScopeReporterCriterion[]): RunCheckCounts {
  const quality = new Set(criteria
    .filter((criterion) => criterion.classification !== "prerequisite")
    .map((criterion) => criterion.name));
  const gates = Object.values(trial.scope!.gates).map((gate) => gateStatus(gate.state)).filter(isCountedGate);
  const results = trial.scope!.criteria
    .filter((criterion) => quality.has(criterion.name))
    .map((criterion) => criterionResult(criterion.state))
    .filter((result) => result !== "skipped");
  return {
    gatePasses: gates.filter((status) => status === "pass").length,
    gateChecks: gates.length,
    criterionPasses: results.filter((result) => result === "pass").length,
    criterionChecks: results.length,
  };
}

function runScore(trial: ScopeReporterTrial, criteria: ScopeReporterCriterion[]): number {
  const counts = runCheckCounts(trial, criteria);
  const checks = counts.gateChecks + counts.criterionChecks;
  return checks === 0 ? 0 : (counts.gatePasses + counts.criterionPasses) / checks;
}

function isCountedGate(status: ReturnType<typeof gateStatus>): status is "pass" | "fail" {
  return status === "pass" || status === "fail";
}

function criteriaBreakdown(
  profileId: string,
  trials: ScopeReporterTrial[],
  criteria: ScopeReporterCriterion[],
): Record<string, unknown> {
  const eligible = trials.filter(selectPassed);
  const dimensions = groupBy(criteria.filter((criterion) => criterion.classification !== "prerequisite"), (criterion) => criterion.classification);
  return {
    profileId,
    dimensions: [...dimensions.entries()].map(([name, groupedCriteria]) => {
      const perRunPassed = eligible.filter((trial) => groupedCriteria.every((criterion) => scopeCriterion(trial, criterion.name)?.state === "passed")).length;
      return {
        name,
        passRate: { passed: perRunPassed, total: eligible.length },
        criteria: groupedCriteria.map((criterion) => {
          const applicable = eligible.filter((trial) => scopeCriterion(trial, criterion.name)?.state !== "inapplicable");
          if (applicable.length === 0) return undefined;
          return {
            description: criterion.name,
            passRate: {
              passed: applicable.filter((trial) => scopeCriterion(trial, criterion.name)?.state === "passed").length,
              total: applicable.length,
            },
            evidence: applicable.map((trial) => ({
              runId: trial.runId,
              criterionName: criterion.name,
              excerpt: criterionEvidenceExcerpt(scopeCriterion(trial, criterion.name)),
            })),
          };
        }).filter((criterion) => criterion !== undefined),
      };
    }).filter((dimension) => dimension.criteria.length > 0),
  };
}

function aggregateBehaviors(trials: ScopeReporterTrial[]): unknown[] {
  const observations = trials.flatMap((trial) => trial.scope!.behaviorObservations.map((observation) => ({ trial, observation })));
  const groups = groupBy(observations, ({ observation }) => [
    observation.behavior,
    observation.category,
    observation.extensionPointSurface,
    normalizeSource(observation.sourceArtifact),
  ].join("\0"));
  return [...groups.values()].map((entries) => {
    const first = entries[0]!;
    const runIds = new Set(entries.map(({ trial }) => trial.runId));
    return {
      category: first.observation.category.toLowerCase(),
      behavior: first.observation.behavior,
      rate: { passed: runIds.size, total: trials.length },
      surface: first.observation.extensionPointSurface,
      source: normalizeSource(first.observation.sourceArtifact),
      evidence: entries.map(({ trial, observation }) => ({
        runId: trial.runId,
        ...stepFields(observation),
        excerpt: observation.evidence,
      })),
    };
  });
}

function toReadoutRun(
  trial: ScopeReporterTrial,
  labels: Map<string, string>,
  criteria: ScopeReporterCriterion[],
): Record<string, unknown> {
  return {
    id: trial.runId,
    profileId: trial.profile.id,
    name: `${trial.evalName} - ${labels.get(trial.profile.id) ?? trial.profile.name}`,
    status: trial.status === "success" ? "Done" : trial.status === "skipped" ? "Cancelled" : "Failed",
    ...(trial.trajectoryRef ? { trajectoryRef: trial.trajectoryRef } : {}),
    metadata: {
      environment: trial.profile.environment,
      graderConfig: trial.graderConfig,
      trajectory: trial.trajectoryMetadata,
      criterionEvidence: Object.fromEntries(trial.scope!.criteria.map((criterion) => [
        criterion.name,
        criterion.evidence,
      ])),
      artifacts: trial.artifactRefs,
      usage: trial.usage,
    },
    results: {
      score: runScore(trial, criteria),
      durations: { codingSeconds: trial.durationMs / 1000 },
      tokens: totalTokens(trial),
      requests: toolCallCount(trial),
      ...(trial.scope!.scenarioType === "code" ? {
        codeGenerated: trial.scope!.outputMetrics?.codeGenerated ?? false,
        defects: trial.scope!.outputMetrics?.defects ?? { rawCount: 0, rootCauses: [] },
      } : {}),
      gates: Object.fromEntries(Object.entries(trial.scope!.gates).map(([name, gate]) => [name, { status: gateStatus(gate.state) }])),
      criteriaResults: Object.fromEntries(trial.scope!.criteria.map((criterion) => [criterion.name, {
        result: criterionResult(criterion.state),
        reason: criterion.reason,
        ...criterionLocation(criterion),
      }])),
      behaviorObservations: trial.scope!.behaviorObservations.map((observation) => ({
        behavior: observation.behavior,
        category: observation.category,
        extensionPointSurface: observation.extensionPointSurface,
        sourceArtifact: observation.sourceArtifact,
        evidence: observation.evidence,
        ...stepFields(observation),
      })),
      rootCauses: trial.scope!.rootCauses.map((rootCause) => ({
        label: rootCause.label,
        section: rootCause.section,
        source: rootCause.source,
        affectedDimensions: rootCause.affectedDimensions,
        behaviorChain: rootCause.behaviorChain,
        evidence: rootCause.evidence,
        ...(rootCause.wastedSteps?.length ? { wastedSteps: rootCause.wastedSteps } : {}),
      })),
      reason: trial.error ?? trial.skipReason ?? "Evaluation completed",
    },
  };
}

function validateActionCoverage(
  readout: Record<string, any>,
  target: ScopeReporterProfile,
  targetTrials: ScopeReporterTrial[],
  criteria: ScopeReporterCriterion[],
  unused: readonly UnusedExtension[],
): void {
  const targetRunIds = new Set(targetTrials.map((trial) => trial.runId));
  for (const section of ["fix", "create", "constraints"] as const) {
    for (const action of readout.actionList[section] ?? []) {
      if (action.runs.passed > action.runs.total || action.runs.total !== targetTrials.length) {
        throw new Error(`Invalid affected-run count in ${section} action`);
      }
      for (const evidence of action.evidence ?? []) {
        if (!targetRunIds.has(evidence.runId)) throw new Error(`Action evidence is not from target profile ${target.id}`);
      }
    }
  }
  const unresolved = criteria.filter((criterion) => {
    if (criterion.classification === "prerequisite") return false;
    const eligible = targetTrials.filter(selectPassed);
    return eligible.some((trial) => scopeCriterion(trial, criterion.name)?.state !== "passed");
  });
  const actionText = JSON.stringify(readout.actionList).toLowerCase();
  for (const criterion of unresolved) {
    if (!actionText.includes(criterion.name.toLowerCase())) {
      throw new Error(`Layer 3 does not cover unresolved target criterion: ${criterion.name}`);
    }
  }
  for (const { extension } of unused) {
    if (!actionText.includes(extension.toLowerCase())) {
      throw new Error(`Layer 3 does not address unused target extension: ${extension}`);
    }
  }
}

/** A fix must target an asset the owner can change; causes in other assets belong in constraints. */
function validateFixOwnership(readout: Record<string, any>, ownedAssets: readonly string[]): void {
  if (ownedAssets.length === 0) return;
  for (const action of readout.actionList.fix ?? []) {
    if (!isOwnedAsset(String(action.fixTarget), ownedAssets)) {
      throw new Error(`Fix action targets ${action.fixTarget}, which isn't an owned asset`);
    }
  }
}

function aggregateActions(
  targetTrials: ScopeReporterTrial[],
  criteria: ScopeReporterCriterion[],
  ownedAssets: readonly string[],
  unused: readonly UnusedExtension[],
): ReadoutNarrative["actions"] {
  const unresolvedDimensions = new Set(criteria.filter((criterion) => {
    if (criterion.classification === "prerequisite") return false;
    const eligible = targetTrials.filter(selectPassed);
    return eligible.some((trial) => scopeCriterion(trial, criterion.name)?.state !== "passed");
  }).map((criterion) => criterion.classification));
  const grouped = groupBy(targetTrials.flatMap((trial) => trial.scope!.rootCauses
    .filter((rootCause) => rootCause.affectedDimensions.some((dimension) =>
      dimension === "efficiency" || unresolvedDimensions.has(dimension)))
    .map((rootCause) => ({ trial, rootCause }))), ({ rootCause }) => [
      rootCause.label,
      rootCause.section,
      normalizeSource(rootCause.source),
    ].join("\0"));
  const ranked = [...grouped.values()].map((entries) => ({
    entries,
    score: new Set(entries.map(({ trial }) => trial.runId)).size *
      new Set(entries.flatMap(({ rootCause }) => rootCause.affectedDimensions)).size,
    wasted: entries.reduce((total, { rootCause }) => total + (rootCause.wastedSteps?.length ?? 0), 0),
  })).sort((left, right) => right.score - left.score || right.wasted - left.wasted ||
    actionKey(left.entries[0]!).localeCompare(actionKey(right.entries[0]!)));
  const actions: ReadoutNarrative["actions"] = { fix: [], create: [], constraints: [] };
  ranked.forEach(({ entries, wasted }, index) => {
    const first = entries[0]!;
    const runIds = new Set(entries.map(({ trial }) => trial.runId));
    const evidence = entries.flatMap(({ trial, rootCause }) => actionEvidence(rootCause, trial));
    const runs = { passed: runIds.size, total: targetTrials.length };
    const affectedCriteria = [...new Set(entries.flatMap(({ trial, rootCause }) => criteria
      .filter((criterion) => rootCause.affectedDimensions.includes(criterion.classification as never))
      .filter((criterion) => scopeCriterion(trial, criterion.name)?.state === "failed")
      .map((criterion) => criterion.name)))];
    const wastedContext = wasted > 0 ? ` Wasted ${wasted} ${wasted === 1 ? "step" : "steps"} across ${runIds.size} ${runIds.size === 1 ? "run" : "runs"}.` : "";
    const criterionContext = `${affectedCriteria.length > 0 ? ` Affects: ${affectedCriteria.join(", ")}.` : ""}${wastedContext}`;
    const hostAssessment = first.rootCause.hostAssessment;
    if (first.rootCause.section === "create" && hostAssessment?.status !== "no-suitable-host") {
      throw new Error(
        `Create action ${first.rootCause.label} lacks an explicit no-suitable-host assessment`,
      );
    }
    const fixTarget = normalizeSource(hostAssessment?.artifact ?? first.rootCause.source);
    const ownedFix = ownedAssets.length === 0 || isOwnedAsset(fixTarget, ownedAssets);
    if (first.rootCause.section === "fix" && ownedFix) {
      actions.fix.push({
        priority: index + 1,
        rootCause: first.rootCause.label,
        runs,
        description: `${mergeText(entries.map(({ rootCause }) => rootCause.behaviorChain))}${criterionContext}`,
        fixTarget,
        ownership: "in_profile",
        evidence,
      });
    } else if (first.rootCause.section === "create") {
      actions.create.push({
        priority: index + 1,
        gap: `${normalizeSource(first.rootCause.source)}${criterionContext}`,
        runs,
        whatToBuild: mergeText(entries.map(({ rootCause }) => rootCause.behaviorChain)),
        rationale: hostAssessment!.rationale,
        evidence,
      });
    } else {
      const unowned = first.rootCause.section === "fix" ? ` Lies in ${fixTarget}, which isn't owned.` : "";
      actions.constraints.push({
        priority: index + 1,
        rootCause: first.rootCause.label,
        runs,
        description: `${mergeText(entries.map(({ rootCause }) => rootCause.behaviorChain))}${criterionContext}${unowned}`,
        affected: [...new Set(entries.flatMap(({ rootCause }) => rootCause.affectedDimensions))].join(", "),
        evidence,
      });
    }
  });
  for (const { extension, runIds } of unused) {
    const surface = extension.startsWith("mcp:") ? "server instructions and tool descriptions" : "description";
    actions.fix.push({
      priority: actions.fix.length + actions.create.length + actions.constraints.length + 1,
      rootCause: "UnusedExtension",
      runs: { passed: runIds.length, total: targetTrials.length },
      description: `The agent didn't use ${extension} in ${runIds.length} of ${targetTrials.length} target runs. Make its ${surface} match tasks like this one so agents choose it.`,
      fixTarget: `${extension} ${surface}`,
      ownership: "in_profile",
      evidence: runIds.map((runId) => ({ runId, excerpt: `No use of ${extension} in this run.` })),
    });
  }
  return actions;
}

function normalizeActionArithmetic(
  actions: ReadoutNarrative["actions"],
  targetTrials: ScopeReporterTrial[],
  criteria: ScopeReporterCriterion[],
): ReadoutNarrative["actions"] {
  const targetRunIds = new Set(targetTrials.map((trial) => trial.runId));
  const ranked = (["fix", "create", "constraints"] as const).flatMap((section) =>
    actions[section].map((value) => {
      const action = structuredClone(value) as Record<string, any>;
      const evidence = Array.isArray(action.evidence) ? action.evidence : [];
      const affected = new Set<string>();
      for (const item of evidence) {
        if (!targetRunIds.has(item.runId)) {
          throw new Error(`Action evidence is not from the selected target profile: ${String(item.runId)}`);
        }
        affected.add(item.runId);
      }
      if (affected.size === 0) throw new Error(`Every ${section} action must cite target-profile evidence`);
      action.runs = { passed: affected.size, total: targetTrials.length };
      const actionText = JSON.stringify(action).toLowerCase();
      const affectedDimensions = new Set(criteria
        .filter((criterion) => actionText.includes(criterion.name.toLowerCase()))
        .map((criterion) => criterion.classification));
      return {
        section,
        action,
        impact: affected.size * Math.max(1, affectedDimensions.size),
        citedSteps: evidence.length,
      };
    }),
  ).sort((left, right) => right.impact - left.impact || right.citedSteps - left.citedSteps ||
    JSON.stringify(left.action).localeCompare(JSON.stringify(right.action)));
  ranked.forEach((entry, index) => {
    entry.action.priority = index + 1;
  });
  return {
    fix: ranked.filter(({ section }) => section === "fix").map(({ action }) => action),
    create: ranked.filter(({ section }) => section === "create").map(({ action }) => action),
    constraints: ranked.filter(({ section }) => section === "constraints").map(({ action }) => action),
  };
}

function deterministicNarrative(
  profiles: ScopeReporterProfile[],
  profileTrials: Map<string, ScopeReporterTrial[]>,
  results: Array<Record<string, unknown>>,
  criteria: ScopeReporterCriterion[],
  target: ScopeReporterProfile,
  baseline: ScopeReporterProfile,
  labels: Map<string, string>,
  actions: ReadoutNarrative["actions"],
): ReadoutNarrative {
  const name = (profile: ScopeReporterProfile) => labels.get(profile.id) ?? profile.name;
  const resultOf = (profile: ScopeReporterProfile) => results.find((result) => result.profileId === profile.id)!;
  const baselineName = name(baseline);
  const baselineScore = Number(resultOf(baseline).score);
  const others = profiles.filter((profile) => profile.id !== baseline.id);
  const comparisons = others.map((profile) => `${name(profile)}: ${describeDelta(resultOf(profile))}`);
  const ranked = [...others].sort((left, right) => Number(resultOf(right).deltaLift) - Number(resultOf(left).deltaLift));
  const best = ranked[0];
  const bestLift = best ? Number(resultOf(best).deltaLift) : 0;
  const keyFinding = !best
    ? `${baselineName} is the baseline and the only profile, scoring ${percent(baselineScore)}.`
    : bestLift > 0
      ? `Compared with the baseline ${baselineName} (${percent(baselineScore)}), ${name(best)} lifts the score the most: ${describeDelta(resultOf(best))}.`
      : `No profile scores higher than the baseline ${baselineName} (${percent(baselineScore)}). ${comparisons.join("; ")}.`;
  const baselineRates = criterionRates(profileTrials.get(baseline.id) ?? [], criteria);
  const criteriaChanges = others.map((profile) => {
    const rates = criterionRates(profileTrials.get(profile.id) ?? [], criteria);
    const changed = (direction: 1 | -1) => [...rates.entries()]
      .filter(([criterion, rate]) => {
        const reference = baselineRates.get(criterion);
        return rate !== undefined && reference !== undefined && Math.sign(rate - reference) === direction;
      })
      .map(([criterion]) => criterion);
    const improved = changed(1);
    const regressed = changed(-1);
    return `${name(profile)} improves ${improved.length > 0 ? improved.join(", ") : "no criteria"} and regresses ${regressed.length > 0 ? regressed.join(", ") : "no criteria"}`;
  });
  const criteriaAnalysis = others.length === 0
    ? `Criterion pass rates are reported for the baseline ${baselineName} over its Select-qualified runs.`
    : `Compared with the baseline ${baselineName} on Select-qualified pass rates: ${criteriaChanges.join("; ")}.`;
  const targetComparison = target.id === baseline.id
    ? `This action list targets the baseline ${baselineName} (${percent(baselineScore)}).`
    : `This action list targets ${name(target)} and compares it with the baseline ${baselineName}: ${describeDelta(resultOf(target))}.`;
  return {
    keyFinding,
    criteriaAnalysis,
    profileNarratives: Object.fromEntries(profiles.map((profile) => [profile.id, "Behavior observations are aggregated from all runs, including Select failures."])),
    actionNarrative: `${targetComparison} No extension needed unless unresolved target criteria have evidence-backed actions.`,
    summaryNarrative: others.length === 0
      ? `${baselineName} is the baseline and scores ${percent(baselineScore)}; there is no other profile to compare with it.`
      : `Compared with the baseline ${baselineName} (${percent(baselineScore)}): ${comparisons.join("; ")}.`,
    profileVerdicts: Object.fromEntries(profiles.map((profile) => {
      const result = resultOf(profile);
      const select = result.select as { passed: number; total: number };
      const selectText = `Select ${select.passed}/${select.total}`;
      return [profile.id, profile.id === baseline.id
        ? `Baseline: ${selectText}, score ${percent(Number(result.score))}.`
        : `${selectText}, ${describeDelta(result)} vs. ${baselineName}.`];
    })),
    actions,
  };
}

/** Select-qualified pass rate of each quality criterion; undefined when no qualified run evaluated it. */
function criterionRates(trials: ScopeReporterTrial[], criteria: ScopeReporterCriterion[]): Map<string, number | undefined> {
  const eligible = trials.filter(selectPassed);
  return new Map(criteria.filter((criterion) => criterion.classification !== "prerequisite").map((criterion) => {
    const applicable = eligible.filter((trial) => scopeCriterion(trial, criterion.name)?.state !== "inapplicable");
    const passed = applicable.filter((trial) => scopeCriterion(trial, criterion.name)?.state === "passed").length;
    return [criterion.name, applicable.length === 0 ? undefined : passed / applicable.length];
  }));
}

function describeDelta(result: Record<string, unknown>): string {
  const lift = Number(result.deltaLift ?? 0) * 100;
  const parts = [`score ${percent(Number(result.score))} (${signed(round(lift, 1))} pp)`];
  const cost = result.deltaCostUsd;
  parts.push(typeof cost === "number" ? `${signed(round(cost, 4), "$")} per run` : "cost comparison unavailable");
  if (typeof result.deltaTokens === "number") parts.push(`${signed(result.deltaTokens)} tokens per run`);
  if (typeof result.deltaDefects === "number") parts.push(`${signed(round(result.deltaDefects * 100, 0))}% defects`);
  return parts.join(", ");
}

function percent(value: number): string {
  return `${round(value * 100, 1)}%`;
}

function signed(value: number, unit = ""): string {
  return `${value < 0 ? "−" : "+"}${unit}${Math.abs(value)}`;
}

function actionKey(entry: { rootCause: ScopeRootCause }): string {
  return [entry.rootCause.label, entry.rootCause.section, normalizeSource(entry.rootCause.source)].join("\0");
}

function mergeText(values: string[]): string {
  return [...new Set(values.filter(Boolean))].join(" ");
}

/** Mean USD cost, undefined for no trials, or null when any trial's model has no pricing. */
function pricedMean(trials: ScopeReporterTrial[]): number | null | undefined {
  const costs = trials.map((trial) => usageCost(trial.profile.model, trial.usage));
  if (costs.some((cost) => cost === undefined)) return null;
  return mean(costs as number[]);
}

function totalTokens(trial: ScopeReporterTrial): number {
  return trial.usage.inputTokens + trial.usage.outputTokens;
}

function defectCount(trial: ScopeReporterTrial): number {
  return trial.scope?.outputMetrics?.defects.rawCount ?? 0;
}

function toolCallCount(trial: ScopeReporterTrial): number {
  return trial.atif ? countAtifToolCalls(trial.atif) : 0;
}

function selectPassed(trial: ScopeReporterTrial): boolean {
  return trial.scope?.gates.select.state === "passed";
}

function scopeCriterion(trial: ScopeReporterTrial, name: string): ScopeCriterionResult | undefined {
  return trial.scope?.criteria.find((criterion) => criterion.name === name);
}

function criterionEvidenceExcerpt(criterion: ScopeCriterionResult | undefined): string {
  if (!criterion) return "Criterion result is missing";
  const evidence = criterion.evidence.flatMap((reference) => {
    const location = [
      reference.path,
      reference.stepId !== undefined
        ? describeAtifStep({ stepId: reference.stepId, subagentTrajectoryId: reference.subagentTrajectoryId })
        : undefined,
    ].filter(Boolean).join(", ") || undefined;
    const detail = [location, reference.description].filter(Boolean).join(": ");
    return detail ? [detail] : [];
  });
  return [criterion.reason, ...evidence].join(" | ");
}

/** The first cited workspace file (`trajectoryRef`) and the first cited trajectory step of a criterion verdict. */
function criterionLocation(criterion: ScopeCriterionResult): Record<string, unknown> {
  const path = criterion.evidence.find((reference) => reference.path)?.path;
  const step = criterion.evidence.find((reference) => reference.stepId !== undefined);
  return {
    ...(path ? { trajectoryRef: path } : {}),
    ...(step ? stepFields(step) : {}),
  };
}

function stepFields(reference: { stepId?: number | undefined; subagentTrajectoryId?: string | undefined }): Record<string, unknown> {
  return {
    ...(reference.stepId !== undefined ? { stepId: reference.stepId } : {}),
    ...(reference.subagentTrajectoryId ? { subagentTrajectoryId: reference.subagentTrajectoryId } : {}),
  };
}

// A Select-failed run counts as failing every quality criterion, so blocked criteria are "fail", not "skipped".
function criterionResult(state: ScopeCriterionResult["state"]): "pass" | "fail" | "skipped" {
  if (state === "passed") return "pass";
  if (state === "failed" || state === "prerequisite-blocked") return "fail";
  return "skipped";
}

function gateStatus(state: string): "pass" | "fail" | "na" | "skipped" {
  if (state === "passed") return "pass";
  if (state === "failed" || state === "error") return "fail";
  if (state === "inapplicable") return "na";
  return "skipped";
}

function normalizeSource(source: string): string {
  return source.trim().replaceAll("\\", "/");
}

function uniqueProfiles(trials: ScopeReporterTrial[]): ScopeReporterProfile[] {
  const profiles = new Map<string, ScopeReporterProfile>();
  for (const trial of trials) profiles.set(trial.profile.id, trial.profile);
  return [...profiles.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function groupBy<T>(values: T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const groupKey = key(value);
    groups.set(groupKey, [...(groups.get(groupKey) ?? []), value]);
  }
  return groups;
}

function mean(values: number[]): number | undefined {
  return values.length === 0 ? undefined : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function delta(value: number | undefined, baseline: number | undefined, integer = false): number | null {
  if (value == null || baseline == null) return null;
  const result = value - baseline;
  return integer ? Math.round(result) : result;
}

function relativeDelta(value: number | undefined, baseline: number | undefined): number | null {
  if (value == null || baseline == null || baseline === 0) return null;
  return (value - baseline) / baseline;
}

function round(value: number, digits: number): number {
  const multiplier = 10 ** digits;
  return Math.round(value * multiplier) / multiplier;
}

/** Cites the root cause's step, or every wasted step of an efficiency root cause. */
export function actionEvidence(rootCause: ScopeRootCause, trial: ScopeReporterTrial): Array<Record<string, unknown>> {
  const steps = rootCause.wastedSteps?.length ? rootCause.wastedSteps : [rootCause];
  return steps.map((step) => ({
    runId: trial.runId,
    ...stepFields(step),
    excerpt: rootCause.evidence,
  }));
}
