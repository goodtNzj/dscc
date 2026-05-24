import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { buildMemoryPromptSync } from "./memory/index.js";
import { PromptPin, REGION_BASE, REGION_MEMORY, REGION_SKILLS } from "./prompt-pin.js";
import type { SubAgentConfig } from "./tools/subagent/index.js";
import type { McpServerConfig } from "./mcp/index.js";

export type ApiFormat = "anthropic" | "openai";

export interface DsccConfig {
  apiKey: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  model: string;
  reasoningEffort: "high" | "max";
  thinkingEnabled: boolean;
  maxTokens: number | null;
  contextWindowTokens: number;
  systemPrompt: string;
  /** Sub-agent system configuration (all fields optional, defaults apply). */
  subAgent?: SubAgentConfig;
  /** MCP server configurations loaded at startup. */
  mcpServers?: Record<string, McpServerConfig>;
}

export interface DsccConfigFile {
  apiKey: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  model: string;
  reasoningEffort: "high" | "max";
  /** Sub-agent configuration overrides. */
  subAgent?: SubAgentConfig;
  /** MCP server configurations loaded at startup. */
  mcpServers?: Record<string, McpServerConfig>;
}

const CONFIG_DIR = join(homedir(), ".dscc");
const CONFIG_PATH = join(CONFIG_DIR, "config.json");

const DEFAULT_SYSTEM_PROMPT = `You are dscc, an expert coding agent. You have access to tools for shell execution, file operations, and git. Use them to help the user accomplish software engineering tasks.

Guidelines:
- Be concise and direct in your responses.
- Use tools when needed to inspect code, run commands, or modify files.
- For file edits, prefer small targeted changes over full rewrites.
- Always read a file before editing it.
- Confirm before running potentially destructive commands (rm, force push, etc).
- Report what you did and why, briefly.

Sub-Agent Strategy:
- You can spawn sub-agents with agent_open for parallel background work.
- Prefer "explore" sub-agents for codebase investigation (read-only, cheap, fast).
- Use "implementer" for landing a well-specified change in parallel.
- Use "verifier" to run tests while you continue other work.
- Open 2-3 explorers in parallel for independent code regions.
- Use agent_eval to retrieve results. If still running, try again later.
- Do NOT use fork_context unless the sub-agent needs your conversation history.`;

/** Expose the base prompt for external use (read-only). */
export { DEFAULT_SYSTEM_PROMPT };

// ---- Config file I/O ----

export async function readConfigFile(): Promise<DsccConfigFile | null> {
  try {
    const raw = await readFile(CONFIG_PATH, "utf-8");
    return JSON.parse(raw) as DsccConfigFile;
  } catch {
    return null;
  }
}

export async function writeConfigFile(config: DsccConfigFile): Promise<void> {
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf-8");
}

export function getConfigPath(): string {
  return CONFIG_PATH;
}

// ---- Interactive prompt ----

function prompt(rl: ReturnType<typeof createInterface>, question: string, defaultValue?: string): Promise<string> {
  return new Promise((resolve) => {
    const hint = defaultValue ? ` (${defaultValue})` : "";
    rl.question(`  ${question}${hint}: `, (answer) => {
      resolve(answer.trim() || defaultValue || "");
    });
  });
}

async function select(rl: ReturnType<typeof createInterface>, question: string, options: string[], defaultIndex: number = 0): Promise<string> {
  const lines = options.map((opt, i) => `    ${i + 1}. ${opt}${i === defaultIndex ? " (default)" : ""}`);
  console.log(`  ${question}`);
  lines.forEach((l) => console.log(l));

  return new Promise((resolve) => {
    rl.question(`  Select [1-${options.length}]: `, (answer) => {
      const idx = parseInt(answer.trim(), 10) - 1;
      if (idx >= 0 && idx < options.length) {
        resolve(options[idx]!);
      }
      resolve(options[defaultIndex]!);
    });
  });
}

export async function promptConfig(): Promise<DsccConfigFile> {
  console.log("\n  Welcome to dscc! Let's configure your setup.\n");

  const rl = createInterface({ input: process.stdin, output: process.stderr });

  const apiKey = await prompt(rl, "API Key");
  if (!apiKey) {
    console.error("  Error: API Key is required.");
    rl.close();
    process.exit(1);
  }

  const apiFormat = (await select(rl, "API Format", ["anthropic", "openai"])) as ApiFormat;

  const defaultBase =
    apiFormat === "anthropic"
      ? "https://api.deepseek.com"
      : "https://api.deepseek.com";

  const baseUrl = await prompt(rl, "Base URL", defaultBase);
  const model = await prompt(rl, "Model", "deepseek-v4-pro");
  const effort = (await select(rl, "Reasoning Effort", ["high", "max"])) as "high" | "max";

  rl.close();

  const config: DsccConfigFile = { apiKey, baseUrl, apiFormat, model, reasoningEffort: effort };

  await writeConfigFile(config);
  console.log(`\n  Config saved to ${CONFIG_PATH}\n`);

  return config;
}

// ---- Build full config ----

export function buildConfig(file: DsccConfigFile): DsccConfig {
  // Build system prompt with memory section appended
  const memoryPrompt = buildMemoryPromptSync();
  const systemPrompt = memoryPrompt
    ? `${DEFAULT_SYSTEM_PROMPT}\n\n${memoryPrompt}`
    : DEFAULT_SYSTEM_PROMPT;

  return {
    apiKey: process.env.DEEPSEEK_API_KEY ?? file.apiKey,
    baseUrl: process.env.DEEPSEEK_BASE_URL ?? file.baseUrl,
    apiFormat: (process.env.DEEPSEEK_API_FORMAT === "openai" ? "openai" : file.apiFormat) as ApiFormat,
    model: process.env.DEEPSEEK_MODEL ?? file.model,
    reasoningEffort: ((process.env.DEEPSEEK_REASONING_EFFORT as "high" | "max") ?? file.reasoningEffort) as "high" | "max",
    thinkingEnabled: true,
    maxTokens: null,
    contextWindowTokens: 128_000,
    systemPrompt,
    subAgent: file.subAgent,
    mcpServers: file.mcpServers,
  };
}

/**
 * Build a PromptPin instance with all regions initialized.
 * This is the structured, cache-aware prompt builder.
 *
 * Region order (top = longest prefix cache hit):
 *   BASE → MEMORY → SKILLS
 */
export function buildPromptPin(skillsSection: string = ""): PromptPin {
  const pin = new PromptPin();
  pin.addRegion(REGION_BASE, DEFAULT_SYSTEM_PROMPT);
  pin.addRegion(REGION_MEMORY, buildMemoryPromptSync() ?? "");
  pin.addRegion(REGION_SKILLS, skillsSection);
  return pin;
}

/**
 * Append a skills metadata section to an existing system prompt.
 * @deprecated Use PromptPin.setRegion(REGION_SKILLS, ...) + build() instead.
 */
export function appendSkillsToPrompt(basePrompt: string, skillsSection: string): string {
  if (!skillsSection) return basePrompt;
  return `${basePrompt}\n\n${skillsSection}`;
}
