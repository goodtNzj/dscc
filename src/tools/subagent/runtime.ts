// Sub-agent runtime — the actual agent loop for a child.
// Simplified from the parent Agent.run(): capped steps, no TUI events,
// no compression (sub-agents should be short-lived).

import type Anthropic from "@anthropic-ai/sdk";
import type { Provider, ContentBlock, ToolDefinition } from "../../provider/types.js";
import type { ToolRegistry } from "../registry.js";
import { capToolResults } from "../../compress.js";
import { DEFAULT_MAX_STEPS, STEP_TIMEOUT_MS } from "./types.js";

export interface SubAgentRunOptions {
  provider: Provider;
  registry: ToolRegistry;
  systemPrompt: string;
  task: string;
  parentMessages?: Anthropic.MessageParam[];
  maxSteps?: number;
  signal: AbortSignal;
  /** Whether to enable extended thinking for this sub-agent (default: false). */
  thinkingEnabled?: boolean;
  /** Per-step API timeout in ms. If a single LLM call exceeds this, the step is aborted. */
  stepTimeoutMs?: number;
}

/**
 * Run a sub-agent loop to completion.
 *
 * CACHE-SAFETY: When `parentMessages` is provided (fork_context mode),
 * the messages array starts with the parent's prefix byte-for-byte,
 * preserving DeepSeek prefix-cache reuse for the forked child.
 *
 * @returns The final assistant text output (should contain the output contract).
 */
export async function runSubAgent(opts: SubAgentRunOptions): Promise<string> {
  const {
    provider,
    registry,
    systemPrompt,
    task,
    parentMessages,
    maxSteps = DEFAULT_MAX_STEPS,
    signal,
    thinkingEnabled = false,
    stepTimeoutMs = STEP_TIMEOUT_MS,
  } = opts;

  // Build initial messages.
  // If fork_context, prepend parent messages to keep prefix stable.
  const messages: Anthropic.MessageParam[] = parentMessages
    ? [...parentMessages, { role: "user" as const, content: task }]
    : [{ role: "user" as const, content: task }];

  const tools = registry.getDefinitions();
  let lastAssistantText = "";
  let iterations = 0;

  while (iterations < maxSteps) {
    if (signal.aborted) {
      throw new Error("Sub-agent cancelled");
    }

    iterations++;

    // Stream a single turn with per-step timeout protection
    let stopReason: string = "end_turn";
    const contentBlocks: ContentBlock[] = [];

    // Create a per-step abort controller that races against the parent signal
    const stepController = new AbortController();
    const stepTimeout = setTimeout(() => stepController.abort(), stepTimeoutMs);

    // If parent signal fires, also abort the step
    const onParentAbort = () => stepController.abort();
    signal.addEventListener("abort", onParentAbort, { once: true });

    try {
      const stream = provider.stream({
        messages,
        system: systemPrompt,
        tools: tools.length > 0 ? tools : undefined,
        thinking: thinkingEnabled,
        reasoning_effort: "high",
        max_tokens: null,
        signal: stepController.signal,
      });

      for await (const event of stream) {
        if (event.type === "message_complete") {
          stopReason = event.stop_reason;
          contentBlocks.push(...event.content_blocks);
        }
      }
    } catch (err) {
      if (stepController.signal.aborted && !signal.aborted) {
        // Step timed out but parent didn't cancel — treat as step failure
        throw new Error(`Sub-agent step ${iterations} timed out after ${stepTimeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(stepTimeout);
      signal.removeEventListener("abort", onParentAbort);
    }

    // Append assistant message
    messages.push({ role: "assistant", content: contentBlocks as Anthropic.ContentBlockParam[] });

    // Extract text from this turn
    const textBlocks = contentBlocks.filter(
      (b): b is Anthropic.TextBlock => b.type === "text"
    );
    if (textBlocks.length > 0) {
      lastAssistantText = textBlocks.map((b) => b.text).join("\n");
    }

    // Check for tool calls
    const toolUseBlocks = contentBlocks.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
    );

    if (toolUseBlocks.length === 0 || stopReason !== "tool_use") {
      // Done — no more tool calls
      break;
    }

    // Execute tools
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const toolUse of toolUseBlocks) {
      if (signal.aborted) {
        throw new Error("Sub-agent cancelled");
      }
      const result = await registry.execute(toolUse.name, toolUse.input as Record<string, unknown>);
      toolResults.push({
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: result.content,
      });
    }

    // Cap oversized tool results (same cache-safe pattern as parent)
    const toolResultMsg: Anthropic.MessageParam = { role: "user", content: toolResults };
    const [capped] = capToolResults([toolResultMsg]);
    messages.push(capped!);
  }

  return lastAssistantText;
}
