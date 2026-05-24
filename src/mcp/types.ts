/**
 * MCP types (spec 2024-11-05).
 * Wire format over stdio: newline-delimited JSON-RPC (NDJSON), one message per line.
 * No Content-Length framing — that is LSP, not MCP.
 */

export type JsonRpcId = string | number;

export interface JsonRpcRequest<P = unknown> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: P;
}

export interface JsonRpcNotification<P = unknown> {
  jsonrpc: "2.0";
  method: string;
  params?: P;
}

export interface JsonRpcSuccess<R = unknown> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: R;
}

export interface JsonRpcError {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: {
    /** Standard codes: -32700 parse, -32600 invalid, -32601 not found, -32602 params, -32603 internal. */
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse<R = unknown> = JsonRpcSuccess<R> | JsonRpcError;

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcSuccess
  | JsonRpcError;

// ── Initialization ─────────────────────────────────────────────────────────────

export interface McpClientInfo {
  name: string;
  version: string;
}

export interface McpClientCapabilities {
  tools?: Record<string, never>;
}

export interface InitializeParams {
  protocolVersion: string;
  capabilities: McpClientCapabilities;
  clientInfo: McpClientInfo;
  rootUri?: string;
  workspaceFolders?: Array<{ uri: string; name?: string }>;
}

export interface InitializeResult {
  protocolVersion: string;
  serverInfo: { name: string; version: string };
  capabilities: {
    tools?: { listChanged?: boolean };
  };
  instructions?: string;
}

// ── Tools ──────────────────────────────────────────────────────────────────────

export interface McpToolSchema {
  type?: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [extra: string]: unknown;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: McpToolSchema;
}

export interface ListToolsResult {
  tools: McpTool[];
  nextCursor?: string;
}

export interface CallToolParams {
  name: string;
  arguments?: Record<string, unknown>;
  _meta?: { progressToken?: string | number };
}

export interface McpContentBlockText {
  type: "text";
  text: string;
}

export interface McpContentBlockImage {
  type: "image";
  data: string;
  mimeType: string;
}

export type McpContentBlock = McpContentBlockText | McpContentBlockImage;

export interface CallToolResult {
  content: McpContentBlock[];
  /** true = tool raised an error; content describes it. */
  isError?: boolean;
}

// ── Progress ───────────────────────────────────────────────────────────────────

export interface ProgressNotificationParams {
  progressToken: string | number;
  progress: number;
  total?: number;
  message?: string;
}

export type McpProgressHandler = (info: {
  progress: number;
  total?: number;
  message?: string;
}) => void;

// ── Constants & helpers ────────────────────────────────────────────────────────

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export function isJsonRpcError(msg: JsonRpcResponse): msg is JsonRpcError {
  return "error" in msg;
}
