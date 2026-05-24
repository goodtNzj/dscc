#!/usr/bin/env node

import React from "react";
import { render } from "ink";
import { readConfigFile, promptConfig, buildConfig } from "./config.js";
import type { DsccConfig } from "./config.js";
import { AnthropicProvider } from "./provider/anthropic-provider.js";
import { OpenAIProvider } from "./provider/openai-provider.js";
import type { Provider } from "./provider/types.js";
import { ToolRegistry } from "./tools/registry.js";
import { registerShellTool } from "./tools/shell.js";
import { registerFileTools } from "./tools/files.js";
import { registerGitTool } from "./tools/git.js";
import { registerMemoryTools } from "./tools/memory.js";
import { SubAgentManager, registerSubAgentTools } from "./tools/subagent/index.js";
import { ensureMemoryDir } from "./memory/index.js";
import { Agent } from "./agent.js";
import { App } from "./tui/app.js";

function createProvider(config: DsccConfig): Provider {
  if (config.apiFormat === "openai") {
    return new OpenAIProvider({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
    });
  }
  return new AnthropicProvider({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    model: config.model,
  });
}

async function main() {
  // 1. Try reading config file
  let fileConfig = await readConfigFile();

  // 2. If no config file, prompt interactively
  if (!fileConfig) {
    fileConfig = await promptConfig();
  }

  // 3. Build full config (env vars override file)
  const config = buildConfig(fileConfig);

  const provider = createProvider(config);
  const registry = new ToolRegistry();
  registerShellTool(registry);
  registerFileTools(registry);
  registerGitTool(registry);
  registerMemoryTools(registry);

  // Sub-agent system
  const subAgentManager = new SubAgentManager(config.subAgent);

  // Ensure memory directory exists
  await ensureMemoryDir();

  const agent = new Agent(provider, registry, config, () => {});

  // Register sub-agent tools (needs agent reference for getMessages)
  registerSubAgentTools(registry, subAgentManager, provider, () => agent.getMessages());

  const { unmount } = render(React.createElement(App, { agent, config, subAgentManager, provider, registry }));

  process.on("SIGINT", () => {
    agent.abort();
    unmount();
    process.exit(0);
  });
}

main();
