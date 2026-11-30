# Examples

Each folder is a complete, runnable Scope experiment for one common question. Copy the one closest to yours and adapt it.

| Question | Example | Setups |
| --- | --- | --- |
| Where do agents fail with my technology, and which model gets it right? | [azure-functions-models](azure-functions-models) | Several models, no extensions |
| Does my skill help agents? | [node-test-skill](node-test-skill) | A skill, or none |
| Does my MCP server help agents? | [ms-learn-mcp](ms-learn-mcp) | An MCP server, or none, crossed with models |

Every example has the same files:

- `.vally.yaml` registers the Scope plugins and sets the readout options, such as the assets you own.
- `eval.yaml` defines the task the agent gets and the Scope grader: criteria for a correct result, and gates for building and running it.
- `experiment.yaml` defines the setups to compare and which one is the baseline.

Run one with `npx --no-install vally experiment run experiment.yaml` from its folder. See the [main README](../README.md) for requirements, how to adapt an example, and every option.
