import { basename } from "node:path";
import { modelDisplayName } from "./pricing.js";
import type { ScopeReporterProfile, ScopeReporterTrial } from "./reporter-contract.js";

/**
 * Human-friendly profile labels for readouts, such as `Claude Sonnet 5.5 + microsoft-learn MCP` or
 * `Auto (GPT-6.1 Terra)`, instead of variant names like `model=auto,mcp=bare`. A label shared by several
 * profiles gets the variant name appended so labels stay unique.
 */
export function profileLabels(profiles: ScopeReporterProfile[], trials: ScopeReporterTrial[]): Map<string, string> {
  const labels = new Map(profiles.map((profile) => [profile.id, deriveLabel(profile, trials)]));
  const counts = new Map<string, number>();
  for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const profile of profiles) {
    const label = labels.get(profile.id)!;
    if (counts.get(label)! > 1) labels.set(profile.id, `${label} (${profile.name})`);
  }
  return labels;
}

function deriveLabel(profile: ScopeReporterProfile, trials: ScopeReporterTrial[]): string {
  const extensions = profile.extensions.map((extension) => extension.startsWith("mcp:")
    ? `${extension.slice(4)} MCP`
    : `${basename(stripTrailingSeparators(extension))} skill`);
  return [modelLabel(profile, trials), ...extensions].join(" + ");
}

function stripTrailingSeparators(value: string): string {
  let end = value.length;
  while (end > 0 && (value[end - 1] === "/" || value[end - 1] === "\\")) end--;
  return value.slice(0, end);
}

/** A router such as `auto` reports the model it chose as `auto [gpt-6.1-terra]`; the label names both. */
function modelLabel(profile: ScopeReporterProfile, trials: ScopeReporterTrial[]): string {
  const routed = new Set<string>();
  for (const trial of trials) {
    if (trial.profile.id !== profile.id) continue;
    const displayName = String(trial.trajectoryMetadata.modelDisplayName ?? "");
    const value = displayName.slice(0, displayName.trimEnd().length);
    const lineStart = Math.max(
      value.lastIndexOf("\n"),
      value.lastIndexOf("\r"),
      value.lastIndexOf("\u2028"),
      value.lastIndexOf("\u2029"),
    ) + 1;
    const line = value.slice(lineStart);
    const open = line.indexOf("[");
    const close = line.lastIndexOf("]");
    if (open !== -1 && close > open + 1) {
      const routedModel = line.slice(open + 1, close);
      if (routedModel !== profile.model) routed.add(displayModel(routedModel));
    }
  }
  const model = displayModel(profile.model);
  return routed.size > 0 ? `${model} (${[...routed].sort().join(", ")})` : model;
}

function displayModel(model: string): string {
  return modelDisplayName(model) ?? `${model.charAt(0).toUpperCase()}${model.slice(1)}`;
}
