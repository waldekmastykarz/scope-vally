# Measure the Microsoft Learn MCP server

This example compares a bare agent with the same agent connected to the [Microsoft Learn MCP server](https://learn.microsoft.com/api/mcp). The agent builds a minimal Node.js web API secured with Microsoft Entra ID, and Scope checks whether the result builds, passes its tests, and starts, and whether it follows current Entra guidance. Agents often reach for `passport-azure-ad` from their training data, but it was deprecated and archived in 2023; current documentation is where the agent can learn that.

- [eval.yaml](eval.yaml) defines the task and the Scope grader. It's a `code` scenario, so Scope runs the gates after the prerequisite criterion passes:
  - **Build:** `npm install`, then `npm run build` if the project defines it.
  - **Test:** `npm test`, when the agent wrote tests. Otherwise Test is inapplicable.
  - **Run:** `npm start` with placeholder Entra settings, then checks that `/health` returns 200 and `/api/hello` rejects a request without a token.
- [experiment.yaml](experiment.yaml) runs the eval twice. The `bare` variant, the baseline, has no MCP servers. The `with-learn-mcp` variant adds the Microsoft Learn MCP server. `vary` allows only the MCP servers to differ.
- [.vally.yaml](.vally.yaml) registers Scope's grader and reporter, sets which model writes the readout's summary, and lists the assets you own, the MCP server and Microsoft Learn, so the readout recommends fixes only for them.

The prompt doesn't tell the agent to use the MCP server, because the bare variant doesn't have one and a developer wouldn't name a tool in a request like this. It asks for the latest auth best practices, which gives the agent a reason to check current documentation. Whether the agent finds and uses the server is part of what Scope measures: its behavior analysis reports Discovery and Invocation for each run.

## Run it

Requires Node.js >=22.14 and Copilot authentication with access to `gpt-6.1-terra`. Agent runs, judges, and readout synthesis use billable model requests.

```sh
npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
npx --no-install vally experiment run experiment.yaml --dry-run
npx --no-install vally experiment run experiment.yaml
```

The dry run executes no trials. It should list two plans, `bare (baseline)` and `with-learn-mcp`.

## Read the results

Each run writes its output to a new timestamped folder under `vally-experiment-results/`, which Vally prints at the end of the run (`Output: …`). Open `readout.json` in that folder. It compares `with-learn-mcp` with `bare` on gates, quality, and cost, shows whether the agent discovered and used the MCP server, and recommends evidence-backed fixes. Check `scope-readout.manifest.json` next to it for `finalization.status: succeeded`, because a zero exit code alone doesn't guarantee a readout.

If Scope warns that agents read sources outside `metadata.scope.owned`, add the ones you own to `.vally.yaml` and regenerate the readout without rerunning the agents:

```sh
npx --no-install scope-vally readout vally-experiment-results/<timestamp>
```

One trial per variant shows how the pipeline works, but it isn't a statistically meaningful comparison. Raise `runs` in `eval.yaml` for that.
