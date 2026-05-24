#!/usr/bin/env node

import React from "react";
import { render } from "ink";
import { readConfigFile, promptConfig, buildConfig, buildPromptPin } from "./config.js";
import type { DsccConfig } from "./config.js";
import { AnthropicProvider } from "./provider/anthropic-provider.js";
import { OpenAIProvider } from "./provider/openai-provider.js";
import type { Provider } from "./provider/types.js";
import { ToolRegistry } from "./tools/registry.js";
import { registerShellTool } from "./tools/shell.js";
import { registerFileTools } from "./tools/files.js";
import { registerGitTool } from "./tools/git.js";
import { registerMemoryTools } from "./tools/memory.js";
import { registerSkillTools } from "./tools/skills.js";
import { SubAgentManager, registerSubAgentTools } from "./tools/subagent/index.js";
import { SkillsManager } from "./skills/index.js";
import { ensureMemoryDir } from "./memory/index.js";
import { McpManager } from "./mcp/index.js";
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
  let config = buildConfig(fileConfig);

  const provider = createProvider(config);
  const registry = new ToolRegistry();
  registerShellTool(registry);
  registerFileTools(registry);
  registerGitTool(registry);
  registerMemoryTools(registry);

  // Skills system — discover and register
  const skillsManager = new SkillsManager();
  await skillsManager.init();
  registerSkillTools(registry, skillsManager);

  // MCP system — connect to configured servers and bridge their tools
  const mcpManager = new McpManager();
  if (config.mcpServers && Object.keys(config.mcpServers).length > 0) {
    const results = await mcpManager.init(config.mcpServers, registry, process.cwd());
    for (const r of results) {
      if (!r.ok) {
        process.stderr.write(`[mcp] failed to init server "${r.serverName}": ${r.error}\n`);
      }
    }
  }

  // Build structured prompt pin (cache-aware regions)
  const skillsSection = skillsManager.buildPromptSection();
  const promptPin = buildPromptPin(skillsSection);

  // Set config system prompt from the pinned prompt
  config = { ...config, systemPrompt: promptPin.build() };

  // Pin the initial tools fingerprint (for drift detection)
  const toolsDefs = registry.getDefinitions();
  promptPin.pinTools(JSON.stringify([...toolsDefs].sort((a, b) => a.name.localeCompare(b.name))));

  // Sub-agent system
  const subAgentManager = new SubAgentManager(config.subAgent);

  // Ensure memory directory exists
  await ensureMemoryDir();

  const agent = new Agent(provider, registry, config, () => {});

  // Attach the PromptPin for automatic drift detection (DeepSeek-TUI repin semantics)
  agent.attachPin(promptPin);

  // Register sub-agent tools (needs agent reference for getMessages)
  registerSubAgentTools(registry, subAgentManager, provider, () => agent.getMessages());

  const { unmount } = render(React.createElement(App, { agent, config, subAgentManager, provider, registry, skillsManager, promptPin }));

  process.on("SIGINT", () => {
    agent.abort();
    unmount();
    void mcpManager.close().finally(() => process.exit(0));
  });
}

main();
