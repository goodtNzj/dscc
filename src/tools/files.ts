import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { ToolRegistry, ToolResult } from "./registry.js";
import { READ_FILE_TOOL, WRITE_FILE_TOOL, EDIT_FILE_TOOL } from "./definitions.js";

const MAX_READ = 50_000;

async function readFileTool(input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const offset = (input.offset as number) || undefined;
  const limit = (input.limit as number) || undefined;

  try {
    if (!existsSync(path)) {
      return { content: `File not found: ${path}`, is_error: true };
    }

    const raw = await readFile(path, "utf-8");
    const lines = raw.split("\n");

    const start = offset ? offset - 1 : 0;
    const end = limit ? start + limit : lines.length;
    const sliced = lines.slice(start, end);

    // Format with line numbers (cat -n style)
    const numbered = sliced
      .map((line: string, i: number) => {
        const lineNum = String(start + i + 1).padStart(6, " ");
        return `${lineNum}\t${line}`;
      })
      .join("\n");

    const content =
      numbered.length > MAX_READ
        ? numbered.slice(0, MAX_READ) + "\n\n... [truncated]"
        : numbered;

    return { content, is_error: false };
  } catch (err) {
    return { content: `Error reading file: ${(err as Error).message}`, is_error: true };
  }
}

async function writeFileTool(input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const content = input.content as string;

  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf-8");
    return { content: `Wrote ${content.length} bytes to ${path}`, is_error: false };
  } catch (err) {
    return { content: `Error writing file: ${(err as Error).message}`, is_error: true };
  }
}

async function editFileTool(input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const oldString = input.old_string as string;
  const newString = input.new_string as string;

  try {
    if (!existsSync(path)) {
      return { content: `File not found: ${path}`, is_error: true };
    }

    const content = await readFile(path, "utf-8");

    const count = content.split(oldString).length - 1;
    if (count === 0) {
      return { content: `old_string not found in ${path}`, is_error: true };
    }
    if (count > 1) {
      return {
        content: `old_string appears ${count} times in ${path}. Provide more context to make it unique.`,
        is_error: true,
      };
    }

    const updated = content.replace(oldString, newString);
    await writeFile(path, updated, "utf-8");

    // Show a simple diff summary
    const oldLines = oldString.split("\n").length;
    const newLines = newString.split("\n").length;
    return {
      content: `Edited ${path}: replaced ${oldLines} line(s) with ${newLines} line(s)`,
      is_error: false,
    };
  } catch (err) {
    return { content: `Error editing file: ${(err as Error).message}`, is_error: true };
  }
}

export function registerFileTools(registry: ToolRegistry): void {
  registry.register(READ_FILE_TOOL, readFileTool);
  registry.register(WRITE_FILE_TOOL, writeFileTool);
  registry.register(EDIT_FILE_TOOL, editFileTool);
}
