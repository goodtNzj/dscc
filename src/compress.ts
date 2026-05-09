import Anthropic from "@anthropic-ai/sdk";
import type { UsageInfo, Provider } from "./provider/types.js";

const COMPRESSION_THRESHOLD = 0.8;
const KEEP_LAST_N_TURNS = 6;

export interface CompressionResult {
  messages: Anthropic.MessageParam[];
  turnsSummarized: number;
}

export function estimateTokenCount(messages: Anthropic.MessageParam[]): number {
  return Math.ceil(JSON.stringify(messages).length / 4);
}

export function needsCompression(
  lastUsage: UsageInfo | null,
  estimatedTokens: number,
  contextLimit: number
): boolean {
  if (lastUsage) {
    return lastUsage.prompt_tokens > contextLimit * COMPRESSION_THRESHOLD;
  }
  return estimatedTokens > contextLimit * COMPRESSION_THRESHOLD;
}

export async function compressHistory(
  provider: Provider,
  messages: Anthropic.MessageParam[],
  signal?: AbortSignal
): Promise<CompressionResult> {
  const userIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === "user") {
      userIndices.push(i);
    }
  }

  const splitPoint = userIndices.length > KEEP_LAST_N_TURNS
    ? userIndices[userIndices.length - KEEP_LAST_N_TURNS]!
    : 0;

  if (splitPoint === 0) {
    return { messages, turnsSummarized: 0 };
  }

  const oldMessages = messages.slice(0, splitPoint);
  const recentMessages = messages.slice(splitPoint);

  const summaryParts: string[] = [];
  for (const msg of oldMessages) {
    if (msg.role === "user") {
      const text = typeof msg.content === "string"
        ? msg.content
        : JSON.stringify(msg.content).slice(0, 500);
      summaryParts.push(`User: ${text}`);
    } else if (msg.role === "assistant") {
      const content = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .filter((b): b is Anthropic.TextBlock => b.type === "text")
              .map((b) => b.text)
              .join("\n")
          : "";
      if (content) summaryParts.push(`Assistant: ${content.slice(0, 500)}`);
    }
  }

  const summaryPrompt = `Summarize the following conversation history concisely, preserving key facts, decisions, code references, and file paths. Keep it under 500 words.\n\n${summaryParts.join("\n\n")}`;

  const summary = await provider.summarize(summaryPrompt, signal);

  const compressedMessages: Anthropic.MessageParam[] = [
    { role: "user", content: `[Context summary of earlier conversation]:\n${summary}` },
    { role: "assistant", content: "Understood. I have the context from the earlier conversation." },
    ...recentMessages,
  ];

  return {
    messages: compressedMessages,
    turnsSummarized: userIndices.length - KEEP_LAST_N_TURNS,
  };
}
