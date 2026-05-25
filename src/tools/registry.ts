import type { ToolDefinition } from "../provider/types.js";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { toAgentTool } from "./pi-adapter.js";

export interface ToolResult {
  content: string;
  is_error: boolean;
}

export type ToolExecutor = (input: Record<string, unknown>) => Promise<ToolResult>;

export class ToolRegistry {
  private executors = new Map<string, ToolExecutor>();
  private definitions = new Map<string, ToolDefinition>();

  register(definition: ToolDefinition, executor: ToolExecutor): void {
    this.definitions.set(definition.name, definition);
    this.executors.set(definition.name, executor);
  }

  getDefinitions(): ToolDefinition[] {
    const result: ToolDefinition[] = [];
    for (const def of this.definitions.values()) {
      result.push(def);
    }
    return result;
  }

  /** Get tools in pi AgentTool format for the pi Agent loop. */
  getAgentTools(): AgentTool[] {
    const result: AgentTool[] = [];
    for (const [name, def] of this.definitions.entries()) {
      const executor = this.executors.get(name);
      if (executor) {
        result.push(toAgentTool(def, executor));
      }
    }
    return result;
  }

  async execute(name: string, input: Record<string, unknown>): Promise<ToolResult> {
    const executor = this.executors.get(name);
    if (!executor) {
      return { content: `Unknown tool: ${name}`, is_error: true };
    }
    try {
      return await executor(input);
    } catch (err) {
      return {
        content: `Tool execution error: ${(err as Error).message}`,
        is_error: true,
      };
    }
  }

  has(name: string): boolean {
    return this.executors.has(name);
  }
}
