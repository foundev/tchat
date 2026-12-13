import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AppSettings, ChatThread } from '../shared/types.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CHATS_FILE = path.join(DATA_DIR, 'chats.json');

export const DEFAULT_SETTINGS: AppSettings = {
  ollamaBaseUrl: process.env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434',
  defaultModel: '',
  systemPrompt:
    'You are a helpful, accurate, and concise AI assistant running locally via Ollama. When web search tools are available and the user asks about current events, recent information, specific documentation, or facts you are unsure about, use web_search and optionally fetch_webpage to verify before answering. Always cite sources with clickable markdown links when using web results.',
  temperature: 0.7,
  topP: 0.9,
  numCtx: 8192,
  searchMode: 'auto',
  searchProvider: 'duckduckgo',
  maxSearchResults: 5,
  searxngUrl: '',
  braveApiKey: '',
  tavilyApiKey: '',
};

let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite(fn: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

async function ensureDataDir(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await ensureDataDir();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const raw = await fs.readFile(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ollamaBaseUrl: normalizeOllamaUrl(parsed.ollamaBaseUrl || DEFAULT_SETTINGS.ollamaBaseUrl),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
  const current = await loadSettings();
  const merged: AppSettings = {
    ...current,
    ...partial,
    ollamaBaseUrl: normalizeOllamaUrl(partial.ollamaBaseUrl ?? current.ollamaBaseUrl),
    temperature: clampNumber(partial.temperature ?? current.temperature, 0, 2, 0.7),
    topP: clampNumber(partial.topP ?? current.topP, 0.05, 1, 0.9),
    numCtx: Math.round(clampNumber(partial.numCtx ?? current.numCtx, 1024, 131072, 8192)),
    maxSearchResults: Math.round(
      clampNumber(partial.maxSearchResults ?? current.maxSearchResults, 1, 10, 5),
    ),
  };
  await enqueueWrite(() => writeJsonAtomic(SETTINGS_FILE, merged));
  return merged;
}

export async function loadChats(): Promise<ChatThread[]> {
  try {
    const raw = await fs.readFile(CHATS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as ChatThread[]).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function saveChats(chats: ChatThread[]): Promise<void> {
  const sorted = [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
  await enqueueWrite(() => writeJsonAtomic(CHATS_FILE, sorted));
}

export async function getChatById(id: string): Promise<ChatThread | undefined> {
  const chats = await loadChats();
  return chats.find((c) => c.id === id);
}

export async function createChat(model: string, title = 'New Chat'): Promise<ChatThread> {
  const now = Date.now();
  const thread: ChatThread = {
    id: crypto.randomUUID(),
    title,
    model,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  const chats = await loadChats();
  chats.unshift(thread);
  await saveChats(chats);
  return thread;
}

export async function upsertChat(thread: ChatThread): Promise<ChatThread> {
  const chats = await loadChats();
  const idx = chats.findIndex((c) => c.id === thread.id);
  const updated: ChatThread = { ...thread, updatedAt: Date.now() };
  if (idx >= 0) {
    chats[idx] = updated;
  } else {
    chats.unshift(updated);
  }
  await saveChats(chats);
  return updated;
}

export async function deleteChat(id: string): Promise<boolean> {
  const chats = await loadChats();
  const next = chats.filter((c) => c.id !== id);
  if (next.length === chats.length) return false;
  await saveChats(next);
  return true;
}

export function normalizeOllamaUrl(url: string): string {
  const trimmed = (url || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}
