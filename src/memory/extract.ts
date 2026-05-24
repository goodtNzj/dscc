/**
 * Background memory extraction — cache-reusing fork pattern.
 *
 * Runs at the end of each completed agent turn (fire-and-forget) and extracts
 * durable memories from the conversation without blocking the user.
 *
 * ## Cache reuse via fork
 *
 * Instead of provider.summarize() (a brand-new API call with a different system
 * prompt → full cache miss), this module uses provider.forkCall():
 *
 *   forkMessages = [...mainMessages, extractionUserMsg]
 *
 * Same system prompt + same tools + same message history ⇒ the token prefix
 * sent to DeepSeek is byte-identical to the main agent's last request, so
 * DeepSeek's prefix cache is hit for everything already warmed.
 *
 * ## Cache pre-warm bonus
 *
 * markHistoryBoundary stamps cache_control on forkMessages[-2] = the last real
 * assistant turn (astN). The NEXT main-agent turn also stamps that same
 * position, so the fork call pre-warms the boundary the next turn will hit.
 *
 * ## Cache-safety invariant
 *
 *   1. NEVER modifies the in-memory system prompt or message history.
 *   2. Writes extracted memories ONLY to disk (~/.dscc/memory/).
 *   3. Updated memories take effect only in the NEXT session.
 *
 * This guarantees the system prompt prefix stays byte-identical across all API
 * calls within a session, preserving the main-agent cache hit rate.
 *
 * ## Trigger conditions
 *
 * - Fires after each successful agent turn (agent_complete event).
 * - Skipped if agent used memory_write tool during this turn (mutual exclusion).
 * - Cursor-based: only counts messages added since the last extraction.
 * - Throttled: at least MIN_TURNS_THRESHOLD new user turns before running.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Provider, ToolDefinition } from "../provider/types.js";
import { getMemoryDir, getMemoryEntrypoint, ensureMemoryDir } from "./paths.js";
import { scanMemoryFiles, formatMemoryManifest } from "./scan.js";

// ── Configuration ──────────────────────────────────────────────────────────────

/** Minimum new user turns before extraction fires. */
const MIN_TURNS_THRESHOLD = 2;

// ── State ──────────────────────────────────────────────────────────────────────

/** Cursor: index of last processed message. */
let lastExtractedIndex = 0;

/** Track new user turns since last extraction. */
let turnsSinceExtraction = 0;

/** Overlap guard. */
let extractionInProgress = false;

// ── Extraction user message ─────────────────────────────────────────────────────
//
// Appended to the conversation snapshot as a new user message.  The model
// already has the full context in its context window, so we only need to
// instruct *what* to extract and *how* to format it.

function buildExtractionUserMessage(existingMemories: string): string {
  return `<extraction_task>
Review our conversation so far and identify any new, durable facts worth persisting as memories for future sessions.

## Existing memories
${existingMemories || "(none)"}

## What to extract
- User preferences, role, or expertise (type: user)
- Corrections or confirmations of your behavior (type: feedback)
- Project-specific context not derivable from code (type: project)
- External system or service references (type: reference)

## What NOT to extract
- Code patterns, file paths, or architecture (derivable from the project itself)
- Ephemeral task state or in-progress work
- Anything already covered by existing memories above
- Bug fixes (the fix lives in the code, not in memory)

If there is NOTHING new worth saving, respond with exactly: NO_MEMORIES

Otherwise output one or more memory blocks below (no prose, no tool calls):

===MEMORY===
filename: <filename.md>
---
name: <short name>
description: <one-line description for relevance matching>
type: <user|feedback|project|reference>
---

<memory content>
===END===

You may output multiple ===MEMORY=== ... ===END=== blocks.
**Do not call any tools. Output structured text only.**
</extraction_task>`;
}

// ── Parsing ────────────────────────────────────────────────────────────────────

interface ExtractedMemory {
  filename: string;
  content: string;
}

function parseExtractionResult(raw: string): ExtractedMemory[] {
  if (raw.includes("NO_MEMORIES")) return [];

  const memories: ExtractedMemory[] = [];
  const blocks = raw.split("===MEMORY===").slice(1); // skip text before first block

  for (const block of blocks) {
    const endIdx = block.indexOf("===END===");
    const content = endIdx >= 0 ? block.slice(0, endIdx).trim() : block.trim();

    // Extract filename from the first line
    const lines = content.split("\n");
    const filenameLine = lines.find((l) => l.startsWith("filename:"));
    if (!filenameLine) continue;

    const filename = filenameLine.replace("filename:", "").trim();
    const body = lines
      .filter((l) => !l.startsWith("filename:"))
      .join("\n")
      .trim();

    if (filename && body) {
      memories.push({ filename, content: body });
    }
  }

  return memories;
}

// ── Check if agent used memory_write this turn ─────────────────────────────────

function hasMemoryWritesSince(
  messages: Anthropic.MessageParam[],
  startIndex: number,
): boolean {
  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.role !== "assistant") continue;
    if (!Array.isArray(msg.content)) continue;

    for (const block of msg.content as Array<{ type: string; name?: string }>) {
      if (block.type === "tool_use" && block.name === "memory_write") {
        return true;
      }
    }
  }
  return false;
}

// ── Main extraction function ───────────────────────────────────────────────────

/**
 * Run background memory extraction. Fire-and-forget — errors are swallowed.
 *
 * CACHE REUSE: Uses provider.forkCall() with the same system prompt and tools
 * as the main agent, so the [system + tools + messages] prefix is byte-identical
 * to the main agent's last request → DeepSeek cache hit.
 *
 * CACHE-SAFETY: This function only writes to disk. It never touches the
 * in-memory system prompt, message history, or any state that affects
 * the cache prefix of subsequent API calls within this session.
 */
export async function extractMemories(
  provider: Provider,
  messages: Anthropic.MessageParam[],
  systemPrompt: string,
  tools: ToolDefinition[],
): Promise<void> {
  // Guard: prevent overlapping extractions
  if (extractionInProgress) return;

  // Count new user turns since last extraction
  let newUserTurns = 0;
  for (let i = lastExtractedIndex; i < messages.length; i++) {
    if (messages[i]?.role === "user") newUserTurns++;
  }
  turnsSinceExtraction = newUserTurns;

  // Throttle: skip if not enough new turns
  if (turnsSinceExtraction < MIN_TURNS_THRESHOLD) return;

  // Mutual exclusion: skip if agent already wrote memories this turn
  if (hasMemoryWritesSince(messages, lastExtractedIndex)) {
    lastExtractedIndex = messages.length;
    turnsSinceExtraction = 0;
    return;
  }

  extractionInProgress = true;

  try {
    const memoryDir = getMemoryDir();
    await ensureMemoryDir();

    // Scan existing memories to avoid duplicates
    const existingHeaders = await scanMemoryFiles(memoryDir);
    const existingManifest = formatMemoryManifest(existingHeaders);

    // Build fork messages: same history + extraction user message at end.
    // The model sees the full conversation in context — no serialization needed.
    const extractionMsg: Anthropic.MessageParam = {
      role: "user",
      content: buildExtractionUserMessage(existingManifest),
    };
    const forkMessages = [...messages, extractionMsg];

    // Fork call: same system + same tools → byte-identical prefix → cache hit.
    // markHistoryBoundary (inside forkCall) stamps cache_control on
    // forkMessages[-2] = last real assistant turn, pre-warming the boundary
    // that the next main-agent turn will also mark.
    const result = await provider.forkCall({
      messages: forkMessages,
      system: systemPrompt,
      tools: tools.length > 0 ? tools : undefined,
      maxTokens: 2048,
    });

    // Parse the result
    const extracted = parseExtractionResult(result);
    if (extracted.length === 0) {
      lastExtractedIndex = messages.length;
      turnsSinceExtraction = 0;
      return;
    }

    // Write extracted memories to disk
    for (const mem of extracted) {
      // Security: reject path traversal
      const filePath = join(memoryDir, mem.filename);
      if (!filePath.startsWith(memoryDir)) continue;

      await writeFile(filePath, mem.content, "utf-8");
    }

    // Update MEMORY.md index with new entries
    await updateMemoryIndex(extracted);

    // Advance cursor
    lastExtractedIndex = messages.length;
    turnsSinceExtraction = 0;
  } catch {
    // Extraction is best-effort — silent failure
  } finally {
    extractionInProgress = false;
  }
}

/**
 * Append new entries to MEMORY.md index file.
 */
async function updateMemoryIndex(
  memories: ExtractedMemory[],
): Promise<void> {
  const entrypoint = getMemoryEntrypoint();
  let existing = "";

  try {
    if (existsSync(entrypoint)) {
      existing = await readFile(entrypoint, "utf-8");
    }
  } catch {
    // Start fresh
  }

  const newEntries = memories
    .map((m) => {
      // Extract description from frontmatter for the index entry
      const descMatch = m.content.match(/description:\s*(.+)/);
      const desc = descMatch?.[1] ?? m.filename.replace(".md", "");
      return `- [${m.filename.replace(".md", "")}](${m.filename}) — ${desc}`;
    })
    .join("\n");

  const updated = existing.trim()
    ? `${existing.trim()}\n${newEntries}\n`
    : `${newEntries}\n`;

  await writeFile(entrypoint, updated, "utf-8");
}

/**
 * Reset extraction state (e.g., when starting a new session).
 */
export function resetExtractionState(): void {
  lastExtractedIndex = 0;
  turnsSinceExtraction = 0;
  extractionInProgress = false;
}
