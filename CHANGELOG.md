# Changelog

## 0.1.1 (2026-12-23)

### Features

Initial release of the Scope grader and reporter plugins for Vally.

#### Grader

- Judges one or two prerequisite criteria (Select) and then each quality criterion independently, on Vally's read-only judge client, with every finding citing a workspace file or ATIF trajectory step
- Runs Build, Test, and Run gates in isolated copies of the agent's workspace, by command detection or by a judge verifying success criteria you write in prose
- Analyzes behavior from the ATIF trajectory: how the agent discovered and used extensions, root causes of failures, and wasted work (`WrongSource`, `GuessedReference`, `TrialAndErrorDiscovery`, `RedundantWork`)
- Honors Vally's judge model, reasoning effort, timeout, and bring-your-own-key provider settings

#### Reporter

- Writes a schema-validated readout that compares every profile with the one baseline chosen in the experiment, on quality, reliability, tokens, and billed cost, with a score per run
- Suggests prioritized fixes from failed criteria, wasted work, and owned extensions agents didn't use, each citing target runs and trajectory steps
- Restricts fixes to the assets in `metadata.scope.owned`, and warns about docs agents read that aren't on the list
- Labels profiles by model and extensions, and prices runs with what Copilot billed, falling back to list prices in `references/pricing.md`
- Leaves errored runs out of the comparison with a warning instead of failing the readout
- Writes each trial's ATIF trajectory and grade next to Vally's session logs
- Reads options from `metadata.scope` in `.vally.yaml` or `SCOPE_*` environment variables
- `scope-vally readout <run-folder>` regenerates a readout from saved results without rerunning agents

#### Examples

- `ms-learn-mcp`: measure an MCP server across models
- `node-test-skill`: measure a skill
- `azure-functions-models`: find where agents fail with a technology and compare models

### Maintenance

- Updated the development dependencies and examples to Vally 0.23.0. Scope now requires Node.js 22.15.0 or later.
