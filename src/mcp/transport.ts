/**
 * MCP transport layer.
 *
 * McpTransport is the minimal abstraction between McpClient and the wire.
 * StdioTransport implements it over a spawned child process communicating
 * via newline-delimited JSON on stdin/stdout (the standard MCP stdio wire).
 *
 * Design mirrors DeepSeek-Reasonix/src/mcp/stdio.ts with minor adaptations
 * for dscc's module style.
 */

import { type ChildProcess, spawn } from "node:child_process";
import type { JsonRpcMessage } from "./types.js";

export interface McpTransport {
  /** Send one JSON-RPC message. Resolves when bytes are accepted. */
  send(message: JsonRpcMessage): Promise<void>;
  /** Async iterator over incoming messages. Ends when connection closes. */
  messages(): AsyncIterableIterator<JsonRpcMessage>;
  /** Close the underlying resource. */
  close(): Promise<void>;
}

export interface StdioTransportOptions {
  /** Argv[0]: the executable to spawn. */
  command: string;
  /** Remaining argv. */
  args?: string[];
  /** Environment overlay merged over process.env. */
  env?: Record<string, string>;
  /** Working directory for the child. Defaults to process.cwd(). */
  cwd?: string;
}

export class StdioTransport implements McpTransport {
  private readonly child: ChildProcess;
  private readonly queue: JsonRpcMessage[] = [];
  private readonly waiters: Array<(m: JsonRpcMessage | null) => void> = [];
  private closed = false;
  private stdoutBuffer = "";

  constructor(opts: StdioTransportOptions) {
    const env = { ...process.env, ...(opts.env ?? {}) };

    // Windows wraps binaries as .cmd/.bat shims (npx.cmd, etc.).
    // shell:true resolves them; on POSIX it's a no-op for most commands.
    const shell = process.platform === "win32";

    if (shell) {
      // Build a single command line — avoids Node's DEP0190 with shell+args[].
      const line = [opts.command, ...(opts.args ?? []).map((a) => quoteArg(a, true))].join(" ");
      this.child = spawn(line, [], {
        env,
        cwd: opts.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: true,
      });
    } else {
      this.child = spawn(opts.command, opts.args ?? [], {
        env,
        cwd: opts.cwd,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }

    this.child.stdout!.setEncoding("utf8");
    this.child.stdout!.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr!.setEncoding("utf8");
    this.child.stderr!.on("data", (chunk: string) => this.onStderr(chunk));
    this.child.on("close", () => this.onClose());
    this.child.on("error", (err) => {
      // Surface spawn errors as a synthetic error message so callers don't hang.
      this.push({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: `MCP transport error: ${err.message}` },
      });
    });
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) throw new Error("MCP transport is closed");
    return new Promise((resolve, reject) => {
      const line = `${JSON.stringify(message)}\n`;
      this.child.stdin!.write(line, "utf8", (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async *messages(): AsyncIterableIterator<JsonRpcMessage> {
    while (true) {
      if (this.queue.length > 0) {
        yield this.queue.shift()!;
        continue;
      }
      if (this.closed) return;
      const next = await new Promise<JsonRpcMessage | null>((resolve) => {
        this.waiters.push(resolve);
      });
      if (next === null) return; // closed while waiting
      yield next;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) this.waiters.shift()!(null);
    try {
      this.child.stdin!.end();
    } catch {
      /* already ended */
    }
    if (this.child.exitCode === null && !this.child.killed) {
      try {
        this.child.kill(process.platform === "win32" ? undefined : "SIGTERM");
      } catch {
        /* already exited */
      }
    }
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let nl: number;
    // biome-ignore lint/suspicious/noAssignInExpressions: idiomatic NDJSON loop
    while ((nl = this.stdoutBuffer.indexOf("\n")) !== -1) {
      const line = this.stdoutBuffer.slice(0, nl).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
      if (!line) continue;
      try {
        this.push(JSON.parse(line) as JsonRpcMessage);
      } catch {
        // Some servers emit startup banners before the JSON-RPC loop starts.
        // Drop silently; set DSCC_DEBUG_MCP=1 to see them.
        if (process.env.DSCC_DEBUG_MCP === "1") {
          process.stderr.write(`[mcp-stdio] dropped malformed line: ${line}\n`);
        }
      }
    }
  }

  private onStderr(chunk: string): void {
    // Python MCP SDK writes info logs to stderr — suppress by default to
    // avoid polluting the TUI. Enable with DSCC_DEBUG_MCP=1.
    if (process.env.DSCC_DEBUG_MCP === "1") {
      process.stderr.write(chunk);
    }
  }

  private onClose(): void {
    this.closed = true;
    while (this.waiters.length > 0) this.waiters.shift()!(null);
  }

  private push(msg: JsonRpcMessage): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(msg);
    else this.queue.push(msg);
  }
}

function quoteArg(s: string, windows: boolean): string {
  if (!windows) return `'${s.replace(/'/g, "'\\''")}'`;
  return `"${s.replace(/"/g, '""')}"`;
}
