# dscc — DeepSeek Code Companion（学习agent使用）

A terminal-native AI coding agent, built with React + Ink. Supports DeepSeek models via Anthropic or OpenAI API format.

## Features

- **TUI with Ink/React** — rich terminal rendering with live thinking preview, tool call progress, and token usage stats
- **Multi-provider** — Anthropic SDK and OpenAI SDK adapters, both talking to DeepSeek-compatible endpoints
- **Context compression** — automatic summary compression when the conversation approaches the 128K context limit
- **Built-in tools** — shell commands, file read/write/edit, and git operations
- **Runtime controls** — toggle thinking mode, switch reasoning effort, change models mid-session

## Prerequisites

- Node.js ≥ 20
- pnpm

## Quick Start

```bash
# Install dependencies
pnpm install

# Build
pnpm build

# Run
pnpm dev
```

On first run, dscc prompts interactively for your API key, preferred API format, model, and reasoning effort. Configuration is saved to `~/.dscc/config.json`.

## Configuration

| Config file key     | Env var override          | Default                  |
|---------------------|---------------------------|--------------------------|
| `apiKey`            | `DEEPSEEK_API_KEY`        | —                        |
| `baseUrl`           | `DEEPSEEK_BASE_URL`       | `https://api.deepseek.com` |
| `apiFormat`         | `DEEPSEEK_API_FORMAT`     | `anthropic`              |
| `model`             | `DEEPSEEK_MODEL`          | `deepseek-v4-pro`        |
| `reasoningEffort`   | `DEEPSEEK_REASONING_EFFORT` | `high`                 |

All config file keys can be overridden by environment variables.

## Project Structure

```
src/
├── index.ts          CLI entry point
├── agent.ts          Core agent loop (send → receive → execute tools → repeat)
├── config.ts         Config file I/O, interactive prompt, env-var overrides
├── compress.ts       Context-window compression (summarize early turns)
├── provider/         API adapters
│   ├── types.ts      Shared provider interface
│   ├── anthropic-provider.ts
│   └── openai-provider.ts
├── tools/            Built-in tools
│   ├── registry.ts   Tool registry & execution
│   ├── shell.ts      Shell command execution
│   ├── files.ts      File read/write/edit
│   ├── git.ts        Git operations
│   └── definitions.ts
└── tui/              Terminal UI (React + Ink)
    ├── app.tsx       Root component & layout
    ├── message.tsx   Chat message bubble
    ├── thinking.tsx  Thinking/CoT animation
    ├── tool-call.tsx Tool call progress
    ├── status-bar.tsx Bottom status bar (model, tokens, context%)
    └── input.tsx     User input component
```

## License

ISC
