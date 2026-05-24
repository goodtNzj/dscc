/**
 * Builds the memory section for the system prompt.
 * Loads MEMORY.md content and wraps it with behavioral instructions.
 */

import { readFileSync, existsSync } from "node:fs";
import { getMemoryDir, getMemoryEntrypoint, ensureMemoryDir } from "./paths.js";
import {
  ENTRYPOINT_NAME,
  MAX_ENTRYPOINT_LINES,
  MAX_ENTRYPOINT_BYTES,
  TYPES_SECTION,
  WHAT_NOT_TO_SAVE,
  WHEN_TO_ACCESS,
  FRONTMATTER_EXAMPLE,
} from "./types.js";

/**
 * Truncate MEMORY.md content to line and byte caps.
 */
export function truncateEntrypoint(raw: string): { content: string; wasTruncated: boolean } {
  const trimmed = raw.trim();
  const lines = trimmed.split("\n");
  const wasLineTruncated = lines.length > MAX_ENTRYPOINT_LINES;
  const wasByteTruncated = trimmed.length > MAX_ENTRYPOINT_BYTES;

  if (!wasLineTruncated && !wasByteTruncated) {
    return { content: trimmed, wasTruncated: false };
  }

  let truncated = wasLineTruncated ? lines.slice(0, MAX_ENTRYPOINT_LINES).join("\n") : trimmed;

  if (truncated.length > MAX_ENTRYPOINT_BYTES) {
    const cutAt = truncated.lastIndexOf("\n", MAX_ENTRYPOINT_BYTES);
    truncated = truncated.slice(0, cutAt > 0 ? cutAt : MAX_ENTRYPOINT_BYTES);
  }

  return {
    content: truncated + `\n\n> WARNING: ${ENTRYPOINT_NAME} was truncated. Keep entries concise.`,
    wasTruncated: true,
  };
}

/**
 * Build the full memory prompt for inclusion in the system prompt.
 * Returns null if memory is disabled or not initialized.
 */
export async function buildMemoryPrompt(cwd?: string): Promise<string | null> {
  const memoryDir = getMemoryDir(cwd);

  // Ensure directory exists
  await ensureMemoryDir(cwd);

  const lines: string[] = [
    "# Memory",
    "",
    `You have a persistent, file-based memory system at \`${memoryDir}\`.`,
    "This directory already exists — write to it directly (do not run mkdir or check existence).",
    "",
    "Build up this memory system over time so future conversations have context about the user, work preferences, and project.",
    "",
    "If the user explicitly asks you to remember something, save it immediately. If they ask you to forget, find and remove the entry.",
    "",
    ...TYPES_SECTION,
    ...WHAT_NOT_TO_SAVE,
    "## How to save memories",
    "",
    "Saving a memory is a two-step process:",
    "",
    "**Step 1** — write the memory to its own file (e.g., `user_role.md`, `feedback_testing.md`) using this frontmatter format:",
    "",
    ...FRONTMATTER_EXAMPLE,
    "",
    `**Step 2** — add a pointer in \`${ENTRYPOINT_NAME}\`. Each entry should be one line, under ~150 chars: \`- [Title](file.md) — one-line hook\`. Never write memory content directly into \`${ENTRYPOINT_NAME}\`.`,
    "",
    `- \`${ENTRYPOINT_NAME}\` is always loaded into context — lines after ${MAX_ENTRYPOINT_LINES} will be truncated`,
    "- Keep the name, description, and type fields up-to-date with content",
    "- Organize memory semantically by topic, not chronologically",
    "- Update or remove memories that are wrong or outdated",
    "- Do not write duplicate memories — check existing ones first",
    "",
    ...WHEN_TO_ACCESS,
  ];

  // Load MEMORY.md content
  const entrypoint = getMemoryEntrypoint(cwd);
  let entrypointContent = "";
  try {
    if (existsSync(entrypoint)) {
      entrypointContent = readFileSync(entrypoint, "utf-8");
    }
  } catch {
    // No memory file yet
  }

  if (entrypointContent.trim()) {
    const { content } = truncateEntrypoint(entrypointContent);
    lines.push(`## ${ENTRYPOINT_NAME}`, "", content);
  } else {
    lines.push(
      `## ${ENTRYPOINT_NAME}`,
      "",
      `Your ${ENTRYPOINT_NAME} is currently empty. When you save new memories, they will appear here.`
    );
  }

  return lines.join("\n");
}

/**
 * Synchronous version for embedding in config at startup.
 * Does not ensure directory (call ensureMemoryDir separately).
 */
export function buildMemoryPromptSync(cwd?: string): string | null {
  const memoryDir = getMemoryDir(cwd);

  const lines: string[] = [
    "# Memory",
    "",
    `You have a persistent, file-based memory system at \`${memoryDir}\`.`,
    "This directory already exists — write to it directly (do not run mkdir or check existence).",
    "",
    "Build up this memory system over time so future conversations have context about the user, work preferences, and project.",
    "",
    "If the user explicitly asks you to remember something, save it immediately. If they ask you to forget, find and remove the entry.",
    "",
    ...TYPES_SECTION,
    ...WHAT_NOT_TO_SAVE,
    "## How to save memories",
    "",
    "Saving a memory is a two-step process:",
    "",
    "**Step 1** — write the memory to its own file (e.g., `user_role.md`, `feedback_testing.md`) using this frontmatter format:",
    "",
    ...FRONTMATTER_EXAMPLE,
    "",
    `**Step 2** — add a pointer in \`${ENTRYPOINT_NAME}\`. Each entry should be one line, under ~150 chars: \`- [Title](file.md) — one-line hook\`. Never write memory content directly into \`${ENTRYPOINT_NAME}\`.`,
    "",
    `- \`${ENTRYPOINT_NAME}\` is always loaded into context — lines after ${MAX_ENTRYPOINT_LINES} will be truncated`,
    "- Keep the name, description, and type fields up-to-date with content",
    "- Organize memory semantically by topic, not chronologically",
    "- Update or remove memories that are wrong or outdated",
    "- Do not write duplicate memories — check existing ones first",
    "",
    ...WHEN_TO_ACCESS,
  ];

  // Load MEMORY.md content
  const entrypoint = getMemoryEntrypoint(cwd);
  let entrypointContent = "";
  try {
    if (existsSync(entrypoint)) {
      entrypointContent = readFileSync(entrypoint, "utf-8");
    }
  } catch {
    // No memory file yet
  }

  if (entrypointContent.trim()) {
    const { content } = truncateEntrypoint(entrypointContent);
    lines.push(`## ${ENTRYPOINT_NAME}`, "", content);
  } else {
    lines.push(
      `## ${ENTRYPOINT_NAME}`,
      "",
      `Your ${ENTRYPOINT_NAME} is currently empty. When you save new memories, they will appear here.`
    );
  }

  return lines.join("\n");
}
