/**
 * Tool adapter: dscc ToolDefinition → pi AgentTool.
 *
 * Wraps dscc's JSON Schema-based tool definitions into pi's TypeBox-based
 * AgentTool format so existing tools can run through pi's agent loop.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ToolDefinition } from "../provider/types.js";
import type { ToolResult } from "../tools/registry.js";
import { Type, type TSchema } from "@earendil-works/pi-ai";

/**
 * Convert a dscc tool definition + executor into a pi AgentTool.
 *
 * The JSON Schema `input_schema` is converted to a TypeBox schema.
 * The executor receives validated params and returns dscc ToolResult.
 */
export function toAgentTool(
  definition: ToolDefinition,
  executor: (input: Record<string, unknown>) => Promise<ToolResult>,
): AgentTool {
  const params = convertInputSchemaToTypeBox(definition.input_schema);

  return {
    name: definition.name,
    label: definition.name,
    description: definition.description,
    parameters: params,
    execute: async (toolCallId, params, _signal, _onUpdate) => {
      try {
        const result = await executor(params as Record<string, unknown>);
        return {
          content: [{ type: "text", text: result.content }],
          details: { isError: result.is_error },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Tool error: ${(err as Error).message}` }],
          details: { isError: true },
        };
      }
    },
  };
}

/**
 * Convert a JSON Schema input_schema to a TypeBox schema.
 *
 * Handles the common cases: Object with properties + required.
 * Falls back to Type.Any() for complex/unrecognized schemas.
 */
function convertInputSchemaToTypeBox(schema: Record<string, unknown>): TSchema {
  const type = schema.type as string | undefined;
  if (type !== "object") return Type.Any();

  const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;
  const required = (schema.required as string[]) ?? [];

  if (!properties) return Type.Object({});

  const typedProps: Record<string, TSchema> = {};

  for (const [key, prop] of Object.entries(properties)) {
    typedProps[key] = jsonTypeToTypeBox(prop, required.includes(key));
  }

  return Type.Object(typedProps, {
    additionalProperties: schema.additionalProperties !== false,
  });
}

function jsonTypeToTypeBox(schema: Record<string, unknown>, required: boolean): TSchema {
  const type = schema.type as string | undefined;

  switch (type) {
    case "string":
      return required ? Type.String(schema.description ? { description: schema.description as string } : {}) : Type.Optional(Type.String());
    case "number":
      return required ? Type.Number(schema.description ? { description: schema.description as string } : {}) : Type.Optional(Type.Number());
    case "integer":
      return required ? Type.Integer(schema.description ? { description: schema.description as string } : {}) : Type.Optional(Type.Integer());
    case "boolean":
      return required ? Type.Boolean(schema.description ? { description: schema.description as string } : {}) : Type.Optional(Type.Boolean());
    case "array": {
      const items = schema.items as Record<string, unknown> | undefined;
      const itemType = items ? jsonTypeToTypeBox(items, true) : Type.Any();
      return required ? Type.Array(itemType) : Type.Optional(Type.Array(itemType));
    }
    case "object": {
      const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
      const childRequired = (schema.required as string[]) ?? [];
      if (!props) return required ? Type.Record(Type.String(), Type.Any()) : Type.Optional(Type.Record(Type.String(), Type.Any()));
      const typedProps: Record<string, TSchema> = {};
      for (const [key, prop] of Object.entries(props)) {
        typedProps[key] = jsonTypeToTypeBox(prop, childRequired.includes(key));
      }
      return required ? Type.Object(typedProps) : Type.Optional(Type.Object(typedProps));
    }
    default:
      return Type.Any();
  }
}
