/**
 * Bridge MCP server tools into dscc's ToolRegistry.
 *
 * For each tool the MCP server advertises, a corresponding entry is registered
 * in dscc's ToolRegistry under the name `mcp__<serverName>__<toolName>`.
 * The double-underscore prefix clearly distinguishes MCP tools from builtins
 * and avoids collisions (dscc's own `read_file` vs `mcp__fs__read_file`).
 *
 * Result flattening (adapted from DeepSeek-Reasonix/src/mcp/registry.ts):
 * - text blocks → joined string
 * - image blocks → placeholder text  
 * - isError=true → "ERROR: ..." prefix
 * - truncated at MAX_RESULT_CHARS to prevent context poisoning
 */

import type { McpClient } from "./client.js";
import type { CallToolResult, McpContentBlock } from "./types.js";
import type { ToolRegistry } from "../tools/registry.js";

/** Characters cap on a single MCP tool result. Head+tail truncation. */
export const MAX_RESULT_CHARS = 32_000;

export interface BridgeResult {
  /** Registered tool names (prefixed). */
  registeredNames: string[];
  /** Tools the server listed but were skipped (e.g. empty name). */
  skipped: Array<{ name: string; reason: string }>;
}

/**
 * Discover all tools from an initialized McpClient and register them into
 * dscc's ToolRegistry under `mcp__<serverName>__<toolName>`.
 *
 * Safe to call concurrently for multiple servers — each call operates on
 * independent registry entries.
 */
export async function bridgeMcpServer(
  serverName: string,
  client: McpClient,
  registry: ToolRegistry,
  opts: { maxResultChars?: number } = {},
): Promise<BridgeResult> {
  const maxResultChars = opts.maxResultChars ?? MAX_RESULT_CHARS;
  const prefix = `mcp__${serverName}__`;
  const result: BridgeResult = { registeredNames: [], skipped: [] };

  const listed = await client.listTools();

  for (const mcpTool of listed.tools) {
    if (!mcpTool.name) {
      result.skipped.push({ name: "?", reason: "empty tool name" });
      continue;
    }

    const registeredName = `${prefix}${mcpTool.name}`;

    registry.register(
      {
        name: registeredName,
        description: mcpTool.description
          ? `[MCP:${serverName}] ${mcpTool.description}`
          : `[MCP:${serverName}] ${mcpTool.name}`,
        input_schema: mcpTool.inputSchema as Record<string, unknown>,
      },
      async (input) => {
        try {
          const toolResult = await client.callTool(mcpTool.name, input);
          const text = flattenMcpResult(toolResult, maxResultChars);
          return { content: text, is_error: toolResult.isError === true };
        } catch (err) {
          return {
            content: `MCP tool error: ${(err as Error).message}`,
            is_error: true,
          };
        }
      },
    );

    result.registeredNames.push(registeredName);
  }

  return result;
}

// ── Result flattening ──────────────────────────────────────────────────────────

export function flattenMcpResult(result: CallToolResult, maxChars: number = MAX_RESULT_CHARS): string {
  validateResultShape(result);
  const parts = result.content.map(blockToString);
  const joined = parts.join("\n").trim();
  const prefixed = result.isError ? `ERROR: ${joined || "(no error message from server)"}` : joined;
  return prefixed.length > maxChars ? truncate(prefixed, maxChars) : prefixed;
}

function blockToString(block: McpContentBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "image") return `[image ${block.mimeType}, ${block.data.length} chars base64]`;
  return `[unknown block: ${JSON.stringify(block)}]`;
}

/** Head + 10% tail so error messages at the end of stack traces aren't lost. */
function truncate(s: string, maxChars: number): string {
  const tailBudget = Math.min(1024, Math.floor(maxChars * 0.1));
  const headBudget = Math.max(0, maxChars - tailBudget);
  const dropped = s.length - headBudget - tailBudget;
  return `${s.slice(0, headBudget)}\n\n[…${dropped} chars truncated — narrow the scope or increase maxResultChars…]\n\n${s.slice(-tailBudget)}`;
}

/** Runtime schema check — MCP responses cross a process boundary. */
function validateResultShape(result: CallToolResult): void {
  if (typeof result !== "object" || !result) {
    throw new Error(`MCP server returned non-object result: ${typeof result}`);
  }
  const { content } = result as { content: unknown };
  if (!Array.isArray(content)) {
    throw new Error(`MCP server returned result.content that is not an array: ${typeof content}`);
  }
  for (let i = 0; i < content.length; i++) {
    const block = content[i] as Record<string, unknown> | null | undefined;
    if (typeof block !== "object" || !block) {
      throw new Error(`MCP server returned result.content[${i}] is not an object`);
    }
    if (block.type !== "text" && block.type !== "image") {
      throw new Error(
        `MCP server returned result.content[${i}] with unknown type ${JSON.stringify(block.type)}`,
      );
    }
  }
}
