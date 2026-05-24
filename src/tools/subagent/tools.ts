// Sub-agent tool definitions (agent_open, agent_eval, agent_close).
// These are registered in the parent's tool registry so the model can
// dispatch sub-agents during a conversation turn.

import type { ToolDefinition } from "../../provider/types.js";

export const AGENT_OPEN_TOOL: ToolDefinition = {
  name: "agent_open",
  description:
    "Spawn a background sub-agent with a focused task. Returns immediately with an agent_id. " +
    "The sub-agent runs independently and can be queried later with agent_eval. " +
    "Roles: general (flexible worker), explore (read-only investigator), plan (strategist), " +
    "review (code reviewer), implementer (focused coder), verifier (test runner), " +
    "custom (user-defined system_prompt + allowed_tools).",
  input_schema: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "The assignment for the sub-agent. Be specific about what to do and what to return.",
      },
      role: {
        type: "string",
        enum: ["general", "explore", "plan", "review", "implementer", "verifier", "custom"],
        description: "Role posture for the sub-agent. Defaults to 'general'. Use 'custom' with system_prompt and allowed_tools for a fully dynamic role.",
      },
      fork_context: {
        type: "boolean",
        description:
          "If true, the sub-agent inherits the parent's conversation messages for cache reuse. " +
          "Use when the task depends on earlier context. Default: false (fresh context).",
      },
      system_prompt: {
        type: "string",
        description:
          "Custom system prompt for the sub-agent. Only used when role is 'custom'. " +
          "Defines the agent's persona, constraints, and output expectations.",
      },
      allowed_tools: {
        type: "array",
        items: { type: "string" },
        description:
          "Explicit tool allowlist for the sub-agent. Only used when role is 'custom'. " +
          "Tool names from: shell, read_file, write_file, edit_file, git. " +
          "If omitted with custom role, all tools (except agent_open/eval/close) are available.",
      },
    },
    required: ["task"],
  },
};

export const AGENT_EVAL_TOOL: ToolDefinition = {
  name: "agent_eval",
  description:
    "Wait for a sub-agent to complete and return its structured result " +
    "(SUMMARY, CHANGES, EVIDENCE, RISKS, BLOCKERS). If the agent is still running " +
    "after timeout_ms, returns the current status without blocking further.",
  input_schema: {
    type: "object",
    properties: {
      agent_id: {
        type: "string",
        description: "The agent_id returned by agent_open.",
      },
      timeout_ms: {
        type: "integer",
        description: "Maximum time to wait in milliseconds. Default: 60000 (60s).",
      },
    },
    required: ["agent_id"],
  },
};

export const AGENT_CLOSE_TOOL: ToolDefinition = {
  name: "agent_close",
  description:
    "Cancel a running sub-agent. The agent is aborted and its status set to 'cancelled'. " +
    "Use when you no longer need the result or want to free a concurrency slot.",
  input_schema: {
    type: "object",
    properties: {
      agent_id: {
        type: "string",
        description: "The agent_id to cancel.",
      },
    },
    required: ["agent_id"],
  },
};

export const SUBAGENT_TOOLS: ToolDefinition[] = [
  AGENT_OPEN_TOOL,
  AGENT_EVAL_TOOL,
  AGENT_CLOSE_TOOL,
];
