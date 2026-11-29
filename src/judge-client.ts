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
  /** Copilot SDK provider resolved from Vally's `defaults.judge_provider` (BYOK). */
  provider?: Record<string, unknown>;
}

export function judgeSessionSettings(model: string, options: ScopeJudgeOptions = {}): Record<string, unknown> {
  const providerName = "scope-judge";
  const provider = options.provider;
  const {
    modelId,
    wireModel,
    maxPromptTokens,
    maxContextWindowTokens,
    maxOutputTokens,
    capabilities,
    type,
    baseUrl,
    apiKey,
    apiKeyCommand,
    bearerToken,
    azure,
    headers,
    wireApi,
    transport,
    modelProvider,
  } = provider ?? {};
  return {
    model: provider ? `${providerName}/${model}` : model,
    ...((options.reasoningEffort || provider) ? {
      inference: {
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(provider ? {
          providers: [{
            name: providerName,
            ...(type !== undefined ? { type } : {}),
            ...(baseUrl !== undefined ? { baseUrl } : {}),
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(apiKeyCommand !== undefined ? { apiKeyCommand } : {}),
            ...(bearerToken !== undefined ? { bearerToken } : {}),
            ...(azure !== undefined ? { azure } : {}),
            ...(headers !== undefined ? { headers } : {}),
            ...(wireApi !== undefined ? { wireApi } : {}),
            ...(transport !== undefined ? { transport } : {}),
            ...(modelProvider !== undefined ? { modelProvider } : {}),
          }],
          models: [{
            provider: providerName,
            id: model,
            ...(modelId !== undefined ? { modelId } : {}),
            ...(wireModel !== undefined ? { wireModel } : {}),
            ...(maxPromptTokens !== undefined ? { maxPromptTokens } : {}),
            ...(maxContextWindowTokens !== undefined ? { maxContextWindowTokens } : {}),
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
            ...(capabilities !== undefined ? { capabilities } : {}),
          }],
        } : {}),
      },
    } : {}),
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

/**
 * The environment for judge clients without `COPILOT_PROVIDER_*` variables. As with Vally's judges,
 * only an explicit `judge_provider` may change the judge endpoint, never ambient variables.
 */
export function judgeEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.toUpperCase().startsWith("COPILOT_PROVIDER_")));
}

export const createCopilotJudgeClient: ScopeJudgeClientFactory = () =>
  new CopilotClient({
    mode: "coding-agent",
    runtime: RuntimeConnection.forSpawnedStdio({ env: judgeEnvironment() }),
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

/** Wraps a judge client so errors from sessions it creates pass through `redact` before propagating. */
export function withErrorRedaction(client: ScopeJudgeClient, redact: (error: unknown) => void): ScopeJudgeClient {
  const guard = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      redact(error);
      throw error;
    }
  };
  return {
    start: () => guard(() => client.start()),
    stop: () => guard(() => client.stop()),
    createSession: (config) => guard(async () => {
      const session = await client.createSession(config);
      return {
        sendAndWait: (request, timeout) => guard(() => session.sendAndWait(request, timeout)),
        ...(session.abort ? { abort: () => guard(() => session.abort!()) } : {}),
        disconnect: () => guard(() => session.disconnect()),
      };
    }),
  };
}

/** Starts the underlying client on its first session, so a grade that never needs it never starts it. */
export class LazyJudgeClient implements ScopeJudgeClient {
  private starting?: Promise<ScopeJudgeClient>;

  constructor(private readonly factory: () => ScopeJudgeClient) {}

  async start(): Promise<void> {}

  async stop(): Promise<void> {
    const client = await this.starting?.catch(() => undefined);
    await client?.stop();
  }

  async createSession(config: Record<string, unknown>): Promise<ScopeJudgeSession> {
    this.starting ??= (async () => {
      const client = this.factory();
      await client.start();
      return client;
    })();
    return (await this.starting).createSession(config);
  }
}
