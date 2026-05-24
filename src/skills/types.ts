// Skills system type definitions.
// Modelled after DeepSeek-TUI / Claude Code's SKILL.md pattern.

/**
 * YAML frontmatter metadata extracted from a SKILL.md file.
 * This is the Level-1 (lightweight) data loaded at startup.
 */
export interface SkillMeta {
  /** Human-readable skill name (e.g. "code-review"). */
  name: string;
  /** One-line description the model uses to decide relevance. */
  description: string;
  /** Optional tags for categorization / filtering. */
  tags?: string[];
}

/**
 * A fully-resolved skill entry after discovery.
 */
export interface SkillEntry {
  /** Parsed frontmatter metadata. */
  meta: SkillMeta;
  /** Absolute path to the SKILL.md file. */
  filePath: string;
  /** Which discovery directory this came from ("workspace" | "global"). */
  source: "workspace" | "global";
}

/**
 * Full skill content after activation (Level 2).
 */
export interface SkillContent {
  /** Metadata from frontmatter. */
  meta: SkillMeta;
  /** Full markdown body (everything below the frontmatter). */
  body: string;
  /** Absolute path to the skill directory (for Level 3 file references). */
  dirPath: string;
}

/**
 * Skill discovery directory configuration.
 */
export interface SkillSearchPath {
  /** Absolute path to the skills directory. */
  path: string;
  /** Whether this is workspace-local or global. */
  source: "workspace" | "global";
}

/**
 * Default discovery directories (priority order, first wins on name collision).
 * Workspace-local directories are resolved relative to CWD.
 */
export const WORKSPACE_SKILL_DIRS = [
  ".dscc/skills",
  ".agents/skills",
  "skills",
  ".claude/skills",
];

/** Global skills directory (~/.dscc/skills). */
export const GLOBAL_SKILLS_DIR = ".dscc/skills";
