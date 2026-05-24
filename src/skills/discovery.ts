// Skills discovery — scans configured directories for SKILL.md files,
// parses YAML frontmatter, and returns lightweight SkillEntry records.

import { readdir, readFile, stat } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import type { SkillEntry, SkillMeta, SkillContent, SkillSearchPath } from "./types.js";
import { WORKSPACE_SKILL_DIRS, GLOBAL_SKILLS_DIR } from "./types.js";

// ---- Frontmatter parser (no external dep) ----

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * Parse YAML-ish frontmatter from a SKILL.md file.
 * We only support the subset needed: `name`, `description`, `tags`.
 * This avoids pulling in a full YAML library.
 */
function parseFrontmatter(content: string): { meta: SkillMeta; body: string } | null {
  const match = content.match(FRONTMATTER_RE);
  if (!match) return null;

  const yamlBlock = match[1]!;
  const body = match[2]!;

  // Minimal key: value parser (single-line values only)
  const fields: Record<string, string> = {};
  for (const line of yamlBlock.split("\n")) {
    const colonIdx = line.indexOf(":");
    if (colonIdx < 0) continue;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    fields[key] = val;
  }

  const name = fields["name"];
  const description = fields["description"];
  if (!name || !description) return null;

  // Parse tags (comma-separated or YAML list)
  let tags: string[] | undefined;
  if (fields["tags"]) {
    // Handle: tags: foo, bar, baz  OR  tags: [foo, bar]
    const raw = fields["tags"].replace(/^\[|\]$/g, "");
    tags = raw.split(",").map((t) => t.trim()).filter(Boolean);
  }

  return { meta: { name, description, tags }, body };
}

// ---- Directory scanning ----

/**
 * Build the list of skill search paths for the current workspace.
 */
export function buildSearchPaths(cwd: string = process.cwd()): SkillSearchPath[] {
  const paths: SkillSearchPath[] = [];

  // Workspace-local directories (higher priority)
  for (const rel of WORKSPACE_SKILL_DIRS) {
    paths.push({ path: resolve(cwd, rel), source: "workspace" });
  }

  // Global directory
  paths.push({ path: join(homedir(), GLOBAL_SKILLS_DIR), source: "global" });

  return paths;
}

/**
 * Discover all skills from the given search paths.
 * Each subdirectory containing a SKILL.md is treated as a skill.
 * First match wins on name collision (earlier paths have higher priority).
 */
export async function discoverSkills(searchPaths: SkillSearchPath[]): Promise<SkillEntry[]> {
  const seen = new Set<string>(); // skill names already registered
  const entries: SkillEntry[] = [];

  for (const sp of searchPaths) {
    try {
      const dirStat = await stat(sp.path);
      if (!dirStat.isDirectory()) continue;
    } catch {
      // Directory doesn't exist — skip
      continue;
    }

    let items: string[];
    try {
      items = await readdir(sp.path);
    } catch {
      continue;
    }

    for (const item of items) {
      const skillDir = join(sp.path, item);
      const skillFile = join(skillDir, "SKILL.md");

      try {
        const fileStat = await stat(skillFile);
        if (!fileStat.isFile()) continue;
      } catch {
        continue;
      }

      try {
        const content = await readFile(skillFile, "utf-8");
        const parsed = parseFrontmatter(content);
        if (!parsed) continue;

        const { meta } = parsed;

        // Deduplicate by name (first wins)
        if (seen.has(meta.name)) continue;
        seen.add(meta.name);

        entries.push({
          meta,
          filePath: skillFile,
          source: sp.source,
        });
      } catch {
        // Unreadable file — skip
        continue;
      }
    }
  }

  return entries;
}

/**
 * Load the full content of a skill (Level 2 activation).
 */
export async function loadSkillContent(entry: SkillEntry): Promise<SkillContent> {
  const raw = await readFile(entry.filePath, "utf-8");
  const parsed = parseFrontmatter(raw);

  if (!parsed) {
    // Shouldn't happen if discovery worked, but be safe
    return {
      meta: entry.meta,
      body: raw,
      dirPath: dirname(entry.filePath),
    };
  }

  return {
    meta: parsed.meta,
    body: parsed.body,
    dirPath: dirname(entry.filePath),
  };
}

/**
 * Discover a single skill from a specific directory (hot-install).
 * The directory must contain a valid SKILL.md with frontmatter.
 */
export async function discoverSingleSkill(
  dirPath: string,
  source: "workspace" | "global",
): Promise<SkillEntry | null> {
  const skillFile = join(dirPath, "SKILL.md");

  try {
    const fileStat = await stat(skillFile);
    if (!fileStat.isFile()) return null;
  } catch {
    return null;
  }

  try {
    const content = await readFile(skillFile, "utf-8");
    const parsed = parseFrontmatter(content);
    if (!parsed) return null;

    return {
      meta: parsed.meta,
      filePath: skillFile,
      source,
    };
  } catch {
    return null;
  }
}
