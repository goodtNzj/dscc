/**
 * Memory directory path resolution.
 * Stores memories at ~/.dscc/memory/ per project (keyed by CWD).
 */

import { join, sep } from "node:path";
import { homedir } from "node:os";
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";

const DSCC_DIR = join(homedir(), ".dscc");
const MEMORY_BASE = join(DSCC_DIR, "memory");

/**
 * Sanitize a path for use as a directory name.
 * Replaces path separators and special chars with underscores,
 * strips leading/trailing underscores.
 */
function sanitizePath(p: string): string {
  return p
    .replace(/^\//, "") // strip leading slash
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 100); // cap length
}

/**
 * Get the memory directory for the current project.
 * Default: ~/.dscc/memory/<sanitized-cwd>/
 */
export function getMemoryDir(cwd: string = process.cwd()): string {
  return join(MEMORY_BASE, sanitizePath(cwd)) + sep;
}

/**
 * Get the path to MEMORY.md (the index file).
 */
export function getMemoryEntrypoint(cwd?: string): string {
  return join(getMemoryDir(cwd), "MEMORY.md");
}

/**
 * Ensure the memory directory exists. Idempotent.
 */
export async function ensureMemoryDir(cwd?: string): Promise<string> {
  const dir = getMemoryDir(cwd);
  await mkdir(dir, { recursive: true });
  return dir;
}

/**
 * Check if the memory directory exists.
 */
export function memoryDirExists(cwd?: string): boolean {
  return existsSync(getMemoryDir(cwd));
}

/**
 * Check if a path is within the memory directory.
 */
export function isMemoryPath(absolutePath: string, cwd?: string): boolean {
  return absolutePath.startsWith(getMemoryDir(cwd));
}
