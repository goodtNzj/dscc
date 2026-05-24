import type Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent, UsageInfo, ProviderStreamEvent, ContentBlock, Provider, ToolDefinition } from "./provider/types.js";
import type { ToolRegistry } from "./tools/registry.js";
import type { DsccConfig } from "./config.js";
import type { PromptPin, RepinResult } from "./prompt-pin.js";
import { needsCompression, compressHistory, estimateTokenCount, capToolResults } from "./compress.js";
import { saveSession, saveLastSessionId } from "./session.js";
import { extractMemories, resetExtractionState } from "./memory/extract.js";

const MAX_ITERATIONS = 50;

/**
 * Deterministic JSON serialization of tool definitions for fingerprinting.
 * Tools are sorted by name so registration order doesn't affect the hash.
 */
function serializeTools(tools: ToolDefinition[]): string {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  return JSON.stringify(sorted);
}

export class Agent {
  private messages: Anthropic.MessageParam[] = [];
  private abortController: AbortController | null = null;
  private _lastUsage: UsageInfo | null = null;
  private _totalUsage = { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 };
  private _reasoningEffort: "high" | "max";
  private _thinkingEnabled: boolean;
  private consecutiveToolRounds = 0;
  private registry: ToolRegistry;
  private provider: Provider;
  private _config: DsccConfig;
  private onEvent: (event: AgentEvent) => void;
  private _sessionId: string | null = null;
  private _promptPin: PromptPin | null = null;

  constructor(
    provider: Provider,
    registry: ToolRegistry,
    config: DsccConfig,
    onEvent: (event: AgentEvent) => void
  ) {
    this.provider = provider;
    this.registry = registry;
    this._config = config;
    this.onEvent = onEvent;
    this._reasoningEffort = config.reasoningEffort;
    this._thinkingEnabled = config.thinkingEnabled;
  }

  /** Get the current config (read-only view). */
  get config(): DsccConfig {
    return this._config;
  }

  /**
   * Update the system prompt at runtime (e.g., after hot-loading skills).
   * This modifies only the next turn's system block; existing message history is untouched.
   *
   * If a PromptPin is attached, the pin's fingerprint is updated to match
   * (no drift on next repin check).
   */
  updateSystemPrompt(newPrompt: string): void {
    this._config = { ...this._config, systemPrompt: newPrompt };
  }
  
  /**
   * Attach a PromptPin for drift monitoring.
   * The pin is used for automatic pre-turn repin checks.
   */
  attachPin(pin: PromptPin): void {
    this._promptPin = pin;
  }
  
  /**
   * Repin: read-only drift detection (DeepSeek-TUI semantics).
   * Compares the current systemPrompt + tools against the pin's fingerprints.
   * Auto-updates pinned fingerprint on drift.
   *
   * @returns RepinResult with drift info and stability metrics,
   *          or null if no PromptPin is attached.
   */
  repin(): RepinResult | null {
    if (!this._promptPin) return null;
    const toolsJson = serializeTools(this.registry.getDefinitions());
    return this._promptPin.repin(this._config.systemPrompt, toolsJson);
  }

  async run(userMessage: string): Promise<void> {
    this.messages.push({ role: "user", content: userMessage });
    this.consecutiveToolRounds = 0;
    this.abortController = new AbortController();

    try {
      let iterations = 0;

      while (iterations < MAX_ITERATIONS) {
        iterations++;
        await this.maybeCompress();

        const effort = this.determineReasoningEffort();
        const tools = this.registry.getDefinitions();

        // ── Automatic repin check (DeepSeek-TUI drift detection) ──
        // Before each stream() call, verify system prompt + tools haven't
        // drifted from pinned fingerprints. Emit repin_check event so the
        // TUI can display stability_pct. Auto-repins on drift.
        if (this._promptPin) {
          const toolsJson = serializeTools(tools);
          const rp = this._promptPin.repin(this._config.systemPrompt, toolsJson);
          this.onEvent({
            type: "repin_check",
            fingerprint: rp.fingerprint,
            drifted: rp.drifted,
            stabilityPct: rp.stabilityPct,
          });
        }

        this.onEvent({ type: "stream_start" });

        let stopReason: string = "end_turn";
        let usage: UsageInfo | null = null;
        const contentBlocks: ContentBlock[] = [];

        try {
          const stream = this.provider.stream({
            messages: this.messages,
            system: this.config.systemPrompt,
            tools: tools.length > 0 ? tools : undefined,
            thinking: this._thinkingEnabled,
            reasoning_effort: effort,
            max_tokens: this.config.maxTokens,
            signal: this.abortController.signal,
          });

          for await (const event of stream) {
            switch (event.type) {
              case "thinking_delta":
                this.onEvent({ type: "thinking_delta", text: event.text });
                break;
              case "text_delta":
                this.onEvent({ type: "content_delta", text: event.text });
                break;
              case "tool_call_start":
                this.onEvent({ type: "tool_call_start", id: event.id, name: event.name });
                break;
              case "tool_call_delta":
                this.onEvent({ type: "tool_call_arguments_delta", id: event.id, delta: event.arguments_delta });
                break;
              case "message_complete": {
                stopReason = event.stop_reason;
                usage = event.usage;
                contentBlocks.length = 0;
                contentBlocks.push(...event.content_blocks);
                // Emit tool_call_complete for each tool use block
                for (const block of event.content_blocks) {
                  if (block.type === "tool_use") {
                    const tb = block as { id: string; name: string; input: unknown };
                    this.onEvent({
                      type: "tool_call_complete",
                      id: tb.id,
                      name: tb.name,
                      input: tb.input as Record<string, unknown>,
                    });
                  }
                }
                break;
              }
            }
          }
        } catch (err) {
          if ((err as Error).name === "AbortError" || (err as Error).message?.includes("abort")) {
            this.onEvent({ type: "agent_complete" });
            return;
          }
          this.onEvent({ type: "error", error: err as Error });
          return;
        }

        // Append assistant message
        this.messages.push({ role: "assistant", content: contentBlocks as Anthropic.ContentBlockParam[] });

        if (usage) {
          this._lastUsage = usage;
          this._totalUsage.prompt += usage.prompt_tokens;
          this._totalUsage.completion += usage.completion_tokens;
          this._totalUsage.cacheHit += usage.cache_read_input_tokens;
          this._totalUsage.cacheMiss += usage.cache_creation_input_tokens;
          this.onEvent({ type: "turn_complete", usage });
        }

        // Check for tool calls
        const toolUseBlocks = contentBlocks.filter(
          (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
        );

        if (toolUseBlocks.length === 0 || stopReason !== "tool_use") {
          this.onEvent({ type: "agent_complete" });
          await this.autoSave();
          this.fireBackgroundExtraction();
          return;
        }

        // Execute tools
        const toolResults: Anthropic.ToolResultBlockParam[] = [];
        for (const toolUse of toolUseBlocks) {
          this.onEvent({ type: "tool_execution_start", id: toolUse.id, name: toolUse.name });
          const result = await this.registry.execute(toolUse.name, toolUse.input as Record<string, unknown>);
          this.onEvent({
            type: "tool_execution_complete",
            id: toolUse.id,
            name: toolUse.name,
            result: result.content,
            is_error: result.is_error,
          });
          toolResults.push({ type: "tool_result", tool_use_id: toolUse.id, content: result.content });
        }

        // Cap oversized tool results before storing them in the append-only log.
        // This mirrors Reasonix's TURN_END_RESULT_CAP: the model already saw the
        // full output during this turn; subsequent turns only need a compact form.
        const toolResultMsg: Anthropic.MessageParam = { role: "user", content: toolResults };
        const [capped] = capToolResults([toolResultMsg]);
        this.messages.push(capped!);
        this.consecutiveToolRounds++;
      }

      this.onEvent({ type: "agent_complete" });
      await this.autoSave();
      this.fireBackgroundExtraction();
    } catch (err) {
      this.onEvent({ type: "error", error: err as Error });
    }
  }

  abort(): void {
    this.abortController?.abort();
    this.abortController = null;
  }

  reset(): void {
    this.messages = [];
    this._lastUsage = null;
    this._totalUsage = { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 };
    this.consecutiveToolRounds = 0;
    resetExtractionState();
  }

  getLastUsage(): UsageInfo | null {
    return this._lastUsage;
  }

  getTotalUsage() {
    return this._totalUsage;
  }

  getContextPercentage(): number {
    if (!this._lastUsage) return 0;
    return (this._lastUsage.prompt_tokens / this.config.contextWindowTokens) * 100;
  }

  setReasoningEffort(effort: "high" | "max"): void {
    this._reasoningEffort = effort;
  }

  getReasoningEffort(): "high" | "max" {
    return this._reasoningEffort;
  }

  setModel(model: string): void {
    this.config.model = model;
    this.provider.setModel(model);
  }

  getModel(): string {
    return this.provider.getModel();
  }

  setThinkingEnabled(enabled: boolean): void {
    this._thinkingEnabled = enabled;
  }

  isThinkingEnabled(): boolean {
    return this._thinkingEnabled;
  }

  private determineReasoningEffort(): "high" | "max" {
    if (this.consecutiveToolRounds >= 4) return "max";
    return this._reasoningEffort;
  }

  private async maybeCompress(): Promise<void> {
    const estimated = this._lastUsage
      ? this._lastUsage.prompt_tokens
      : estimateTokenCount(this.messages);

    if (!needsCompression(this._lastUsage, estimated, this.config.contextWindowTokens)) {
      return;
    }

    this.onEvent({ type: "compression_start" });

    try {
      const result = await compressHistory(this.provider, this.messages, this.abortController?.signal);
      if (result.turnsSummarized > 0) {
        this.messages = result.messages;
        this._lastUsage = null;
        this.onEvent({ type: "compression_complete", turnsSummarized: result.turnsSummarized });
      }
    } catch (err) {
      this.onEvent({ type: "error", error: new Error(`Context compression failed: ${(err as Error).message}`) });
    }
  }

  // ---- Session management ----

  private async autoSave(): Promise<void> {
    if (this.messages.length === 0) return;
    try {
      this._sessionId = await saveSession(this._sessionId, this.messages, {
        model: this.provider.getModel(),
        apiFormat: this.config.apiFormat,
      });
      await saveLastSessionId(this._sessionId);
    } catch {
      // Auto-save failure is non-fatal
    }
  }

  // ---- Background memory extraction ----
  // Fire-and-forget after each completed turn.
  //
  // CACHE REUSE: extractMemories() receives the same systemPrompt and tools
  // as the main agent, so provider.forkCall() sends a byte-identical prefix
  // [system + tools + messages] and hits DeepSeek's prefix cache.
  //
  // CACHE PRE-WARM: forkCall()'s markHistoryBoundary marks messages[-2] =
  // last assistant turn (astN), which is exactly where the next main-agent
  // turn will also place its cache_control breakpoint → cache hit next turn.
  //
  // CACHE-SAFETY: extractMemories() only writes to disk — it never modifies
  // this._config.systemPrompt or this.messages within this session.

  private fireBackgroundExtraction(): void {
    const tools = this.registry.getDefinitions();
    // Intentionally not awaited — runs in background
    extractMemories(this.provider, [...this.messages], this._config.systemPrompt, tools).catch(() => {
      // Extraction failure is non-fatal and silent
    });
  }

  // ---- Manual /compact ----
  // More aggressive than auto-compress: keeps only 2 recent turns (vs 4).
  // CACHE-SAFETY: The anchor turns (first 2 user turns) are always preserved,
  // so the immutable prefix that DeepSeek has already cached remains intact.

  async compact(): Promise<{ turnsSummarized: number; messagesBefore: number; messagesAfter: number }> {
    const before = this.messages.length;

    if (before < 6) {
      // Not enough history to compact
      return { turnsSummarized: 0, messagesBefore: before, messagesAfter: before };
    }

    this.onEvent({ type: "compression_start" });

    const result = await compressHistory(
      this.provider,
      this.messages,
      undefined, // no abort signal for manual compact
      { keepRecentTurns: 2 },
    );

    if (result.turnsSummarized > 0) {
      this.messages = result.messages;
      this._lastUsage = null; // force re-estimate on next turn
      this.onEvent({ type: "compression_complete", turnsSummarized: result.turnsSummarized });
    }

    return {
      turnsSummarized: result.turnsSummarized,
      messagesBefore: before,
      messagesAfter: result.messages.length,
    };
  }

  getSessionId(): string | null {
    return this._sessionId;
  }

  async loadMessages(messages: Anthropic.MessageParam[]): Promise<void> {
    this.messages = messages;
    this._lastUsage = null;
  }

  getMessages(): Anthropic.MessageParam[] {
    return this.messages;
  }
}
