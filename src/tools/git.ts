import { exec, type ExecException } from "node:child_process";
import type { ToolRegistry, ToolResult } from "./registry.js";
import { GIT_TOOL } from "./definitions.js";

const BLOCKED_PATTERNS = ["push --force", "push -f", "reset --hard", "clean -f"];

async function executeGit(input: Record<string, unknown>): Promise<ToolResult> {
  const args = input.args as string;

  // Block dangerous git commands
  for (const pattern of BLOCKED_PATTERNS) {
    if (args.includes(pattern)) {
      return {
        content: `Blocked: git ${args} is a destructive operation. Use the shell tool if you really need to run this.`,
        is_error: true,
      };
    }
  }

  return new Promise((resolve) => {
    exec(
      `git ${args}`,
      { maxBuffer: 10 * 1024 * 1024, timeout: 60_000 },
      (error: ExecException | null, stdout: string, stderr: string) => {
        let content = "";
        if (stdout) content += stdout;
        if (stderr) content += (content ? "\n" : "") + stderr;
        if (error && error.code) content += `\nexit code: ${error.code}`;

        resolve({
          content: content || "(no output)",
          is_error: error !== null,
        });
      }
    );
  });
}

export function registerGitTool(registry: ToolRegistry): void {
  registry.register(GIT_TOOL, executeGit);
}
