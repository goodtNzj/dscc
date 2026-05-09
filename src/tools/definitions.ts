import type { ToolDefinition } from "../provider/types.js";

export const SHELL_TOOL: ToolDefinition = {
  name: "shell",
  description:
    "Execute a shell command and return stdout, stderr, and exit code. Use for running build commands, tests, linters, or any shell operations.",
  input_schema: {
    type: "object",
    properties: {
      command: { type: "string", description: "The shell command to execute" },
      cwd: { type: "string", description: "Working directory (defaults to current)" },
      timeout: { type: "integer", description: "Timeout in milliseconds (default 120000)" },
    },
    required: ["command"],
  },
};

export const READ_FILE_TOOL: ToolDefinition = {
  name: "read_file",
  description: "Read the contents of a file. Returns the content with line numbers.",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Absolute or relative file path" },
      offset: { type: "integer", description: "Starting line number (1-based)" },
      limit: { type: "integer", description: "Maximum number of lines to read" },
    },
    required: ["path"],
  },
};

export const WRITE_FILE_TOOL: ToolDefinition = {
  name: "write_file",
  description: "Write content to a file. Creates parent directories if needed.",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      content: { type: "string", description: "File content to write" },
    },
    required: ["path", "content"],
  },
};

export const EDIT_FILE_TOOL: ToolDefinition = {
  name: "edit_file",
  description:
    "Edit a file by replacing an exact string match with a new string. Fails if old_string is not found or appears multiple times.",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path" },
      old_string: { type: "string", description: "The exact text to find" },
      new_string: { type: "string", description: "The replacement text" },
    },
    required: ["path", "old_string", "new_string"],
  },
};

export const GIT_TOOL: ToolDefinition = {
  name: "git",
  description: "Execute git commands. Returns stdout and stderr.",
  input_schema: {
    type: "object",
    properties: {
      args: {
        type: "string",
        description: "Git subcommand and arguments (e.g., 'status', 'diff', 'log --oneline -10')",
      },
    },
    required: ["args"],
  },
};

export const ALL_TOOLS: ToolDefinition[] = [
  SHELL_TOOL,
  READ_FILE_TOOL,
  WRITE_FILE_TOOL,
  EDIT_FILE_TOOL,
  GIT_TOOL,
];
