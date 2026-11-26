import { createHash } from "node:crypto";
import type { Trajectory } from "@microsoft/vally";
import { convert, type Trajectory as AtifTrajectory } from "atifact";

export type { AtifTrajectory };

/** A cited ATIF step: the root trajectory's step, or a step of an embedded subagent trajectory. */
export interface AtifStepReference {
  stepId: number;
  subagentTrajectoryId?: string | undefined;
}

/**
 * Converts a Vally trajectory to one ATIF document with subagents embedded in `subagent_trajectories`.
 * The grader and the reporters must all use this function: the conversion is deterministic, so every
 * copy is identical and step citations resolve in the trajectory the readout links to.
 */
export async function toAtif(trajectory: Trajectory): Promise<AtifTrajectory> {
  // atifact copies every other top-level field into extra.vally. Vally rewrites or strips host-specific and
  // grading-time fields (workDir, diff, workspacePatch, artifactDir, ...) between grading and reporting,
  // so convert only the fields that describe the agent run, and every copy stays identical.
  const run = {
    id: trajectory.id,
    stimulus: trajectory.stimulus,
    events: trajectory.events,
    metrics: trajectory.metrics,
    output: trajectory.output,
    metadata: trajectory.metadata,
    workDir: "",
    ...(trajectory.endReason ? { endReason: trajectory.endReason } : {}),
  };
  const { trajectory: root, subagentTrajectories } = await convert(JSON.stringify(run), {
    format: "vally-json",
    sourceName: trajectory.id,
  });
  if (subagentTrajectories && subagentTrajectories.size > 0) {
    root.subagent_trajectories = [...subagentTrajectories.values()];
  }
  return root;
}

export function serializeAtif(atif: AtifTrajectory): string {
  return `${JSON.stringify(atif, null, 2)}\n`;
}

export function atifSha256(atif: AtifTrajectory): string {
  return createHash("sha256").update(serializeAtif(atif)).digest("hex");
}

export function hasAtifStep(atif: AtifTrajectory, reference: AtifStepReference): boolean {
  const trajectory = reference.subagentTrajectoryId === undefined
    ? atif
    : atif.subagent_trajectories?.find((subagent) => subagent.trajectory_id === reference.subagentTrajectoryId);
  return trajectory?.steps.some((step) => step.step_id === reference.stepId) ?? false;
}

export function describeAtifStep(reference: AtifStepReference): string {
  return reference.subagentTrajectoryId === undefined
    ? `step ${reference.stepId}`
    : `subagent ${reference.subagentTrajectoryId} step ${reference.stepId}`;
}

/** Counts tool calls in the root trajectory and every embedded subagent trajectory. */
export function countAtifToolCalls(atif: AtifTrajectory): number {
  const own = atif.steps.reduce((total, step) => total + (step.tool_calls?.length ?? 0), 0);
  return own + (atif.subagent_trajectories ?? []).reduce((total, subagent) => total + countAtifToolCalls(subagent), 0);
}
