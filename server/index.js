import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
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
import { performWebSearch } from './search.js';
import { extractWebpage, extractWebpages } from './extract.js';
import { getStoredAttachmentFile, processAndStoreAttachment } from './attachments.js';
import { runAgenticChat } from './chatService.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = (process.env.HOST || '127.0.0.1').trim();
const ACCESS_TOKEN = (process.env.TCHAT_ACCESS_TOKEN || '').trim();
const AUTH_COOKIE_NAME = 'tchat_auth';
const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 35 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'",
  );
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function initSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
}

function sendSse(res, data) {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function computeAuthCookieValue(token) {
  return crypto.createHash('sha256').update(`tchat-session:${token}`).digest('hex');
}

function isRequestAuthorized(req) {
  if (!ACCESS_TOKEN) return true;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const candidate = authHeader.slice(7).trim();
    if (timingSafeEquals(candidate, ACCESS_TOKEN)) return true;
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieVal = cookies[AUTH_COOKIE_NAME];
  if (cookieVal && timingSafeEquals(cookieVal, computeAuthCookieValue(ACCESS_TOKEN))) {
    return true;
  }
  return false;
}

function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto === 'https' || Boolean(req.socket?.encrypted);
}

function getTailscaleUser(req) {
  const login = String(req.headers['tailscale-user-login'] || '').trim();
  const name = String(req.headers['tailscale-user-name'] || '').trim();
  return login ? { login, name: name || login } : null;
}

async function readBodyBuffer(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error(`Request body exceeds ${Math.round(maxBytes / 1048576)} MB limit.`), {
        statusCode: 413,
      });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req, MAX_JSON_BYTES);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON payload.'), { statusCode: 400 });
  }
}

function deriveTitle(text) {
  const singleLine = String(text || '').replace(/\s+/g, ' ').trim();
  return singleLine.length > 54 ? `${singleLine.slice(0, 54).trim()}…` : singleLine;
}

async function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    sendJson(res, 400, { error: 'Bad request path' });
    return;
  }

  const normalized = path.posix.normalize(relPath).replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, normalized);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  let target = fullPath;
  try {
    const stat = await fs.stat(target);
    if (stat.isDirectory()) target = path.join(target, 'index.html');
  } catch {
    // SPA fallback for client routes
    target = path.join(PUBLIC_DIR, 'index.html');
  }

  try {
    const data = await fs.readFile(target);
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Content-Length': data.byteLength,
      'Cache-Control':
        path.basename(target) === 'sw.js' || ext === '.html'
          ? 'no-cache'
          : 'public, max-age=3600',
    };
    if (path.basename(target) === 'sw.js') {
      headers['Service-Worker-Allowed'] = '/';
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  // Public health + auth endpoints
  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, timestamp: Date.now() });
    return;
  }

  if (method === 'GET' && pathname === '/api/auth/status') {
    sendJson(res, 200, {
      authRequired: Boolean(ACCESS_TOKEN),
      authenticated: isRequestAuthorized(req),
      tailscaleUser: getTailscaleUser(req),
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    if (!ACCESS_TOKEN) {
      sendJson(res, 200, { ok: true, authRequired: false });
      return;
    }
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    if (!timingSafeEquals(token, ACCESS_TOKEN)) {
      sendJson(res, 401, { error: 'Invalid access token.' });
      return;
    }
    const cookieParts = [
      `${AUTH_COOKIE_NAME}=${encodeURIComponent(computeAuthCookieValue(ACCESS_TOKEN))}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=2592000',
    ];
    if (isSecureRequest(req)) cookieParts.push('Secure');
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieParts.join('; ') });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` },
    );
    return;
  }

  // Enforce optional access token on all remaining API routes
  if (!isRequestAuthorized(req)) {
    sendJson(res, 401, { error: 'Authentication required.', authRequired: true });
    return;
  }

  // Settings
  if (method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, await loadSettings());
    return;
  }
  if (method === 'PUT' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const updated = await saveSettings(body);
    sendJson(res, 200, updated);
    return;
  }

  // Ollama status & models
  if (method === 'GET' && pathname === '/api/ollama/status') {
    const settings = await loadSettings();
    const baseUrl = searchParams.get('baseUrl')?.trim() || settings.ollamaBaseUrl;
    sendJson(res, 200, await getOllamaStatus(baseUrl));
    return;
  }

  if (method === 'GET' && pathname === '/api/ollama/models') {
    const settings = await loadSettings();
    try {
      const [models, running] = await Promise.all([
        listOllamaModels(settings.ollamaBaseUrl),
        listRunningOllamaModels(settings.ollamaBaseUrl),
      ]);
      sendJson(res, 200, {
        connected: true,
        baseUrl: settings.ollamaBaseUrl,
        models,
        running,
        recommended: RECOMMENDED_MODELS,
      });
    } catch (err) {
      sendJson(res, 502, {
        connected: false,
        baseUrl: settings.ollamaBaseUrl,
        models: [],
        running: [],
        recommended: RECOMMENDED_MODELS,
        error: err instanceof Error ? err.message : 'Failed to connect to Ollama',
      });
    }
    return;
  }

  if (method === 'GET' && pathname === '/api/ollama/library') {
    const result = await fetchOllamaLibrary({
      query: searchParams.get('q') || '',
      category: searchParams.get('category') || '',
      sort: searchParams.get('sort') === 'newest' ? 'newest' : 'popular',
      includeCloudOnly: searchParams.get('includeCloudOnly') === 'true',
    });
    sendJson(res, 200, result);
    return;
  }

  if (method === 'POST' && pathname === '/api/ollama/models/show') {
    const body = await readJsonBody(req);
    const model = String(body.model || '').trim();
    if (!model) {
      sendJson(res, 400, { error: 'Model name is required.' });
      return;
    }
    const settings = await loadSettings();
    try {
      sendJson(res, 200, await showOllamaModel(settings.ollamaBaseUrl, model));
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Inspect failed' });
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/ollama/models/pull') {
    const body = await readJsonBody(req);
    const model = String(body.model || '').trim();
    if (!model) {
      sendJson(res, 400, { error: 'Model name is required (e.g. "gemma4:e4b" or "qwen3.5:9b").' });
      return;
    }
    const settings = await loadSettings();
    initSse(res);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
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
      if (!res.writableEnded) res.end();
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/ollama/models/delete') {
    const body = await readJsonBody(req);
    const model = String(body.model || '').trim();
    if (!model) {
      sendJson(res, 400, { error: 'Model name is required.' });
      return;
    }
    const settings = await loadSettings();
    try {
      await deleteOllamaModel(settings.ollamaBaseUrl, model);
      sendJson(res, 200, { ok: true, model });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Delete failed' });
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/ollama/models/unload') {
    const body = await readJsonBody(req);
    const model = String(body.model || '').trim();
    if (!model) {
      sendJson(res, 400, { error: 'Model name is required.' });
      return;
    }
    const settings = await loadSettings();
    try {
      await unloadOllamaModel(settings.ollamaBaseUrl, model);
      sendJson(res, 200, { ok: true, model });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Unload failed' });
    }
    return;
  }

  // Web search & extraction endpoints
  if (method === 'POST' && pathname === '/api/search') {
    const body = await readJsonBody(req);
    const query = String(body.query || '').trim();
    if (!query) {
      sendJson(res, 400, { error: 'Query is required.' });
      return;
    }
    const settings = await loadSettings();
    try {
      const maxResults =
        typeof body.maxResults === 'number' ? body.maxResults : settings.maxSearchResults;
      sendJson(res, 200, await performWebSearch(query, settings, maxResults));
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Search failed' });
    }
    return;
  }

  if (method === 'POST' && (pathname === '/api/extract' || pathname === '/api/fetch-page')) {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const focus = body.focus === 'links' || body.focus === 'tables' ? body.focus : 'markdown';
    try {
      if (Array.isArray(body.urls)) {
        const results = await extractWebpages(body.urls, settings, { focus });
        sendJson(res, 200, { results });
        return;
      }
      const targetUrl = String(body.url || '').trim();
      if (!targetUrl) {
        sendJson(res, 400, { error: 'Provide "url" or "urls".' });
        return;
      }
      sendJson(res, 200, await extractWebpage(targetUrl, settings, { focus }));
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : 'Extraction failed' });
    }
    return;
  }

  // Attachments (native Node FormData multipart parsing — zero multer!)
  if (method === 'POST' && pathname === '/api/attachments') {
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      sendJson(res, 400, { error: 'Expected multipart/form-data upload.' });
      return;
    }

    const rawBody = await readBodyBuffer(req, MAX_UPLOAD_BYTES);
    const formData = await new Request('http://localhost/upload', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: rawBody,
    }).formData();

    const files = [];
    for (const [, value] of formData.entries()) {
      if (value && typeof value === 'object' && typeof value.arrayBuffer === 'function') {
        files.push(value);
      }
    }

    if (files.length === 0) {
      sendJson(res, 400, { error: 'No files uploaded.' });
      return;
    }

    const attachments = [];
    const errors = [];
    for (const file of files.slice(0, 10)) {
      try {
        const buf = Buffer.from(await file.arrayBuffer());
        const processed = await processAndStoreAttachment({
          buffer: buf,
          originalName: file.name || 'attachment',
          mimeType: file.type || 'application/octet-stream',
        });
        attachments.push(processed);
      } catch (err) {
        errors.push({
          file: file.name || 'attachment',
          error: err instanceof Error ? err.message : 'Failed to extract file',
        });
      }
    }

    if (attachments.length === 0 && errors.length > 0) {
      sendJson(res, 400, { error: errors[0].error, errors });
      return;
    }
    sendJson(res, 201, { attachments, errors });
    return;
  }

  const rawAttMatch = /^\/api\/attachments\/([0-9a-f-]{36})\/raw$/i.exec(pathname);
  if (method === 'GET' && rawAttMatch) {
    const found = await getStoredAttachmentFile(rawAttMatch[1]);
    if (!found) {
      sendJson(res, 404, { error: 'Attachment not found' });
      return;
    }
    const stat = await fs.stat(found.filePath);
    res.writeHead(200, {
      'Content-Type': found.meta.mimeType,
      'Content-Length': stat.size,
      'Cache-Control': 'private, max-age=86400',
    });
    fsSync.createReadStream(found.filePath).pipe(res);
    return;
  }

  // Chats CRUD
  if (method === 'GET' && pathname === '/api/chats') {
    sendJson(res, 200, { chats: await loadChats() });
    return;
  }

  if (method === 'POST' && pathname === '/api/chats') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const model = String(body.model ?? settings.defaultModel ?? '').trim();
    const title = String(body.title ?? 'New Chat').trim() || 'New Chat';
    sendJson(res, 201, await createChat(model, title));
    return;
  }

  const chatIdMatch = /^\/api\/chats\/([^/]+)$/.exec(pathname);
  if (chatIdMatch) {
    const id = decodeURIComponent(chatIdMatch[1]);
    if (method === 'GET') {
      const chat = await getChatById(id);
      if (!chat) {
        sendJson(res, 404, { error: 'Chat not found' });
        return;
      }
      sendJson(res, 200, chat);
      return;
    }
    if (method === 'PATCH') {
      const chat = await getChatById(id);
      if (!chat) {
        sendJson(res, 404, { error: 'Chat not found' });
        return;
      }
      const body = await readJsonBody(req);
      if (typeof body.title === 'string' && body.title.trim()) {
        chat.title = body.title.trim().slice(0, 120);
      }
      if (typeof body.model === 'string') {
        chat.model = body.model.trim();
      }
      sendJson(res, 200, await upsertChat(chat));
      return;
    }
    if (method === 'DELETE') {
      const ok = await deleteChat(id);
      if (!ok) {
        sendJson(res, 404, { error: 'Chat not found' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // Streaming chat
  if (method === 'POST' && pathname === '/api/chat/stream') {
    const body = await readJsonBody(req);
    const {
      chatId,
      model: requestedModel,
      content,
      attachments: requestedAttachments,
      searchMode: requestedSearchMode,
      regenerate,
      truncateFromMessageId,
    } = body;

    const settings = await loadSettings();
    const model = String(requestedModel || settings.defaultModel || '').trim();
    if (!model) {
      sendJson(res, 400, { error: 'No Ollama model selected. Pull or select a model first.' });
      return;
    }

    let chat = chatId ? await getChatById(String(chatId)) : undefined;
    if (!chat) chat = await createChat(model, 'New Chat');
    chat.model = model;

    if (typeof truncateFromMessageId === 'string' && truncateFromMessageId) {
      const idx = chat.messages.findIndex((m) => m.id === truncateFromMessageId);
      if (idx !== -1) chat.messages = chat.messages.slice(0, idx);
    }

    if (regenerate) {
      while (
        chat.messages.length > 0 &&
        chat.messages[chat.messages.length - 1].role === 'assistant'
      ) {
        chat.messages.pop();
      }
      if (chat.messages.length === 0) {
        sendJson(res, 400, { error: 'No user message to regenerate.' });
        return;
      }
    } else {
      const trimmedContent = String(content ?? '').trim();
      const attachments = Array.isArray(requestedAttachments) ? requestedAttachments : [];
      if (!trimmedContent && attachments.length === 0) {
        sendJson(res, 400, { error: 'Message content or at least one attachment is required.' });
        return;
      }
      chat.messages.push({
        id: crypto.randomUUID(),
        role: 'user',
        content: trimmedContent,
        ...(attachments.length > 0 ? { attachments } : {}),
        createdAt: Date.now(),
      });
      if (chat.title === 'New Chat' || chat.messages.length === 1) {
        chat.title = deriveTitle(trimmedContent || attachments[0]?.name || 'Attachment chat');
      }
    }

    await upsertChat(chat);

    initSse(res);
    res.setTimeout?.(0);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const startedAt = Date.now();
    let gotFirstActivity = false;
    const emitEvent = (event) => {
      if (event.type !== 'meta') gotFirstActivity = true;
      sendSse(res, event);
    };

    // Send live waiting/heartbeat updates every 2s while Ollama loads large models
    // (also keeps Tailscale / iOS Safari SSE connections alive)
    const heartbeat = setInterval(() => {
      if (res.writableEnded || controller.signal.aborted) {
        clearInterval(heartbeat);
        return;
      }
      if (!gotFirstActivity) {
        sendSse(res, {
          type: 'status',
          status: `Loading ${model} / waiting for Ollama…`,
          elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        });
      } else {
        res.write(': keepalive\n\n');
      }
    }, 2000);

    const searchMode =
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
        onEvent: emitEvent,
      });

      if (assistantMsg.content || assistantMsg.thinking || assistantMsg.toolActivities?.length) {
        chat.messages.push(assistantMsg);
        await upsertChat(chat);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const errorText = err instanceof Error ? err.message : 'Chat generation failed';
        const errorMsg = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          model,
          error: errorText,
        };
        chat.messages.push(errorMsg);
        await upsertChat(chat);
        sendSse(res, { type: 'error', error: errorText, message: errorMsg });
      }
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
    return;
  }

  sendJson(res, 404, { error: 'API route not found' });
}

export function createServer() {
  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        await serveStatic(req, res, url.pathname);
      }
    } catch (err) {
      const status = err?.statusCode || 500;
      const message = err instanceof Error ? err.message : 'Internal server error';
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });
  // Disable Node's default 5-minute request timeout for long SSE chat/pull streams
  server.requestTimeout = 0;
  return server;
}

// Start server when invoked directly
const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`tchat listening on http://${HOST}:${PORT}`);
    if (ACCESS_TOKEN) {
      console.log('Access token protection: ENABLED (TCHAT_ACCESS_TOKEN)');
    }
  });
}
