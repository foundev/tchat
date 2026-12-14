import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CHATS_FILE = path.join(DATA_DIR, 'chats.json');

export const DEFAULT_SETTINGS = {
  ollamaBaseUrl: process.env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434',
  defaultModel: '',
  systemPrompt:
    'You are a helpful, accurate, and concise AI assistant running locally via Ollama. When web search tools are available and the user asks about current events, recent information, specific documentation, or facts you are unsure about, use web_search and fetch_webpage / extract_webpages to verify before answering. Always cite sources with clickable markdown links when using web results.',
  temperature: null, // null = omit and use model's Modelfile default
  topP: null, // null = omit and use model's Modelfile default
  numCtx: 0, // 0 = Auto (omit num_ctx and use Ollama / model default)
  searchMode: 'auto',
  searchProvider: 'duckduckgo',
  maxSearchResults: 5,
  searxngUrl: '',
  braveApiKey: '',
  tavilyApiKey: '',
  extractProvider: 'local',
  jinaApiKey: '',
  firecrawlApiKey: '',
  maxExtractChars: 12000,
};

let writeQueue = Promise.resolve();

function enqueueWrite(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function writeJsonAtomic(filePath, data) {
  await ensureDataDir();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function loadSettings() {
  try {
    const raw = await fs.readFile(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ollamaBaseUrl: normalizeOllamaUrl(parsed.ollamaBaseUrl || DEFAULT_SETTINGS.ollamaBaseUrl),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const merged = {
    ...current,
    ...partial,
    ollamaBaseUrl: normalizeOllamaUrl(partial.ollamaBaseUrl ?? current.ollamaBaseUrl),
    temperature: normalizeOptionalNumber(partial.temperature ?? current.temperature, 0, 2),
    topP: normalizeOptionalNumber(partial.topP ?? current.topP, 0.05, 1),
    numCtx: normalizeNumCtx(partial.numCtx ?? current.numCtx),
    maxSearchResults: Math.round(
      clampNumber(partial.maxSearchResults ?? current.maxSearchResults, 1, 10, 5),
    ),
    maxExtractChars: Math.round(
      clampNumber(partial.maxExtractChars ?? current.maxExtractChars, 2000, 50000, 12000),
    ),
  };
  await enqueueWrite(() => writeJsonAtomic(SETTINGS_FILE, merged));
  return merged;
}

export async function loadChats() {
  try {
    const raw = await fs.readFile(CHATS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function saveChats(chats) {
  const sorted = [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
  await enqueueWrite(() => writeJsonAtomic(CHATS_FILE, sorted));
}

export async function getChatById(id) {
  const chats = await loadChats();
  return chats.find((c) => c.id === id);
}

export async function createChat(model, title = 'New Chat') {
  const now = Date.now();
  const thread = {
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

export async function upsertChat(thread) {
  const chats = await loadChats();
  const idx = chats.findIndex((c) => c.id === thread.id);
  const updated = { ...thread, updatedAt: Date.now() };
  if (idx >= 0) {
    chats[idx] = updated;
  } else {
    chats.unshift(updated);
  }
  await saveChats(chats);
  return updated;
}

export async function deleteChat(id) {
  const chats = await loadChats();
  const next = chats.filter((c) => c.id !== id);
  if (next.length === chats.length) return false;
  await saveChats(next);
  return true;
}

export function normalizeOllamaUrl(url) {
  const trimmed = (url || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeOptionalNumber(value, min, max) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.min(max, Math.max(min, num));
}

function normalizeNumCtx(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(Math.min(1048576, Math.max(1024, num)));
}
