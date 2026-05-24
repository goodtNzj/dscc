import React, { useState, useCallback, useRef, useEffect } from "react";
import { render, Box, Text, useInput, useApp } from "ink";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent } from "../provider/types.js";
import type { Agent } from "../agent.js";
import type { DsccConfig } from "../config.js";
import type { ToolCallInfo, ConversationEntry } from "./message.js";
import { StatusBar } from "./status-bar.js";
import { MessageList } from "./message-list.js";
import { saveSession, listSessions, loadSession, deleteSession, saveLastSessionId, getLastSessionId } from "../session.js";

interface AppProps {
  agent: Agent;
  config: DsccConfig;
}

// ---- Async slash command handling ----

type SlashResult =
  | { type: "handled"; notice: string }
  | { type: "pass" };

async function handleSlashCommand(
  cmd: string,
  agent: Agent,
  setEntries: React.Dispatch<React.SetStateAction<ConversationEntry[]>>
): Promise<SlashResult> {
  const parts = cmd.trim().split(/\s+/);
  const name = parts[0]!.toLowerCase();
  const arg = parts[1];

  switch (name) {
    case "/model": {
      if (!arg) return { type: "handled", notice: `Current model: ${agent.getModel()}` };
      agent.setModel(arg);
      return { type: "handled", notice: `Model set to: ${arg}` };
    }
    case "/effort": {
      if (!arg) return { type: "handled", notice: `Current effort: ${agent.getReasoningEffort()}` };
      if (arg !== "high" && arg !== "max") {
        return { type: "handled", notice: `Invalid effort "${arg}". Use: high, max` };
      }
      agent.setReasoningEffort(arg);
      return { type: "handled", notice: `Reasoning effort set to: ${arg}` };
    }
    case "/think": {
      const current = agent.isThinkingEnabled();
      if (arg === "on") agent.setThinkingEnabled(true);
      else if (arg === "off") agent.setThinkingEnabled(false);
      else agent.setThinkingEnabled(!current);
      return { type: "handled", notice: `Thinking mode: ${agent.isThinkingEnabled() ? "on" : "off"}` };
    }
    case "/config": {
      return {
        type: "handled",
        notice: `model: ${agent.getModel()} | effort: ${agent.getReasoningEffort()} | thinking: ${agent.isThinkingEnabled() ? "on" : "off"} | session: ${agent.getSessionId() ?? "none"}`,
      };
    }
    case "/save": {
      const label = parts.slice(1).join(" ") || undefined;
      const messages = agent.getMessages();
      if (messages.length === 0) return { type: "handled", notice: "Nothing to save." };
      const id = await saveSession(agent.getSessionId(), messages, {
        title: label,
        model: agent.getModel(),
        apiFormat: agent.config.apiFormat,
      });
      await saveLastSessionId(id);
      return { type: "handled", notice: `Session saved: ${id}` };
    }
    case "/sessions": {
      const sessions = await listSessions();
      if (sessions.length === 0) return { type: "handled", notice: "No saved sessions." };
      const lines = sessions.slice(0, 10).map((s, i) => {
        const date = s.updatedAt.slice(0, 16).replace("T", " ");
        return `  ${i + 1}. [${s.id}] ${date} (${s.messageCount} msgs) ${s.title}`;
      });
      return { type: "handled", notice: `Sessions:\n${lines.join("\n")}` };
    }
    case "/load": {
      if (!arg) return { type: "handled", notice: "Usage: /load <session-id>" };
      const data = await loadSession(arg);
      if (!data) return { type: "handled", notice: `Session not found: ${arg}` };
      agent.reset();
      await agent.loadMessages(data.messages);
      await saveLastSessionId(data.meta.id);
      // Rebuild TUI entries from loaded messages
      const rebuilt = rebuildEntries(data.messages);
      setEntries(rebuilt);
      return { type: "handled", notice: `Session loaded: ${data.meta.title} (${data.messages.length} messages)` };
    }
    case "/delete": {
      if (!arg) return { type: "handled", notice: "Usage: /delete <session-id>" };
      const ok = await deleteSession(arg);
      return { type: "handled", notice: ok ? `Session deleted: ${arg}` : `Failed to delete: ${arg}` };
    }
    case "/help": {
      return {
        type: "handled",
        notice: "Commands: /model <name>, /effort <high|max>, /think [on|off], /compact, /save [title], /sessions, /load <id>, /delete <id>, /config, /reset, /help",
      };
    }
    case "/reset": {
      agent.reset();
      setEntries([]);
      return { type: "handled", notice: "Conversation reset." };
    }
    case "/compact": {
      const messages = agent.getMessages();
      if (messages.length < 6) {
        return { type: "handled", notice: "Not enough history to compact (need at least 6 messages)." };
      }
      try {
        const stats = await agent.compact();
        if (stats.turnsSummarized === 0) {
          return { type: "handled", notice: "Nothing to compact — too few turns outside the anchor window." };
        }
        return {
          type: "handled",
          notice: `Compacted: ${stats.turnsSummarized} turns summarized | ${stats.messagesBefore} → ${stats.messagesAfter} messages. Cache anchor preserved.`,
        };
      } catch (err) {
        return { type: "handled", notice: `Compact failed: ${(err as Error).message}` };
      }
    }
    default:
      return { type: "pass" };
  }
}

// ---- Rebuild TUI entries from persisted messages ----

function rebuildEntries(messages: Anthropic.MessageParam[]): ConversationEntry[] {
  const entries: ConversationEntry[] = [];
  let counter = 0;

  for (const msg of messages) {
    counter++;
    if (msg.role === "user") {
      const c = msg.content;
      if (typeof c === "string") {
        entries.push({ id: counter, type: "user", content: c });
      } else {
        // tool results — display as system summary
        const blocks = c as Anthropic.ContentBlockParam[];
        const toolResults = blocks.filter((b) => b.type === "tool_result");
        if (toolResults.length > 0) {
          entries.push({
            id: counter,
            type: "system",
            content: `[${toolResults.length} tool result(s)]`,
          });
        }
        const texts = blocks.filter((b) => b.type === "text");
        if (texts.length > 0) {
          entries.push({
            id: counter + 100000,
            type: "user",
            content: texts.map((b) => (b as { text: string }).text).join("\n"),
          });
        }
      }
    } else if (msg.role === "assistant") {
      const c = msg.content;
      const blocks = typeof c === "string" ? [{ type: "text" as const, text: c }] : (c as Anthropic.ContentBlockParam[]);

      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCalls: ToolCallInfo[] = [];

      for (const block of blocks) {
        if (block.type === "text") {
          textParts.push((block as { text: string }).text);
        } else if (block.type === "thinking") {
          thinkingParts.push((block as { thinking: string }).thinking);
        } else if (block.type === "tool_use") {
          const tb = block as { id: string; name: string; input: unknown };
          toolCalls.push({
            id: tb.id,
            name: tb.name,
            input: tb.input as Record<string, unknown>,
            is_executing: false,
          });
        }
      }

      entries.push({
        id: counter,
        type: "assistant",
        content: textParts.join("\n"),
        reasoningContent: thinkingParts.join("\n") || undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      });
    }
  }

  return entries;
}

// ---- App component ----

export function App({ agent, config }: AppProps) {
  const { exit } = useApp();
  const [entries, setEntries] = useState<ConversationEntry[]>([]);
  const [inputText, setInputText] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [contextPercent, setContextPercent] = useState(0);
  const [promptTokens, setPromptTokens] = useState(0);
  const [cachePercent, setCachePercent] = useState(0);
  const [reactiveModel, setReactiveModel] = useState(config.model);
  const [reactiveEffort, setReactiveEffort] = useState(agent.getReasoningEffort());
  const currentAssistantRef = useRef<number>(-1);
  const initializedRef = useRef(false);

  // Auto-load last session on startup
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    (async () => {
      const lastId = await getLastSessionId();
      if (!lastId) return;
      const data = await loadSession(lastId);
      if (!data || data.messages.length === 0) return;

      await agent.loadMessages(data.messages);
      const rebuilt = rebuildEntries(data.messages);
      setEntries(rebuilt);
    })();
  }, []);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    switch (event.type) {
      case "stream_start": {
        const id = Date.now();
        currentAssistantRef.current = id;
        setEntries((prev) => [
          ...prev,
          { id, type: "assistant", content: "", isStreaming: true, toolCalls: [] },
        ]);
        break;
      }

      case "thinking_delta": {
        const aid = currentAssistantRef.current;
        setEntries((prev) =>
          prev.map((e) =>
            e.id === aid
              ? { ...e, reasoningContent: (e.reasoningContent ?? "") + event.text }
              : e
          )
        );
        break;
      }

      case "content_delta": {
        const aid = currentAssistantRef.current;
        setEntries((prev) =>
          prev.map((e) =>
            e.id === aid ? { ...e, content: e.content + event.text } : e
          )
        );
        break;
      }

      case "tool_call_start": {
        const aid = currentAssistantRef.current;
        setEntries((prev) =>
          prev.map((e) => {
            if (e.id !== aid) return e;
            return {
              ...e,
              toolCalls: [
                ...(e.toolCalls ?? []),
                { id: event.id, name: event.name, input: {}, is_executing: false },
              ],
            };
          })
        );
        break;
      }

      case "tool_call_complete": {
        const aid = currentAssistantRef.current;
        setEntries((prev) =>
          prev.map((e) => {
            if (e.id !== aid) return e;
            return {
              ...e,
              toolCalls: (e.toolCalls ?? []).map((tc) =>
                tc.id === event.id
                  ? { ...tc, input: event.input, is_executing: true }
                  : tc
              ),
            };
          })
        );
        break;
      }

      case "tool_execution_complete": {
        const aid = currentAssistantRef.current;
        setEntries((prev) =>
          prev.map((e) => {
            if (e.id !== aid) return e;
            return {
              ...e,
              toolCalls: (e.toolCalls ?? []).map((tc) =>
                tc.id === event.id
                  ? { ...tc, result: event.result, is_error: event.is_error, is_executing: false }
                  : tc
              ),
            };
          })
        );
        break;
      }

      case "turn_complete": {
        const totalCache =
          event.usage.cache_read_input_tokens + event.usage.cache_creation_input_tokens;
        setPromptTokens(event.usage.prompt_tokens);
        setContextPercent(
          (event.usage.prompt_tokens / config.contextWindowTokens) * 100
        );
        setCachePercent(totalCache > 0 ? (event.usage.cache_read_input_tokens / totalCache) * 100 : 0);
        break;
      }

      case "compression_start": {
        setEntries((prev) => [
          ...prev,
          { id: Date.now(), type: "system", content: "Compressing context..." },
        ]);
        break;
      }

      case "compression_complete": {
        setEntries((prev) => [
          ...prev,
          { id: Date.now(), type: "system", content: `Context compressed: ${event.turnsSummarized} turns summarized.` },
        ]);
        break;
      }

      case "agent_complete": {
        const aid = currentAssistantRef.current;
        setEntries((prev) =>
          prev.map((e) =>
            e.id === aid ? { ...e, isStreaming: false } : e
          )
        );
        setIsRunning(false);
        break;
      }

      case "error": {
        setEntries((prev) => [
          ...prev,
          { id: Date.now(), type: "system", content: `Error: ${event.error.message}` },
        ]);
        setIsRunning(false);
        break;
      }
    }
  }, [config.contextWindowTokens]);

  const handleSubmit = useCallback(async () => {
    if (!inputText.trim() || isRunning) return;

    const text = inputText.trim();
    setInputText("");

    // Slash commands
    if (text.startsWith("/")) {
      const result = await handleSlashCommand(text, agent, setEntries);
      if (result.type === "pass") {
        setIsRunning(true);
        setEntries((prev) => [
          ...prev,
          { id: Date.now(), type: "user", content: text },
        ]);
        agent.run(text);
      } else {
        setEntries((prev) => [
          ...prev,
          { id: Date.now(), type: "user", content: text },
          { id: Date.now() + 1, type: "system", content: result.notice },
        ]);
      }
      setReactiveModel(agent.getModel());
      setReactiveEffort(agent.getReasoningEffort());
      return;
    }

    setIsRunning(true);
    setEntries((prev) => [
      ...prev,
      { id: Date.now(), type: "user", content: text },
    ]);
    agent.run(text);
  }, [inputText, isRunning, agent]);

  useInput((input, key) => {
    if (key.escape && isRunning) {
      agent.abort();
    }
    if (key.ctrl && input === "e" && !isRunning) {
      agent.setReasoningEffort(agent.getReasoningEffort() === "high" ? "max" : "high");
      setReactiveEffort(agent.getReasoningEffort());
    }
    if (key.ctrl && input === "c") {
      exit();
    }
  });

  return (
    <Box flexDirection="column" height="100%">
      <StatusBar
        model={reactiveModel}
        apiFormat={config.apiFormat}
        effort={reactiveEffort}
        contextPercent={contextPercent}
        promptTokens={promptTokens}
        contextLimit={config.contextWindowTokens}
        cachePercent={cachePercent}
        isRunning={isRunning}
      />
      <Box flexDirection="column" flexGrow={1}>
        <MessageList entries={entries} />
      </Box>
      <Box>
        <Text dimColor>
          {" "}
          /save /sessions /load /model /effort │ Ctrl+E │ Esc │ Ctrl+C
        </Text>
      </Box>
      {isRunning ? (
        <Box marginTop={1} paddingX={1}>
          <Text bold color="gray">
            {">"}{" "}
          </Text>
          <Text dimColor>waiting for response...</Text>
        </Box>
      ) : (
        <Box marginTop={1} paddingX={1}>
          <Text bold color="green">
            {">"}{" "}
          </Text>
          <Text>{inputText}</Text>
          <Text color="green">▍</Text>
        </Box>
      )}
    </Box>
  );
}
