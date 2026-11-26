#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadProjectConfig } from "@microsoft/vally/config";
import { finalizeScopeReadout, MANIFEST_NAME, optionsFromEnvironment, optionsFromMetadata } from "./reporter.js";

const USAGE = `Usage: scope-vally readout <run-folder>

Rebuilds the Scope readout from the manifest saved in <run-folder>, without rerunning the experiment.
Reads metadata.scope (owned, target_profile, readout_model) from .vally.yaml in the current directory
or its parents; SCOPE_* environment variables override it.`;

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { help: { type: "boolean", short: "h" } },
  });
  const [command, runFolder] = positionals;
  if (values.help || command !== "readout" || !runFolder || positionals.length > 2) {
    process[values.help ? "stdout" : "stderr"].write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const outputDirectory = resolve(runFolder);
  const manifestPath = join(outputDirectory, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    process.stderr.write(`No ${MANIFEST_NAME} in ${outputDirectory}\n`);
    return 1;
  }
  const config = await loadProjectConfig(process.cwd());
  const options = { ...optionsFromMetadata(config.metadata), ...optionsFromEnvironment() };
  const result = await finalizeScopeReadout(manifestPath, {
    outputDirectory,
    ...(options.targetProfileId ? { targetProfileId: options.targetProfileId } : {}),
    ...(options.judgeModel ? { judgeModel: options.judgeModel } : {}),
    ...(options.owned ? { owned: options.owned } : {}),
  });
  if (result.status === "failed") {
    process.stderr.write(`Scope readout failed: ${result.error}\n`);
    return 1;
  }
  process.stdout.write(`Scope readout: ${result.readoutPath}\n`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
