/**
 * Memory type taxonomy.
 *
 * Memories are constrained to four types capturing context NOT derivable
 * from the current project state. Code patterns, architecture, git history,
 * and file structure are derivable and should NOT be saved as memories.
 */

export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;

export type MemoryType = (typeof MEMORY_TYPES)[number];

/**
 * Parse a raw frontmatter value into a MemoryType.
 * Invalid or missing values return undefined.
 */
export function parseMemoryType(raw: unknown): MemoryType | undefined {
  if (typeof raw !== "string") return undefined;
  return MEMORY_TYPES.find((t) => t === raw);
}

/**
 * Memory file header (parsed from frontmatter).
 */
export interface MemoryHeader {
  filename: string;
  filePath: string;
  mtimeMs: number;
  description: string | null;
  type: MemoryType | undefined;
}

/**
 * MEMORY.md truncation limits.
 */
export const MAX_ENTRYPOINT_LINES = 200;
export const MAX_ENTRYPOINT_BYTES = 25_000;
export const ENTRYPOINT_NAME = "MEMORY.md";

/**
 * Types section (individual mode) — describes each memory type to the model.
 */
export const TYPES_SECTION: readonly string[] = [
  "## Types of memory",
  "",
  "There are several discrete types of memory that you can store:",
  "",
  "<types>",
  "<type>",
  "    <name>user</name>",
  "    <description>Information about the user's role, goals, preferences, and knowledge. Helps you tailor behavior to the user's perspective.</description>",
  "    <when_to_save>When you learn details about the user's role, preferences, responsibilities, or knowledge</when_to_save>",
  "    <how_to_use>When your work should be informed by the user's profile or perspective.</how_to_use>",
  "</type>",
  "<type>",
  "    <name>feedback</name>",
  "    <description>Guidance the user has given about how to approach work — what to avoid and what to keep doing. Record from failure AND success.</description>",
  '    <when_to_save>When the user corrects your approach or confirms a non-obvious approach worked. Include *why* so you can judge edge cases later.</when_to_save>',
  "    <how_to_use>Let these memories guide your behavior so the user does not need to offer the same guidance twice.</how_to_use>",
  "</type>",
  "<type>",
  "    <name>project</name>",
  "    <description>Information about ongoing work, goals, initiatives, bugs, or incidents not derivable from code or git history.</description>",
  '    <when_to_save>When you learn who is doing what, why, or by when. Convert relative dates to absolute dates when saving.</when_to_save>',
  "    <how_to_use>To understand context and motivation behind the user's request.</how_to_use>",
  "</type>",
  "<type>",
  "    <name>reference</name>",
  "    <description>Pointers to where information can be found in external systems (Linear, Grafana, Slack, etc).</description>",
  "    <when_to_save>When you learn about resources in external systems and their purpose.</when_to_save>",
  "    <how_to_use>When the user references an external system or information that may be in one.</how_to_use>",
  "</type>",
  "</types>",
  "",
];

/**
 * What NOT to save in memory.
 */
export const WHAT_NOT_TO_SAVE: readonly string[] = [
  "## What NOT to save in memory",
  "",
  "- Code patterns, conventions, architecture, file paths, or project structure — derivable by reading the project.",
  "- Git history, recent changes, or who-changed-what — `git log` / `git blame` are authoritative.",
  "- Debugging solutions or fix recipes — the fix is in the code; the commit message has context.",
  "- Ephemeral task details: in-progress work, temporary state, current conversation context.",
  "",
];

/**
 * When to access memories.
 */
export const WHEN_TO_ACCESS: readonly string[] = [
  "## When to access memories",
  "- When memories seem relevant, or the user references prior-conversation work.",
  "- You MUST access memory when the user explicitly asks you to check, recall, or remember.",
  "- If the user says to *ignore* or *not use* memory: proceed as if MEMORY.md were empty.",
  "- Memory records can become stale. Verify against current state before asserting as fact.",
  "",
];

/**
 * Frontmatter format example.
 */
export const FRONTMATTER_EXAMPLE: readonly string[] = [
  "```markdown",
  "---",
  "name: {{memory name}}",
  "description: {{one-line description — used to decide relevance}}",
  `type: {{${MEMORY_TYPES.join(", ")}}}`,
  "---",
  "",
  "{{memory content}}",
  "```",
];
