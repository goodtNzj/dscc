/**
 * McpClient — JSON-RPC 2.0 client for the Model Context Protocol.
 *
 * Manages the full lifecycle of one MCP server connection:
 *   1. initialize() — handshake, advertise capabilities
 *   2. listTools()  — discover available tools
 *   3. callTool()   — invoke a tool with arguments
 *   4. close()      — tear down transport
 *
 * Adapted from DeepSeek-Reasonix/src/mcp/client.ts; stripped to tools-only
 * to keep dscc's footprint small. Resources and prompts can be added later.
 *
 * Request/response correlation uses a monotonically incrementing integer ID.
 * A per-request timeout (default 60s) prevents indefinite hangs on stalled
 * servers. AbortSignal cancellation sends notifications/cancelled to the
 * server and rejects the caller immediately.
 */

import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { McpTransport } from "./transport.js";
import {
  type CallToolParams,
  type CallToolResult,
  type InitializeParams,
  type InitializeResult,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type ListToolsResult,
  MCP_PROTOCOL_VERSION,
  type McpProgressHandler,
  type ProgressNotificationParams,
  isJsonRpcError,
} from "./types.js";

export interface McpClientOptions {
  transport: McpTransport;
  /** Defaults to { name: "dscc", version: "0.1.0" }. */
  clientInfo?: { name: string; version: string };
  /** When set, advertised as workspaceFolders and rootUri. */
  workspaceDir?: string;
  /** Per-request timeout in ms. Default 60 000. */
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timeout: NodeJS.Timeout;
}

export class McpClient {
  private readonly transport: McpTransport;
  private readonly clientInfo: { name: string; version: string };
  private readonly workspaceDir: string | undefined;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private readonly progressHandlers = new Map<string | number, McpProgressHandler>();
  private nextId = 1;
  private nextProgressToken = 1;
  private readerStarted = false;
  private initialized = false;
  private _serverInfo: InitializeResult["serverInfo"] = { name: "", version: "" };
  private _serverCapabilities: InitializeResult["capabilities"] = {};
  private _protocolVersion = "";
  private _serverInstructions: string | undefined;

  constructor(opts: McpClientOptions) {
    this.transport = opts.transport;
    this.clientInfo = opts.clientInfo ?? { name: "dscc", version: "0.1.0" };
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 60_000;
    const dir = opts.workspaceDir?.trim();
    if (dir) this.workspaceDir = resolve(dir);
  }

  get serverInfo(): InitializeResult["serverInfo"] { return this._serverInfo; }
  get serverCapabilities(): InitializeResult["capabilities"] { return this._serverCapabilities; }
  get protocolVersion(): string { return this._protocolVersion; }
  get serverInstructions(): string | undefined { return this._serverInstructions; }

  /**
   * Perform the MCP handshake. Must be called before listTools / callTool.
   * Sends `initialize` then `notifications/initialized`.
   */
  async initialize(signal?: AbortSignal): Promise<InitializeResult> {
    if (this.initialized) throw new Error("McpClient already initialized");
    this.startReader();

    const params: InitializeParams = {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      clientInfo: this.clientInfo,
      ...(this.workspaceDir
        ? {
            rootUri: pathToFileURL(this.workspaceDir).href,
            workspaceFolders: [{
              uri: pathToFileURL(this.workspaceDir).href,
              name: basename(this.workspaceDir),
            }],
          }
        : {}),
    };

    const result = await this.request<InitializeResult>("initialize", params, signal);
    this._serverInfo = result.serverInfo ?? { name: "", version: "" };
    this._serverCapabilities = result.capabilities ?? {};
    this._protocolVersion = result.protocolVersion ?? "";
    this._serverInstructions = result.instructions;

    // Per spec: send notifications/initialized after receiving the response.
    await this.transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    this.initialized = true;
    return result;
  }

  /** Discover tools the server exposes. Call after initialize(). */
  async listTools(): Promise<ListToolsResult> {
    this.assertInitialized();
    return this.request<ListToolsResult>("tools/list", {});
  }

  /**
   * Invoke a tool. Returns the raw CallToolResult for the bridge to flatten.
   * Sends notifications/cancelled on AbortSignal and rejects immediately.
   */
  async callTool(
    name: string,
    args?: Record<string, unknown>,
    opts: { onProgress?: McpProgressHandler; signal?: AbortSignal } = {},
  ): Promise<CallToolResult> {
    this.assertInitialized();
    const params: CallToolParams = { name, arguments: args ?? {} };
    let token: number | undefined;
    if (opts.onProgress) {
      token = this.nextProgressToken++;
      this.progressHandlers.set(token, opts.onProgress);
      params._meta = { progressToken: token };
    }
    try {
      return await this.request<CallToolResult>("tools/call", params, opts.signal);
    } finally {
      if (token !== undefined) this.progressHandlers.delete(token);
    }
  }

  /** Tear down the transport and reject all pending requests. */
  async close(): Promise<void> {
    for (const [, p] of this.pending) {
      clearTimeout(p.timeout);
      p.reject(new Error("McpClient closed"));
    }
    this.pending.clear();
    await this.transport.close();
  }

  // ── Internal ────────────────────────────────────────────────────────────────

  private assertInitialized(): void {
    if (!this.initialized) throw new Error("McpClient not initialized — call initialize() first");
  }

  private startReader(): void {
    if (this.readerStarted) return;
    this.readerStarted = true;
    void this.readLoop();
  }

  private async readLoop(): Promise<void> {
    try {
      for await (const msg of this.transport.messages()) {
        this.dispatch(msg);
      }
    } catch (err) {
      // Surface transport errors as rejections on all pending requests.
      for (const [, p] of this.pending) {
        clearTimeout(p.timeout);
        p.reject(err as Error);
      }
      this.pending.clear();
    }
  }

  private dispatch(msg: JsonRpcMessage): void {
    // Notifications have no `id`.
    if (!("id" in msg) || msg.id === null || msg.id === undefined) {
      if ("method" in msg && msg.method === "notifications/progress") {
        const p = msg.params as ProgressNotificationParams | undefined;
        if (p?.progressToken !== undefined) {
          this.progressHandlers.get(p.progressToken)?.(
            { progress: p.progress, total: p.total, message: p.message },
          );
        }
      }
      return;
    }

    // Server → client requests (e.g. roots/list).
    if (!("result" in msg) && !("error" in msg)) {
      this.handleServerRequest(msg as JsonRpcRequest);
      return;
    }

    const p = this.pending.get(msg.id);
    if (!p) return; // late response after timeout — drop
    this.pending.delete(msg.id);
    clearTimeout(p.timeout);
    const resp = msg as JsonRpcResponse;
    if (isJsonRpcError(resp)) {
      p.reject(new Error(`MCP error ${resp.error.code}: ${resp.error.message}`));
    } else {
      p.resolve(resp.result);
    }
  }

  private handleServerRequest(req: JsonRpcRequest): void {
    // We only respond to roots/list if a workspaceDir is configured.
    if (req.method === "roots/list" && this.workspaceDir) {
      void this.transport.send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          roots: [{
            uri: pathToFileURL(this.workspaceDir).href,
            name: basename(this.workspaceDir),
          }],
        },
      }).catch(() => undefined);
      return;
    }
    // All other server→client requests get method-not-found.
    void this.transport.send({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: `method not found: ${req.method}` },
    }).catch(() => undefined);
  }

  private async request<R>(method: string, params: unknown, signal?: AbortSignal): Promise<R> {
    const id = this.nextId++;
    const frame: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    let abortHandler: (() => void) | null = null;

    const promise = new Promise<R>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        if (abortHandler && signal) signal.removeEventListener("abort", abortHandler);
        reject(new Error(`MCP request "${method}" (id=${id}) timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timeout });

      if (signal) {
        if (signal.aborted) {
          this.pending.delete(id);
          clearTimeout(timeout);
          reject(new Error(`MCP request "${method}" aborted before send`));
          return;
        }
        abortHandler = () => {
          this.pending.delete(id);
          clearTimeout(timeout);
          void this.transport.send({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: id, reason: "aborted by user" },
          }).catch(() => undefined);
          reject(new Error(`MCP request "${method}" aborted by user`));
        };
        signal.addEventListener("abort", abortHandler, { once: true });
      }
    });

    // Swallow unhandled rejections on the secondary promise leg.
    promise.catch(() => undefined);
    const settled = promise.then(() => undefined, () => undefined);

    try {
      await Promise.race([this.transport.send(frame), settled]);
    } catch (err) {
      const p = this.pending.get(id);
      if (p) clearTimeout(p.timeout);
      this.pending.delete(id);
      if (abortHandler && signal) signal.removeEventListener("abort", abortHandler);
      throw err;
    }

    try {
      return await promise;
    } finally {
      if (abortHandler && signal) signal.removeEventListener("abort", abortHandler);
    }
  }
}
