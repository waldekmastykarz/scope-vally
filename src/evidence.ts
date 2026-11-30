import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Trajectory } from "@microsoft/vally";
import { atifSha256, serializeAtif, toAtif, type AtifTrajectory } from "./atif.js";
import type { ScopeEvidenceReference, ScopeUsageEvidence } from "./contract.js";

export interface PreservedTrajectoryEvidence {
  trajectoryId: string;
  /** The trial's ATIF trajectory, with subagents embedded. Judges cite its steps. */
  atif: AtifTrajectory;
  atifSha256: string;
  /** Directory holding `trajectory.json` and, when captured, `workspace.patch`. */
  directory: string;
  trajectoryPath: string;
  patch?: string;
  patchPath?: string;
  references: ScopeEvidenceReference[];
  usage: ScopeUsageEvidence;
}

export class ScopeEvidenceError extends Error {}

export async function preserveTrajectory(
  trajectory: Trajectory,
  evidenceRoot: string,
  diffBaseDir?: string,
): Promise<PreservedTrajectoryEvidence> {
  let atif: AtifTrajectory;
  try {
    atif = await toAtif(trajectory);
  } catch (error) {
    throw new ScopeEvidenceError(
      `Could not convert the trajectory to ATIF: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const directory = join(evidenceRoot, "scope", "evidence");
  await mkdir(directory, { recursive: true });
  const trajectoryPath = join(directory, "trajectory.json");
  await writeFile(trajectoryPath, serializeAtif(atif), "utf8");

  const references: ScopeEvidenceReference[] = [{
    kind: "trajectory",
    path: trajectoryPath,
    trajectoryId: trajectory.id,
    description: "ATIF trajectory",
  }];
  const patch = await resolvePatch(trajectory, diffBaseDir);
  let patchPath: string | undefined;
  if (patch !== undefined) {
    patchPath = join(directory, "workspace.patch");
    await writeFile(patchPath, patch, "utf8");
    references.push({
      kind: "diff",
      path: patchPath,
      trajectoryId: trajectory.id,
      description: "Vally-captured workspace diff",
    });
  }

  return {
    trajectoryId: trajectory.id,
    atif,
    atifSha256: atifSha256(atif),
    directory,
    trajectoryPath,
    ...(patch !== undefined ? { patch, patchPath: patchPath! } : {}),
    references,
    usage: extractUsage(trajectory),
  };
}

export interface WorkspaceEvidence {
  /** Absolute workspace root the judge reads. */
  root: string;
  /** Workspace files relative to `root`, with `/` separators, sorted. */
  files: string[];
  /** Absolute path of the index that lists `files`. */
  indexPath: string;
}

/**
 * Lists every regular file in the workspace and writes an index of them, so read-only judges, which can
 * only read files they're given, can find any file. Nothing is filtered: the agent's output can be
 * anywhere. Symlinks aren't followed, so a link can't expose files outside the workspace.
 */
export async function indexWorkspace(root: string, indexPath: string): Promise<WorkspaceEvidence> {
  const files: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join("/"));
    }
  }
  await visit(root);
  files.sort();
  const lines = await Promise.all(files.map(async (file) => `${file}\t${(await lstat(join(root, file))).size}`));
  await writeFile(
    indexPath,
    `# Every file in the workspace (${files.length}): <path relative to ${root}>\t<size in bytes>\n${lines.join("\n")}\n`,
    "utf8",
  );
  return { root, files, indexPath };
}

async function resolvePatch(trajectory: Trajectory, diffBaseDir?: string): Promise<string | undefined> {
  if (typeof trajectory.workspacePatch === "string") return trajectory.workspacePatch;
  if (typeof trajectory.diff === "string") return trajectory.diff;
  if (trajectory.workspacePatchCaptureError) {
    throw new ScopeEvidenceError(
      `Vally could not capture the workspace diff: ${trajectory.workspacePatchCaptureError}`,
    );
  }
  if (!trajectory.diffPath) return undefined;
  const path = isAbsolute(trajectory.diffPath)
    ? trajectory.diffPath
    : resolve(diffBaseDir ?? trajectory.workDir, trajectory.diffPath);
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new ScopeEvidenceError(
      `Vally diff sidecar is missing or unreadable: ${path} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function extractUsage(trajectory: Trajectory): ScopeUsageEvidence {
  const tokens = trajectory.metrics.tokenUsage;
  return {
    requests: tokens.callCount,
    promptTokens: tokens.inputTokens,
    completionTokens: tokens.outputTokens,
    cachedTokens: tokens.cacheReadTokens + tokens.cacheWriteTokens,
    ...(tokens.cost ? { cost: tokens.cost } : {}),
  };
}
