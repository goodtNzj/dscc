/**
 * dscc Agent wrapper around pi SDK's Agent class.
 *
 * Exposes dscc's run/prompt/abort/reset interface while delegating the
 * actual agent loop, streaming, and tool execution to pi SDK.
 */

import type { DsccConfig } from "../config.js";
import type { UsageInfo, Message } from "../provider/types.js";
import { Agent, type AgentEvent as PiAgentEvent, type ThinkingLevel as PiThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  getModel,
  completeSimple,
  type Model,
  type Tool as PiTool,
} from "@earendil-works/pi-ai";
import { mapPiEventToDscc } from "./event-mapper.js";

export interface DsccAgentCallbacks {
  onEvent: (event: import("../provider/types.js").AgentEvent) => void;
}

export class DsccAgentWrapper {
  private agent: Agent;

  constructor(config: DsccConfig, callbacks: DsccAgentCallbacks) {
    const model = resolveModel(config);
    this.agent = new Agent({
      initialState: {
        systemPrompt: config.systemPrompt,
        model,
        thinkingLevel: thinkingLevelFromConfig(config),
      },
    });

    // Subscribe with pi → dscc event mapping
    const mappedSubscriber = mapPiEventToDscc(callbacks.onEvent);
    this.agent.subscribe(async (event) => { await mappedSubscriber(event); });
  }

  async run(userMessage: string): Promise<void> {
    await this.agent.prompt(userMessage);
  }

  abort(): void {
    this.agent.abort();
  }

  reset(): void {
    this.agent.reset();
  }

  getModel(): string {
    return this.agent.state.model.id;
  }

  setModel(modelId: string): void {
    // Try pi's model registry first
    try {
      const model = getModel("deepseek", modelId as any);
      this.agent.state.model = model;
      return;
    } catch { /* fall through */ }

    try {
      const model = getModel("anthropic", modelId as any);
      this.agent.state.model = model;
      return;
    } catch { /* fall through */ }

    try {
      const model = getModel("openai", modelId as any);
      this.agent.state.model = model;
      return;
    } catch { /* fall through */ }

    // If not found, keep current model (pi will log a warning)
  }

  getMessages(): Message[] {
    return this.agent.state.messages as Message[];
  }

  updateSystemPrompt(prompt: string): void {
    this.agent.state.systemPrompt = prompt;
  }

  setThinkingLevel(level: PiThinkingLevel): void {
    this.agent.state.thinkingLevel = level;
  }

  getThinkingLevel(): PiThinkingLevel {
    return this.agent.state.thinkingLevel;
  }

  get state() {
    return this.agent.state;
  }

  setAgentTools(tools: import("@earendil-works/pi-agent-core").AgentTool[]): void {
    this.agent.state.tools = tools;
  }

  /**
   * Fork call: non-streaming call for background memory extraction.
   * Uses the same system prompt + tools as the main agent for cache reuse.
   */
  async forkCall(
    messages: Message[],
    systemPrompt: string,
    _tools?: PiTool[],
    _maxTokens?: number,
    _signal?: AbortSignal,
  ): Promise<string> {
    const model = this.agent.state.model;
    try {
      const response = await completeSimple(model, {
        systemPrompt,
        messages: messages as any,
        tools: _tools as any,
      }, {
        maxTokens: _maxTokens,
        signal: _signal,
      });

      // Extract text from response
      let text = "";
      for (const block of response.content) {
        if (block.type === "text") {
          text += block.text;
        }
      }
      return text;
    } catch (err) {
      return `[Fork call error: ${(err as Error).message}]`;
    }
  }
}

/** Resolve a Model from dscc config using pi's built-in model registry. */
function resolveModel(config: DsccConfig): Model<any> {
  const modelId = config.model;

  // Try common providers
  try { return getModel("deepseek", modelId as any); } catch { /* continue */ }
  try { return getModel("anthropic", modelId as any); } catch { /* continue */ }
  try { return getModel("openai", modelId as any); } catch { /* continue */ }
  try { return getModel("google", modelId as any); } catch { /* continue */ }
  try { return getModel("mistral", modelId as any); } catch { /* continue */ }

  // Fallback: create a custom model
  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: "deepseek",
    baseUrl: config.baseUrl,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: config.contextWindowTokens,
    maxTokens: config.maxTokens ?? 8192,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
  };
}

/** Map dscc thinking config to pi ThinkingLevel. */
function thinkingLevelFromConfig(config: DsccConfig): PiThinkingLevel {
  if (!config.thinkingEnabled) return "off";
  return config.reasoningEffort === "max" ? "xhigh" : "high";
}
