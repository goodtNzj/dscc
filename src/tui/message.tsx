import React from "react";
import { Box, Text } from "ink";
import type { ContentBlock, ToolUseBlock } from "../provider/types.js";
import { ThinkingDisplay } from "./thinking.js";
import { ToolCallDisplay } from "./tool-call.js";

export interface ToolCallInfo {
  id: string;
  name: string;
  input: Record<string, unknown>;
  result?: string;
  is_error?: boolean;
  is_executing?: boolean;
}

export interface ConversationEntry {
  id: number;
  type: "user" | "assistant" | "system";
  content: string;
  blocks?: ContentBlock[];
  reasoningContent?: string;
  reasoningDurationMs?: number | null;
  toolCalls?: ToolCallInfo[];
  isStreaming?: boolean;
}

export function MessageItem({ entry }: { entry: ConversationEntry }) {
  if (entry.type === "user") {
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text bold color="cyan">
          {">"} You
        </Text>
        <Text>  {entry.content}</Text>
      </Box>
    );
  }

  if (entry.type === "system") {
    return (
      <Box marginTop={1}>
        <Text dimColor color="gray">
          {entry.content}
        </Text>
      </Box>
    );
  }

  // Assistant message
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color="green">
        ⏺{" "}
        {entry.isStreaming && (
          <Text color="green" dimColor>
            streaming...
          </Text>
        )}
      </Text>

      {/* Thinking/reasoning */}
      {entry.reasoningContent && (
        <ThinkingDisplay
          content={entry.reasoningContent}
          isStreaming={entry.isStreaming && !entry.content}
          durationMs={entry.reasoningDurationMs}
        />
      )}

      {/* Text content */}
      {entry.content && (
        <Box marginLeft={2} flexDirection="column">
          <Text>{entry.content}</Text>
          {entry.isStreaming && <Text color="green">▍</Text>}
        </Box>
      )}

      {/* Tool calls */}
      {entry.toolCalls?.map((tc) => (
        <ToolCallDisplay key={tc.id} {...tc} />
      ))}

      {/* Streaming with no content yet */}
      {entry.isStreaming && !entry.content && !entry.reasoningContent && !entry.toolCalls?.length && (
        <Box marginLeft={2}>
          <Text color="green" dimColor>
            ...
          </Text>
        </Box>
      )}
    </Box>
  );
}
