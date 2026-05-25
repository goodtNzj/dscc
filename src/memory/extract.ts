/**
 * Background memory extraction — cache-reusing fork pattern.
 *
 * Uses provider.forkCall() with the same system prompt and tools as the
 * main agent for cache reuse (same prefix → DeepSeek cache hit).
 */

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

// ── Extraction user message ────────────────────────────────────────────────────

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
  const blocks = raw.split("===MEMORY===").slice(1);

  for (const block of blocks) {
    const endIdx = block.indexOf("===END===");
    const content = endIdx >= 0 ? block.slice(0, endIdx).trim() : block.trim();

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
  messages: any[],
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

export async function extractMemories(
  provider: Provider,
  messages: any[],
  systemPrompt: string,
  tools: ToolDefinition[],
): Promise<void> {
  if (extractionInProgress) return;

  let newUserTurns = 0;
  for (let i = lastExtractedIndex; i < messages.length; i++) {
    if (messages[i]?.role === "user") newUserTurns++;
  }
  turnsSinceExtraction = newUserTurns;

  if (turnsSinceExtraction < MIN_TURNS_THRESHOLD) return;

  if (hasMemoryWritesSince(messages, lastExtractedIndex)) {
    lastExtractedIndex = messages.length;
    turnsSinceExtraction = 0;
    return;
  }

  extractionInProgress = true;

  try {
    const memoryDir = getMemoryDir();
    await ensureMemoryDir();

    const existingHeaders = await scanMemoryFiles(memoryDir);
    const existingManifest = formatMemoryManifest(existingHeaders);

    const extractionMsg = {
      role: "user",
      content: buildExtractionUserMessage(existingManifest),
    };
    const forkMessages = [...messages, extractionMsg];

    const result = await provider.forkCall({
      messages: forkMessages,
      system: systemPrompt,
      tools: tools.length > 0 ? tools : undefined,
      maxTokens: 2048,
    });

    const extracted = parseExtractionResult(result);
    if (extracted.length === 0) {
      lastExtractedIndex = messages.length;
      turnsSinceExtraction = 0;
      return;
    }

    for (const mem of extracted) {
      const filePath = join(memoryDir, mem.filename);
      if (!filePath.startsWith(memoryDir)) continue;

      await writeFile(filePath, mem.content, "utf-8");
    }

    await updateMemoryIndex(extracted);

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
