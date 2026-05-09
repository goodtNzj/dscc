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
    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: params.max_tokens ?? 16384,
        system: params.system ?? "",
        messages: params.messages,
        tools: params.tools?.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.input_schema as Anthropic.Tool.InputSchema,
        })),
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
