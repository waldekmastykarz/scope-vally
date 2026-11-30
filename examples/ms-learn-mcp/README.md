# Measure the Microsoft Learn MCP server

This example compares an agent with and without the [Microsoft Learn MCP server](https://learn.microsoft.com/api/mcp). The agent builds a minimal Node.js web API secured with Microsoft Entra ID that callers from any tenant can use, with separate endpoints for delegated and app-only tokens. Scope checks whether the project builds and starts, and whether it follows current Entra guidance on token validation, multitenant issuers, scopes and app roles, error responses, and maintained libraries.

- [eval.yaml](eval.yaml) defines the task and the Scope grader. It's a `code` scenario with one prerequisite, five quality criteria, and prompted Build and Run gates: Build runs `npm install` and any build script, and Run starts the API with placeholder Entra settings and checks `/health` and that both protected endpoints reject a request without a token. Each variant runs three times.
- [experiment.yaml](experiment.yaml) uses a matrix of models and MCP servers. With one model, `claude-sonnet-5.5`, it produces two variants: `model=claude-sonnet-5.5,mcp=bare`, the baseline, and `model=claude-sonnet-5.5,mcp=with-learn-mcp`. Add models to `values` to compare them too.
- [.vally.yaml](.vally.yaml) registers Scope's grader and reporter, sets the model that writes the readout, lists the assets you own (the MCP server and Microsoft Learn docs) so suggestions target only them, and names the variant to suggest improvements for.

The prompt doesn't tell the agent to use the MCP server, because the bare variant doesn't have one and a developer wouldn't name a tool in a request like this. It asks for the latest auth best practices, which gives the agent a reason to check current documentation. Whether the agent finds and uses the server is part of what Scope measures.

## Run it

Requires Node.js >=22.14 and Copilot authentication with access to `claude-sonnet-5.5` and `gpt-6.1-terra`, which judges the runs and writes the readout. In our runs, the six trials took about 15 minutes and cost up to about $3.50: $0.70 for the agents, and the rest for judges and the readout.

```sh
npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
npx --no-install vally experiment run experiment.yaml --dry-run
npx --no-install vally experiment run experiment.yaml
```

The dry run executes no trials. It should list the two variants, with the bare one marked as the baseline.

If you add models to the matrix, keep `target_profile` in `.vally.yaml` pointing at a variant that exists, or the readout fails.

## Read the results

Each run writes its output to a new timestamped folder under `vally-experiment-results/`, which Vally prints at the end of the run (`Output: …`). Open `readout.json` in that folder, for example in the [ScopeViz](https://github.com/waldekmastykarz/vsc-scopeviz) VS Code extension. It compares the variants on gates, quality, and cost, shows whether the agent discovered and used the MCP server, and suggests improvements to the server and the Learn docs. Check `scope-readout.manifest.json` next to it for `finalization.status: succeeded`, because a zero exit code alone doesn't guarantee a readout.

If Scope warns that agents read sources outside `metadata.scope.owned`, add the ones you own to `.vally.yaml` and regenerate the readout without rerunning the agents:

```sh
npx --no-install scope-vally readout vally-experiment-results/<timestamp>
```
