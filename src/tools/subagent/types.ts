// Sub-agent type definitions and constants.
// Modelled after CodeWhale/DeepSeek-TUI's sub-agent system.

export type SubAgentRole =
  | "general"
  | "explore"
  | "plan"
  | "review"
  | "implementer"
  | "verifier"
  | "custom";

export type SubAgentStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface SubAgentRecord {
  id: string;
  role: SubAgentRole;
  task: string;
  status: SubAgentStatus;
  result: string | null;
  error: string | null;
  createdAt: number;
  completedAt: number | null;
}

// ---- Constants (defaults) ----

/** Maximum concurrently running sub-agents. */
export const MAX_CONCURRENT = 5;

/** Maximum reasoning steps per sub-agent before forced stop. */
export const DEFAULT_MAX_STEPS = 30;

/** Per-step LLM API timeout in milliseconds. */
export const STEP_TIMEOUT_MS = 120_000;

/** Default timeout for agent_eval in milliseconds. */
export const DEFAULT_EVAL_TIMEOUT_MS = 60_000;

// ---- Configurable sub-agent settings ----

/**
 * Runtime configuration for the sub-agent system.
 * All fields are optional — missing values fall back to the defaults above.
 */
export interface SubAgentConfig {
  /** Maximum concurrently running sub-agents (default: 5, max: 20). */
  maxConcurrent?: number;
  /** Maximum reasoning steps per sub-agent (default: 30). */
  maxSteps?: number;
  /** Per-step LLM API timeout in ms (default: 120000). */
  stepTimeoutMs?: number;
  /** Whether sub-agents use extended thinking (default: false — saves cost). */
  thinkingEnabled?: boolean;
  /**
   * Maximum recursion depth for nested sub-agents.
   * 0 = no recursion (sub-agents cannot spawn children) — this is the default.
   * 1 = sub-agents can spawn one level of children, etc.
   * Use with caution: deep recursion can exhaust context and budget.
   */
  maxRecursionDepth?: number;
  /** Default timeout for agent_eval in ms (default: 60000). */
  evalTimeoutMs?: number;
}

/** Resolve config with defaults applied. */
export function resolveSubAgentConfig(cfg?: SubAgentConfig): Required<SubAgentConfig> {
  return {
    maxConcurrent: Math.min(cfg?.maxConcurrent ?? MAX_CONCURRENT, 20),
    maxSteps: cfg?.maxSteps ?? DEFAULT_MAX_STEPS,
    stepTimeoutMs: cfg?.stepTimeoutMs ?? STEP_TIMEOUT_MS,
    thinkingEnabled: cfg?.thinkingEnabled ?? false,
    maxRecursionDepth: cfg?.maxRecursionDepth ?? 0,
    evalTimeoutMs: cfg?.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS,
  };
}

// ---- Role aliases (case-insensitive matching) ----

const ROLE_ALIASES: Record<string, SubAgentRole> = {
  general: "general",
  worker: "general",
  default: "general",
  explore: "explore",
  explorer: "explore",
  exploration: "explore",
  plan: "plan",
  planning: "plan",
  review: "review",
  reviewer: "review",
  implementer: "implementer",
  implement: "implementer",
  builder: "implementer",
  verifier: "verifier",
  verify: "verifier",
  tester: "verifier",
  validator: "verifier",
  custom: "custom",
};

export function resolveRole(input: string | undefined): SubAgentRole | null {
  if (!input) return "general";
  const key = input.toLowerCase().trim();
  return ROLE_ALIASES[key] ?? null;
}

export const VALID_ROLES: SubAgentRole[] = [
  "general",
  "explore",
  "plan",
  "review",
  "implementer",
  "verifier",
  "custom",
];
