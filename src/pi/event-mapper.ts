/**
 * Event mapper: pi AgentEvent → dscc AgentEvent (TUI-facing).
 *
 * Translates pi SDK's lifecycle events into dscc's TUI callback format.
 * The mapping preserves all fields the TUI expects (stream_start, content_delta,
 * tool_call_*, turn_complete, agent_complete, etc.).
 */

import type { AgentEvent as PiAgentEvent, AgentToolCall } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  ThinkingContent,
  TextContent,
  Usage,
} from "@earendil-works/pi-ai";
import type { AgentEvent, UsageInfo } from "../provider/types.js";

export type DsccEventCallback = (event: AgentEvent) => void;

/** Create a subscriber function that maps pi events to dscc TUI events. */
export function mapPiEventToDscc(callback: DsccEventCallback): (event: PiAgentEvent) => void | Promise<void> {
  return async (event: PiAgentEvent) => {
    const mapped = convertPiEvent(event);
    if (mapped) callback(mapped);
  };
}

/** Convert a single pi event to a dscc event, or null if no mapping exists. */
function convertPiEvent(event: PiAgentEvent): AgentEvent | null {
  switch (event.type) {
    case "agent_start":
      return null; // dscc TUI doesn't use this directly

    case "agent_end":
      return { type: "agent_complete" };

    case "turn_start":
      return null; // internal, not used by TUI

    case "turn_end": {
      const msg = event.message as AssistantMessage;
      if (msg.usage) {
        return {
          type: "turn_complete",
          usage: usageFromPi(msg.usage),
        };
      }
      return null;
    }

    case "message_start":
      // TUI only needs stream_start for assistant messages
      if (event.message.role === "assistant") {
        return { type: "stream_start" };
      }
      return null;

    case "message_update": {
      const ae = event.assistantMessageEvent;
      switch (ae.type) {
        case "text_delta":
          return { type: "content_delta", text: ae.delta };

        case "thinking_delta":
          return { type: "thinking_delta", text: ae.delta };

        case "toolcall_start":
          return { type: "tool_call_start", id: ae.partial.content[0]?.type === "toolCall" ? ae.partial.content[0].id : "", name: "" };

        case "toolcall_delta":
          return { type: "tool_call_arguments_delta", id: "", delta: ae.delta };

        case "toolcall_end": {
          const tc = ae.toolCall;
          return {
            type: "tool_call_complete",
            id: tc.id,
            name: tc.name,
            input: tc.arguments ?? {},
          };
        }
      }
      return null;
    }

    case "message_end":
      return null; // handled via tool_call_complete or message_update

    case "tool_execution_start":
      return {
        type: "tool_execution_start",
        id: event.toolCallId,
        name: event.toolName,
      };

    case "tool_execution_update":
      return null; // TUI has no corresponding event

    case "tool_execution_end": {
      const result = event.result as { content?: Array<{ type: string; text?: string }> };
      const text = result?.content
        ?.filter((c) => c.type === "text")
        .map((c) => (c as TextContent).text)
        .join("\n") ?? String(event.result);

      return {
        type: "tool_execution_complete",
        id: event.toolCallId,
        name: event.toolName,
        result: text,
        is_error: event.isError,
      };
    }

    default:
      return null;
  }
}

/** Map pi Usage → dscc UsageInfo. */
function usageFromPi(usage: Usage): UsageInfo {
  return {
    prompt_tokens: usage.input,
    completion_tokens: usage.output,
    total_tokens: usage.totalTokens,
    cache_read_input_tokens: usage.cacheRead,
    cache_creation_input_tokens: usage.cacheWrite,
  };
}
