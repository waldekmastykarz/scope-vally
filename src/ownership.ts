import type { AtifTrajectory } from "./atif.js";
import type { ScopeReporterManifest } from "./reporter-contract.js";

/** The configured ownership list, normalized; empty when the experiment doesn't restrict recommendations to owned assets. */
export function ownedAssetList(owned: readonly string[] | undefined): string[] {
  return (owned ?? []).map((asset) => asset.trim()).filter((asset) => asset.length > 0);
}

/** True when `value` is an owned asset or lies inside one, such as a file in an owned skill or a page under an owned URL. */
export function isOwnedAsset(value: string, owned: readonly string[]): boolean {
  const normalized = normalizeAsset(value);
  return owned.some((asset) => {
    const prefix = normalizeAsset(asset);
    let start = normalized.startsWith(prefix) ? 0 : -1;
    // Vally resolves skill paths to absolute ones, so a relative owned path also matches inside an absolute path.
    if (start < 0 && isRelativePath(prefix) && normalized.startsWith("/")) {
      const index = normalized.indexOf(`/${prefix}`);
      if (index >= 0) start = index + 1;
    }
    if (start < 0) return false;
    const rest = normalized.slice(start + prefix.length);
    return rest === "" || prefix.endsWith("/") || /^[/:.?#\s(]/.test(rest);
  });
}

function isRelativePath(asset: string): boolean {
  return !asset.startsWith("/") && !/^[a-z]+:/i.test(asset) && !/^[^/]+\.[a-z]{2,}(\/|$)/i.test(asset);
}

function normalizeAsset(value: string): string {
  const trimmed = value.trim().replaceAll("\\", "/");
  const url = /^https?:\/\//i.test(trimmed) ? trimmed.replace(/^https?:\/\//i, "") : undefined;
  if (url !== undefined) {
    const slash = url.indexOf("/");
    return slash === -1 ? url.toLowerCase() : `${url.slice(0, slash).toLowerCase()}${url.slice(slash)}`;
  }
  return trimmed.replace(/^\.\//, "");
}

const URL_ARGUMENT = /^(url|uri|href)$/i;
const LOOPBACK_HOST = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$|\.localhost$/i;

/**
 * URLs the agent read through tools in the trajectory and its embedded subagents, such as `web_fetch` or an MCP
 * docs fetch. Only `url`-style arguments count, so URLs inside code the agent wrote or shell commands it ran don't.
 */
export function fetchedUrls(atif: AtifTrajectory): string[] {
  const urls = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        if (typeof entry === "string" && URL_ARGUMENT.test(key)) addUrl(entry);
        else visit(entry);
      }
    }
  };
  const addUrl = (candidate: string): void => {
    if (!/^https?:\/\//i.test(candidate)) return;
    try {
      if (!LOOPBACK_HOST.test(new URL(candidate).hostname)) urls.add(candidate);
    } catch {
      // Not a fetchable URL.
    }
  };
  const walk = (trajectory: AtifTrajectory): void => {
    for (const step of trajectory.steps) {
      for (const call of step.tool_calls ?? []) visit(call.arguments);
    }
    trajectory.subagent_trajectories?.forEach(walk);
  };
  walk(atif);
  return [...urls];
}

/** Groups a URL by host and up to the first three path segments, for example `learn.microsoft.com/en-us/entra/identity-platform`. */
function urlPrefix(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean).slice(0, 3);
    return [parsed.host.toLowerCase(), ...segments].join("/");
  } catch {
    return url;
  }
}

const MAX_LISTED_PREFIXES = 10;

/**
 * A warning that lists unowned URL prefixes the agents fetched, so the experiment owner can complete the
 * ownership list. Returns undefined when no ownership list is configured or every fetched URL is owned.
 */
export function unownedSourcesWarning(manifest: ScopeReporterManifest, owned: readonly string[] | undefined): string | undefined {
  if (!owned || owned.length === 0) return undefined;
  const runsByPrefix = new Map<string, Set<string>>();
  for (const trial of manifest.trials) {
    if (!trial.atif) continue;
    for (const url of fetchedUrls(trial.atif)) {
      if (isOwnedAsset(url, owned)) continue;
      const prefix = urlPrefix(url);
      runsByPrefix.set(prefix, (runsByPrefix.get(prefix) ?? new Set()).add(trial.runId));
    }
  }
  if (runsByPrefix.size === 0) return undefined;
  const ranked = [...runsByPrefix].sort((left, right) => right[1].size - left[1].size || left[0].localeCompare(right[0]));
  const listed = ranked.slice(0, MAX_LISTED_PREFIXES)
    .map(([prefix, runs]) => `${prefix} (${runs.size} ${runs.size === 1 ? "run" : "runs"})`);
  const more = ranked.length > MAX_LISTED_PREFIXES ? `, and ${ranked.length - MAX_LISTED_PREFIXES} more` : "";
  return `Agents fetched sources outside metadata.scope.owned: ${listed.join(", ")}${more}. Add the ones you own so recommendations can target them.`;
}
