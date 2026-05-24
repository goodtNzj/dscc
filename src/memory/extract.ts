/**
 * Background memory extraction.
 *
 * Runs at the end of each completed agent turn (fire-and-forget) and extracts
 * durable memories from the conversation without blocking the user.
 *
 * ## Cache-safety invariant
 *
 * DeepSeek's prefix cache is byte-exact: a request hits the cache only when its
 * full prefix matches a previously-persisted cache unit. The memory extraction
 * operates under a strict contract:
 *
 *   1. It NEVER modifies the in-memory system prompt (config.systemPrompt).
 *   2. It writes extracted memories ONLY to disk (~/.dscc/memory/).
 *   3. The updated memory content only takes effect in the NEXT session,
 *      when buildConfig() rebuilds the system prompt from disk.
 *
 * This guarantees that the system prompt prefix remains byte-identical across
 * all API calls within a single session, preserving the cache hit rate.
 *
 * ## Trigger conditions
 *
 * - Fires after each successful agent turn (agent_complete event)
 * - Skipped if the agent already used memory_write tool during this turn
 *   (mutual exclusion — avoids duplicating what the agent explicitly saved)
 * - Cursor-based: only processes messages added since the last extraction
 * - Throttled: at least 2 new user turns since last extraction before running
 *
 * ## Design (simplified from start-claude-code's forked-agent pattern)
 *
 * Since dscc doesn't have forked-agent infrastructure, we use a simpler approach:
 * a single provider.summarize() call with an extraction-focused prompt that
 * produces structured output (filename + content pairs), which we then write
 * to disk. This avoids multi-turn agent loops and keeps cost minimal.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Provider } from "../provider/types.js";
import { getMemoryDir, getMemoryEntrypoint, ensureMemoryDir } from "./paths.js";
import { scanMemoryFiles, formatMemoryManifest } from "./scan.js";

// ── Configuration ──────────────────────────────────────────────────────────────

/** Minimum new user turns before extraction fires. */
const MIN_TURNS_THRESHOLD = 2;

/** Maximum characters of conversation to feed into the extraction prompt. */
const MAX_CONTEXT_CHARS = 30_000;

// ── State ──────────────────────────────────────────────────────────────────────

/** Cursor: index of last processed message. */
let lastExtractedIndex = 0;

/** Track new user turns since last extraction. */
let turnsSinceExtraction = 0;

/** Overlap guard. */
let extractionInProgress = false;

// ── Extraction prompt ──────────────────────────────────────────────────────────

function buildExtractionPrompt(
  conversationSnippet: string,
  existingMemories: string,
): string {
  return `You are a memory extraction agent. Your job is to identify durable facts from the conversation that should be persisted as memories for future sessions.

## Existing memories
${existingMemories || "(none)"}

## Recent conversation
${conversationSnippet}

## Instructions

Analyze the conversation above and extract any new, non-obvious facts worth persisting across sessions. Focus on:
- User preferences, role, or expertise (type: user)
- Corrections or confirmations of your approach (type: feedback)
- Project context not derivable from code (type: project)
- External system references (type: reference)

Do NOT extract:
- Code patterns, file paths, or architecture (derivable from the project)
- Ephemeral task state or in-progress work
- Anything already covered by existing memories
- Debug solutions (the fix is in the code)

If there is NOTHING worth saving, respond with exactly: NO_MEMORIES

Otherwise, respond with one or more memory blocks in this exact format (no other text):

===MEMORY===
filename: <filename.md>
---
name: <short name>
description: <one-line description for relevance matching>
type: <user|feedback|project|reference>
---

<memory content>
===END===

You may output multiple ===MEMORY=== ... ===END=== blocks if needed.`;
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

// ── Conversation serialization ─────────────────────────────────────────────────

function serializeMessages(
  messages: Anthropic.MessageParam[],
  startIndex: number,
): string {
  const parts: string[] = [];
  let totalChars = 0;

  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i]!;
    let text = "";

    if (msg.role === "user") {
      if (typeof msg.content === "string") {
        text = `User: ${msg.content}`;
      } else if (Array.isArray(msg.content)) {
        // Extract text from content blocks, skip tool results for brevity
        const textParts = msg.content
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text);
        if (textParts.length > 0) {
          text = `User: ${textParts.join("\n")}`;
        }
      }
    } else if (msg.role === "assistant") {
      if (typeof msg.content === "string") {
        text = `Assistant: ${msg.content}`;
      } else if (Array.isArray(msg.content)) {
        const textParts = (msg.content as Array<{ type: string; text?: string }>)
          .filter((b) => b.type === "text" && b.text)
          .map((b) => b.text!);
        if (textParts.length > 0) {
          text = `Assistant: ${textParts.join("\n")}`;
        }
      }
    }

    if (text) {
      if (totalChars + text.length > MAX_CONTEXT_CHARS) {
        // Truncate last chunk to fit
        parts.push(text.slice(0, MAX_CONTEXT_CHARS - totalChars));
        break;
      }
      parts.push(text);
      totalChars += text.length;
    }
  }

  return parts.join("\n\n");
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
 * CACHE-SAFETY: This function only writes to disk. It never touches the
 * in-memory system prompt, message history, or any state that affects
 * the cache prefix of subsequent API calls within this session.
 */
export async function extractMemories(
  provider: Provider,
  messages: Anthropic.MessageParam[],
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
  const startIdx = lastExtractedIndex;

  try {
    const memoryDir = getMemoryDir();
    await ensureMemoryDir();

    // Serialize recent conversation for the extraction prompt
    const snippet = serializeMessages(messages, startIdx);
    if (!snippet.trim()) {
      return;
    }

    // Scan existing memories to avoid duplicates
    const existingHeaders = await scanMemoryFiles(memoryDir);
    const existingManifest = formatMemoryManifest(existingHeaders);

    // Call provider to extract memories (separate API call — cache-safe)
    const prompt = buildExtractionPrompt(snippet, existingManifest);
    const result = await provider.summarize(prompt);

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
    await updateMemoryIndex(memoryDir, extracted);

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
  memoryDir: string,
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
