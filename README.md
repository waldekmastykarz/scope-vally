# Scope for Vally

**Measure whether your skill, MCP server, or other agent extension improves coding agents - and get evidence-backed fixes when it doesn't.**

Scope is a [Vally](https://microsoft.github.io/vally/) plugin that compares runs with and without your extension. It grades outcomes with independent judges and real Build/Test/Run checks, analyzes agent behavior, and reports quality and task cost alongside targeted recommendations. A quality tie, regression, or expensive lift is useful evidence too.

**Start here: [Measure, diagnose, and improve a counterproductive skill](docs/first-evaluation.md).** The complete walkthrough compares an intentionally flawed skill with a bare agent, inspects the evidence, and remeasures a targeted correction using local HTTP fixtures.

## Add Scope to an existing Vally eval

Requires Node.js >=22.14, Vally 0.20 or 0.21, and Copilot authentication with access to `gpt-5.6-terra`. Agent runs, judges, and synthesis use billable model requests.

1. Install in your initialized eval project:

   ```sh
   npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
   ```

2. Register both plugins in `.vally.yaml`:

   ```yaml
   plugins:
     grader:
       - "./node_modules/scope-vally"
     reporter:
       - "./node_modules/scope-vally"
   ```

   The explicit directory works around Vally's resolution of Scope's import-only package entry.

3. Set `defaults.judge_model: gpt-5.6-terra` in your eval and add a grader under the stimulus's `graders`:

   ```yaml
   - type: scope
     config:
       scenario_type: code
       criteria:
         - name: Uses built-in fetch
           classification: prerequisite
           instructions: Pass if the HTTP client uses Node's built-in fetch.
         - name: Handles failures correctly
           classification: idiomaticUse
           instructions: Pass if transient retries are bounded and permanent HTTP failures are surfaced.
   ```

   Adapt the criteria to your task. One or two `prerequisite` criteria form **Select**, which qualifies runs for comparison; keep quality requirements separate so the baseline can qualify.

4. In your experiment, name the bare variant as `baseline` and vary only the extension. Then run:

   ```sh
   export SCOPE_READOUT_MODEL=gpt-5.6-terra
   export SCOPE_READOUT_OUTPUT="$PWD/results/scope"
   npx --no-install vally experiment run experiment.yaml
   ```

   Need an experiment or Copilot setup? Use the [complete walkthrough](docs/first-evaluation.md).

## Read the evidence

Open `results/scope/readout.json` for the comparison, behavior analysis, and recommended fixes. Check `scope-readout.manifest.json` for `finalization.status: succeeded`; a zero CLI exit alone does not guarantee a completed readout. Each trial also gets `trajectory.json` (ATIF, with subagents embedded) and `grade-result.json` beside Vally's run artifacts. The readout's step citations point into that `trajectory.json`.

The [walkthrough's verification step](docs/first-evaluation.md#5-run-and-inspect-the-readout) checks completeness and validates the readout. A single trial demonstrates the pipeline, not statistical significance: measure quality and total task cost, make a targeted change, and rerun.

- [Grading and judge settings](docs/first-evaluation.md#how-a-run-is-graded)
- [Experiment options and regenerating readouts](docs/first-evaluation.md#experiment-options)
- [Readout JSON schema](references/readout.schema.json)

## Support and contributing

Report defects and request features in
[GitHub Issues](https://github.com/waldekmastykarz/scope-vally/issues). Read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Licensed under the [MIT License](LICENSE).
