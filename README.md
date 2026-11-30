# Scope for Vally

**Find out where coding agents fail with your technology, whether your skills, MCP servers, and docs help, and what to fix.**

Developers judge your technology by what their coding agent builds with it, and a change that sounds agent-friendly can just as easily make agents worse or more expensive. [Developer Agent Experience (DevAX)](https://aka.ms/agent-experience) is the practice of measuring that instead of guessing.

Scope for Vally is a grader and reporter plugin for [Vally](https://microsoft.github.io/vally/) experiments. You give an agent a task developers ask for, describe what a correct result looks like, and run it in several setups, such as with and without your extension, or on different models. Scope then:

- **Grades every run:** independent judges check your criteria, the agent's project has to build, pass its tests, and run, and behavior analysis reads the agent's trajectory to see what it used and what work it wasted.
- **Compares each setup with a baseline** on quality and billed cost, so you can tell [lift](https://microsoft.github.io/agent-experience/glossary/#lift) from [drag](https://microsoft.github.io/agent-experience/glossary/#drag) and [expensive lift](https://microsoft.github.io/agent-experience/glossary/#expensive-lift).
- **Suggests what to fix** in the docs, skills, and MCP servers you own, from failed criteria, wasted work, and extensions agents didn't use, each citing the runs and agent steps behind it.

For example, from one run of [examples/ms-learn-mcp](examples/ms-learn-mcp), where an agent builds an Entra-secured Node.js API with and without the Microsoft Learn MCP server:

| Setup | Quality | Cost per run |
| --- | --- | --- |
| Claude Sonnet 5.5 (baseline) | 89% | $0.119 |
| Claude Sonnet 5.5 + microsoft-learn MCP | 100% | $0.101 |

## Try it

You need Node.js 22.14 or later and a GitHub Copilot subscription. Agent runs, judges, and the readout use billable Copilot requests. In our runs, an example took 5 to 15 minutes and cost about $1 to $4, most of it for the judges.

1. Copy an example from [examples](examples), for instance [ms-learn-mcp](examples/ms-learn-mcp), into an empty folder, and install Vally and Scope there:

   ```sh
   npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
   ```

2. Sign in to Copilot with `npx @github/copilot login`. For automation, set `COPILOT_GITHUB_TOKEN` to a fine-grained token with the **Copilot Requests** permission instead.

3. Run the experiment:

   ```sh
   npx --no-install vally experiment run experiment.yaml
   ```

4. Open `readout.json` from the folder Vally prints at the end (`Output: …`) in the [Scope readout preview](https://marketplace.visualstudio.com/items?itemName=waldek.scopeviz) VS Code extension.

## Evaluate your technology

Start from the [example](examples) closest to your question:

| Your question | Example | What the setups differ in |
| --- | --- | --- |
| Where do agents fail with my technology, and which model gets it right? | [azure-functions-models](examples/azure-functions-models) | Models, with no extensions |
| Does my skill help agents? | [node-test-skill](examples/node-test-skill) | A skill, or none |
| Does my MCP server help agents? | [ms-learn-mcp](examples/ms-learn-mcp) | An MCP server, or none |

Then make it yours:

1. **The task** (`prompt` in `eval.yaml`): a request a developer would actually give an agent, worded the way they would. Don't mention your extension; whether the agent finds it is part of what you measure.
2. **What a correct result looks like** (`criteria`): one or two `prerequisite` criteria for the minimum that meets the developer's expectations, and quality criteria for what doing it right with your technology means. For a project, add `gates` prompts that say how to build and run it.
3. **The setups** (`experiment.yaml`): a baseline, such as the setup most developers use, and the setups you want to compare with it. Vary only what you're measuring.
4. **What you own** (`metadata.scope.owned` in `.vally.yaml`): your skills, MCP servers as `mcp:<name>`, and URL prefixes of your docs, so suggestions target what you can change.

Use three or more runs per setup: agents vary from run to run, and suggestions are ranked by how many runs share a cause.

## Read the results

In the readout, start with the scorecard: did any setup beat the baseline, and at what cost? Then work down the action list. Each suggestion names what to change, how many runs it affected, and the agent steps that show the problem; open the run's `trajectory.json` in [ATIF Preview](https://marketplace.visualstudio.com/items?itemName=waldek.atif-visualizer) to see them. Make a change, run the experiment again, and compare.

A tie or a regression is a useful result too: it tells you a change isn't worth shipping.

## Learn the method

The [AX Practitioner Playbook](https://microsoft.github.io/agent-experience/playbook/) explains how to [design scenarios](https://microsoft.github.io/agent-experience/playbook/designing-scenarios/), [write criteria](https://microsoft.github.io/agent-experience/playbook/writing-evaluation-criteria/), [choose agent profiles](https://microsoft.github.io/agent-experience/playbook/choosing-agent-profiles/), [interpret the readout](https://microsoft.github.io/agent-experience/playbook/interpreting-the-readout/), and [turn findings into improvements](https://microsoft.github.io/agent-experience/playbook/turning-findings-into-improvements/). Install the [AX Practitioner skill](https://aka.ms/ax-playbook/skill) to ask it questions from your coding agent, or to review your eval against its [quality checklist](https://microsoft.github.io/agent-experience/playbook/appendix-a-quality-checklist/). For evals and experiments themselves, see the [Vally docs](https://microsoft.github.io/vally/).

## Reference

Requires Vally 0.20 or 0.21. Register Scope in `.vally.yaml`, and add a `scope` grader to each stimulus in the eval, with `defaults.judge_model` set:

```yaml
plugins:
  grader: ["scope-vally"]
  reporter: ["scope-vally"]
```

### Grader options

Options of the `scope` grader's `config`:

| Option | Required | Description |
| --- | --- | --- |
| `scenario_type` | Yes | `code` when the agent builds a project, which runs the Build, Test, and Run gates. `response` when the answer is the agent's response; the gates are then inapplicable. |
| `criteria` | Yes | The criteria the judges check. Each has a `name`, a `classification`, and `instructions` that say what passes. |
| `criteria_instructions` | No | Context shared by every criterion judge, such as what the task requires. |
| `gates.build.prompt`, `gates.run.prompt` | No | Success criteria for the Build or Run gate, in prose. A judge works out and runs the commands for the project the agent built. |
| `behavior.enabled` | No | Set to `false` to skip behavior analysis. Defaults to `true`. |
| `model`, `reasoning_effort` | No | Judge model and reasoning effort for this grader. Vally fills them in from `defaults.judge_model` and `defaults.judge_reasoning_effort`. |

Criterion classifications:

| Classification | Use for |
| --- | --- |
| `prerequisite` | One or two criteria for the absolute minimum the agent must do to meet the user's expectations (**Select**), such as upgrading to the .NET version the user asked for, or building the web app in JavaScript when asked. A run that fails Select missed the point of the task, so it isn't judged further and counts as failing every quality criterion. |
| `idiomaticUse` | Whether the solution follows the current, recommended way to do the task. |
| `dependencyCurrency` | Whether the solution uses current, maintained packages and APIs. |
| `configurationCorrectness` | Whether settings, secrets, and environment are handled correctly. |

#### How a run is graded

1. **Select:** the prerequisite criteria. When a run fails Select, its quality criteria are recorded as `prerequisite-blocked`.
2. **Build → Test → Run:** each gate runs in a copy of the agent's workspace, and only if the previous one passed. Run also requires Test to pass or be inapplicable.
   - **Build** is verified by a judge session against `gates.build.prompt`, or, when unset, against default criteria: install the dependencies, then run the build step if there is one. The judge can run shell commands and read files but not edit them, and it's told not to modify the project.
   - **Test** applies only when the agent wrote tests. Scope runs the project's test command, which it detects from `package.json`, `*.csproj`, `pom.xml`, `go.mod`, or `pyproject.toml`, for example `npm test`.
   - **Run** is verified by a judge session when you set `gates.run.prompt`. Without it, Scope runs the detected start command, such as `npm start`, and passes when it exits with code 0 within 5 seconds. That suits scripts and CLIs but not servers, so give servers a prompt, such as "Start the API with npm start. Pass if GET /health returns 200."
3. **Quality criteria:** each criterion gets its own judge session, with up to three attempts.
4. **Behavior analysis:** a judge reads the trajectory to classify how the agent discovered, invoked, and used extensions, and to find root causes of failures and wasted work: sources that didn't help (`WrongSource`), guessed URLs, paths, or commands (`GuessedReference`), probing for options or tools (`TrialAndErrorDiscovery`), and repeated work (`RedundantWork`). If it fails, the grade keeps its verdict and adds a `scope/behavior` error.

Criterion and behavior judges use Vally's read-only judge client: they can read the trial's ATIF trajectory, the workspace diff, and every file in the final workspace, with no shell, write, or network access. Every finding cites a workspace file or a trajectory step, and a citation that doesn't resolve is sent back to the judge to correct.

#### Judge settings

Scope's judges follow Vally's judge settings in the eval's `defaults`:

| Setting | Effect on Scope |
| --- | --- |
| `judge_model` | Model for every Scope judge, unless the grader sets `model`. |
| `judge_reasoning_effort` | Reasoning effort for those judges, unless the grader sets `reasoning_effort`. |
| `judge_timeout` | Timeout for each judge turn. When unset: 5 minutes per criterion and prompted gate, 10 minutes for behavior analysis. |
| `judge_provider` | Bring-your-own-key provider for Scope's judges. Readout synthesis doesn't use it. |
| `scoring.timeout` | Total grading time per stimulus. A Scope grade runs several judges and real gate commands, so allow enough time. |

### Readout options

Set these under `metadata.scope` in `.vally.yaml`, or with environment variables, which take precedence. An unknown or invalid key fails the readout, and the manifest records why.

| `metadata.scope` key | Variable | Description |
| --- | --- | --- |
| `readout_model` | `SCOPE_READOUT_MODEL` | Model that writes the readout's findings and suggestions. Defaults to `claude-opus-5.5`. |
| `owned` | — | Assets you can change: skill paths, MCP servers as `mcp:<server name>`, and URL prefixes of docs you maintain. Docs don't need to be in any variant. |
| `target_profile` | `SCOPE_TARGET_PROFILE` | The variant to suggest improvements for, by variant name. Required when more than one variant differs from the baseline. |
| `baseline_variant` | `SCOPE_BASELINE_VARIANT` | Overrides the experiment's `baseline`. |
| `readout_output` | `SCOPE_READOUT_OUTPUT` | Directory for the readout. Defaults to Vally's run output folder. |

**Ownership:** with `owned` set, suggested fixes only target owned assets or locations inside them, such as a page under an owned URL prefix. A cause in anything else, such as a third-party library's docs, becomes a constraint that names it. Scope also warns about docs the agents read that aren't on the list, so you can add the ones you own. Without `owned`, fixes can target any artifact.

### Readout files and contents

Scope writes `readout.json` and `scope-readout.manifest.json` to the run's output folder (Vally prints it as `Output: …`). Check the manifest's `finalization.status`: a zero exit code from Vally doesn't guarantee a readout. Warnings, such as unpriced models, print as `Scope: …` lines and are recorded in `finalization.warnings`. A run that errored, for example because a Copilot session disconnected, is left out of the comparison with a warning, so a profile can be compared on fewer runs than planned; the readout fails only when a profile has no graded run. Each trial's folder also gets `trajectory.json`, the ATIF trajectory that citations point into, and `grade-result.json`.

The readout has:

- **Scorecard:** for each variant, Select pass rate, score, lift over the baseline, gate pass rates, tokens, and cost. Variants are labeled by model and extensions, such as `Claude Sonnet 5.5 + microsoft-learn MCP`.
- **Behavior analysis:** how each variant's agent discovered and used extensions.
- **Action list:** a summary and prioritized `fix`, `create`, and `constraints` items for the target variant. Suggestions come from:
  - **Failed criteria**, traced to their root cause.
  - **Wasted work**, even in runs that pass every criterion, citing every wasted step.
  - **Unused extensions:** an owned MCP server whose tools the agent never called, or a skill it never activated or read, gets a fix to its instructions or descriptions, unless the readout explains why it isn't relevant to the task.

**Cost** is what Copilot billed for each request, including discounts such as the one for `model: auto`. Requests without a billed cost use the list prices in [pricing.md](references/pricing.md). `metadata.costSource` says which: `billed`, `list`, or `mixed`.

See the [readout schema](references/readout.schema.json) for the full format. To view a readout, install the [Scope readout preview](https://marketplace.visualstudio.com/items?itemName=waldek.scopeviz) VS Code extension; to step through a trial's `trajectory.json`, install [ATIF Preview](https://marketplace.visualstudio.com/items?itemName=waldek.atif-visualizer).

### Regenerate a readout

After changing `owned`, `target_profile`, or `readout_model`, rebuild the readout from the saved results without rerunning the agents. Run this from the folder with `.vally.yaml`:

```sh
npx scope-vally readout vally-experiment-results/<timestamp>
```

It replaces `readout.json` and the warnings in that folder, and exits with `1` if the readout fails. To rebuild the manifest from Vally's `results.jsonl` first, for example after an interrupted run, use `finalizeScopeReadoutFromJsonl` from the `scope-vally` package.

## Support and contributing

Report defects and request features in
[GitHub Issues](https://github.com/waldekmastykarz/scope-vally/issues). Read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Licensed under the [MIT License](LICENSE).
