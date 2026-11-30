import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PlanReporter, RunArtifacts, RunSummary, TrialResult, TrialWorkItem } from "@microsoft/vally";
import { serializeAtif, toAtif, type AtifTrajectory } from "./atif.js";
import { findFinalTrialDirectories } from "./trial-output.js";

/** Writes each trial's ATIF trajectory, with subagents embedded, as `trajectory.json` in its trial directory. */
export class AtifTrajectoryReporter implements PlanReporter {
  private readonly pending = new Map<string, AtifTrajectory>();

  async onTrialResult(event: { item: TrialWorkItem; result: TrialResult }): Promise<void> {
    if (!event.result.trajectory) return;
    this.pending.set(event.item.id, await toAtif(event.result.trajectory));
  }

  async onRunComplete(_summary: RunSummary, artifacts: RunArtifacts): Promise<void> {
    if (!artifacts.sessionLogsDir || this.pending.size === 0) return;

    const directories = await findFinalTrialDirectories(artifacts.sessionLogsDir);
    for (const [itemId, atif] of this.pending) {
      const outputDirectory = directories.get(itemId);
      if (!outputDirectory) continue;
      const path = join(outputDirectory, "trajectory.json");
      await writeFile(`${path}.pending`, serializeAtif(atif), "utf8");
      await rename(`${path}.pending`, path);
    }
  }
}
