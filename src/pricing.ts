import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PRICING_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "references", "pricing.md");

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

interface PricingRate {
  model: string;
  displayName: string;
  tier: "default" | "long";
  threshold?: number;
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
}

const pricingPolicy = readFileSync(PRICING_PATH, "utf8");
const rates = parsePricing(pricingPolicy);

export const pricingPolicySha256 = createHash("sha256").update(pricingPolicy).digest("hex");

export function hasModelPricing(model: string): boolean {
  const normalized = normalizeModel(model);
  return rates.some((rate) => rate.model === normalized);
}

/** The model's name as the pricing policy lists it, such as `GPT-6.1 Terra` for `gpt-6.1-terra`. */
export function modelDisplayName(model: string): string | undefined {
  const normalized = normalizeModel(model);
  return rates.find((rate) => rate.model === normalized)?.displayName;
}

export interface PricedCall extends TokenUsage {
  model: string;
  billedNanoAiu?: number;
}

export interface PricedUsage extends TokenUsage {
  calls?: PricedCall[];
}

/** Where a trial's cost comes from: what Copilot billed, the pricing policy's list prices, or both. */
export type CostSource = "billed" | "list" | "mixed";

const USD_PER_NANO_AIU = 0.01 / 1_000_000_000;

/** Models in the usage that the pricing policy has no rates for, among requests without a billed cost. */
export function unpricedModels(model: string, usage: PricedUsage): string[] {
  const models = usage.calls?.length
    ? usage.calls.filter((call) => call.billedNanoAiu === undefined).map((call) => call.model)
    : [model];
  return [...new Set(models.filter((candidate) => !hasModelPricing(candidate)))];
}

/**
 * USD cost of a trial. Uses what Copilot billed for each request, which includes discounts such as the one
 * for auto model selection. A request without a billed cost is priced at the list price of the model that
 * served it, choosing the long-context tier per request. Without recorded requests, prices the totals at
 * `model`. Returns undefined when a request can't be priced.
 */
export function usageCost(model: string, usage: PricedUsage): number | undefined {
  if (unpricedModels(model, usage).length > 0) return undefined;
  if (!usage.calls?.length) return calculateModelCost(model, usage);
  return usage.calls.reduce((total, call) => total + (call.billedNanoAiu !== undefined
    ? call.billedNanoAiu * USD_PER_NANO_AIU
    : calculateModelCost(call.model, call)), 0);
}

/** The combined cost source of several trials. */
export function combinedCostSource(usages: PricedUsage[]): CostSource {
  const sources = new Set(usages.map(costSource));
  return sources.size === 1 ? [...sources][0]! : "mixed";
}

export function costSource(usage: PricedUsage): CostSource {
  const billed = usage.calls?.filter((call) => call.billedNanoAiu !== undefined).length ?? 0;
  if (billed === 0) return "list";
  return billed === usage.calls!.length ? "billed" : "mixed";
}

export function calculateModelCost(model: string, usage: TokenUsage): number {
  const normalized = normalizeModel(model);
  const candidates = rates.filter((rate) => rate.model === normalized);
  if (candidates.length === 0) throw new Error(`No current pricing policy for model: ${model}`);
  const defaultRate = candidates.find((rate) => rate.tier === "default") ?? candidates[0]!;
  const longRate = candidates.find((rate) => rate.tier === "long");
  const rate = longRate && defaultRate.threshold != null && usage.inputTokens > defaultRate.threshold
    ? longRate
    : defaultRate;
  // Input tokens include cache reads and cache writes, which are billed at their own rates.
  const uncachedInput = Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  return (
    uncachedInput * rate.input +
    usage.cacheReadTokens * rate.cachedInput +
    usage.cacheWriteTokens * rate.cacheWrite +
    usage.outputTokens * rate.output
  ) / 1_000_000;
}

function parsePricing(markdown: string): PricingRate[] {
  const parsed: PricingRate[] = [];
  let provider = "";
  let headers: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      provider = line.slice(3).trim();
      headers = [];
      continue;
    }
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (cells[0] === "Model") {
      headers = cells;
      continue;
    }
    if (headers.length === 0 || !cells[0]) continue;
    const values = Object.fromEntries(headers.map((header, index) => [header.toLowerCase(), cells[index] ?? ""]));
    const threshold = parseThreshold(values["input threshold"]);
    parsed.push({
      model: normalizeModel(cells[0]),
      displayName: cells[0],
      tier: values.tier?.toLowerCase() === "long context" ? "long" : "default",
      ...(threshold != null ? { threshold } : {}),
      input: parsePrice(values.input),
      cachedInput: parsePrice(values["cached input"]),
      cacheWrite: parsePrice(values["cache write"]),
      output: parsePrice(values.output),
    });
  }
  if (parsed.length === 0) throw new Error(`No rates found in pricing policy for ${provider || "any provider"}`);
  return parsed;
}

function parseThreshold(value: string | undefined): number | undefined {
  const match = value?.match(/([\d.]+)K/i);
  return match?.[1] ? Number(match[1]) * 1_000 : undefined;
}

function parsePrice(value: string | undefined): number {
  if (!value || value.toLowerCase() === "n/a") return 0;
  const parsed = Number(value.replace(/[$,]/g, ""));
  if (!Number.isFinite(parsed)) throw new Error(`Invalid pricing value: ${value}`);
  return parsed;
}

function normalizeModel(model: string): string {
  return model
    .toLowerCase()
    .replace(/\(fast mode\)/g, "fast-mode")
    .replace(/[_.\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}
