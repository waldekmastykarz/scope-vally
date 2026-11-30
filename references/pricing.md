# GitHub Copilot model pricing

All prices are **per 1 million tokens**, in USD. 1 AI credit = $0.01 USD.

**Source:** <https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing>
**Last updated:** 2026-11-26

> Scope uses these list prices only for model requests without a cost billed by Copilot. Input tokens include cache reads and cache writes, which are billed at the **Cached input** and **Cache write** rates instead of the **Input** rate.
>
> Tiered models (with a **Long context** tier) switch tiers based on the **input token count** of each request crossing the listed threshold.

## OpenAI

GPT-5.6 Sol, GPT-5.6 Luna, GPT-6 Astra, GPT-6 Luna, GPT-6 Sol, GPT-6.1 Sol, GPT-6.1 Terra, GPT-6.2 Astra, and GPT-6.2 Sol include a **cache write** cost in addition to cached input. Earlier OpenAI models have no cache write cost.

| Model         | Tier         | Input threshold |  Input | Cached input | Cache write | Output |
| ------------- | ------------ | --------------- | -----: | -----------: | ----------: | -----: |
| GPT-5.3-Codex | Default      | n/a             |  $1.75 |       $0.175 |         n/a | $14.00 |
| GPT-5.4 nano  | Default      | n/a             |  $0.20 |        $0.02 |         n/a |  $1.25 |
| GPT-5.6 Luna  | Default      | ≤ 200K          |  $0.20 |        $0.02 |       $0.25 |  $1.20 |
| GPT-5.6 Luna  | Long context | > 200K          |  $0.40 |        $0.04 |       $0.50 |  $1.80 |
| GPT-5.6 Sol   | Default      | ≤ 272K          |  $4.00 |        $0.40 |       $5.00 | $20.00 |
| GPT-5.6 Sol   | Long context | > 272K          |  $8.00 |        $0.80 |      $10.00 | $30.00 |
| GPT-6 Astra   | Default      | ≤ 272K          | $10.00 |        $1.00 |      $12.50 | $50.00 |
| GPT-6 Astra   | Long context | > 272K          | $20.00 |        $2.00 |      $25.00 | $75.00 |
| GPT-6 Luna    | Default      | ≤ 272K          |  $0.10 |        $0.01 |      $0.125 |  $0.50 |
| GPT-6 Luna    | Long context | > 272K          |  $0.20 |        $0.02 |       $0.25 |  $0.75 |
| GPT-6 Sol     | Default      | ≤ 272K          |  $2.00 |        $0.20 |       $2.50 | $10.00 |
| GPT-6 Sol     | Long context | > 272K          |  $4.00 |        $0.40 |       $5.00 | $15.00 |
| GPT-6.1 Sol   | Default      | ≤ 272K          |  $2.00 |        $0.10 |       $2.50 | $10.00 |
| GPT-6.1 Sol   | Long context | > 272K          |  $4.00 |        $0.20 |       $5.00 | $15.00 |
| GPT-6.1 Terra | Default      | ≤ 272K          |  $1.00 |        $0.05 |       $1.25 |  $5.00 |
| GPT-6.1 Terra | Long context | > 272K          |  $2.00 |        $0.10 |       $2.50 |  $7.50 |
| GPT-6.2 Astra | Default      | ≤ 272K          |  $8.00 |        $0.40 |      $10.00 | $40.00 |
| GPT-6.2 Astra | Long context | > 272K          | $16.00 |        $0.80 |      $20.00 | $60.00 |
| GPT-6.2 Sol   | Default      | ≤ 272K          |  $2.00 |        $0.10 |       $2.50 | $10.00 |
| GPT-6.2 Sol   | Long context | > 272K          |  $4.00 |        $0.20 |       $5.00 | $15.00 |

## Anthropic

Anthropic models include a **cache write** cost in addition to cached input.

| Model                       | Tier         | Input threshold |  Input | Cached input | Cache write | Output |
| --------------------------- | ------------ | --------------- | -----: | -----------: | ----------: | -----: |
| Claude Haiku 4.5            | Default      | n/a             |  $1.00 |        $0.10 |       $1.25 |  $5.00 |
| Claude Haiku 5.5            | Default      | ≤ 100K          |  $0.10 |        $0.01 |      $0.125 |  $0.50 |
| Claude Haiku 5.5            | Long context | > 100K          |  $0.50 |        $0.05 |      $0.625 |  $2.50 |
| Claude Sonnet 4             | Default      | n/a             |  $3.00 |        $0.30 |       $3.75 | $15.00 |
| Claude Sonnet 4.6           | Default      | n/a             |  $3.00 |        $0.30 |       $3.75 | $15.00 |
| Claude Opus 4.8             | Default      | n/a             |  $5.00 |        $0.50 |       $6.25 | $25.00 |
| Claude Opus 5.5             | Default      | n/a             |  $4.00 |        $0.20 |       $5.00 | $20.00 |
| Claude Sonnet 5             | Default      | n/a             |  $2.00 |        $0.20 |       $2.50 | $10.00 |
| Claude Sonnet 5.5           | Default      | n/a             |  $2.00 |        $0.10 |       $2.50 | $10.00 |
| Claude Opus 4.8 (fast mode) | Default      | n/a             | $10.00 |        $1.00 |      $12.50 | $50.00 |
| Claude Fable 5              | Default      | n/a             | $10.00 |        $1.00 |      $12.50 | $50.00 |
| Claude Fable 5.1            | Default      | n/a             | $10.00 |        $0.25 |      $12.50 | $50.00 |
| Claude Fable 5.2            | Default      | n/a             |  $8.00 |        $0.20 |      $10.00 | $40.00 |

> Claude Opus 4.8 (fast mode) is in preview.

## Google

| Model             | Tier    | Input threshold | Input | Cached input | Output |
| ----------------- | ------- | --------------- | ----: | -----------: | -----: |
| Gemini 3.8 Flash  | Default | n/a             | $0.75 |       $0.075 |  $3.75 |
| Gemini 4 Argon    | Default | n/a             | $2.00 |        $0.10 | $10.00 |
| Gemini 4 Carbon   | Default | n/a             | $2.00 |        $0.10 | $10.00 |
| Gemini 4 Hydrogen | Default | n/a             | $1.50 |       $0.075 |  $7.50 |
| Gemini 4 Neon     | Default | n/a             | $3.00 |        $0.15 | $15.00 |

> Promotional rates: Gemini 3.8 Flash through December 31, 2026. Gemini 4 Argon and Gemini 4 Carbon until December 1, 2026; from December 1, 2026, Gemini 4 Carbon is $4.00 input, $0.20 cached input, and $20.00 output.

## Microsoft

| Model              | Input | Cached input | Output |
| ------------------ | ----: | -----------: | -----: |
| MAI-Code-1.1-Flash | $0.20 |        $0.02 |  $1.20 |
| MAI Code 2         | $0.50 |       $0.025 |  $2.50 |
| MAI Code 2 Flash   | $0.05 |       $0.005 |  $0.25 |

> Promotional rates until May 17, 2027. From May 17, 2027, MAI Code 2 is $1.00 input, $0.05 cached input, and $5.00 output; MAI Code 2 Flash is $0.10 input, $0.01 cached input, and $0.50 output.

## xAI

| Model    | Tier         | Input threshold | Input | Cached input | Output |
| -------- | ------------ | --------------- | ----: | -----------: | -----: |
| Grok 4.5 | Default      | ≤ 200K          | $2.00 |        $0.50 |  $6.00 |
| Grok 4.5 | Long context | > 200K          | $4.00 |        $1.00 | $12.00 |
| Grok 4.6 | Default      | ≤ 200K          | $2.00 |        $0.50 |  $6.00 |
| Grok 4.6 | Long context | > 200K          | $4.00 |        $1.00 | $12.00 |
| Grok 4.7 | Default      | ≤ 200K          | $2.00 |        $0.50 |  $6.00 |
| Grok 4.7 | Long context | > 200K          | $4.00 |        $1.00 | $12.00 |

## Moonshot AI

| Model   | Input | Cached input | Output |
| ------- | ----: | -----------: | -----: |
| Kimi K3 | $3.00 |        $0.30 | $15.00 |
