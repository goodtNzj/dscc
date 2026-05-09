import { exec, type ExecException } from "node:child_process";
import type { ToolRegistry, ToolResult } from "./registry.js";
import { SHELL_TOOL } from "./definitions.js";

const MAX_OUTPUT = 50_000;

function truncate(output: string): string {
  if (output.length <= MAX_OUTPUT) return output;
  const half = MAX_OUTPUT / 2;
  return output.slice(0, half) + "\n\n... [truncated] ...\n\n" + output.slice(-half);
}

async function executeShell(input: Record<string, unknown>): Promise<ToolResult> {
  const command = input.command as string;
  const cwd = (input.cwd as string) || process.cwd();
  const timeout = (input.timeout as number) || 120_000;

  return new Promise((resolve) => {
    exec(
      command,
      { cwd, timeout, maxBuffer: 10 * 1024 * 1024 },
      (error: ExecException | null, stdout: string, stderr: string) => {
        let content = "";
        if (stdout) content += `stdout:\n${truncate(stdout)}\n`;
        if (stderr) content += `stderr:\n${truncate(stderr)}\n`;
        if (error && error.code) content += `exit code: ${error.code}\n`;

        resolve({
          content: content || "(no output)",
          is_error: error !== null && !error.killed,
        });
      }
    );
  });
}

export function registerShellTool(registry: ToolRegistry): void {
  registry.register(SHELL_TOOL, executeShell);
}
