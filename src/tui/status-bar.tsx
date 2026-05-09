import React from "react";
import { Box, Text } from "ink";
import type { ApiFormat } from "../config.js";

interface StatusBarProps {
  model: string;
  apiFormat: ApiFormat;
  effort: "high" | "max";
  contextPercent: number;
  promptTokens: number;
  contextLimit: number;
  cachePercent: number;
  isRunning: boolean;
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function StatusBar({
  model,
  apiFormat,
  effort,
  contextPercent,
  promptTokens,
  contextLimit,
  cachePercent,
  isRunning,
}: StatusBarProps) {
  const effortColor = effort === "max" ? "red" : "yellow";
  const formatColor = apiFormat === "openai" ? "magenta" : "blue";

  return (
    <Box paddingX={1}>
      <Text bold color="green">
        dscc
      </Text>
      <Text dimColor> │ </Text>
      <Text color={formatColor}>{apiFormat}</Text>
      <Text dimColor> │ </Text>
      <Text color="cyan">{model}</Text>
      <Text dimColor> │ </Text>
      <Text color={effortColor}>effort:{effort}</Text>
      {isRunning && (
        <>
          <Text dimColor> │ </Text>
          <Text color="green">running</Text>
        </>
      )}
      <Box flexGrow={1} />
      <Text dimColor>
        ctx: {formatTokens(promptTokens)}/{formatTokens(contextLimit)} ({contextPercent.toFixed(1)}%)
      </Text>
      <Text dimColor> │ </Text>
      <Text dimColor>cache: {cachePercent.toFixed(0)}%</Text>
    </Box>
  );
}
