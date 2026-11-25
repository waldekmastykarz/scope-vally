import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveJudgeProvider } from "../src/provider.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("judge provider", () => {
  it("resolves Vally's judge_provider through the installed Vally and redacts its credentials", async () => {
    vi.stubEnv("SCOPE_TEST_JUDGE_KEY", "sk-scope-test-secret-value");

    const resolved = await resolveJudgeProvider({
      type: "openai",
      baseUrl: "https://judge.example.test/v1",
      apiKeyEnv: "SCOPE_TEST_JUDGE_KEY",
    });
    const error = new Error("401 for key sk-scope-test-secret-value");
    resolved.redact(error);

    expect(resolved.provider).toEqual({
      type: "openai",
      baseUrl: "https://judge.example.test/v1",
      apiKey: "sk-scope-test-secret-value",
    });
    expect(error.message).not.toContain("sk-scope-test-secret-value");
  });

  it("fails when the provider's credential variable is missing", async () => {
    await expect(resolveJudgeProvider({
      baseUrl: "https://judge.example.test/v1",
      apiKeyEnv: "SCOPE_TEST_MISSING_JUDGE_KEY",
    })).rejects.toThrow(/SCOPE_TEST_MISSING_JUDGE_KEY/);
  });
});
