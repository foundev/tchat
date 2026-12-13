import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import {
  createChat,
  deleteChat,
  getChatById,
  loadChats,
  loadSettings,
  saveSettings,
  upsertChat,
} from './storage.js';
import {
  RECOMMENDED_MODELS,
  deleteOllamaModel,
  fetchOllamaLibrary,
  getOllamaStatus,
  listOllamaModels,
  listRunningOllamaModels,
  showOllamaModel,
  streamPullOllamaModel,
  unloadOllamaModel,
} from './ollama.js';
import { fetchWebpage, performWebSearch } from './search.js';
import { runAgenticChat } from './chatService.js';
import type { ChatMessage, ChatStreamEvent, SearchMode } from '../shared/types.js';

const PORT = Number(process.env.PORT || 3001);
const app = express();

app.use(cors());
app.use(express.json({ limit: '4mb' }));

function initSse(res: express.Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

function sendSse(res: express.Response, data: unknown) {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

// Settings
app.get('/api/settings', async (_req, res) => {
  const settings = await loadSettings();
  res.json(settings);
});

app.put('/api/settings', async (req, res) => {
  try {
    const updated = await saveSettings(req.body ?? {});
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid settings' });
  }
});

// Ollama status & model management
app.get('/api/ollama/status', async (req, res) => {
  const settings = await loadSettings();
  const baseUrl =
    typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()
      ? req.query.baseUrl
      : settings.ollamaBaseUrl;
  const status = await getOllamaStatus(baseUrl);
  res.json(status);
});

app.get('/api/ollama/models', async (_req, res) => {
  const settings = await loadSettings();
  try {
    const [models, running] = await Promise.all([
      listOllamaModels(settings.ollamaBaseUrl),
      listRunningOllamaModels(settings.ollamaBaseUrl),
    ]);
    res.json({
      connected: true,
      baseUrl: settings.ollamaBaseUrl,
      models,
      running,
      recommended: RECOMMENDED_MODELS,
    });
  } catch (err) {
    res.status(502).json({
      connected: false,
      baseUrl: settings.ollamaBaseUrl,
      models: [],
      running: [],
      recommended: RECOMMENDED_MODELS,
      error: err instanceof Error ? err.message : 'Failed to connect to Ollama',
    });
  }
});

app.get('/api/ollama/library', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q : '';
  const category = typeof req.query.category === 'string' ? req.query.category : '';
  const sort = req.query.sort === 'newest' ? 'newest' : 'popular';
  const includeCloudOnly = req.query.includeCloudOnly === 'true';
  const result = await fetchOllamaLibrary({ query, category, sort, includeCloudOnly });
  res.json(result);
});

app.post('/api/ollama/models/show', async (req, res) => {
  const model = String(req.body?.model ?? '').trim();
  if (!model) {
    res.status(400).json({ error: 'Model name is required.' });
    return;
  }
  const settings = await loadSettings();
  try {
    const details = await showOllamaModel(settings.ollamaBaseUrl, model);
    res.json(details);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect model' });
  }
});

app.post('/api/ollama/models/pull', async (req, res) => {
  const model = String(req.body?.model ?? '').trim();
  if (!model) {
    res.status(400).json({ error: 'Model name is required (e.g. "qwen3:4b" or "llama3.2:3b").' });
    return;
  }

  const settings = await loadSettings();
  initSse(res);

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });

  try {
    await streamPullOllamaModel(
      settings.ollamaBaseUrl,
      model,
      (progress) => sendSse(res, progress),
      controller.signal,
    );
    sendSse(res, { status: 'success', percent: 100, done: true });
  } catch (err) {
    if (!controller.signal.aborted) {
      sendSse(res, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Model pull failed',
        done: true,
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.post('/api/ollama/models/delete', async (req, res) => {
  const model = String(req.body?.model ?? '').trim();
  if (!model) {
    res.status(400).json({ error: 'Model name is required.' });
    return;
  }
  const settings = await loadSettings();
  try {
    await deleteOllamaModel(settings.ollamaBaseUrl, model);
    res.json({ ok: true, model });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete model' });
  }
});

app.post('/api/ollama/models/unload', async (req, res) => {
  const model = String(req.body?.model ?? '').trim();
  if (!model) {
    res.status(400).json({ error: 'Model name is required.' });
    return;
  }
  const settings = await loadSettings();
  try {
    await unloadOllamaModel(settings.ollamaBaseUrl, model);
    res.json({ ok: true, model });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to unload model' });
  }
});

// Direct search / webpage fetch test endpoints
app.post('/api/search', async (req, res) => {
  const query = String(req.body?.query ?? '').trim();
  if (!query) {
    res.status(400).json({ error: 'Query is required.' });
    return;
  }
  const settings = await loadSettings();
  try {
    const maxResults =
      typeof req.body?.maxResults === 'number' ? req.body.maxResults : settings.maxSearchResults;
    const result = await performWebSearch(query, settings, maxResults);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Search failed' });
  }
});

app.post('/api/fetch-page', async (req, res) => {
  const url = String(req.body?.url ?? '').trim();
  if (!url) {
    res.status(400).json({ error: 'URL is required.' });
    return;
  }
  try {
    const page = await fetchWebpage(url);
    res.json(page);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Fetch failed' });
  }
});

// Chats CRUD
app.get('/api/chats', async (_req, res) => {
  const chats = await loadChats();
  res.json({ chats });
});

app.post('/api/chats', async (req, res) => {
  const settings = await loadSettings();
  const model = String(req.body?.model ?? settings.defaultModel ?? '').trim();
  const title = String(req.body?.title ?? 'New Chat').trim() || 'New Chat';
  const chat = await createChat(model, title);
  res.status(201).json(chat);
});

app.get('/api/chats/:id', async (req, res) => {
  const chat = await getChatById(req.params.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }
  res.json(chat);
});

app.patch('/api/chats/:id', async (req, res) => {
  const chat = await getChatById(req.params.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }
  if (typeof req.body?.title === 'string' && req.body.title.trim()) {
    chat.title = req.body.title.trim().slice(0, 120);
  }
  if (typeof req.body?.model === 'string') {
    chat.model = req.body.model.trim();
  }
  const updated = await upsertChat(chat);
  res.json(updated);
});

app.delete('/api/chats/:id', async (req, res) => {
  const ok = await deleteChat(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }
  res.json({ ok: true });
});

// Streaming chat endpoint
app.post('/api/chat/stream', async (req, res) => {
  const {
    chatId,
    model: requestedModel,
    content,
    searchMode: requestedSearchMode,
    regenerate,
    truncateFromMessageId,
  } = req.body ?? {};

  const settings = await loadSettings();
  const model = String(requestedModel || settings.defaultModel || '').trim();
  if (!model) {
    res.status(400).json({
      error: 'No Ollama model selected. Pull or select a model first.',
    });
    return;
  }

  let chat = chatId ? await getChatById(String(chatId)) : undefined;
  if (!chat) {
    chat = await createChat(model, 'New Chat');
  }

  chat.model = model;

  if (typeof truncateFromMessageId === 'string' && truncateFromMessageId) {
    const idx = chat.messages.findIndex((m) => m.id === truncateFromMessageId);
    if (idx !== -1) {
      chat.messages = chat.messages.slice(0, idx);
    }
  }

  if (regenerate) {
    // Drop trailing assistant messages to regenerate the latest user prompt
    while (
      chat.messages.length > 0 &&
      chat.messages[chat.messages.length - 1].role === 'assistant'
    ) {
      chat.messages.pop();
    }
    if (chat.messages.length === 0) {
      res.status(400).json({ error: 'No user message to regenerate.' });
      return;
    }
  } else {
    const trimmedContent = String(content ?? '').trim();
    if (!trimmedContent) {
      res.status(400).json({ error: 'Message content cannot be empty.' });
      return;
    }
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: trimmedContent,
      createdAt: Date.now(),
    };
    chat.messages.push(userMessage);
    if (chat.title === 'New Chat' || chat.messages.length === 1) {
      chat.title = deriveTitle(trimmedContent);
    }
  }

  await upsertChat(chat);

  initSse(res);
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });

  const searchMode: SearchMode =
    requestedSearchMode === 'auto' ||
    requestedSearchMode === 'always' ||
    requestedSearchMode === 'off'
      ? requestedSearchMode
      : settings.searchMode;

  try {
    const assistantMsg = await runAgenticChat({
      chatId: chat.id,
      model,
      history: chat.messages,
      settings,
      searchMode,
      signal: controller.signal,
      onEvent: (event: ChatStreamEvent) => sendSse(res, event),
    });

    if (assistantMsg.content || assistantMsg.thinking || assistantMsg.toolActivities?.length) {
      chat.messages.push(assistantMsg);
      await upsertChat(chat);
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      const errorText = err instanceof Error ? err.message : 'Chat generation failed';
      sendSse(res, { type: 'error', error: errorText } satisfies ChatStreamEvent);
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

function deriveTitle(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > 54 ? `${singleLine.slice(0, 54).trim()}…` : singleLine;
}

// Serve built frontend in production
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`tchat server listening on http://127.0.0.1:${PORT}`);
});
