import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import { abortReason, throwIfAborted } from "./abort.js";

export interface JudgeResponse {
  data: { content: string };
}

export interface ScopeJudgeSession {
  sendAndWait(request: { prompt: string }, timeout?: number): Promise<JudgeResponse | undefined>;
  abort?(): Promise<void>;
  disconnect(): Promise<void>;
}

/** Per-grade judge settings that Vally passes to the Scope grader. */
export interface ScopeJudgeOptions {
  /** Judge reasoning effort, from the grader config or Vally's `defaults.judge_reasoning_effort`. */
  reasoningEffort?: string;
  /** Per-turn timeout from Vally's `defaults.judge_timeout`; overrides Scope's built-in session timeouts. */
  turnTimeoutMs?: number;
  /** Aborted when the stimulus's `scoring.timeout` budget expires. */
  signal?: AbortSignal;
}

export function judgeSessionSettings(model: string, options: ScopeJudgeOptions = {}): Record<string, unknown> {
  return {
    model,
    ...(options.reasoningEffort ? { inference: { reasoningEffort: options.reasoningEffort } } : {}),
  };
}

/** Sends one judge turn, stopping the session when the grading budget is aborted. */
export async function sendJudgePrompt(
  session: ScopeJudgeSession,
  prompt: string,
  defaultTimeoutMs: number,
  options: ScopeJudgeOptions = {},
): Promise<void> {
  const { signal } = options;
  const timeout = options.turnTimeoutMs ?? defaultTimeoutMs;
  if (!signal) {
    await session.sendAndWait({ prompt }, timeout);
    return;
  }
  throwIfAborted(signal);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      session.abort?.().catch(() => undefined);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([session.sendAndWait({ prompt }, timeout), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

export interface ScopeJudgeClient {
  start(): Promise<void>;
  stop(): Promise<void>;
  createSession(config: Record<string, unknown>): Promise<ScopeJudgeSession>;
}

export type ScopeJudgeClientFactory = () => ScopeJudgeClient;

export const createCopilotJudgeClient: ScopeJudgeClientFactory = () =>
  new CopilotClient({
    mode: "coding-agent",
    runtime: RuntimeConnection.forSpawnedStdio(),
  }) as unknown as ScopeJudgeClient;

export async function withJudgeClient<T>(
  factory: ScopeJudgeClientFactory,
  callback: (client: ScopeJudgeClient) => Promise<T>,
): Promise<T> {
  const client = factory();
  await client.start();
  try {
    return await callback(client);
  } finally {
    await client.stop();
  }
}
