import Anthropic from "@anthropic-ai/sdk";
import type { Provider, ProviderStreamEvent, UsageInfo, ToolDefinition, ContentBlock } from "./types.js";

export interface AnthropicProviderOptions {
  apiKey: string;
  baseUrl: string; // e.g. "https://api.deepseek.com" — will append /anthropic
  model: string;
}

export class AnthropicProvider implements Provider {
  private client: Anthropic;
  private model: string;

  constructor(opts: AnthropicProviderOptions) {
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      baseURL: `${opts.baseUrl}/anthropic`,
    });
    this.model = opts.model;
  }

  async *stream(params: {
    messages: Anthropic.MessageParam[];
    system?: string;
    tools?: ToolDefinition[];
    thinking?: boolean;
    reasoning_effort?: "high" | "max";
    max_tokens?: number | null;
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamEvent> {
    // ── Cache-control placement (DeepSeek Anthropic-compatible endpoint) ────────
    // Three explicit breakpoints maximise prefix-cache hits:
    //   1. System prompt  — always the same text, so it lands in cache on the
    //      very first turn and every subsequent turn hits it for free.
    //   2. Last tool      — tool list is fixed for the session; caching after
    //      the final tool covers the entire tool prefix.
    //   3. History anchor — the last “stable” message (messages[-2], just before
    //      the current user turn) creates a growing cache unit: each new turn
    //      extends the cached prefix by one assistant + one user block.
    const systemBlocks: Anthropic.TextBlockParam[] = params.system
      ? [{ type: "text", text: params.system, cache_control: { type: "ephemeral" } }]
      : [];

    const tools = params.tools?.map((t, i, arr) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema as Anthropic.Tool.InputSchema,
      // Mark the last tool so [system + all tools] forms one cached prefix unit.
      ...(i === arr.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
    }));

    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: params.max_tokens ?? 16384,
        system: systemBlocks,
        messages: markHistoryBoundary(params.messages),
        tools,
        ...(params.thinking
          ? { thinking: { type: "enabled" as const, budget_tokens: 10000 } }
          : {}),
        ...(params.reasoning_effort
          ? { output_config: { effort: params.reasoning_effort } }
          : {}),
      },
      { signal: params.signal }
    );

    const toolCallIds: string[] = [];

    for await (const event of stream) {
      if (event.type === "content_block_delta") {
        const delta = event.delta;
        if (delta.type === "thinking_delta") {
          yield { type: "thinking_delta", text: delta.thinking };
        } else if (delta.type === "text_delta") {
          yield { type: "text_delta", text: delta.text };
        } else if (delta.type === "input_json_delta") {
          const lastId = toolCallIds[toolCallIds.length - 1] ?? "";
          yield { type: "tool_call_delta", id: lastId, arguments_delta: delta.partial_json };
        }
      } else if (event.type === "content_block_start") {
        const block = event.content_block;
        if (block.type === "tool_use") {
          toolCallIds.push(block.id);
          yield { type: "tool_call_start", id: block.id, name: block.name };
        }
      }
    }

    const finalMessage = await stream.finalMessage();
    if (finalMessage) {
      yield {
        type: "message_complete",
        stop_reason: (finalMessage.stop_reason === "tool_use" || finalMessage.stop_reason === "max_tokens"
          ? finalMessage.stop_reason
          : "end_turn"),
        content_blocks: finalMessage.content as ContentBlock[],
        usage: extractAnthropicUsage(finalMessage.usage),
      };
    }
  }

  setModel(model: string): void { this.model = model; }
  getModel(): string { return this.model; }

  /**
   * Fork call: reuses the same [system + tools + messages] prefix as the main
   * conversation so DeepSeek's prefix cache is shared.
   *
   * Cache pre-warm: markHistoryBoundary marks messages[-2] = last assistant turn,
   * which is exactly the boundary the next main-agent turn will also mark.
   * This pre-warms that cache unit one step ahead.
   */
  async forkCall(params: {
    messages: Anthropic.MessageParam[];
    system?: string;
    tools?: ToolDefinition[];
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    // Same cache-control structure as stream() — identical token prefix
    const systemBlocks: Anthropic.TextBlockParam[] = params.system
      ? [{ type: "text", text: params.system, cache_control: { type: "ephemeral" } }]
      : [];

    const tools = params.tools?.map((t, i, arr) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema as Anthropic.Tool.InputSchema,
      ...(i === arr.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
    }));

    const response = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: params.maxTokens ?? 2048,
        system: systemBlocks,
        // markHistoryBoundary stamps cache_control on messages[-2] =
        // the last real assistant turn, pre-warming the boundary that the
        // next main-agent turn will also mark.
        messages: markHistoryBoundary(params.messages),
        ...(tools && tools.length > 0 ? { tools } : {}),
      },
      { signal: params.signal }
    );

    // Extract text only — ignore tool_use blocks (extraction prompt says
    // "do not call tools"; if the model disobeys we just get no extraction).
    const textBlock = response.content.find((b) => b.type === "text");
    return (textBlock as Anthropic.TextBlock)?.text ?? "";
  }

  async summarize(prompt: string, signal?: AbortSignal): Promise<string> {
    const response = await this.client.messages.create(
      {
        model: this.model.replace("v4-pro", "v4-flash").replace("v3-pro", "v3-flash"),
        max_tokens: 2048,
        system: "Summarize concisely. Preserve key facts, decisions, and code references.",
        messages: [{ role: "user", content: prompt }],
      },
      { signal }
    );
    const textBlock = response.content.find((b) => b.type === "text");
    return (textBlock as Anthropic.TextBlock)?.text ?? "";
  }
}

function extractAnthropicUsage(u?: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null): UsageInfo {
  return {
    prompt_tokens: u?.input_tokens ?? 0,
    completion_tokens: u?.output_tokens ?? 0,
    total_tokens: (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0),
    cache_read_input_tokens: u?.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: u?.cache_creation_input_tokens ?? 0,
  };
}

// ── Cache-boundary injection ───────────────────────────────────────────────────────────
//
// Adds cache_control: { type: "ephemeral" } to the last content block of
// messages[length-2] (the message just before the current user turn).  This
// tells the Anthropic-compatible endpoint to persist a cache prefix unit
// ending at that block, so the next request hits the cache for everything
// up to and including the most-recent stable history entry.
//
// The function is a pure transform — it never mutates the caller’s array.
function markHistoryBoundary(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  // Need at least 2 messages; with fewer there is no stable-history boundary.
  if (messages.length < 2) return messages;

  const result = [...messages];
  const idx = messages.length - 2;
  result[idx] = withCacheControlOnLastBlock(messages[idx]!);
  return result;
}

function withCacheControlOnLastBlock(msg: Anthropic.MessageParam): Anthropic.MessageParam {
  const content = msg.content;

  // Plain string → wrap in a TextBlockParam so we can attach cache_control.
  if (typeof content === "string") {
    return {
      ...msg,
      content: [{ type: "text" as const, text: content, cache_control: { type: "ephemeral" as const } }],
    };
  }

  if (!Array.isArray(content) || content.length === 0) return msg;

  const newContent = [...content];

  // Walk backwards to find the last block that accepts cache_control.
  // Anthropic’s spec allows it on text, tool_result, and tool_use blocks;
  // thinking / redacted_thinking blocks do not support it.
  for (let i = newContent.length - 1; i >= 0; i--) {
    const block = newContent[i]!;
    if (block.type === "text") {
      newContent[i] = { ...block, cache_control: { type: "ephemeral" as const } };
      return { ...msg, content: newContent };
    } else if (block.type === "tool_result") {
      newContent[i] = { ...block, cache_control: { type: "ephemeral" as const } };
      return { ...msg, content: newContent };
    } else if (block.type === "tool_use") {
      newContent[i] = { ...block, cache_control: { type: "ephemeral" as const } };
      return { ...msg, content: newContent };
    }
    // Skip thinking / redacted_thinking — no cache_control support.
  }

  return msg;
}
