# Find where agents fail with your technology, and compare models

This example asks agents on three models to create an HTTP-triggered Azure Function in JavaScript, with no skills or MCP servers. It answers two questions a technology owner has before building anything: where do agents get our technology wrong today, and which model gets it right? Scope checks whether the result uses the current v4 programming model, the current `@azure/functions` package, and a host and runtime configuration that match them.

- [eval.yaml](eval.yaml) defines the task and the Scope grader: one prerequisite and three quality criteria. Prompted gates install the dependencies and, because Azure Functions Core Tools aren't needed, check that the function code loads. Each model runs three times.
- [experiment.yaml](experiment.yaml) uses a matrix of models: `claude-sonnet-5.5`, the baseline, `gpt-6.1-terra`, and `auto`, which lets Copilot pick the model.
- [.vally.yaml](.vally.yaml) lists the Azure Functions docs on Microsoft Learn as yours in `owned`, so suggestions target the docs agents read. `target_profile` picks the baseline model's runs for suggestions, because that's what most developers would get. Scope also warns about other docs the agents read, which shows where they look for guidance.

To evaluate your own technology, replace the prompt with a task developers ask agents for, the criteria with what correct use of your technology looks like, the models with the ones your developers use, and the URL prefix in `owned` with your docs.

## Run it

```sh
npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
npx --no-install vally experiment run experiment.yaml
```

In our runs, the nine runs took about 6 minutes and cost about $2, including judges. Open `readout.json` from the folder Vally prints at the end (`Output: …`) in the [Scope readout preview](https://marketplace.visualstudio.com/items?itemName=waldek.scopeviz) VS Code extension.

In our runs, all three models passed every criterion, but at different costs per run: Claude Sonnet 5.5 $0.08, GPT-6.1 Terra $0.03, and Auto, which picked GPT-6.1 Terra, $0.02. For this task, developers get the same result for a quarter of the cost on the cheaper models, and the docs don't need a fix. Make the task harder, or closer to what your developers struggle with, to find where agents fail.
