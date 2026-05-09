import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { estimateTokenCount, needsCompression, compressHistory } from "./compress.js";
import type { UsageInfo, Provider } from "./provider/types.js";

describe("estimateTokenCount", () => {
  it("returns an estimate based on JSON string length", () => {
    const messages = [
      { role: "user" as const, content: "hello" },
      { role: "assistant" as const, content: "hi" },
    ];
    const result = estimateTokenCount(messages);
    const expected = Math.ceil(JSON.stringify(messages).length / 4);
    expect(result).toBe(expected);
  });

  it("returns ceil(2/4)=1 for empty array (JSON.stringify '[]' is 2 chars)", () => {
    expect(estimateTokenCount([])).toBe(1);
  });
});

describe("needsCompression", () => {
  it("returns true when prompt_tokens exceeds 80% of context window", () => {
    const usage: UsageInfo = {
      prompt_tokens: 110_000,
      completion_tokens: 1_000,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    expect(needsCompression(usage, 0, 128_000)).toBe(true);
  });

  it("returns false when prompt_tokens is below 80% threshold", () => {
    const usage: UsageInfo = {
      prompt_tokens: 50_000,
      completion_tokens: 1_000,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    expect(needsCompression(usage, 0, 128_000)).toBe(false);
  });

  it("falls back to estimatedTokens when usage is null", () => {
    expect(needsCompression(null, 110_000, 128_000)).toBe(true);
    expect(needsCompression(null, 50_000, 128_000)).toBe(false);
  });

  it("prefers prompt_tokens over estimate when both are available", () => {
    const usage: UsageInfo = {
      prompt_tokens: 50_000,
      completion_tokens: 1_000,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    // Even though estimatedTokens is high, prompt_tokens is used
    expect(needsCompression(usage, 100_000, 128_000)).toBe(false);
  });
});

describe("compressHistory", () => {
  const mockProvider: Provider = {
    stream: vi.fn(),
    summarize: vi.fn().mockResolvedValue("Summary of earlier conversation."),
    setModel: vi.fn(),
    getModel: vi.fn().mockReturnValue("test-model"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns unchanged messages when turns are fewer than KEEP_LAST_N_TURNS", async () => {
    const messages = [
      { role: "user" as const, content: "hello" },
      { role: "assistant" as const, content: "hi" },
    ];
    const result = await compressHistory(mockProvider, messages);
    expect(result.turnsSummarized).toBe(0);
    expect(result.messages).toEqual(messages);
    expect(mockProvider.summarize).not.toHaveBeenCalled();
  });

  it("compresses older turns and keeps last 6 user turns", async () => {
    const messages: any[] = [];
    // Create 8 user turns
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user" as const, content: `user message ${i}` });
      messages.push({ role: "assistant" as const, content: `assistant reply ${i}` });
    }

    const result = await compressHistory(mockProvider, messages);

    expect(result.turnsSummarized).toBe(2); // 8 - 6 = 2
    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.stringContaining("User: user message 0"),
      undefined
    );

    // Compressed result should have: summary user + summary assistant + recent messages
    expect(result.messages[0]).toEqual({
      role: "user",
      content: expect.stringContaining("[Context summary of earlier conversation]"),
    });
    expect(result.messages[1]).toEqual({
      role: "assistant",
      content: "Understood. I have the context from the earlier conversation.",
    });

    // Last 6 user turns should be preserved
    expect(result.messages[2]).toEqual({ role: "user", content: "user message 2" });
    expect(result.messages[result.messages.length - 1]).toEqual({
      role: "assistant",
      content: "assistant reply 7",
    });
  });

  it("handles content blocks in assistant messages", async () => {
    const messages: any[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user" as const, content: `msg ${i}` });
      messages.push({
        role: "assistant" as const,
        content: [{ type: "text" as const, text: `reply ${i}` }],
      });
    }

    const result = await compressHistory(mockProvider, messages);

    expect(result.turnsSummarized).toBe(2);
    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.stringContaining("Assistant: reply 0"),
      undefined
    );
  });

  it("handles non-string user content by JSON-stringifying it", async () => {
    const messages: any[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user" as const, content: [{ type: "text" as const, text: `content ${i}` }] });
      messages.push({ role: "assistant" as const, content: `reply ${i}` });
    }

    const result = await compressHistory(mockProvider, messages);

    expect(result.turnsSummarized).toBe(2);
    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.stringContaining('User: [{"type":"text","text":"content 0"}]'),
      undefined
    );
  });

  it("passes abort signal to summarize", async () => {
    const messages: any[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user" as const, content: `msg ${i}` });
      messages.push({ role: "assistant" as const, content: `reply ${i}` });
    }

    const controller = new AbortController();
    await compressHistory(mockProvider, messages, controller.signal);

    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.any(String),
      controller.signal
    );
  });
});
