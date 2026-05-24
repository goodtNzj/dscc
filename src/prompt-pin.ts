// Prompt Pin — DeepSeek-TUI-style internal state monitor for prefix-cache stability.
//
// Architecture:
//
//   ┌─────────────────────────────────────────────┐
//   │ REGION 0: BASE (static, never changes)      │ ← prefix cache anchor
//   ├─────────────────────────────────────────────┤
//   │ REGION 1: MEMORY (rarely changes)           │ ← user memory notes
//   ├─────────────────────────────────────────────┤
//   │ REGION 2: SKILLS (sorted alphabetically)    │ ← skill metadata
//   └─────────────────────────────────────────────┘
//
// Cache stability guarantees:
// - BASE never mutates → the longest possible prefix cache hit
// - MEMORY only changes on explicit /memory writes (rare)
// - SKILLS are sorted deterministically by name — adding a skill only
//   inserts bytes at the sorted position; everything before is byte-exact.
//
// Repin semantics (DeepSeek-TUI-aligned):
// - repin is READ-ONLY internal monitoring — it does NOT mutate what is
//   sent to the API.  It computes a SHA-256 fingerprint of the prompt,
//   compares with the last-pinned fingerprint, and tracks drift.
// - stability_pct = (checks - drifts) / checks — higher means better
//   prefix-cache utilization across turns.
// - Actual prompt mutation is done via `updateSystemPrompt()` on Agent.

import { createHash } from "node:crypto";

export interface PromptRegion {
  /** Region identifier. */
  id: string;
  /** Region content (empty string = omitted from output). */
  content: string;
}

export interface RepinResult {
  /** Whether the combined (system+tools) fingerprint drifted since the last pin. */
  drifted: boolean;
  /** Whether system prompt specifically drifted. */
  systemDrifted: boolean;
  /** Whether tools fingerprint specifically drifted. */
  toolsDrifted: boolean;
  /** SHA-256 fingerprint of the current system prompt (full 64-char hex). */
  systemFingerprint: string;
  /** SHA-256 fingerprint of the current tools set (full 64-char hex). */
  toolsFingerprint: string;
  /** Combined fingerprint (system + tools). */
  fingerprint: string;
  /** Pinned combined fingerprint at last pin point. */
  pinnedFingerprint: string;
  /** Stability percentage across all checks (0-100). */
  stabilityPct: number;
}

/**
 * PromptPin manages a structured, region-based system prompt.
 * Regions are assembled top-to-bottom in registration order.
 *
 * The class provides two distinct capabilities:
 *   1. build() — assembles the final prompt string from regions (for prompt construction).
 *   2. repin() — read-only drift detection using SHA-256 fingerprints (monitoring).
 */
export class PromptPin {
  private regions: PromptRegion[] = [];

  // ── Fingerprint tracking (full SHA-256, 64 hex chars) ──
  private _pinnedSystemFp: string = "";
  private _pinnedToolsFp: string = "";
  private _pinnedCombinedFp: string = "";
  private _totalChecks: number = 0;
  private _driftCount: number = 0;

  constructor(regions?: PromptRegion[]) {
    if (regions) {
      this.regions = [...regions];
    }
  }

  /** Add a region at the end. */
  addRegion(id: string, content: string): void {
    this.regions.push({ id, content });
  }

  /** Get a region by id. */
  getRegion(id: string): PromptRegion | undefined {
    return this.regions.find((r) => r.id === id);
  }

  /**
   * Update a region's content. Returns true if changed, false if region not found.
   * Does NOT rebuild the prompt — call `build()` after all updates.
   */
  setRegion(id: string, content: string): boolean {
    const region = this.regions.find((r) => r.id === id);
    if (!region) return false;
    region.content = content;
    return true;
  }

  /**
   * Build the final system prompt from all regions AND pin the system fingerprint.
   * Non-empty regions are joined with double newlines.
   * This is the byte-exact string to be sent to the API.
   *
   * Calling build() updates the pinned system fingerprint.
   * Call pinTools() separately to update the tools fingerprint.
   */
  build(): string {
    const prompt = this.regions
      .filter((r) => r.content.length > 0)
      .map((r) => r.content)
      .join("\n\n");
    this._pinnedSystemFp = sha256Full(prompt);
    this._pinnedCombinedFp = sha256Full(this._pinnedSystemFp + this._pinnedToolsFp);
    return prompt;
  }

  /**
   * Pin the tools fingerprint. Call after tool registration or hot-reload.
   * @param toolsJson Deterministic JSON serialization of the tool definitions.
   */
  pinTools(toolsJson: string): void {
    this._pinnedToolsFp = sha256Full(toolsJson);
    this._pinnedCombinedFp = sha256Full(this._pinnedSystemFp + this._pinnedToolsFp);
  }

  /**
   * Repin: drift detection for both system prompt AND tools (DeepSeek-TUI semantics).
   * Compares SHA-256 of the actual system prompt and tools against their pinned
   * fingerprints. When drift is detected, automatically updates the pinned
   * fingerprint to the new value (TUI auto-repin behavior).
   *
   * @param actualPrompt The system prompt being sent to the API.
   * @param toolsJson Deterministic JSON of tool definitions being sent.
   * @returns Drift detection result with stability metrics.
   */
  repin(actualPrompt: string, toolsJson: string): RepinResult {
    const systemFp = sha256Full(actualPrompt);
    const toolsFp = sha256Full(toolsJson);
    const combinedFp = sha256Full(systemFp + toolsFp);

    this._totalChecks++;
    const systemDrifted = systemFp !== this._pinnedSystemFp;
    const toolsDrifted = toolsFp !== this._pinnedToolsFp;
    const drifted = combinedFp !== this._pinnedCombinedFp;

    if (drifted) {
      this._driftCount++;
      // Auto re-pin: update pinned fingerprints to current values (TUI behavior).
      // This ensures subsequent checks measure from the NEW baseline.
      this._pinnedSystemFp = systemFp;
      this._pinnedToolsFp = toolsFp;
      this._pinnedCombinedFp = combinedFp;
    }

    return {
      drifted,
      systemDrifted,
      toolsDrifted,
      systemFingerprint: systemFp,
      toolsFingerprint: toolsFp,
      fingerprint: combinedFp,
      pinnedFingerprint: this._pinnedCombinedFp,
      stabilityPct: this.stabilityPct,
    };
  }

  /** Current pinned combined fingerprint (full SHA-256 hex). */
  get fingerprint(): string {
    return this._pinnedCombinedFp;
  }

  /** Current pinned system prompt fingerprint. */
  get systemFingerprint(): string {
    return this._pinnedSystemFp;
  }

  /** Current pinned tools fingerprint. */
  get toolsFingerprint(): string {
    return this._pinnedToolsFp;
  }

  /** Stability percentage: (checks - drifts) / checks * 100. */
  get stabilityPct(): number {
    if (this._totalChecks === 0) return 100;
    return ((this._totalChecks - this._driftCount) / this._totalChecks) * 100;
  }

  /** Total repin checks performed. */
  get totalChecks(): number {
    return this._totalChecks;
  }

  /** Number of drift events detected. */
  get driftCount(): number {
    return this._driftCount;
  }

  /** Get all region IDs in order. */
  getRegionIds(): string[] {
    return this.regions.map((r) => r.id);
  }

  /** Clone this PromptPin (for snapshotting). */
  clone(): PromptPin {
    const pin = new PromptPin(this.regions.map((r) => ({ ...r })));
    pin._pinnedSystemFp = this._pinnedSystemFp;
    pin._pinnedToolsFp = this._pinnedToolsFp;
    pin._pinnedCombinedFp = this._pinnedCombinedFp;
    pin._totalChecks = this._totalChecks;
    pin._driftCount = this._driftCount;
    return pin;
  }
}

// ---- Helpers ----

/** Full SHA-256 (64 hex chars = 256 bits). */
function sha256Full(input: string): string {
  return createHash("sha256").update(input, "utf-8").digest("hex");
}

// ---- Well-known region IDs ----

/** Static base prompt — guidelines, tool instructions, sub-agent strategy. */
export const REGION_BASE = "base";

/** User memory notes (from ~/.dscc/memory/). */
export const REGION_MEMORY = "memory";

/** Skills metadata listing (sorted alphabetically for cache stability). */
export const REGION_SKILLS = "skills";
