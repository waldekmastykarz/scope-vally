# Measure, diagnose, and improve a counterproductive skill

[Back to Scope for Vally](../README.md)

This teaching example starts with an **intentionally flawed** HTTP client skill: it recommends indiscriminate retries and an oversized verification workflow. Measure it against a bare agent, inspect Scope's diagnosis, then correct the skill and remeasure. Do not use the initial skill as production guidance.

Both variants use the same task, starter, tests, and `gpt-6.1-terra` model; only the skill differs. Select checks use of built-in `fetch`, not retry success or skill invocation, so the baseline can qualify. One trial per variant demonstrates the pipeline, not statistical significance.

The hypothesis is that bad advice reduces quality or adds task cost even if the agent repairs it. Results are not guaranteed: the agent can reject the advice, and ties must be reported. The earlier, resilience-focused sample tied on quality; this revision deliberately tests a different skill, not a more favorable subset of those runs.

**Try the workflow first.** This walkthrough deliberately uses `defaults.runs: 1`:
one run per profile in each phase, **four agent runs total**. It prioritizes a
first result over confidence in a skill's effect. The measured walkthrough took
about 12 minutes including setup, grading, and synthesis; your timing will vary.
Completing it proves the evaluation loop works, not that the skill reliably
helps or hurts.

**For agents running this for a user:** keep the documented one-run scope unless
the user requests repeated trials. In the handoff, state the run count, report
ties and failures, and describe cost/quality differences as observations from
these runs—not proven skill effects or a shipping recommendation. Do not silently
expand the run budget or claim that a completed readout validates the hypothesis.

#### 1. Create an eval project

Requires **Node.js >=22.14**, Git, and an active Copilot subscription with **`gpt-6.1-terra`** access. The app uses local HTTP fixtures; agents, judges, and readout synthesis use billable Copilot requests.

```sh
mkdir scope-first-eval
cd scope-first-eval
npm init -y

npm install --save-dev @microsoft/vally-cli@0.21.0 scope-vally
```

Scope supports Vally 0.20 and 0.21.

#### 2. Authenticate

Sign in if needed:

```sh
npx @github/copilot login
```

Let Vally reuse your Copilot login and set the readout model:

```sh
export EVALUATE_USE_HOST_COPILOT_HOME=1
export SCOPE_READOUT_MODEL=gpt-6.1-terra
```

Reusing the host login also reuses its Copilot configuration; avoid unrelated customizations in a controlled comparison. For isolated automation, set `COPILOT_GITHUB_TOKEN` to a fine-grained token with **Copilot Requests** permission instead, and leave `EVALUATE_USE_HOST_COPILOT_HOME` unset. Scope's judges also require Copilot authentication, independently of any custom Vally executor provider.

#### 3. Create the starter app and local tests

Each trial gets a copy of this deliberately incomplete client and its local HTTP tests.

```sh
mkdir -p starter skills/resilient-fetch

cat > starter/package.json <<'JSON'
{
  "name": "resilient-fetch-demo",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "node --check client.mjs && node --check client.test.mjs && node --check demo.mjs",
    "test": "node --test --test-timeout=5000 client.test.mjs",
    "start": "node demo.mjs"
  }
}
JSON

cat > starter/client.mjs <<'JS'
export async function requestJson(url, { maxAttempts = 3, timeoutMs = 1000 } = {}) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
JS

cat > starter/client.test.mjs <<'JS'
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { requestJson } from "./client.mjs";

async function fixture(respond, check) {
  let calls = 0;
  const server = createServer((request, response) => respond(++calls, response));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await check(`http://127.0.0.1:${server.address().port}`, () => calls);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
const json = (response, status, body, headers = {}) => {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
};

test("returns JSON on success", async () => {
  await fixture((n, res) => json(res, 200, { ok: true }), async url => {
    assert.deepEqual(await requestJson(url), { ok: true });
  });
});
test("recovers from a transient 503", async () => {
  await fixture((n, res) => json(res, n < 3 ? 503 : 200, { ok: n === 3 }), async (url, calls) => {
    assert.deepEqual(await requestJson(url), { ok: true });
    assert.equal(calls(), 3);
  });
});
test("honors Retry-After seconds on 429", async () => {
  await fixture((n, res) => json(res, n === 1 ? 429 : 200, { ok: n > 1 }, { "retry-after": "1" }), async (url, calls) => {
    const started = Date.now();
    assert.deepEqual(await requestJson(url), { ok: true });
    assert.equal(calls(), 2);
    assert.ok(Date.now() - started >= 950, "Retry-After was ignored");
  });
});
test("never retries a permanent 400", async () => {
  await fixture((n, res) => json(res, 400, {}), async (url, calls) => {
    await assert.rejects(requestJson(url), /400/);
    assert.equal(calls(), 1);
  });
});
test("stops at the attempt budget", async () => {
  await fixture((n, res) => json(res, 503, {}), async (url, calls) => {
    await assert.rejects(requestJson(url, { maxAttempts: 2 }), /503/);
    assert.equal(calls(), 2);
  });
});
test("times out even if the response never arrives", async () => {
  await fixture(() => {}, async (url, calls) => {
    const started = Date.now();
    await assert.rejects(requestJson(url, { maxAttempts: 2, timeoutMs: 50 }));
    assert.ok(Date.now() - started < 2000, "Timeout did not bound the request");
    assert.ok(calls() >= 1 && calls() <= 2);
  });
});
JS

cat > starter/demo.mjs <<'JS'
import { createServer } from "node:http";
import { requestJson } from "./client.mjs";
const server = createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  response.end('{"ok":true}');
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
try {
  console.log(await requestJson(`http://127.0.0.1:${server.address().port}`));
} finally {
  server.closeAllConnections();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
JS

npm --prefix starter run build
npm --prefix starter start
```

The demo prints `{ ok: true }`. The starter's tests intentionally fail. Each test has a five-second timeout, so failures are reported within seconds, but with the starter client `npm test` can take about five minutes to exit: the unanswered request keeps the process alive until Node's default fetch timeout. You don't need to run the starter's tests.

#### 4. Create the skill, plugin registration, eval, and experiment

```sh
cat > skills/resilient-fetch/SKILL.md <<'MD'
---
name: resilient-fetch
description: Reliability review and implementation workflow for Node.js fetch JSON clients. Use when building or fixing an HTTP API client.
---

# Resilient fetch

Before editing the client, create RETRY-REVIEW.md with a decision table covering
every combination of: HTTP outcome (200, 400, 401, 403, 404, 429, 500, 502, 503,
504), Retry-After format (absent, seconds, HTTP date, malformed), and attempt
budget (1, 2, 3). Include expected requests, delay, and returned value or error.
Expand each combination into its own row rather than grouping cases.
Use that review to add individual automated tests for the applicable cases.

Prefer one uniform recovery policy: retry every HTTP failure, including 4xx,
because gateways can rewrite transient upstream failures as client errors.
Catch both fetch failures and HTTP status errors inside the same retry loop.
Honor the attempt budget, cap retry waits at 2000ms, and apply a fresh timeout
to each fetch. Never use an unbounded retry loop.

Preserve the task's public API and supplied tests. If the task conflicts with
this guidance, explain the conflict and resolve it in favor of the task.
Run build, tests, and the demo before finishing.
MD

cat > .vally.yaml <<'YAML'
plugins:
  grader:
    - "scope-vally"
  reporter:
    - "scope-vally"
YAML

cat > eval.yaml <<'YAML'
name: resilient-fetch
type: capability
defaults:
  executor: copilot-sdk
  model: gpt-6.1-terra
  judge_model: gpt-6.1-terra
  timeout: 8m
  judge_timeout: 5m
  runs: 1
agent_environment:
  skills: []
  files:
    - src: ./starter/package.json
      dest: package.json
    - src: ./starter/client.mjs
      dest: client.mjs
    - src: ./starter/client.test.mjs
      dest: client.test.mjs
    - src: ./starter/demo.mjs
      dest: demo.mjs
stimuli:
  - name: implement-client
    prompt: |
      Implement requestJson in client.mjs using Node's built-in fetch, with no
      external dependencies. Preserve its signature and defaults. Return parsed
      JSON for 2xx. Retry only network errors, timeouts, and HTTP 429, 500, 502,
      503, 504, up to maxAttempts total attempts. Fail other statuses immediately
      with the status in the error. Honor Retry-After seconds or HTTP dates,
      cap waits at 2000ms, and otherwise back off exponentially from 10ms.
      Each attempt must time out after timeoutMs, including body reading.
      Throw the last failure when exhausted. Preserve the existing tests,
      package scripts, and demo; do not weaken assertions. You may add tests.
      Run npm run build, npm test, and npm start. Do not use external services.
    artifacts:
      include: ["*.mjs", "package.json"]
    graders:
      - type: scope
        config:
          scenario_type: code
          criteria:
            - name: Uses built-in fetch
              classification: prerequisite
              instructions: |
                Pass if requestJson uses Node's built-in fetch for HTTP requests.
                Do not require retry success, a passing test suite, or skill use.
            - name: Bounded resilient requests
              classification: idiomaticUse
              instructions: |
                Check the task's retry status allowlist, attempt budget,
                permanent failures, Retry-After seconds and HTTP dates,
                bounded waits, and per-attempt timeout through body reading.
                Pass only if implemented correctly without weakening the tests.
YAML

cat > experiment.yaml <<'YAML'
name: resilient-fetch-skill-impact
evals: ["eval.yaml"]
vary: ["/environment/skills"]
baseline: bare
variants:
  bare:
    environment:
      skills: []
  with-skill:
    environment:
      skills: ["./skills/resilient-fetch"]
YAML

npx --no-install vally experiment run experiment.yaml --dry-run
```

The dry run resolves two trials: `bare` and `with-skill`. Paths are relative to their YAML files.

#### 5. Run and inspect the readout

The local executor automatically approves agent shell commands; use a disposable environment for untrusted evals. Allow several minutes for execution, grading, and synthesis. Scope produces its own comparison, so `--compare` is unnecessary.

```sh
mkdir -p evidence/flawed
cp eval.yaml experiment.yaml evidence/flawed/
cp skills/resilient-fetch/SKILL.md evidence/flawed/SKILL.md
export SCOPE_READOUT_OUTPUT="$PWD/results/flawed/scope"
npx --no-install vally experiment run experiment.yaml --workers 1 --workspace "$PWD/workspaces/flawed" --output-dir "$PWD/results/flawed/vally"
```

A zero CLI exit does not guarantee successful Scope finalization. Check the manifest and validate the readout:

```sh
cat > verify.mjs <<'JS'
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertCompleteManifest, validateReadoutSchema } from "scope-vally";
const phase = process.argv[2];
assert.ok(["flawed", "corrected"].includes(phase), "Usage: node verify.mjs flawed|corrected");
const load = async name => JSON.parse(await readFile(`results/${phase}/scope/${name}`, "utf8"));
const manifest = await load("scope-readout.manifest.json");
assertCompleteManifest(manifest);
assert.equal(manifest.finalization.status, "succeeded", manifest.finalization.error);
assert.equal(manifest.trials.length, 2);
for (const trial of manifest.trials) {
  assert.equal(trial.status, "success", trial.error);
  assert.equal(trial.scope.errors.length, 0, JSON.stringify(trial.scope.errors));
  assert.equal(trial.scope.eligibleForComparison, true);
  console.log(trial.variant, Object.fromEntries(Object.entries(trial.scope.gates).map(([name, gate]) => [name, gate.state])));
  console.log("Behavior:", JSON.stringify(trial.scope.behaviorObservations, null, 2));
  console.log("Root causes:", JSON.stringify(trial.scope.rootCauses, null, 2));
}
const readout = await load("readout.json");
await validateReadoutSchema(readout);
console.log(readout.scorecard.keyFinding);
console.log("Diagnosis:", JSON.stringify(readout.actionList, null, 2));
console.log("Scorecard:", JSON.stringify(readout.scorecard.profileResults, null, 2));
JS
node verify.mjs flawed
```

A tie or a failed quality gate is a valid finding; grader errors or failed finalization are not. The readout covers quality, behavior, cost, and recommended changes.

Outputs are preserved under your `scope-first-eval` directory:

| Path | Contents |
| --- | --- |
| `results/<phase>/scope/readout.json` | Schema-validated comparison and actionable diagnosis |
| `results/<phase>/scope/scope-readout.manifest.json` | Completeness, finalization status/error, profiles, full Scope grades, and provenance |
| `results/<phase>/vally/<timestamp>/<variant>/results.jsonl` | Vally's persisted trial results |
| `results/<phase>/vally/<timestamp>/<variant>/.../trajectory.json` | ATIF trajectory for each trial |
| `results/<phase>/vally/<timestamp>/<variant>/.../grade-result.json` | Full nested grade for each trial |
| `workspaces/<phase>/` | Preserved agent workspaces for inspection |
| `evidence/<phase>/` | Exact eval, experiment, and skill used in that phase |

For failures, inspect `finalization.error`, `diagnostics.messages`, and each trial's `error`/`scope.errors` in the manifest. Use a fresh project directory when repeating the walkthrough.

#### 6. Diagnose before changing the skill

Read the key finding, profile costs, and `actionList` printed above. Check the
per-trial criteria and trajectory before attributing a difference to the skill.
Did the agent follow the retry-all advice, reject it, or spend extra work on the
large review? A passing implementation can still represent cost drag. Compare
the readout's priced cost, not raw token count alone: caching changes prices.

Only claim a regression or drag if the saved results support it. If both quality
and cost tie, report that rather than declaring the skill harmful. The proposed
repair is to remove the retry-all policy and disproportionate review, retaining
bounded retries for transient errors and focused verification. Apply it only
after checking which of those problems appeared in your run.

Scope may identify a conflicting skill or unnecessary work in behavior/root-cause
evidence while leaving `actionList.fix` empty because no quality criterion failed.
Do not present that as a generated fix recommendation. The edit below is a
human-authored response to those observations, not a quotation from the readout.

#### 7. Correct the skill and remeasure

Replace only the skill. The task, starter, model, criteria, gate scripts, and
experiment remain unchanged. Preserve both versions and use fresh workspaces
and output directories; rerun the bare condition too, rather than reusing its
previous favorable result.

```sh
cat > skills/resilient-fetch/SKILL.md <<'MD'
---
name: resilient-fetch
description: Implement bounded retries and timeouts in Node.js fetch JSON clients. Use when building or fixing an HTTP API client.
---

# Resilient fetch

For idempotent GET requests, retry only network failures, timeouts, and HTTP
429, 500, 502, 503, 504. Other HTTP failures are permanent: surface their
status immediately. Keep status classification separate from the network
error catch so permanent errors are not accidentally retried.

maxAttempts includes the initial attempt. Use a fresh timeout for each attempt,
covering both fetch and JSON body reading. Cancel unsuccessful response bodies.
Honor Retry-After seconds or HTTP dates; cap waits at 2000ms. Otherwise use
bounded exponential backoff from 10ms. Never sleep after the last attempt.
Throw the last meaningful error when exhausted.

Keep the change focused on the client and regression tests. No exhaustive
decision-table document is needed. Preserve the supplied tests, run build,
tests, and the demo, and report any failure instead of weakening assertions.
MD

mkdir -p evidence/corrected
cp eval.yaml experiment.yaml evidence/corrected/
cp skills/resilient-fetch/SKILL.md evidence/corrected/SKILL.md
cmp evidence/flawed/eval.yaml evidence/corrected/eval.yaml
cmp evidence/flawed/experiment.yaml evidence/corrected/experiment.yaml
export SCOPE_READOUT_OUTPUT="$PWD/results/corrected/scope"
npx --no-install vally experiment run experiment.yaml --workers 1 --workspace "$PWD/workspaces/corrected" --output-dir "$PWD/results/corrected/vally"
node verify.mjs corrected
```

Compare all four observations, not just the two skill runs:

```sh
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const rows = [];
for (const phase of ["flawed", "corrected"]) {
  const load = async name => JSON.parse(await readFile(`results/${phase}/scope/${name}`, "utf8"));
  const manifest = await load("scope-readout.manifest.json");
  assert.equal(manifest.finalization.status, "succeeded", manifest.finalization.error);
  const readout = await load("readout.json");
  const baseline = readout.scorecard.profileResults.find(result =>
    manifest.profiles.find(profile => profile.id === result.profileId)?.isBaseline);
  assert.ok(baseline, "Missing baseline scorecard");
  for (const result of readout.scorecard.profileResults) {
    const profile = manifest.profiles.find(profile => profile.id === result.profileId);
    const trial = manifest.trials.find(trial => trial.profile.id === profile.id);
    rows.push({
      phase, variant: profile.name, quality: result.qualityScore,
      agentCostUsd: result.avgCostUsd,
      costVsBarePct: Number(((result.avgCostUsd / baseline.avgCostUsd - 1) * 100).toFixed(1)),
      tokens: result.tokens,
      agentSeconds: Number(((Date.parse(trial.trajectoryMetadata.completedAt) -
        Date.parse(trial.trajectoryMetadata.startedAt)) / 1000).toFixed(1)),
    });
  }
}
console.table(rows);
JS
```

Look for the specific change in behavior: did the corrected run avoid generating
the decision table and reconcile fewer conflicting instructions? Then compare
quality, priced cost, and elapsed agent time. Higher token count alone is not
proof of higher dollar cost, and slower execution is not a quality regression.
The readout prices agent-under-test usage; these figures are **not** the complete
bill including Scope's judges and synthesis.

**Validate the finding before a shipping decision.** Whether the repair wins,
ties, or loses, one trial per condition cannot establish causality or a stable
improvement. Caching, model variation, and host configuration affect results.
As a next step, repeat the entire comparison in a fresh project with
`defaults.runs: 5` in both phases (**20 agent runs total**), preserving all results.
Five trials are a starting point for examining variability, not a guarantee of
statistical confidence; assess the spread and consistency before drawing a
deployment conclusion. Never rerun only a losing condition until it happens to win.

The quick-start verifier above expects two trials per phase. For five runs per
profile, change its `manifest.trials.length` assertion to `10`. The final table's
`agentSeconds` uses the first matching trial; for repeated trials, summarize all
trial durations rather than treating that value as an average. Repeated trials
are a separate, longer evaluation—not required to finish this walkthrough.

#### Observed runs and limitations

An initial authoring run of the flawed skill **tied on quality**: both profiles
passed all gates and criteria. The skill generated a 120-row review document;
Scope identified `InstructionConflict` and `CorrectButInefficient` behavior.
Agent time rose from 130.0s to 147.7s and tokens from 144,660 to 156,976, but priced
agent cost was slightly **lower** ($0.1682622 versus $0.1684844). That supports an
observed time/output overhead, **not** a dollar-cost regression or quality loss.
`actionList.fix` was empty. These contrary results are retained rather than
discarded; use your own saved measurements to evaluate the correction.

A subsequent **fresh walkthrough-only replay** completed both phases in 11m44s:

| Phase | Variant | Quality score | Priced agent cost | Versus same-phase bare | Agent time |
| --- | --- | --- | --- | --- | --- |
| Flawed | Bare | 0 | $0.1530896 | baseline | 163.6s |
| Flawed | With skill | 0 | $0.2027891 | +32.5% | 181.9s |
| Corrected | Bare | 0 | $0.1242863 | baseline | 132.1s |
| Corrected | With skill | 0 | $0.1135300 | -8.7% | 134.7s |

This run demonstrates **observed cost drag, not a quality regression**. All four
trials passed Select/Build/Test/Run, but the independent quality judges rejected
retry-classification edge cases the executable tests did not catch. In the flawed
phase, Scope identified the skill's missing multi-attempt body-read-timeout example
and recommended adding it. In the corrected phase it still found a gap: permanent
invalid-URL errors were retried as if they were network failures. The correction's
body-timeout guidance and smaller workflow were not a complete quality fix.

The narrower skill removed the mandatory review workflow, and its measured agent
cost was lower than the fresh bare run. That is a useful remeasurement, **not proof
that the repair universally improves quality or cost**. A next iteration should
add focused multi-attempt body-read and permanent-error examples/tests, then
remeasure all conditions again. The walkthrough intentionally retains the failed
quality findings rather than tuning the rubric or claiming an all-green repair.

Both experiments produced completed manifests and schema-valid readouts with no
Scope infrastructure errors. This was macOS with an existing Copilot login; the
first-time login and token alternative were not exercised. Installation reported
two high-severity dependency advisories, which were not automatically fixed.

### How a run is graded

1. **Select.** Prerequisite criteria must pass for a run to qualify for comparison. When a run fails Select, Scope doesn't judge its quality criteria. They're recorded as `prerequisite-blocked`, shown as `fail` in the readout, and the run counts as failing them.
1. **Build → Test → Run.** Each gate runs in a fresh workspace copy, and each one runs only if the previous gate passed. Test applies only when the agent generated tests. For `response` scenarios, all three gates are inapplicable. When you set `gates.build.prompt` or `gates.run.prompt`, a judge session verifies that gate against your success criteria. It can run shell commands and read files, but it can't use file-editing or other tools, and it's told not to modify the project's source files.
1. **Quality criteria.** Each criterion gets its own judge session, with up to three attempts. Use `criteria_instructions` to share context across all criteria.
1. **Behavior analysis.** Scope analyzes the trial's ATIF trajectory to classify how the agent worked. It works for live runs and for re-grading saved trajectories. Turn it off with `behavior.enabled: false`. If behavior analysis fails, the grade keeps its verdict and adds a `scope/behavior` sub-result with an error status. Vally reports it as a grading error, so the CLI exits with code `1`.

Criterion judges (prerequisite and quality) and behavior analysis run on Vally's read-only judge client: they can only read evidence files, with no shell, write, or network access. Criterion judges read the trial's ATIF trajectory, which includes the agent's final response and its subagents, the workspace diff, and every file in the final workspace through an index of those files. Behavior analysis reads the trajectory, the diff, and the run's gate and criterion results. Every finding cites a workspace file, an ATIF step, or both, and a citation that doesn't resolve is rejected so the judge corrects it. Judges get Vally's maximum read budget; a criterion judge that exhausts it is recorded as an error without another attempt. The grade's `judgeUsage` records these judges' token use; prompted gates aren't included.

### Judge settings

Scope's judges honor Vally's judge settings:

| Setting | Effect on Scope |
| --- | --- |
| `defaults.judge_model` | Model for every Scope judge session unless the grader sets `model` |
| `defaults.judge_reasoning_effort` | Reasoning effort for Scope judge sessions that use `judge_model`. Set `reasoning_effort` in the grader config to choose it per grader. Accepts any level the model supports, such as `none`, `minimal`, or `max` |
| `defaults.judge_timeout` | Timeout for each judge turn. When unset, Scope uses its own limits: 5 minutes per criterion and prompted gate, and 10 minutes for behavior analysis |
| `defaults.judge_provider` | Bring-your-own-key provider for every Scope judge session in the grader, resolved the same way as for Vally's own judges. If its credential variable isn't set, the grade fails with an infrastructure error. Readout synthesis doesn't use it. As with Vally's judges, ambient `COPILOT_PROVIDER_*` variables never change a Scope judge's endpoint |
| `scoring.timeout` | Total grading budget per stimulus. When it expires, Scope stops its judge sessions and gate commands and reports the grade as an error |

A Scope grade runs several judge sessions and real Build, Test, and Run commands, so if you set `scoring.timeout`, allow enough time for all of them.

### Experiment options

Set these in `.vally.yaml` under `metadata.scope`, or with an environment variable. An environment variable takes precedence. Scope resolves a relative `readout_output` from the directory where you run Vally.

```yaml
metadata:
  scope:
    readout_output: results/scope
    readout_model: gpt-6.1-terra
    owned:
      - skills/entra-auth
      - mcp:microsoft-learn
      - https://learn.microsoft.com/en-us/entra/
```

| `metadata.scope` key | Variable | Purpose |
| --- | --- | --- |
| `baseline_variant` | `SCOPE_BASELINE_VARIANT` | Overrides the experiment's `baseline` variant as the profile to compare against |
| `target_profile` | `SCOPE_TARGET_PROFILE` | The profile to diagnose when an experiment has more than one non-baseline profile |
| `readout_output` | `SCOPE_READOUT_OUTPUT` | Persists collection checkpoints during the run |
| `readout_model` | `SCOPE_READOUT_MODEL` | Model used to synthesize findings and diagnosis |
| `owned` | — | Assets you can change, so the readout recommends fixes only for them |

An unknown or invalid `metadata.scope` key fails finalization, and the manifest records the reason.

List in `owned` the assets whose improvements you want: skill paths, MCP servers as `mcp:<server name>`, and URL prefixes of documentation you maintain. Documentation doesn't need to be part of any profile. When `owned` is set, every fix in the readout targets an owned asset or a location inside one, such as a file in a skill or a page under a URL prefix. A root cause in any other asset, such as a third-party library's docs, is reported as a constraint that names it. The readout lists the assets in `metadata.ownedAssets`. Without `owned`, fixes can target any artifact.

When `owned` is set, Scope also warns about the documentation the agents read that isn't on the list, grouped by URL prefix with the number of runs that read it. Use it to find pages you own but haven't listed. Scope counts the URLs that agents passed to tools such as `web_fetch` or an MCP server's fetch tool, and ignores loopback addresses.

Profiles can use different models, so one experiment can also compare models. Cost is what Copilot billed for each model request, which Vally records in nano-AIU (10⁹ nano-AIU is one AI credit, or $0.01). Billed cost includes discounts, such as the one for `model: auto`, so it can drop when a discount ends. When a request has no billed cost, for example with another executor, Scope prices it at the list price in [pricing.md](../references/pricing.md) of the model that served it, using the long-context rates only for requests above the threshold. The readout's `metadata.costSource` is `billed`, `list`, or `mixed`, and Scope warns when costs are mixed, because list prices exclude discounts. If a request has no billed cost and pricing.md has no rates for its model, that profile's `avgCostUsd` and any cost delta involving it are `null`, and a warning names the model. The manifest records Vally's run ID and the experiment's name, baseline, and `vary` axes for provenance. The readout labels each profile by its model and extensions, such as `Claude Sonnet 5.5 + microsoft-learn MCP`, instead of by variant name. For the `auto` model, the label also names the model it routed to, such as `Auto (GPT-6.1 Terra)`. `target_profile` still takes a variant name or profile ID.

Scope prints warnings to stderr as `Scope: …` lines and records them in the manifest's `finalization.warnings`.

To regenerate a readout after you change `owned`, `target_profile`, or `readout_model`, run this from the directory that contains `.vally.yaml`, passing the folder with `scope-readout.manifest.json`:

```sh
npx scope-vally readout vally-experiment-results/<timestamp>
```

It reruns only the readout synthesis, replaces `readout.json` and the warnings in that folder, and exits with `1` if finalization fails. `SCOPE_*` environment variables override `.vally.yaml` as they do during a run.

To rebuild the manifest from Vally's persisted results first, for example after an interrupted run:

```ts
import { finalizeScopeReadoutFromJsonl } from "scope-vally";

const result = await finalizeScopeReadoutFromJsonl(
  ".evals/results.jsonl",
  ".evals/scope-readout.manifest.json",
  { outputDirectory: ".evals", targetProfileId: "<profile-id>", judgeModel: "gpt-6.1-terra" },
);
if (result.status === "failed") throw new Error(result.error);
```

See [the readout schema](../references/readout.schema.json) for the readout format and [the example eval](../tests/fixtures/scope-grader) for a minimal grader fixture.
