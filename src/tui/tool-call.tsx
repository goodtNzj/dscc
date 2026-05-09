import React from "react";
import { Box, Text } from "ink";
import { useAnimation, LOADING_FRAMES } from "./use-animation.js";

interface ToolCallDisplayProps {
  name: string;
  input: Record<string, unknown>;
  result?: string;
  is_error?: boolean;
  is_executing?: boolean;
}

function formatInputSummary(name: string, input: Record<string, unknown>): string {
  if (name === "shell") return input.command as string;
  if (name === "read_file" || name === "write_file" || name === "edit_file")
    return input.path as string;
  if (name === "git") return input.args as string;
  return JSON.stringify(input).slice(0, 100);
}

export function ToolCallDisplay({
  name,
  input,
  result,
  is_error,
  is_executing,
}: ToolCallDisplayProps) {
  const spinner = useAnimation(LOADING_FRAMES, 120);
  const summary = formatInputSummary(name, input);

  return (
    <Box flexDirection="column" marginLeft={2}>
      <Text>
        <Text color={is_error ? "red" : "yellow"}>⏺ </Text>
        <Text bold color={is_error ? "red" : "yellow"}>
          {name}
        </Text>
        <Text dimColor>({summary})</Text>
        {is_executing && <Text color="yellow"> {spinner}</Text>}
      </Text>
      {result !== undefined && (
        <Box marginLeft={2} marginTop={0}>
          <Text color={is_error ? "red" : "gray"}>
            {result.length > 500 ? result.slice(0, 500) + "\n... [truncated]" : result}
          </Text>
        </Box>
      )}
    </Box>
  );
}
