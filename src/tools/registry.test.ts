import { describe, it, expect, vi } from "vitest";
import { ToolRegistry } from "./registry.js";

describe("ToolRegistry", () => {
  const mockDefinition = {
    name: "test_tool",
    description: "A test tool",
    input_schema: {
      type: "object",
      properties: {
        input: { type: "string" },
      },
      required: ["input"],
    },
  };

  it("registers a tool and retrieves its definition", () => {
    const registry = new ToolRegistry();
    registry.register(mockDefinition, vi.fn());

    const defs = registry.getDefinitions();
    expect(defs).toHaveLength(1);
    expect(defs[0]).toEqual(mockDefinition);
  });

  it("executes a registered tool", async () => {
    const executor = vi.fn().mockResolvedValue({ content: "result", is_error: false });
    const registry = new ToolRegistry();
    registry.register(mockDefinition, executor);

    const result = await registry.execute("test_tool", { input: "hello" });

    expect(result).toEqual({ content: "result", is_error: false });
    expect(executor).toHaveBeenCalledWith({ input: "hello" });
  });

  it("returns error for unknown tool", async () => {
    const registry = new ToolRegistry();

    const result = await registry.execute("nonexistent", {});

    expect(result).toEqual({
      content: "Unknown tool: nonexistent",
      is_error: true,
    });
  });

  it("returns error when executor throws", async () => {
    const executor = vi.fn().mockRejectedValue(new Error("something broke"));
    const registry = new ToolRegistry();
    registry.register(mockDefinition, executor);

    const result = await registry.execute("test_tool", {});

    expect(result).toEqual({
      content: "Tool execution error: something broke",
      is_error: true,
    });
  });

  it("checks if a tool is registered", () => {
    const registry = new ToolRegistry();
    expect(registry.has("test_tool")).toBe(false);

    registry.register(mockDefinition, vi.fn());
    expect(registry.has("test_tool")).toBe(true);
    expect(registry.has("other_tool")).toBe(false);
  });

  it("returns empty array when no tools are registered", () => {
    const registry = new ToolRegistry();
    expect(registry.getDefinitions()).toEqual([]);
  });

  it("returns definitions in registration order", () => {
    const registry = new ToolRegistry();
    const def1 = { name: "tool_a", description: "a", input_schema: {} as any };
    const def2 = { name: "tool_b", description: "b", input_schema: {} as any };

    registry.register(def1, vi.fn());
    registry.register(def2, vi.fn());

    const defs = registry.getDefinitions();
    expect(defs).toHaveLength(2);
    expect(defs[0].name).toBe("tool_a");
    expect(defs[1].name).toBe("tool_b");
  });
});
