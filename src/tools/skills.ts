// Skills tool — registers the `load_skill`, `list_skills`, `install_skill`, and `read_skill_file` tools.
// The model calls load_skill to activate a skill on-demand (Level 2).
// The model calls install_skill to hot-load a new skill at runtime.

import type { ToolDefinition } from "../provider/types.js";
import type { ToolRegistry } from "./registry.js";
import type { SkillsManager } from "../skills/index.js";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// ---- Tool definitions ----

export const LOAD_SKILL_TOOL: ToolDefinition = {
  name: "load_skill",
  description:
    "Load and activate a skill by name. Returns the full skill instructions. " +
    "Use this when the user's request matches one of the available skills listed in your system prompt. " +
    "The skill content provides detailed procedures, workflows, and best practices for the task.",
  input_schema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "The skill name to load (as listed in Available Skills)",
      },
    },
    required: ["name"],
  },
};

export const LIST_SKILLS_TOOL: ToolDefinition = {
  name: "list_skills",
  description:
    "List all available skills with their names, descriptions, and activation status.",
  input_schema: {
    type: "object",
    properties: {},
  },
};

export const READ_SKILL_FILE_TOOL: ToolDefinition = {
  name: "read_skill_file",
  description:
    "Read a supporting file from an activated skill's directory (Level 3). " +
    "Use when the skill instructions reference additional files for detail.",
  input_schema: {
    type: "object",
    properties: {
      skill_name: {
        type: "string",
        description: "The skill name (must already be activated via load_skill)",
      },
      file_path: {
        type: "string",
        description: "Relative path to the file within the skill directory",
      },
    },
    required: ["skill_name", "file_path"],
  },
};

export const INSTALL_SKILL_TOOL: ToolDefinition = {
  name: "install_skill",
  description:
    "Hot-install a skill from a directory path at runtime (no restart needed). " +
    "The directory must contain a valid SKILL.md with name/description frontmatter. " +
    "After installation, the skill becomes available in load_skill and list_skills.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Path to the skill directory containing SKILL.md (absolute or relative to cwd)",
      },
    },
    required: ["path"],
  },
};

// ---- Registration ----

export function registerSkillTools(registry: ToolRegistry, manager: SkillsManager): void {
  // ---- load_skill ----
  registry.register(LOAD_SKILL_TOOL, async (input) => {
    const name = input.name as string;

    const content = await manager.loadSkill(name);
    if (!content) {
      const available = manager.getSkillNames();
      return {
        content: `Skill "${name}" not found. Available skills: ${available.join(", ") || "(none)"}`,
        is_error: true,
      };
    }

    return {
      content: JSON.stringify({
        skill: content.meta.name,
        description: content.meta.description,
        instructions: content.body,
        directory: content.dirPath,
      }),
      is_error: false,
    };
  });

  // ---- list_skills ----
  registry.register(LIST_SKILLS_TOOL, async () => {
    const skills = manager.getSkills();
    if (skills.length === 0) {
      return { content: "No skills installed.", is_error: false };
    }

    const list = skills.map((s) => ({
      name: s.meta.name,
      description: s.meta.description,
      tags: s.meta.tags ?? [],
      source: s.source,
      activated: manager.isActivated(s.meta.name),
    }));

    return { content: JSON.stringify(list, null, 2), is_error: false };
  });

  // ---- install_skill ----
  registry.register(INSTALL_SKILL_TOOL, async (input) => {
    const rawPath = input.path as string;
    const dirPath = resolve(rawPath);

    const entry = await manager.installFromPath(dirPath);
    if (!entry) {
      return {
        content: `Failed to install skill from "${dirPath}". Ensure it contains a valid SKILL.md with name/description frontmatter.`,
        is_error: true,
      };
    }

    return {
      content: JSON.stringify({
        installed: entry.meta.name,
        description: entry.meta.description,
        path: entry.filePath,
        message: `Skill "${entry.meta.name}" installed successfully. Use load_skill to activate it.`,
      }),
      is_error: false,
    };
  });

  // ---- read_skill_file ----
  registry.register(READ_SKILL_FILE_TOOL, async (input) => {
    const skillName = input.skill_name as string;
    const filePath = input.file_path as string;

    // Skill must be activated first
    const activated = manager.getActivated();
    const skill = activated.find(
      (s) => s.meta.name.toLowerCase() === skillName.toLowerCase()
    );

    if (!skill) {
      return {
        content: `Skill "${skillName}" is not activated. Use load_skill first.`,
        is_error: true,
      };
    }

    // Security: ensure the path stays within the skill directory
    const fullPath = join(skill.dirPath, filePath);
    if (!fullPath.startsWith(skill.dirPath)) {
      return { content: "Path traversal not allowed.", is_error: true };
    }

    try {
      const content = await readFile(fullPath, "utf-8");
      return { content, is_error: false };
    } catch (err) {
      return {
        content: `Failed to read file: ${(err as Error).message}`,
        is_error: true,
      };
    }
  });
}
