import Anthropic from "@anthropic-ai/sdk";
import type { UsageInfo, Provider } from "./provider/types.js";

// ── Tuning constants ───────────────────────────────────────────────────────────

// Fire compression at 75 % (vs. 80 %) so there is still budget headroom for
// the fold-summary call itself plus a few tool-use iterations (Reasonix uses
// 75 % as HISTORY_FOLD_THRESHOLD).
const COMPRESSION_THRESHOLD = 0.75;

// After anchor turns are pinned, keep the last 4 user turns verbatim.
// anchor (2) + recent (4) = 6 total minimum — same guarantee as before.
const KEEP_LAST_N_TURNS = 4;

// ── Cache-stability invariant (inspired by Reasonix / CodeWhale) ──────────────
// DeepSeek's prefix cache is byte-exact: a request hits the cache only when its
// full prefix matches a previously-persisted cache unit.  Replacing the entire
// history (old behaviour) invalidates every cached prefix.  Keeping the first
// ANCHOR_TURNS user turns untouched preserves the portion of the conversation
// that DeepSeek has already cached, so subsequent turns continue to get cache
// hits on that anchor even after compression fires.
//
// Layout after anchor-aware compression:
//   [anchor: user₁ ast₁ … userₙ astₙ]  ← immutable, stays in cache
//   [summary user / summary ack]        ← replaces the discarded middle
//   [recent: last KEEP_LAST_N_TURNS user turns]
const ANCHOR_TURNS = 2;

// ── Tool-result capping (inspired by Reasonix TURN_END_RESULT_CAP) ─────────────
// Oversized tool outputs (large file reads, long shell output) are the primary
// cause of context bloat.  Capping each result at ~3 000 tokens keeps the
// append-only log lean without discarding information the model just used.
// 12 000 chars ≈ 3 000 tokens (4 chars/token average).
export const TOOL_RESULT_CHAR_CAP = 12_000;

/**
 * Truncate any tool-result content block that exceeds `maxChars` characters.
 * Returns a shallow-copied messages array; unaffected messages are returned
 * by reference (no allocation cost).  Call this before appending tool results
 * to the history so the compact form is what gets cached and summarised.
 */
export function capToolResults(
  messages: Anthropic.MessageParam[],
  maxChars = TOOL_RESULT_CHAR_CAP,
): Anthropic.MessageParam[] {
  return messages.map((msg) => {
    if (msg.role !== "user") return msg;
    const content = msg.content;
    if (!Array.isArray(content)) return msg;

    let changed = false;
    const newContent = content.map((block) => {
      if (block.type !== "tool_result") return block;
      const text = typeof block.content === "string" ? block.content : "";
      if (text.length <= maxChars) return block;
      changed = true;
      const omitted = text.length - maxChars;
      return {
        ...block,
        content:
          text.slice(0, maxChars) +
          `\n\n[...${omitted} chars truncated — use read_file to see the full output if needed]`,
      };
    });

    return changed ? { ...msg, content: newContent } : msg;
  });
}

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
  signal?: AbortSignal,
  options?: { keepRecentTurns?: number }
): Promise<CompressionResult> {
  const effectiveKeep = options?.keepRecentTurns ?? KEEP_LAST_N_TURNS;

  const userIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === "user") {
      userIndices.push(i);
    }
  }

  // Need at least anchor + 1 compressible + recent turns to do anything useful.
  if (userIndices.length <= ANCHOR_TURNS + effectiveKeep) {
    return { messages, turnsSummarized: 0 };
  }

  // The anchor boundary: index of the (ANCHOR_TURNS)-th user message.
  // All messages *before* this index are kept verbatim (immutable prefix).
  const anchorEndIdx = userIndices[ANCHOR_TURNS]!;

  // The recent boundary: index of the (effectiveKeep)-th user message from the end.
  const splitPoint = userIndices[userIndices.length - effectiveKeep]!;

  if (anchorEndIdx >= splitPoint) {
    // Nothing left to compress between the anchor and the recent window.
    return { messages, turnsSummarized: 0 };
  }

  // Three regions:
  const anchorMessages  = messages.slice(0, anchorEndIdx);   // immutable prefix
  const middleMessages  = messages.slice(anchorEndIdx, splitPoint); // to summarise
  const recentMessages  = messages.slice(splitPoint);         // kept verbatim

  // Build summary text from the middle section only.
  const summaryParts: string[] = [];
  for (const msg of middleMessages) {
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

  // Build a richer summary prompt (inspired by Reasonix buildFoldSummaryInstruction):
  // preserve the user's original objective, all negative constraints, decisions,
  // files touched, and open todos — not a turn-by-turn play-by-play.
  const summaryPrompt = [
    "Summarize the following conversation segment as a self-contained prose recap.",
    "Preserve:",
    "  • the user's ORIGINAL OBJECTIVE (never paraphrase away 'do NOT' / 'never' / 'avoid' instructions)",
    "  • every decision reached and rationale given",
    "  • every file path inspected or modified",
    "  • tool results that are still relevant to ongoing work",
    "  • any open todos or next steps mentioned",
    "Skip turn-by-turn play-by-play. Output plain prose only — no tool calls, no markdown headings.",
    "Keep the recap under 400 words.",
    "",
    summaryParts.join("\n\n"),
  ].join("\n");

  const summary = await provider.summarize(summaryPrompt, signal);

  // Rebuild: anchor (unchanged) + summary pair + recent turns.
  const compressedMessages: Anthropic.MessageParam[] = [
    ...anchorMessages,
    { role: "user",      content: `[Context summary of earlier conversation]:\n${summary}` },
    { role: "assistant", content: "Understood. I have the context from the earlier conversation." },
    ...recentMessages,
  ];

  return {
    messages: compressedMessages,
    turnsSummarized: userIndices.length - ANCHOR_TURNS - effectiveKeep,
  };
}
