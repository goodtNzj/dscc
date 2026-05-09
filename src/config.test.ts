import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildConfig, getConfigPath } from "./config.js";

describe("buildConfig", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("uses file values when no env vars are set", () => {
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_BASE_URL;
    delete process.env.DEEPSEEK_API_FORMAT;
    delete process.env.DEEPSEEK_MODEL;
    delete process.env.DEEPSEEK_REASONING_EFFORT;

    const config = buildConfig({
      apiKey: "file-key",
      baseUrl: "https://file-url.com",
      apiFormat: "anthropic",
      model: "file-model",
      reasoningEffort: "high",
    });

    expect(config.apiKey).toBe("file-key");
    expect(config.baseUrl).toBe("https://file-url.com");
    expect(config.apiFormat).toBe("anthropic");
    expect(config.model).toBe("file-model");
    expect(config.reasoningEffort).toBe("high");
    expect(config.thinkingEnabled).toBe(true);
    expect(config.maxTokens).toBeNull();
    expect(config.contextWindowTokens).toBe(128_000);
    expect(config.systemPrompt).toContain("You are dscc");
  });

  it("uses env vars to override file config", () => {
    process.env.DEEPSEEK_API_KEY = "env-key";
    process.env.DEEPSEEK_BASE_URL = "https://env-url.com";
    process.env.DEEPSEEK_API_FORMAT = "openai";
    process.env.DEEPSEEK_MODEL = "env-model";
    process.env.DEEPSEEK_REASONING_EFFORT = "max";

    const config = buildConfig({
      apiKey: "file-key",
      baseUrl: "https://file-url.com",
      apiFormat: "anthropic",
      model: "file-model",
      reasoningEffort: "high",
    });

    expect(config.apiKey).toBe("env-key");
    expect(config.baseUrl).toBe("https://env-url.com");
    expect(config.apiFormat).toBe("openai");
    expect(config.model).toBe("env-model");
    expect(config.reasoningEffort).toBe("max");
  });

  it("uses file values as fallback when env vars are not set", () => {
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_BASE_URL;
    delete process.env.DEEPSEEK_API_FORMAT;
    delete process.env.DEEPSEEK_MODEL;
    delete process.env.DEEPSEEK_REASONING_EFFORT;

    const config = buildConfig({
      apiKey: "file-key",
      baseUrl: "https://file-url.com",
      apiFormat: "openai",
      model: "file-model",
      reasoningEffort: "max",
    });

    expect(config.apiKey).toBe("file-key");
    expect(config.baseUrl).toBe("https://file-url.com");
    expect(config.apiFormat).toBe("openai");
    expect(config.model).toBe("file-model");
    expect(config.reasoningEffort).toBe("max");
  });

  it("only applies openai format from env, otherwise uses file value", () => {
    process.env.DEEPSEEK_API_FORMAT = "unknown";
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_BASE_URL;
    delete process.env.DEEPSEEK_MODEL;
    delete process.env.DEEPSEEK_REASONING_EFFORT;

    const config = buildConfig({
      apiKey: "key",
      baseUrl: "https://example.com",
      apiFormat: "anthropic",
      model: "model",
      reasoningEffort: "high",
    });

    // Unknown env format falls back to file value
    expect(config.apiFormat).toBe("anthropic");
  });
});

describe("getConfigPath", () => {
  it("returns a path inside the home directory", () => {
    const path = getConfigPath();
    expect(path).toMatch(/\.dscc[\/]config\.json$/);
  });
});
