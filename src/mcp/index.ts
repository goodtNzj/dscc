/**
 * McpManager — lifecycle manager for all MCP server connections.
 *
 * Usage in src/index.ts:
 *
 *   const mcpManager = new McpManager();
 *   const results = await mcpManager.init(fileConfig.mcpServers ?? {}, registry);
 *   // results[].registeredNames shows bridged tool names
 *
 *   process.on("SIGINT", async () => {
 *     await mcpManager.close();
 *     ...
 *   });
 *
 * Config format (in ~/.dscc/config.json):
 *
 *   "mcpServers": {
 *     "filesystem": {
 *       "command": "npx",
 *       "args": ["-y", "@modelcontextprotocol/server-filesystem", "/home/user"]
 *     },
 *     "fetch": {
 *       "command": "uvx",
 *       "args": ["mcp-server-fetch"]
 *     }
 *   }
 *
 * Each server name becomes part of the tool prefix: `mcp__filesystem__read_file`.
 * Disabled servers are skipped. Failed servers are logged to stderr but do not
 * prevent the rest from initializing.
 */

import { McpClient } from "./client.js";
import { StdioTransport } from "./transport.js";
import { bridgeMcpServer } from "./bridge.js";
import type { BridgeResult } from "./bridge.js";
import type { ToolRegistry } from "../tools/registry.js";

export interface McpServerConfig {
  /** Executable to spawn (stdio transport). */
  command?: string;
  /** Arguments to pass to the executable. */
  args?: string[];
  /** Environment variable overlay for the subprocess. */
  env?: Record<string, string>;
  /** Skip this server on startup. */
  disabled?: boolean;
}

export interface McpInitServerResult {
  serverName: string;
  ok: boolean;
  error?: string;
  bridgeResult?: BridgeResult;
}

export class McpManager {
  private clients: Map<string, McpClient> = new Map();

  /**
   * Connect to all configured MCP servers and bridge their tools into the registry.
   *
   * Each server is initialized in parallel. Failed servers are skipped with a
   * warning — they do not block the rest from loading.
   *
   * @param servers  Record from config file (mcpServers).
   * @param registry dscc ToolRegistry to register bridged tools into.
   * @param workspaceDir Optional cwd to advertise to MCP servers as workspace root.
   */
  async init(
    servers: Record<string, McpServerConfig>,
    registry: ToolRegistry,
    workspaceDir?: string,
  ): Promise<McpInitServerResult[]> {
    const entries = Object.entries(servers).filter(([, cfg]) => !cfg.disabled);
    if (entries.length === 0) return [];

    const results = await Promise.allSettled(
      entries.map(([name, cfg]) =>
        this.initOne(name, cfg, registry, workspaceDir),
      ),
    );

    const out: McpInitServerResult[] = [];
    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      const serverName = entries[i]![0];
      if (r.status === "fulfilled") {
        out.push(r.value);
      } else {
        const msg = (r.reason as Error)?.message ?? String(r.reason);
        process.stderr.write(`[dscc/mcp] Server "${serverName}" failed to init: ${msg}\n`);
        out.push({ serverName, ok: false, error: msg });
      }
    }
    return out;
  }

  /** Close all active MCP connections. Safe to call multiple times. */
  async close(): Promise<void> {
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(clients.map((c) => c.close()));
  }

  /** Names of currently connected servers. */
  get serverNames(): string[] {
    return [...this.clients.keys()];
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private async initOne(
    name: string,
    cfg: McpServerConfig,
    registry: ToolRegistry,
    workspaceDir?: string,
  ): Promise<McpInitServerResult> {
    if (!cfg.command) {
      return { serverName: name, ok: false, error: "No command specified (only stdio transport is supported)" };
    }

    const transport = new StdioTransport({
      command: cfg.command,
      args: cfg.args,
      env: cfg.env,
    });

    const client = new McpClient({ transport, workspaceDir });

    try {
      await client.initialize();
    } catch (err) {
      await client.close().catch(() => undefined);
      throw err;
    }

    this.clients.set(name, client);

    const bridgeResult = await bridgeMcpServer(name, client, registry);

    if (bridgeResult.skipped.length > 0) {
      for (const s of bridgeResult.skipped) {
        process.stderr.write(`[dscc/mcp] Server "${name}" skipped tool "${s.name}": ${s.reason}\n`);
      }
    }

    return { serverName: name, ok: true, bridgeResult };
  }
}

// ── Re-exports ─────────────────────────────────────────────────────────────────

export type { BridgeResult } from "./bridge.js";
export { McpClient } from "./client.js";
export { StdioTransport } from "./transport.js";
export type { McpTransport } from "./transport.js";
export * from "./types.js";
