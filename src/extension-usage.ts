import { basename } from "node:path";
import type { AtifTrajectory } from "./atif.js";
import { isOwnedAsset } from "./ownership.js";
import type { ScopeReporterProfile, ScopeReporterTrial } from "./reporter-contract.js";

/** A target extension that some target runs didn't use, with those runs' IDs. */
export interface UnusedExtension {
  extension: string;
  runIds: string[];
}

/**
 * Target extensions that the agent didn't use in at least one target run. Only extensions the experiment owner
 * can change count: owned ones, or every target extension when no ownership list is configured.
 */
export function unusedExtensions(
  target: ScopeReporterProfile,
  targetTrials: ScopeReporterTrial[],
  ownedAssets: readonly string[],
): UnusedExtension[] {
  const extensions = target.extensions.filter((extension) => ownedAssets.length === 0 || isOwnedAsset(extension, ownedAssets));
  return extensions.flatMap((extension) => {
    const runIds = targetTrials
      .filter((trial) => trial.atif && !extensionUsed(extension, trial.atif))
      .map((trial) => trial.runId);
    return runIds.length > 0 ? [{ extension, runIds }] : [];
  });
}

/** True when the trajectory, or one of its subagents, called a tool of the MCP server or activated or read the skill. */
export function extensionUsed(extension: string, atif: AtifTrajectory): boolean {
  if (extension.startsWith("mcp:")) {
    const server = extension.slice(4).toLowerCase();
    return someStep(atif, (step) => (step.tool_calls ?? []).some(({ function_name: name }) => {
      const tool = String(name).toLowerCase();
      return tool.startsWith(`${server}-`) || tool.startsWith(`${server}__`) || tool.startsWith(`mcp__${server}__`);
    }));
  }
  const skillPath = extension.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const skillName = basename(skillPath);
  return someStep(atif, (step) => {
    // atifact records a skill activation step's Vally event data under extra.vally.
    const activation = (step.extra as { vally?: { skill_activation?: { name?: unknown; path?: unknown } } } | undefined)
      ?.vally?.skill_activation;
    if (activation && (activation.name === skillName || String(activation.path ?? "").replaceAll("\\", "/").includes(skillPath))) {
      return true;
    }
    return (step.tool_calls ?? []).some((call) => JSON.stringify(call.arguments ?? {}).replaceAll("\\\\", "/").includes(skillPath));
  });
}

function someStep(atif: AtifTrajectory, predicate: (step: AtifTrajectory["steps"][number]) => boolean): boolean {
  return atif.steps.some(predicate) || (atif.subagent_trajectories ?? []).some((subagent) => someStep(subagent, predicate));
}
