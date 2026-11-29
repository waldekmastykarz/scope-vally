import { afterEach, describe, expect, it, vi } from "vitest";
import { judgeEnvironment, judgeSessionSettings } from "../src/judge-client.js";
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

describe("judge environment", () => {
  it("removes ambient COPILOT_PROVIDER_* variables regardless of case", () => {
    expect(judgeEnvironment({
      COPILOT_PROVIDER_BASE_URL: "https://ambient.example.test",
      Copilot_Provider_Api_Key: "ambient-key",
      GITHUB_TOKEN: "token",
      PATH: "/bin",
    })).toEqual({ GITHUB_TOKEN: "token", PATH: "/bin" });
  });
});

describe("Copilot SDK judge settings", () => {
  it("maps Vally provider settings to the SDK's named provider and model options", () => {
    expect(judgeSessionSettings("deployment", {
      reasoningEffort: "high",
      provider: {
        type: "openai",
        baseUrl: "https://judge.example.test/v1",
        apiKey: "secret-key",
        modelId: "gpt-4o",
        wireModel: "deployment",
        maxOutputTokens: 4096,
      },
    })).toEqual({
      model: "scope-judge/deployment",
      inference: {
        reasoningEffort: "high",
        providers: [{
          name: "scope-judge",
          type: "openai",
          baseUrl: "https://judge.example.test/v1",
          apiKey: "secret-key",
        }],
        models: [{
          provider: "scope-judge",
          id: "deployment",
          modelId: "gpt-4o",
          wireModel: "deployment",
          maxOutputTokens: 4096,
        }],
      },
    });
  });
});
