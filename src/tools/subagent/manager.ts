// Sub-agent manager — orchestrates lifecycle of background sub-agents.
// Modelled after CodeWhale's SubAgentManager with concurrency cap,
// non-blocking open, and timeout-aware eval.

import type Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../../provider/types.js";
import { ToolRegistry } from "../registry.js";
import type { SubAgentRecord, SubAgentRole, SubAgentConfig } from "./types.js";
import { resolveSubAgentConfig } from "./types.js";
import { getRolePrompt } from "./prompts.js";
import { runSubAgent } from "./runtime.js";

// Sub-agent tool names to exclude from child registries (prevent recursion at depth 0).
const SUBAGENT_TOOL_NAMES = new Set(["agent_open", "agent_eval", "agent_close"]);

let idCounter = 0;
function generateId(): string {
  idCounter++;
  return `sa_${Date.now().toString(36)}_${idCounter}`;
}

export class SubAgentManager {
  private agents = new Map<string, SubAgentRecord>();
  private runningTasks = new Map<string, Promise<void>>();
  private abortControllers = new Map<string, AbortController>();
  private readonly config: Required<SubAgentConfig>;

  constructor(cfg?: SubAgentConfig) {
    this.config = resolveSubAgentConfig(cfg);
  }

  /** Get the resolved runtime configuration (read-only). */
  getConfig(): Readonly<Required<SubAgentConfig>> {
    return this.config;
  }

  /**
   * Spawn a background sub-agent. Returns immediately with an agent_id.
   * The child runs in the background until completion or cancellation.
   *
   * For role="custom", pass customSystemPrompt and/or allowedTools to
   * define a fully dynamic agent posture at runtime (DeepSeek-TUI pattern).
   *
   * @param currentDepth — current recursion depth (0 = parent-spawned).
   */
  open(
    role: SubAgentRole,
    task: string,
    provider: Provider,
    registry: ToolRegistry,
    parentMessages?: Anthropic.MessageParam[],
    forkContext?: boolean,
    customSystemPrompt?: string,
    allowedTools?: string[],
    currentDepth: number = 0,
  ): string | { error: string } {
    // Check concurrency cap
    const running = this.getRunningCount();
    if (running >= this.config.maxConcurrent) {
      return {
        error: `Concurrency cap reached (${this.config.maxConcurrent}). Use agent_eval to wait for a running agent or agent_close to cancel one before retrying.`,
      };
    }

    const id = generateId();
    const record: SubAgentRecord = {
      id,
      role,
      task,
      status: "pending",
      result: null,
      error: null,
      createdAt: Date.now(),
      completedAt: null,
    };
    this.agents.set(id, record);

    // Build a child registry that excludes sub-agent tools based on recursion depth.
    // If maxRecursionDepth allows deeper nesting, include agent_open/eval/close in child.
    const canRecurse = currentDepth < this.config.maxRecursionDepth;
    const childRegistry = this.buildChildRegistry(registry, allowedTools, canRecurse);

    // Build system prompt:
    // - For "custom" role: use provided customSystemPrompt, fallback to default custom prompt
    // - For other roles: use the predefined role prompt
    const systemPrompt = (role === "custom" && customSystemPrompt)
      ? customSystemPrompt
      : getRolePrompt(role);

    // Fork context: snapshot parent messages at open time
    const forkedMessages = forkContext && parentMessages
      ? [...parentMessages]
      : undefined;

    // AbortController for cancellation
    const controller = new AbortController();
    this.abortControllers.set(id, controller);

    // Mark as running and spawn background task
    record.status = "running";

    const taskPromise = (async () => {
      try {
        const result = await runSubAgent({
          provider,
          registry: childRegistry,
          systemPrompt,
          task,
          parentMessages: forkedMessages,
          signal: controller.signal,
          maxSteps: this.config.maxSteps,
          thinkingEnabled: this.config.thinkingEnabled,
          stepTimeoutMs: this.config.stepTimeoutMs,
        });
        record.status = "completed";
        record.result = result;
        record.completedAt = Date.now();
      } catch (err) {
        if (record.status === "cancelled") {
          // Already cancelled — don't overwrite
          record.completedAt = Date.now();
        } else {
          record.status = "failed";
          record.error = (err as Error).message;
          record.completedAt = Date.now();
        }
      } finally {
        this.runningTasks.delete(id);
        this.abortControllers.delete(id);
      }
    })();

    this.runningTasks.set(id, taskPromise);
    return id;
  }

  /**
   * Wait for a sub-agent to complete (with timeout).
   * Returns the record regardless of outcome.
   */
  async eval(agentId: string, timeoutMs?: number): Promise<SubAgentRecord | null> {
    const record = this.agents.get(agentId);
    if (!record) return null;

    // Already terminal — return immediately
    if (record.status !== "running" && record.status !== "pending") {
      return record;
    }

    const taskPromise = this.runningTasks.get(agentId);
    if (!taskPromise) return record;

    const timeout = timeoutMs ?? this.config.evalTimeoutMs;

    // Race the task against a timeout
    const timeoutPromise = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), timeout)
    );

    const result = await Promise.race([
      taskPromise.then(() => "done" as const),
      timeoutPromise,
    ]);

    if (result === "timeout") {
      // Return current state — agent is still running
      return { ...record };
    }

    return this.agents.get(agentId) ?? record;
  }

  /**
   * Cancel a running sub-agent.
   */
  close(agentId: string): SubAgentRecord | null {
    const record = this.agents.get(agentId);
    if (!record) return null;

    if (record.status === "running" || record.status === "pending") {
      record.status = "cancelled";
      record.completedAt = Date.now();

      const controller = this.abortControllers.get(agentId);
      if (controller) {
        controller.abort();
        this.abortControllers.delete(agentId);
      }
    }

    return record;
  }

  /**
   * List all sub-agent records (current session).
   */
  list(): SubAgentRecord[] {
    return Array.from(this.agents.values());
  }

  /**
   * Get count of currently running agents.
   */
  getRunningCount(): number {
    let count = 0;
    for (const record of this.agents.values()) {
      if (record.status === "running") count++;
    }
    return count;
  }

  /**
   * Build a child registry that excludes agent_open/eval/close
   * to prevent recursive sub-agent spawning (unless canRecurse is true).
   * If allowedTools is provided, further restrict to only those tool names.
   */
  private buildChildRegistry(
    parentRegistry: ToolRegistry,
    allowedTools?: string[],
    canRecurse?: boolean,
  ): ToolRegistry {
    const childRegistry = new ToolRegistry();
    const defs = parentRegistry.getDefinitions();
    const allowSet = allowedTools ? new Set(allowedTools) : null;

    for (const def of defs) {
      // Block sub-agent tools unless recursion is allowed
      if (!canRecurse && SUBAGENT_TOOL_NAMES.has(def.name)) continue;
      // If allowedTools is specified, only include tools in the allowlist
      if (allowSet && !allowSet.has(def.name)) continue;
      // Re-register: definition + executor delegating to parent
      childRegistry.register(def, (input: Record<string, unknown>) =>
        parentRegistry.execute(def.name, input)
      );
    }

    return childRegistry;
  }
}
