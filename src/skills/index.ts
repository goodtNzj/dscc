// Skills system — public API.
// Provides SkillsManager which handles discovery, metadata injection,
// and on-demand activation (load_skill).

import type { SkillEntry, SkillContent, SkillSearchPath } from "./types.js";
import { buildSearchPaths, discoverSkills, loadSkillContent, discoverSingleSkill } from "./discovery.js";

export type { SkillEntry, SkillContent, SkillMeta } from "./types.js";
export { buildSearchPaths, discoverSkills } from "./discovery.js";

export class SkillsManager {
  private skills: SkillEntry[] = [];
  private activated = new Map<string, SkillContent>();
  private initialized = false;
  private cwd: string = process.cwd();
  private searchPaths: SkillSearchPath[] = [];

  /**
   * Discover all available skills from workspace + global directories.
   * Call once at startup.
   */
  async init(cwd?: string): Promise<void> {
    this.cwd = cwd ?? process.cwd();
    this.searchPaths = buildSearchPaths(this.cwd);
    this.skills = await discoverSkills(this.searchPaths);
    this.initialized = true;
  }

  /**
   * Hot-reload: re-scan all discovery directories.
   * Preserves already-activated skill caches.
   * Returns the list of newly discovered skill names.
   */
  async refresh(): Promise<string[]> {
    const previousNames = new Set(this.skills.map((s) => s.meta.name.toLowerCase()));
    this.skills = await discoverSkills(this.searchPaths);

    const newNames: string[] = [];
    for (const s of this.skills) {
      if (!previousNames.has(s.meta.name.toLowerCase())) {
        newNames.push(s.meta.name);
      }
    }
    return newNames;
  }

  /**
   * Install a skill from a specific directory path (hot-install).
   * The directory must contain a valid SKILL.md.
   * Returns the skill entry if successful, null otherwise.
   */
  async installFromPath(dirPath: string): Promise<SkillEntry | null> {
    const entry = await discoverSingleSkill(dirPath, "workspace");
    if (!entry) return null;

    // Check for name collision — replace if exists
    const idx = this.skills.findIndex(
      (s) => s.meta.name.toLowerCase() === entry.meta.name.toLowerCase()
    );
    if (idx >= 0) {
      this.skills[idx] = entry;
      // Invalidate activation cache for this skill
      this.activated.delete(entry.meta.name.toLowerCase());
    } else {
      this.skills.push(entry);
    }

    return entry;
  }

  /** Get all discovered skill entries (Level 1 metadata). */
  getSkills(): readonly SkillEntry[] {
    return this.skills;
  }

  /** Get skill names. */
  getSkillNames(): string[] {
    return this.skills.map((s) => s.meta.name);
  }

  /** Find a skill entry by name (case-insensitive). */
  findByName(name: string): SkillEntry | undefined {
    const lower = name.toLowerCase();
    return this.skills.find((s) => s.meta.name.toLowerCase() === lower);
  }

  /**
   * Activate (load) a skill by name. Returns the full content.
   * Caches the result — subsequent calls for the same skill are instant.
   */
  async loadSkill(name: string): Promise<SkillContent | null> {
    // Check cache
    const cached = this.activated.get(name.toLowerCase());
    if (cached) return cached;

    const entry = this.findByName(name);
    if (!entry) return null;

    const content = await loadSkillContent(entry);
    this.activated.set(name.toLowerCase(), content);
    return content;
  }

  /** Check if a skill has been activated. */
  isActivated(name: string): boolean {
    return this.activated.has(name.toLowerCase());
  }

  /** Get all currently activated skills. */
  getActivated(): SkillContent[] {
    return Array.from(this.activated.values());
  }

  /**
   * Build the skill-metadata section for the system prompt.
   * Skills are sorted alphabetically by name for prefix-cache stability:
   * adding a new skill only inserts at the sorted position —
   * all bytes before it remain byte-exact for cache hits.
   */
  buildPromptSection(): string {
    if (this.skills.length === 0) return "";

    // Deterministic sort by name (case-insensitive) for cache stability
    const sorted = [...this.skills].sort((a, b) =>
      a.meta.name.toLowerCase().localeCompare(b.meta.name.toLowerCase())
    );

    const lines = [
      "Available Skills (use load_skill to activate when relevant):",
    ];
    for (const skill of sorted) {
      const tags = skill.meta.tags ? ` [${skill.meta.tags.join(", ")}]` : "";
      lines.push(`  - ${skill.meta.name}: ${skill.meta.description}${tags}`);
    }
    return lines.join("\n");
  }

  /** Number of discovered skills. */
  get count(): number {
    return this.skills.length;
  }
}
