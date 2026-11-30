# Measure a skill

This example compares an agent with and without a skill. The agent adds unit tests to a small Node.js module, [starter/src/slugify.js](starter/src/slugify.js). The [node-test skill](skills/node-test/SKILL.md) tells it to use Node's built-in test runner instead of installing a test framework. Scope checks whether the agent tested the module, whether it used `node:test` without adding dependencies, and whether the tests cover the edge cases.

- [eval.yaml](eval.yaml) copies the starter files into each run's workspace and defines the task and the Scope grader: one prerequisite and three quality criteria. Scope's default gates install the dependencies, run the agent's tests with `npm test`, and load the library's entry point. Each setup runs three times.
- [experiment.yaml](experiment.yaml) runs the eval in two setups: `bare`, the baseline, with no skills, and `with-skill`, with the node-test skill.
- [.vally.yaml](.vally.yaml) registers Scope and lists the skill as yours in `owned`, so suggestions target it, including when the agent doesn't use it.

To measure your own skill, replace the starter files with a project your developers work on, the prompt with a task they'd ask an agent for, the criteria with what doing it right looks like, and the skill path in `experiment.yaml` and `.vally.yaml` with yours.

## Run it

```sh
npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
npx --no-install vally experiment run experiment.yaml
```

In our runs, the six runs took about 5 minutes and cost under $1, including judges. Open `readout.json` from the folder Vally prints at the end (`Output: …`) in the [Scope readout preview](https://marketplace.visualstudio.com/items?itemName=waldek.scopeviz) VS Code extension.

In our runs, both setups passed every criterion: GPT-6.1 Terra already uses `node:test` without the skill, so the skill added cost without lift. That's a useful result too. To see whether the skill helps where it matters, try models your developers use that reach for a test framework.
