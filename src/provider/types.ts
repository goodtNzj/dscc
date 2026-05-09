import type Anthropic from "@anthropic-ai/sdk";

// ---- Content block types (Anthropic-style, used internally) ----

export type ContentBlock = Anthropic.ContentBlock;
export type TextBlock = Anthropic.TextBlock;
export type ThinkingBlock = Anthropic.ThinkingBlock;
export type ToolUseBlock = Anthropic.ToolUseBlock;

export type ToolDefinition = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

// ---- Usage ----

export interface UsageInfo {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

// ---- Normalized stream events (provider → agent) ----

export type ProviderStreamEvent =
  | { type: "thinking_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call_delta"; id: string; arguments_delta: string }
  | { type: "message_complete"; stop_reason: "end_turn" | "tool_use" | "max_tokens"; content_blocks: ContentBlock[]; usage: UsageInfo };

// ---- Provider interface ----

export interface Provider {
  stream(params: {
    messages: Anthropic.MessageParam[];
    system?: string;
    tools?: ToolDefinition[];
    thinking?: boolean;
    reasoning_effort?: "high" | "max";
    max_tokens?: number | null;
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamEvent>;

  summarize(prompt: string, signal?: AbortSignal): Promise<string>;

  setModel(model: string): void;
  getModel(): string;
}

// ---- Agent Events (agent → TUI) ----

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
  | { type: "compression_start" }
  | { type: "compression_complete"; turnsSummarized: number }
  | { type: "agent_complete" }
  | { type: "error"; error: Error };
