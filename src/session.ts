import { readFile, writeFile, mkdir, readdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type Anthropic from "@anthropic-ai/sdk";

const SESSION_DIR = join(homedir(), ".dscc", "sessions");

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  model: string;
  apiFormat: string;
}

export interface SessionData {
  meta: SessionMeta;
  messages: Anthropic.MessageParam[];
}

function sessionPath(id: string): string {
  return join(SESSION_DIR, `${id}.json`);
}

function generateId(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

// ---- Save ----

export async function saveSession(
  id: string | null,
  messages: Anthropic.MessageParam[],
  meta: Partial<SessionMeta>
): Promise<string> {
  await mkdir(SESSION_DIR, { recursive: true });

  const now = new Date().toISOString();
  const sessionId = id ?? generateId();

  // Derive title from first user message
  let title = meta.title ?? "";
  if (!title) {
    for (const msg of messages) {
      if (msg.role === "user") {
        const c = msg.content;
        title = typeof c === "string" ? c : JSON.stringify(c);
        title = title.slice(0, 80).split("\n")[0]!;
        break;
      }
    }
  }

  const data: SessionData = {
    meta: {
      id: sessionId,
      title,
      createdAt: meta.createdAt ?? now,
      updatedAt: now,
      messageCount: messages.length,
      model: meta.model ?? "",
      apiFormat: meta.apiFormat ?? "",
    },
    messages,
  };

  await writeFile(sessionPath(sessionId), JSON.stringify(data, null, 2), "utf-8");
  return sessionId;
}

// ---- Load ----

export async function loadSession(id: string): Promise<SessionData | null> {
  try {
    const raw = await readFile(sessionPath(id), "utf-8");
    return JSON.parse(raw) as SessionData;
  } catch {
    return null;
  }
}

// ---- List ----

export async function listSessions(): Promise<SessionMeta[]> {
  if (!existsSync(SESSION_DIR)) return [];

  const files = await readdir(SESSION_DIR);
  const sessions: SessionMeta[] = [];

  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = await readFile(join(SESSION_DIR, file), "utf-8");
      const data = JSON.parse(raw) as SessionData;
      sessions.push(data.meta);
    } catch {
      // Skip corrupted files
    }
  }

  // Most recent first
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return sessions;
}

// ---- Delete ----

export async function deleteSession(id: string): Promise<boolean> {
  const path = sessionPath(id);
  try {
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}

// ---- Last session tracking ----

const LAST_SESSION_FILE = join(homedir(), ".dscc", ".last-session");

export async function saveLastSessionId(id: string): Promise<void> {
  await mkdir(join(homedir(), ".dscc"), { recursive: true });
  await writeFile(LAST_SESSION_FILE, id, "utf-8");
}

export async function getLastSessionId(): Promise<string | null> {
  try {
    return (await readFile(LAST_SESSION_FILE, "utf-8")).trim() || null;
  } catch {
    return null;
  }
}
