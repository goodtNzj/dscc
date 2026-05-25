/**
 * PiProviderAdapter — implements dscc's Provider interface using pi SDK.
 *
 * Used by the sub-agent system which still depends on the Provider interface.
 * Streams via pi's streamSimple and converts pi event types to dscc's
 * ProviderStreamEvent format.
 */

import type { Provider, ToolDefinition, UsageInfo, ProviderStreamEvent, Message } from "../provider/types.js";
import { streamSimple, completeSimple, getModel, type Model } from "@earendil-works/pi-ai";

export interface PiProviderAdapterOptions {
  apiKey: string;
  baseUrl?: string;
  model: string;
}

export class PiProviderAdapter implements Provider {
  private _model: string;
  private baseUrl?: string;
  private apiKey: string;

  constructor(opts: PiProviderAdapterOptions) {
    this._model = opts.model;
    this.baseUrl = opts.baseUrl;
    this.apiKey = opts.apiKey;
  }

  getModel(): string { return this._model; }
  setModel(model: string): void { this._model = model; }

  async *stream(params: {
    messages: Message[];
    system?: string;
    tools?: ToolDefinition[];
    thinking?: boolean;
    reasoning_effort?: "high" | "max";
    max_tokens?: number | null;
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamEvent> {
    const model = this.resolveModel();

    const converted = convertMessagesToPi(params.messages);
    const piTools = params.tools ? convertToolsToPi(params.tools) : undefined;

    const response = await streamSimple(model, {
      systemPrompt: params.system,
      messages: converted as any,
      tools: piTools,
    }, {
      signal: params.signal,
      maxTokens: params.max_tokens ?? undefined,
      reasoning: params.thinking ? (params.reasoning_effort === "max" ? "xhigh" : "high") : undefined,
    });

    for await (const event of response) {
      switch (event.type) {
        case "start":
        case "text_start":
        case "text_end":
        case "thinking_start":
        case "thinking_end":
          break;

        case "text_delta":
          yield { type: "text_delta", text: event.delta };
          break;

        case "thinking_delta":
          yield { type: "thinking_delta", text: event.delta };
          break;

        case "toolcall_start":
          yield { type: "tool_call_start", id: "", name: "" };
          break;

        case "toolcall_delta":
          yield { type: "tool_call_delta", id: "", arguments_delta: event.delta };
          break;

        case "toolcall_end":
          yield { type: "tool_call_start", id: event.toolCall.id, name: event.toolCall.name };
          break;

        case "done":
        case "error": {
          const final = await response.result();
          const blocks = convertPiContentToBlocks(final.content);
          yield {
            type: "message_complete",
            stop_reason: mapStopReason(final.stopReason),
            content_blocks: blocks,
            usage: mapUsage(final.usage),
          };
          break;
        }
      }
    }
  }

  async forkCall(params: {
    messages: Message[];
    system?: string;
    tools?: ToolDefinition[];
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const model = this.resolveModel();
    const converted = convertMessagesToPi(params.messages);
    const piTools = params.tools ? convertToolsToPi(params.tools) : undefined;

    try {
      const response = await completeSimple(model, {
        systemPrompt: params.system,
        messages: converted as any,
        tools: piTools,
      }, {
        maxTokens: params.maxTokens,
        signal: params.signal,
      });

      let text = "";
      for (const block of response.content) {
        if (block.type === "text") text += block.text;
      }
      return text;
    } catch (err) {
      return `[Fork call error: ${(err as Error).message}]`;
    }
  }

  async summarize(prompt: string, signal?: AbortSignal): Promise<string> {
    const model = this.resolveModel();
    try {
      const response = await completeSimple(model, {
        messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
      }, { signal });

      let text = "";
      for (const block of response.content) {
        if (block.type === "text") text += block.text;
      }
      return text;
    } catch {
      return "";
    }
  }

  private resolveModel(): Model<any> {
    try { return getModel("deepseek", this._model as any); } catch { /* continue */ }
    try { return getModel("anthropic", this._model as any); } catch { /* continue */ }
    try { return getModel("openai", this._model as any); } catch { /* continue */ }

    // Fallback: custom model with user's baseUrl
    return {
      id: this._model,
      name: this._model,
      api: "openai-completions",
      provider: "deepseek",
      baseUrl: this.baseUrl ?? "https://api.deepseek.com",
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 8192,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
    };
  }
}

// ── Conversion helpers ─────────────────────────────────────────────────────────

function convertMessagesToPi(messages: Message[]): any[] {
  return messages; // pi Message[] is already compatible
}

function convertToolsToPi(tools: ToolDefinition[]): any[] {
  return tools.map(t => ({
    name: t.name,
    description: t.description,
    parameters: t.input_schema,
  }));
}

function convertPiContentToBlocks(content: any[]): any[] {
  return content.map(block => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "thinking") return { type: "thinking", thinking: block.thinking };
    if (block.type === "toolCall") return { type: "tool_use", id: block.id, name: block.name, input: block.arguments };
    return { type: "text", text: JSON.stringify(block) };
  });
}

function mapStopReason(reason: string): "end_turn" | "tool_use" | "max_tokens" {
  switch (reason) {
    case "toolUse": return "tool_use";
    case "length": return "max_tokens";
    default: return "end_turn";
  }
}

function mapUsage(usage: import("@earendil-works/pi-ai").Usage | undefined): UsageInfo {
  if (!usage) return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  return {
    prompt_tokens: usage.input,
    completion_tokens: usage.output,
    total_tokens: usage.totalTokens,
    cache_read_input_tokens: usage.cacheRead,
    cache_creation_input_tokens: usage.cacheWrite,
  };
}
