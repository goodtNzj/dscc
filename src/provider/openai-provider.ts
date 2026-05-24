import OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";
import type { Provider, ProviderStreamEvent, UsageInfo, ToolDefinition, ContentBlock } from "./types.js";

export interface OpenAIProviderOptions {
  apiKey: string;
  baseUrl: string; // e.g. "https://api.deepseek.com" or "https://api.openai.com/v1"
  model: string;
}

// ── Deterministic translation: Anthropic messages → OpenAI messages ──────────
// DeepSeek's prefix cache is keyed on the exact byte sequence of each request.
// To keep the cache hit rate high across turns we follow the three-region model
// from Reasonix / CodeWhale:
//
//   IMMUTABLE PREFIX  system message + tool list  (fixed for the whole session)
//   APPEND-ONLY LOG   conversation turns           (grow monotonically, no edits)
//   VOLATILE SCRATCH  reasoning_content / thinking (stripped — never sent back)
//
// Rules for cache preservation:
//   1. System prompt  → first message, always identical text.
//   2. Messages       → append-only; translation is a pure function of input.
//   3. Tool list      → fixed order, same shape every request.
//   4. Thinking       → DROPPED from outgoing messages (volatile scratch).
//      Sending back reasoning_content would make every assistant block unique
//      and destroy the stable prefix that earlier turns built up in the cache.

type UserMsg = { role: "user"; content: string | Anthropic.ContentBlockParam[] };
type AssistantMsg = { role: "assistant"; content: string | Anthropic.ContentBlockParam[] };

function translateMessages(messages: Anthropic.MessageParam[]): OpenAI.ChatCompletionMessageParam[] {
  const result: OpenAI.ChatCompletionMessageParam[] = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      result.push(...translateUserMessage(msg as UserMsg));
    } else if (msg.role === "assistant") {
      result.push(translateAssistantMessage(msg as AssistantMsg));
    }
  }

  return result;
}

function translateUserMessage(msg: UserMsg): OpenAI.ChatCompletionMessageParam[] {
  const content = msg.content;
  // Simple string content
  if (typeof content === "string") {
    return [{ role: "user", content }];
  }

  // Array of content blocks — extract tool_result blocks as separate tool messages
  const results: OpenAI.ChatCompletionMessageParam[] = [];
  const textParts: string[] = [];
  const blocks = content as Anthropic.ContentBlockParam[];

  for (const block of blocks) {
    if (block.type === "tool_result") {
      results.push({
        role: "tool",
        tool_call_id: block.tool_use_id,
        content: block.content as string,
      });
    } else if (block.type === "text") {
      textParts.push(block.text);
    }
  }

  if (textParts.length > 0) {
    results.unshift({ role: "user", content: textParts.join("\n") });
  }

  return results.length > 0 ? results : [{ role: "user", content: "" }];
}

function translateAssistantMessage(msg: AssistantMsg): OpenAI.ChatCompletionMessageParam {
  const content = msg.content;
  if (typeof content === "string") {
    return { role: "assistant", content };
  }

  const blocks = content as Anthropic.ContentBlockParam[];
  const textParts: string[] = [];
  const toolCalls: OpenAI.ChatCompletionMessageToolCall[] = [];

  for (const block of blocks) {
    if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: { name: block.name, arguments: JSON.stringify(block.input) },
      });
    }
    // thinking blocks are not sent back to OpenAI (no equivalent)
  }

  return {
    role: "assistant",
    content: textParts.length > 0 ? textParts.join("\n") : null,
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };
}

function translateTools(tools: ToolDefinition[]): OpenAI.ChatCompletionTool[] {
  return tools.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

// ---- OpenAI Provider ----

export class OpenAIProvider implements Provider {
  private client: OpenAI;
  private model: string;

  constructor(opts: OpenAIProviderOptions) {
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl });
    this.model = opts.model;
  }

  setModel(m: string): void { this.model = m; }
  getModel(): string { return this.model; }

  /**
   * Fork call: reuses the same [system + tools + messages] prefix as the main
   * conversation for OpenAI-format endpoints.
   *
   * DeepSeek's prefix cache (OpenAI format) is keyed on the byte sequence of
   * the request. Sending the same system + tool list + message history as the
   * main agent ensures the cached prefix is reused. The appended extraction
   * user message is the only new cost.
   */
  async forkCall(params: {
    messages: Anthropic.MessageParam[];
    system?: string;
    tools?: ToolDefinition[];
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const openaiMessages: OpenAI.ChatCompletionMessageParam[] = [];
    if (params.system) {
      openaiMessages.push({ role: "system", content: params.system });
    }
    openaiMessages.push(...translateMessages(params.messages));

    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: params.maxTokens ?? 2048,
      messages: openaiMessages,
      ...(params.tools?.length ? { tools: translateTools(params.tools) } : {}),
    };

    const response = await this.client.chat.completions.create(
      body as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming,
      { signal: params.signal as RequestInit["signal"] as undefined }
    );

    // Extract text only; ignore tool_use responses.
    return response.choices[0]?.message?.content ?? "";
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
    const openaiMessages: OpenAI.ChatCompletionMessageParam[] = [];

    // Stable system prompt as first message
    if (params.system) {
      openaiMessages.push({ role: "system", content: params.system });
    }
    openaiMessages.push(...translateMessages(params.messages));

    const body: Record<string, unknown> = {
      model: this.model,
      messages: openaiMessages,
      stream: true,
      stream_options: { include_usage: true },
      ...(params.tools?.length ? { tools: translateTools(params.tools) } : {}),
      ...(params.thinking ? { thinking: { type: "enabled" }, reasoning_effort: params.reasoning_effort } : {}),
      ...(params.max_tokens != null ? { max_tokens: params.max_tokens } : {}),
    };

    const stream = await this.client.chat.completions.create(body as unknown as OpenAI.ChatCompletionCreateParamsStreaming, {
      signal: params.signal as RequestInit["signal"] as undefined,
    });

    // Accumulators for streaming assembly
    let reasoning = "";
    let content = "";
    const toolCallMap = new Map<number, { id: string; name: string; arguments: string }>();

    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;

      if (delta) {
        // Reasoning/thinking content
        if ((delta as { reasoning_content?: string }).reasoning_content) {
          const text = (delta as { reasoning_content: string }).reasoning_content;
          reasoning += text;
          yield { type: "thinking_delta", text };
        }

        // Text content
        if (delta.content) {
          content += delta.content;
          yield { type: "text_delta", text: delta.content };
        }

        // Tool calls
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index;
            if (!toolCallMap.has(idx)) {
              const id = tc.id ?? `tc_${idx}`;
              const name = tc.function?.name ?? "";
              toolCallMap.set(idx, { id, name, arguments: "" });
              yield { type: "tool_call_start", id, name };
            }
            if (tc.function?.arguments) {
              toolCallMap.get(idx)!.arguments += tc.function.arguments;
              yield {
                type: "tool_call_delta",
                id: toolCallMap.get(idx)!.id,
                arguments_delta: tc.function.arguments,
              };
            }
            if (tc.id) toolCallMap.get(idx)!.id = tc.id;
            if (tc.function?.name) toolCallMap.get(idx)!.name = tc.function.name;
          }
        }
      }

      // Final chunk with finish_reason
      if (choice?.finish_reason) {
        const contentBlocks: ContentBlock[] = [];
        if (reasoning) {
          contentBlocks.push({ type: "thinking", thinking: reasoning } as ContentBlock);
        }
        if (content) {
          contentBlocks.push({ type: "text", text: content } as ContentBlock);
        }
        for (const [, tc] of toolCallMap) {
          let input: Record<string, unknown>;
          try { input = JSON.parse(tc.arguments); } catch { input = { _raw: tc.arguments }; }
          contentBlocks.push({ type: "tool_use", id: tc.id, name: tc.name, input } as ContentBlock);
        }

        const stopReason = mapStopReason(choice.finish_reason);

        // Usage might come in a separate final chunk or here
        const usage = chunk.usage
          ? extractOpenAIUsage(chunk.usage)
          : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

        yield {
          type: "message_complete",
          stop_reason: stopReason,
          content_blocks: contentBlocks,
          usage,
        };
      }

      // Usage-only final chunk
      if (!choice && chunk.usage) {
        // Already yielded message_complete above; update usage if needed
      }
    }
  }

  async summarize(prompt: string, signal?: AbortSignal): Promise<string> {
    const response = await this.client.chat.completions.create(
      {
        model: this.model.replace("v4-pro", "v4-flash").replace("v3-pro", "v3-flash"),
        max_tokens: 2048,
        messages: [
          { role: "system", content: "Summarize concisely. Preserve key facts, decisions, and code references." },
          { role: "user", content: prompt },
        ],
      },
      { signal: signal as RequestInit["signal"] as undefined }
    );
    return response.choices[0]?.message?.content ?? "";
  }
}

function mapStopReason(reason: string): "end_turn" | "tool_use" | "max_tokens" {
  if (reason === "tool_calls") return "tool_use";
  if (reason === "length") return "max_tokens";
  return "end_turn";
}

function extractOpenAIUsage(u: OpenAI.CompletionUsage): UsageInfo {
  return {
    prompt_tokens: u.prompt_tokens ?? 0,
    completion_tokens: u.completion_tokens ?? 0,
    total_tokens: u.total_tokens ?? 0,
    cache_read_input_tokens: (u as { prompt_cache_hit_tokens?: number }).prompt_cache_hit_tokens ?? 0,
    cache_creation_input_tokens: (u as { prompt_cache_miss_tokens?: number }).prompt_cache_miss_tokens ?? 0,
  };
}
