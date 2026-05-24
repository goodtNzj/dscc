import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { estimateTokenCount, needsCompression, compressHistory, capToolResults } from "./compress.js";
import type Anthropic from "@anthropic-ai/sdk";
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
  it("returns true when prompt_tokens exceeds 75% of context window", () => {
    const usage: UsageInfo = {
      prompt_tokens: 110_000,
      completion_tokens: 1_000,
      total_tokens: 111_000,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    expect(needsCompression(usage, 0, 128_000)).toBe(true);
  });

  it("returns false when prompt_tokens is below 75% threshold", () => {
    const usage: UsageInfo = {
      prompt_tokens: 50_000,
      completion_tokens: 1_000,
      total_tokens: 51_000,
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
      total_tokens: 51_000,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    // Even though estimatedTokens is high, prompt_tokens is used
    expect(needsCompression(usage, 100_000, 128_000)).toBe(false);
  });
});

describe("capToolResults", () => {
  it("returns messages unchanged when no tool results exceed the cap", () => {
    const messages: Anthropic.MessageParam[] = [
      { role: "user", content: "hi" },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "short output" },
        ],
      },
    ];
    const result = capToolResults(messages, 100);
    // The short message is unchanged (same reference)
    expect(result[0]).toBe(messages[0]);
    expect(result[1]).toBe(messages[1]);
  });

  it("truncates oversized tool results and appends a truncation notice", () => {
    const bigOutput = "x".repeat(200);
    const messages: Anthropic.MessageParam[] = [
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: bigOutput },
        ],
      },
    ];
    const result = capToolResults(messages, 50);
    const block = (result[0]!.content as Anthropic.ContentBlockParam[])[0] as Anthropic.ToolResultBlockParam;
    const text = block.content as string;
    expect(text.startsWith("x".repeat(50))).toBe(true);
    expect(text).toContain("chars truncated");
    expect(text).toContain("150"); // 200 - 50 = 150 omitted
  });

  it("leaves non-tool-result blocks and non-user messages untouched", () => {
    const messages: Anthropic.MessageParam[] = [
      { role: "assistant", content: "y".repeat(200) },
      { role: "user", content: "plain string" },
      {
        role: "user",
        content: [
          { type: "text", text: "y".repeat(200) },
          { type: "tool_result", tool_use_id: "t1", content: "short" },
        ],
      },
    ];
    const result = capToolResults(messages, 50);
    expect(result[0]).toBe(messages[0]); // assistant unchanged
    expect(result[1]).toBe(messages[1]); // plain string unchanged
    // text block inside user message is untouched, short tool_result unchanged
    expect(result[2]).toBe(messages[2]);
  });
});

describe("compressHistory", () => {
  const mockProvider: Provider = {
    stream: vi.fn(),
    forkCall: vi.fn().mockResolvedValue(""),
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

  it("returns unchanged messages when total turns ≤ ANCHOR_TURNS + KEEP_LAST_N_TURNS (6)", async () => {
    const messages = [
      { role: "user" as const, content: "hello" },
      { role: "assistant" as const, content: "hi" },
    ];
    const result = await compressHistory(mockProvider, messages);
    expect(result.turnsSummarized).toBe(0);
    expect(result.messages).toEqual(messages);
    expect(mockProvider.summarize).not.toHaveBeenCalled();
  });

  it("compresses the middle section, keeps anchor (first 2 turns) and recent (last 4 turns)", async () => {
    const messages: Anthropic.MessageParam[] = [];
    // Create 8 user turns
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user", content: `user message ${i}` });
      messages.push({ role: "assistant", content: `assistant reply ${i}` });
    }

    const result = await compressHistory(mockProvider, messages);

    // anchor (2) + recent (4) = 6 preserved turns, 2 summarised
    expect(result.turnsSummarized).toBe(2);

    // Summarize called with the MIDDLE section (turns 2 & 3), not turn 0
    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.stringContaining("User: user message 2"),
      undefined
    );

    // ─ Anchor turns are preserved verbatim at the start ─
    expect(result.messages[0]).toEqual({ role: "user",      content: "user message 0" });
    expect(result.messages[1]).toEqual({ role: "assistant", content: "assistant reply 0" });
    expect(result.messages[2]).toEqual({ role: "user",      content: "user message 1" });
    expect(result.messages[3]).toEqual({ role: "assistant", content: "assistant reply 1" });

    // ─ Summary pair follows the anchor ─
    expect(result.messages[4]).toEqual({
      role: "user",
      content: expect.stringContaining("[Context summary of earlier conversation]"),
    });
    expect(result.messages[5]).toEqual({
      role: "assistant",
      content: "Understood. I have the context from the earlier conversation.",
    });

    // ─ First of the recent 4 turns starts at index 6 ─
    expect(result.messages[6]).toEqual({ role: "user", content: "user message 4" });

    // ─ Final message is still the last assistant reply ─
    expect(result.messages[result.messages.length - 1]).toEqual({
      role: "assistant",
      content: "assistant reply 7",
    });
  });

  it("handles content blocks in assistant messages", async () => {
    const messages: Anthropic.MessageParam[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user", content: `msg ${i}` });
      messages.push({
        role: "assistant",
        content: [{ type: "text" as const, text: `reply ${i}` }],
      });
    }

    const result = await compressHistory(mockProvider, messages);

    expect(result.turnsSummarized).toBe(2);
    // Summary is called with the middle section (turns 2 & 3), not turn 0
    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.stringContaining("Assistant: reply 2"),
      undefined
    );
  });

  it("handles non-string user content by JSON-stringifying it", async () => {
    const messages: Anthropic.MessageParam[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user", content: [{ type: "text" as const, text: `content ${i}` }] });
      messages.push({ role: "assistant", content: `reply ${i}` });
    }

    const result = await compressHistory(mockProvider, messages);

    expect(result.turnsSummarized).toBe(2);
    // Middle section starts at turn 2, so summarize sees "content 2"
    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.stringContaining('{"type":"text","text":"content 2"}'),
      undefined
    );
  });

  it("passes abort signal to summarize", async () => {
    const messages: Anthropic.MessageParam[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: "user", content: `msg ${i}` });
      messages.push({ role: "assistant", content: `reply ${i}` });
    }

    const controller = new AbortController();
    await compressHistory(mockProvider, messages, controller.signal);

    expect(mockProvider.summarize).toHaveBeenCalledWith(
      expect.any(String),
      controller.signal
    );
  });
});
