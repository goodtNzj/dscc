// Sub-agent module entry point.
// Exports the registration function that wires agent_open/eval/close
// into the parent's tool registry.

import type Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../../provider/types.js";
import type { ToolRegistry } from "../registry.js";
import { SubAgentManager } from "./manager.js";
import { AGENT_OPEN_TOOL, AGENT_EVAL_TOOL, AGENT_CLOSE_TOOL } from "./tools.js";
import { resolveRole, VALID_ROLES } from "./types.js";

export { SubAgentManager } from "./manager.js";
export type { SubAgentRecord, SubAgentRole, SubAgentStatus, SubAgentConfig } from "./types.js";

/**
 * Register agent_open, agent_eval, and agent_close tools in the parent registry.
 *
 * @param registry - Parent tool registry
 * @param manager - Shared SubAgentManager instance
 * @param provider - LLM provider (passed to child agents)
 * @param getParentMessages - Getter for the parent's current messages (for fork_context)
 */
export function registerSubAgentTools(
  registry: ToolRegistry,
  manager: SubAgentManager,
  provider: Provider,
  getParentMessages: () => Anthropic.MessageParam[],
): void {
  // ---- agent_open ----
  registry.register(AGENT_OPEN_TOOL, async (input) => {
    const task = input.task as string;
    const roleInput = input.role as string | undefined;
    const forkContext = input.fork_context as boolean | undefined;
    const customSystemPrompt = input.system_prompt as string | undefined;
    const allowedTools = input.allowed_tools as string[] | undefined;

    const role = resolveRole(roleInput);
    if (!role) {
      return {
        content: `Invalid role "${roleInput}". Valid roles: ${VALID_ROLES.join(", ")}`,
        is_error: true,
      };
    }

    // Validate: system_prompt and allowed_tools only make sense with "custom" role
    if (role !== "custom" && (customSystemPrompt || allowedTools)) {
      return {
        content: `system_prompt and allowed_tools are only supported with role="custom". Current role: "${role}".`,
        is_error: true,
      };
    }

    // Snapshot parent messages at open time (for fork_context)
    const parentMessages = forkContext ? [...getParentMessages()] : undefined;

    const result = manager.open(
      role,
      task,
      provider,
      registry,
      parentMessages,
      forkContext,
      customSystemPrompt,
      allowedTools,
    );

    if (typeof result === "object" && "error" in result) {
      return { content: result.error, is_error: true };
    }

    return {
      content: JSON.stringify({
        agent_id: result,
        role,
        status: "running",
        message: `Sub-agent spawned. Use agent_eval with agent_id "${result}" to retrieve the result when ready.`,
      }),
      is_error: false,
    };
  });

  // ---- agent_eval ----
  registry.register(AGENT_EVAL_TOOL, async (input) => {
    const agentId = input.agent_id as string;
    const timeoutMs = input.timeout_ms as number | undefined;

    const record = await manager.eval(agentId, timeoutMs);
    if (!record) {
      return { content: `No sub-agent found with id "${agentId}"`, is_error: true };
    }

    if (record.status === "running") {
      return {
        content: JSON.stringify({
          agent_id: record.id,
          status: "running",
          message: "Agent is still running. Try again later or increase timeout_ms.",
          elapsed_ms: Date.now() - record.createdAt,
        }),
        is_error: false,
      };
    }

    if (record.status === "completed") {
      return {
        content: JSON.stringify({
          agent_id: record.id,
          status: "completed",
          role: record.role,
          result: record.result,
          elapsed_ms: (record.completedAt ?? Date.now()) - record.createdAt,
        }),
        is_error: false,
      };
    }

    // failed or cancelled
    return {
      content: JSON.stringify({
        agent_id: record.id,
        status: record.status,
        error: record.error,
        elapsed_ms: (record.completedAt ?? Date.now()) - record.createdAt,
      }),
      is_error: record.status === "failed",
    };
  });

  // ---- agent_close ----
  registry.register(AGENT_CLOSE_TOOL, async (input) => {
    const agentId = input.agent_id as string;
    const record = manager.close(agentId);

    if (!record) {
      return { content: `No sub-agent found with id "${agentId}"`, is_error: true };
    }

    return {
      content: JSON.stringify({
        agent_id: record.id,
        status: record.status,
        message: record.status === "cancelled"
          ? "Sub-agent cancelled successfully."
          : `Sub-agent was already in terminal state: ${record.status}`,
      }),
      is_error: false,
    };
  });
}
