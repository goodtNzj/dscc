import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ExecException } from "node:child_process";
import { ToolRegistry } from "./registry.js";

vi.mock("node:child_process", () => ({
  exec: vi.fn(),
}));

describe("shell tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("registers with correct tool definition", async () => {
    const { registerShellTool } = await import("./shell.js");

    const registry = new ToolRegistry();
    registerShellTool(registry);

    const defs = registry.getDefinitions();
    expect(defs).toHaveLength(1);
    expect(defs[0].name).toBe("shell");
  });

  it("executes command and returns stdout", async () => {
    const { exec } = await import("node:child_process");
    const mockExec = vi.mocked(exec);
    const { registerShellTool } = await import("./shell.js");

    const registry = new ToolRegistry();
    registerShellTool(registry);

    const resultPromise = registry.execute("shell", { command: "echo hello" });
    const callback = mockExec.mock.calls[mockExec.mock.calls.length - 1]![2] as (
      error: ExecException | null,
      stdout: string,
      stderr: string
    ) => void;
    callback(null, "stdout content", "");

    const result = await resultPromise;

    expect(mockExec).toHaveBeenCalledWith(
      "echo hello",
      expect.objectContaining({ cwd: process.cwd() }),
      expect.any(Function)
    );
    expect(result.is_error).toBe(false);
    expect(result.content).toContain("stdout content");
  });

  it("uses provided cwd", async () => {
    const { exec } = await import("node:child_process");
    const mockExec = vi.mocked(exec);
    const { registerShellTool } = await import("./shell.js");

    const registry = new ToolRegistry();
    registerShellTool(registry);

    const resultPromise = registry.execute("shell", { command: "ls", cwd: "/tmp" });
    const callback = mockExec.mock.calls[mockExec.mock.calls.length - 1]![2] as (
      error: ExecException | null,
      stdout: string,
      stderr: string
    ) => void;
    callback(null, "", "");

    const result = await resultPromise;

    expect(mockExec).toHaveBeenCalledWith(
      "ls",
      expect.objectContaining({ cwd: "/tmp" }),
      expect.any(Function)
    );
    expect(result.is_error).toBe(false);
  });

  it("marks as error when command fails with exit code", async () => {
    const { registerShellTool } = await import("./shell.js");

    const registry = new ToolRegistry();
    registerShellTool(registry);

    const resultPromise = registry.execute("shell", { command: "false" });
    const mockError = { code: 1, killed: false, name: "Error" } as ExecException;
    const { exec } = await import("node:child_process");
    const callback = vi.mocked(exec).mock.calls[vi.mocked(exec).mock.calls.length - 1]![2] as (
      error: ExecException | null,
      stdout: string,
      stderr: string
    ) => void;
    callback(mockError, "", "error output");

    const result = await resultPromise;

    expect(result.is_error).toBe(true);
    expect(result.content).toContain("stderr:");
    expect(result.content).toContain("exit code: 1");
  });

  it("does not mark as error when killed by timeout", async () => {
    const { registerShellTool } = await import("./shell.js");

    const registry = new ToolRegistry();
    registerShellTool(registry);

    const resultPromise = registry.execute("shell", { command: "sleep 100" });
    const mockError = { code: null, killed: true, name: "Error", message: "mock" } as unknown as ExecException;
    const { exec } = await import("node:child_process");
    const callback = vi.mocked(exec).mock.calls[vi.mocked(exec).mock.calls.length - 1]![2] as (
      error: ExecException | null,
      stdout: string,
      stderr: string
    ) => void;
    callback(mockError, "", "");

    const result = await resultPromise;

    expect(result.is_error).toBe(false);
  });
});
