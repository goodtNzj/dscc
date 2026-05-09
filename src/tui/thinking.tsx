import React, { useState } from "react";
import { Box, Text } from "ink";
import { useAnimation, THINKING_FRAMES } from "./use-animation.js";

interface ThinkingDisplayProps {
  content: string;
  isStreaming?: boolean;
  durationMs?: number | null;
}

export function ThinkingDisplay({ content, isStreaming, durationMs }: ThinkingDisplayProps) {
  const [expanded, setExpanded] = useState(false);
  const spinner = useAnimation(THINKING_FRAMES, 150);

  const lines = content.split("\n");
  const preview = lines.slice(0, 3).join("\n");
  const isLong = lines.length > 3;

  // Show duration when done
  const durationText = durationMs ? ` (${(durationMs / 1000).toFixed(1)}s)` : "";

  if (isStreaming) {
    return (
      <Box flexDirection="column" marginLeft={2}>
        <Text dimColor>
          {spinner} Thinking{durationText}…
        </Text>
        <Box marginLeft={2}>
          <Text dimColor color="gray">
            {preview}
            {isLong ? "..." : ""}
          </Text>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" marginLeft={2}>
      <Text dimColor>
        ✻ Thought{durationText}{" "}
        {isLong && (
          <Text color="gray">{expanded ? "[collapse]" : `[+${lines.length - 3} lines]`}</Text>
        )}
      </Text>
      {(expanded || !isLong) && (
        <Box marginLeft={2}>
          <Text dimColor color="gray">
            {expanded ? content : preview}
          </Text>
        </Box>
      )}
    </Box>
  );
}
