export const SCOPE_RESULT_VERSION = "3.0" as const;

export type ScopeScenarioType = "code" | "response";
export type ScopeClassification =
  | "prerequisite"
  | "idiomaticUse"
  | "dependencyCurrency"
  | "configurationCorrectness";
/** What a root cause affects: a quality criterion's classification, or efficiency for unnecessary work. */
export type ScopeAffectedDimension = Exclude<ScopeClassification, "prerequisite"> | "efficiency";

export type ScopeCheckState =
  | "passed"
  | "failed"
  | "inapplicable"
  | "prerequisite-blocked"
  | "error";

export interface ScopeEvidenceReference {
  kind: "trajectory" | "diff" | "artifact" | "workspace" | "judge";
  /** A workspace file relative to the workspace root, or an evidence file. */
  path?: string;
  trajectoryId?: string;
  /** ATIF `step_id` in the trial's ATIF trajectory. */
  stepId?: number;
  /** `trajectory_id` of the embedded subagent trajectory that contains `stepId`; absent for the root. */
  subagentTrajectoryId?: string;
  description?: string;
}

export interface ScopeCriterionResult {
  name: string;
  classification: ScopeClassification;
  state: ScopeCheckState;
  reason: string;
  evidence: ScopeEvidenceReference[];
}

export interface ScopeGateResult {
  name: "select" | "build" | "test" | "run";
  state: ScopeCheckState;
  reason: string;
  prompt?: string;
  evidence: ScopeEvidenceReference[];
  defects?: ScopeDefectSummary;
}

export interface ScopeDefectRootCause {
  category: string;
  count: number;
  description: string;
}

export interface ScopeDefectSummary {
  rawCount: number;
  rootCauses: ScopeDefectRootCause[];
}

export interface ScopeOutputMetrics {
  codeGenerated: boolean;
  defects: ScopeDefectSummary;
}

export interface ScopeBehaviorObservation {
  behavior: string;
  category: string;
  extensionPointSurface: string;
  sourceArtifact: string;
  evidence: string;
  stepId: number;
  subagentTrajectoryId?: string;
}

export interface ScopeRootCause {
  label: string;
  section: "fix" | "create" | "constraint";
  source: string;
  hostAssessment?: {
    status: "suitable" | "no-suitable-host" | "not-applicable";
    artifact?: string | undefined;
    rationale: string;
  } | undefined;
  affectedDimensions: ScopeAffectedDimension[];
  behaviorChain: string;
  evidence: string;
  stepId?: number;
  subagentTrajectoryId?: string;
  /** Every step of the unnecessary work, for an efficiency root cause. */
  wastedSteps?: Array<{ stepId: number; subagentTrajectoryId?: string }>;
}

export interface ScopeUsageEvidence {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cost?: { provider: string; unit: string; amount: number };
}

/** Token usage of the grade's read-only judges (criteria and behavior analysis), as reported by Vally's judge client. */
export interface ScopeJudgeUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ScopeError {
  stage: "capture" | "evidence" | "judge" | "infrastructure";
  message: string;
  criterion?: string;
  gate?: string;
  affectsVerdict?: boolean;
}

export interface ScopeProjection {
  passed: boolean;
  score: number;
  selectPassed: boolean;
  eligibleForComparison: boolean;
  description: string;
}

export interface ScopeResult {
  schemaVersion: typeof SCOPE_RESULT_VERSION;
  scenarioType: ScopeScenarioType;
  trajectoryId: string;
  gates: {
    select: ScopeGateResult;
    build: ScopeGateResult;
    test: ScopeGateResult;
    run: ScopeGateResult;
  };
  criteria: ScopeCriterionResult[];
  eligibleForComparison: boolean;
  behaviorObservations: ScopeBehaviorObservation[];
  rootCauses: ScopeRootCause[];
  outputMetrics?: ScopeOutputMetrics;
  usage: ScopeUsageEvidence;
  judgeUsage: ScopeJudgeUsage;
  /** SHA-256 of the serialized ATIF trajectory the judges cited, to verify copies written elsewhere. */
  atifSha256?: string;
  artifacts: ScopeEvidenceReference[];
  errors: ScopeError[];
  projection: ScopeProjection;
}
