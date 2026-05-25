// dscc type definitions — re-exports pi SDK types + dscc-specific types.
// The AgentEvent union is dscc's own TUI-facing event format, mapped from pi AgentEvent.
// The Provider interface is used by the sub-agent system; implemented by PiProviderAdapter.

import type { Usage, TextContent, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";

// ---- Simple Message type (for message history, session, provider calls) ----
// Plain data structure — not pi SDK's rich Message type with api/provider/model metadata.

export type Message =
  | { role: "user"; content: string; timestamp: number }
  | { role: "assistant"; content: ContentBlock[]; timestamp: number }
  | { role: "user"; content: ToolResultBlock[]; timestamp: number };

export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string };

// ---- Content block types (internal, used by subagent runtime) ----
// These match the Anthropic-compatible format emitted by PiProviderAdapter.

export type ContentBlock = TextBlock | ThinkingContentInternal | ToolUseBlock;
export type TextBlock = { type: "text"; text: string };
export type ThinkingContentInternal = { type: "thinking"; thinking: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };

// ---- Tool definition (dscc format, for backward compat with existing tools) ----

export type ToolDefinition = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

// ---- Usage (dscc format — maps from pi Usage) ----

export interface UsageInfo {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export function usageFromPi(usage: Usage): UsageInfo {
  return {
    prompt_tokens: usage.input,
    completion_tokens: usage.output,
    total_tokens: usage.totalTokens,
    cache_read_input_tokens: usage.cacheRead,
    cache_creation_input_tokens: usage.cacheWrite,
  };
}

// ---- Normalized stream events (provider → agent/subagent) ----

export type ProviderStreamEvent =
  | { type: "thinking_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call_delta"; id: string; arguments_delta: string }
  | { type: "message_complete"; stop_reason: "end_turn" | "tool_use" | "max_tokens"; content_blocks: ContentBlock[]; usage: UsageInfo };

// ---- Provider interface (used by sub-agent system) ----
// Implemented by PiProviderAdapter which wraps pi SDK.

export interface Provider {
  stream(params: {
    messages: Message[];
    system?: string;
    tools?: ToolDefinition[];
    thinking?: boolean;
    reasoning_effort?: "high" | "max";
    max_tokens?: number | null;
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamEvent>;

  forkCall(params: {
    messages: Message[];
    system?: string;
    tools?: ToolDefinition[];
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<string>;

  summarize(prompt: string, signal?: AbortSignal): Promise<string>;

  setModel(model: string): void;
  getModel(): string;
}

// ---- Agent Events (agent → TUI) ----
// These types are produced by the event-mapper layer that translates pi AgentEvent
// into dscc's TUI format.

export type AgentEvent =
  | { type: "stream_start" }
  | { type: "thinking_delta"; text: string }
  | { type: "content_delta"; text: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call_arguments_delta"; id: string; delta: string }
  | { type: "tool_call_complete"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_execution_start"; id: string; name: string }
  | { type: "tool_execution_complete"; id: string; name: string; result: string; is_error: boolean }
  | { type: "turn_complete"; usage: UsageInfo }
  | { type: "repin_check"; fingerprint: string; drifted: boolean; stabilityPct: number }
  | { type: "compression_start" }
  | { type: "compression_complete"; turnsSummarized: number }
  | { type: "agent_complete" }
  | { type: "error"; error: Error };
