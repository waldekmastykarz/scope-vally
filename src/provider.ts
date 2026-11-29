interface VallyProviderModule {
  resolveJudgeProvider(spec: unknown, label: string): { provider: Record<string, unknown>; secrets: string[] };
  redactProviderErrorInPlace(error: unknown, secrets: readonly string[], exactSecrets?: readonly string[]): void;
}

export interface ResolvedJudgeProvider {
  /** Copilot SDK `provider` session setting. */
  provider: Record<string, unknown>;
  /** Removes the provider's resolved credentials from an error, in place. */
  redact(error: unknown): void;
}

// Vally doesn't export its judge provider mapping, so load the internal module of the
// installed peer. It exists with the same exports in every supported Vally version.
async function loadVallyProviderModule(): Promise<VallyProviderModule> {
  const url = new URL("./provider/copilot-provider.js", import.meta.resolve("@microsoft/vally"));
  const module = await import(url.href) as Partial<VallyProviderModule>;
  if (typeof module.resolveJudgeProvider !== "function" || typeof module.redactProviderErrorInPlace !== "function") {
    throw new Error("The installed @microsoft/vally doesn't provide judge provider resolution");
  }
  return module as VallyProviderModule;
}

/** Resolves Vally's `defaults.judge_provider` (passed to graders as `config.provider`) like Vally's own judges. */
export async function resolveJudgeProvider(spec: unknown): Promise<ResolvedJudgeProvider> {
  const vally = await loadVallyProviderModule();
  const { provider, secrets } = vally.resolveJudgeProvider(spec, "defaults.judge_provider");
  return {
    provider,
    redact: (error) => vally.redactProviderErrorInPlace(error, [], secrets),
  };
}
