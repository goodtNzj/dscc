/**
 * Memory tools — allows the agent to read, write, list, and delete memory files.
 */

import { readFile, writeFile, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { mkdir } from "node:fs/promises";
import type { ToolRegistry } from "./registry.js";
import { getMemoryDir, ensureMemoryDir, scanMemoryFiles, formatMemoryManifest } from "../memory/index.js";

/**
 * Register all memory tools on the given registry.
 */
export function registerMemoryTools(registry: ToolRegistry): void {
  // ---- memory_read: Read a memory file or list all memories ----
  registry.register(
    {
      name: "memory_read",
      description:
        "Read a memory file from the memory directory. If no filename is given, lists all memory files with their descriptions. " +
        "Use this to check existing memories before writing new ones to avoid duplicates.",
      input_schema: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description:
              "The filename to read (relative to memory directory, e.g. 'user_role.md'). " +
              "If omitted, lists all memory files.",
          },
        },
        required: [],
      },
    },
    async (input: Record<string, unknown>) => {
      const memoryDir = getMemoryDir();
      await ensureMemoryDir();

      const filename = input.filename as string | undefined;

      if (!filename) {
        const memories = await scanMemoryFiles(memoryDir);
        if (memories.length === 0) {
          return { content: "No memory files found. The memory directory is empty.", is_error: false };
        }
        return { content: `Memory files (${memories.length}):\n${formatMemoryManifest(memories)}`, is_error: false };
      }

      const filePath = join(memoryDir, filename);
      if (!filePath.startsWith(memoryDir)) {
        return { content: "Error: Path traversal not allowed.", is_error: true };
      }

      try {
        const content = await readFile(filePath, "utf-8");
        return { content, is_error: false };
      } catch {
        return { content: `Error: File '${filename}' not found in memory directory.`, is_error: true };
      }
    }
  );

  // ---- memory_write: Write or update a memory file ----
  registry.register(
    {
      name: "memory_write",
      description:
        "Write or update a memory file in the memory directory. " +
        "Each memory should have YAML frontmatter with name, description, and type fields. " +
        "After writing a memory file, also update MEMORY.md with a one-line pointer.",
      input_schema: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description:
              "The filename to write (relative to memory directory, e.g. 'user_role.md' or 'feedback_testing.md').",
          },
          content: {
            type: "string",
            description:
              "The full content of the memory file, including YAML frontmatter (---\\nname: ...\\ndescription: ...\\ntype: ...\\n---).",
          },
        },
        required: ["filename", "content"],
      },
    },
    async (input: Record<string, unknown>) => {
      const memoryDir = getMemoryDir();
      await ensureMemoryDir();

      const filename = input.filename as string;
      const content = input.content as string;

      if (!filename || !content) {
        return { content: "Error: Both filename and content are required.", is_error: true };
      }

      const filePath = join(memoryDir, filename);
      if (!filePath.startsWith(memoryDir)) {
        return { content: "Error: Path traversal not allowed.", is_error: true };
      }

      // Ensure subdirectory exists if filename has path separators
      const dir = dirname(filePath);
      if (dir !== memoryDir.slice(0, -1)) {
        await mkdir(dir, { recursive: true });
      }

      try {
        await writeFile(filePath, content, "utf-8");
        return { content: `Memory written: ${filename}`, is_error: false };
      } catch (err) {
        return { content: `Error writing memory: ${(err as Error).message}`, is_error: true };
      }
    }
  );

  // ---- memory_delete: Delete a memory file ----
  registry.register(
    {
      name: "memory_delete",
      description:
        "Delete a memory file from the memory directory. " +
        "Remember to also remove the corresponding entry from MEMORY.md.",
      input_schema: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "The filename to delete (relative to memory directory).",
          },
        },
        required: ["filename"],
      },
    },
    async (input: Record<string, unknown>) => {
      const memoryDir = getMemoryDir();
      const filename = input.filename as string;

      if (!filename) {
        return { content: "Error: filename is required.", is_error: true };
      }

      const filePath = join(memoryDir, filename);
      if (!filePath.startsWith(memoryDir)) {
        return { content: "Error: Path traversal not allowed.", is_error: true };
      }

      try {
        await unlink(filePath);
        return { content: `Memory deleted: ${filename}`, is_error: false };
      } catch {
        return { content: `Error: File '${filename}' not found in memory directory.`, is_error: true };
      }
    }
  );
}
