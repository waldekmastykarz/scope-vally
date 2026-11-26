# Measure the Microsoft Learn MCP server

This example compares a bare agent with the same agent connected to the [Microsoft Learn MCP server](https://learn.microsoft.com/api/mcp). The agent answers a question about reading an Azure Key Vault secret with a managed identity, and Scope judges whether the answer uses the right, current Azure SDK packages and permissions.

- [eval.yaml](eval.yaml) defines the task and the Scope grader. It's a `response` scenario, so Scope judges the agent's answer and skips the Build, Test, and Run checks. The prerequisite criterion forms Select, which qualifies runs for comparison.
- [experiment.yaml](experiment.yaml) runs the eval twice. The `bare` variant, the baseline, has no MCP servers. The `with-learn-mcp` variant adds the Microsoft Learn MCP server. `vary` allows only the MCP servers to differ.
- [.vally.yaml](.vally.yaml) registers Scope's grader and reporter and sets where the readout goes and which model writes its summary.

## Run it

Requires Node.js >=22.14 and Copilot authentication with access to `gpt-6.1-terra`. Agent runs, judges, and readout synthesis use billable model requests.

```sh
npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
npx --no-install vally experiment run experiment.yaml --dry-run
npx --no-install vally experiment run experiment.yaml
```

The dry run executes no trials. It should list two plans, `bare (baseline)` and `with-learn-mcp`.

## Read the results

Open `results/scope/readout.json`. It compares `with-learn-mcp` with `bare`, shows whether the agent used the MCP server, and recommends evidence-backed fixes. Check `results/scope/scope-readout.manifest.json` for `finalization.status: succeeded`, because a zero exit code alone doesn't guarantee a readout.

One trial per variant shows how the pipeline works, but it isn't a statistically meaningful comparison. Raise `runs` in `eval.yaml` for that.
