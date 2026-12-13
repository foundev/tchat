import type {
  AppSettings,
  ChatStreamEvent,
  ChatThread,
  LibrarySearchResponse,
  OllamaModel,
  OllamaRunningModel,
  OllamaStatusResponse,
  PullProgressEvent,
  RecommendedModel,
  SearchMode,
  SearchResultItem,
} from '@shared/types';

export interface ModelsResponse {
  connected: boolean;
  baseUrl: string;
  models: OllamaModel[];
  running: OllamaRunningModel[];
  recommended: RecommendedModel[];
  error?: string;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (HTTP ${res.status})`);
  }
  return data as T;
}

export async function fetchSettings(): Promise<AppSettings> {
  const res = await fetch('/api/settings');
  return parseJsonOrThrow<AppSettings>(res);
}

export async function updateSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(partial),
  });
  return parseJsonOrThrow<AppSettings>(res);
}

export async function fetchOllamaStatus(baseUrl?: string): Promise<OllamaStatusResponse> {
  const qs = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : '';
  const res = await fetch(`/api/ollama/status${qs}`);
  return parseJsonOrThrow<OllamaStatusResponse>(res);
}

export async function fetchModels(): Promise<ModelsResponse> {
  const res = await fetch('/api/ollama/models');
  return (await res.json()) as ModelsResponse;
}

export async function fetchOllamaLibrary(params: {
  query?: string;
  category?: string;
  sort?: 'popular' | 'newest';
  includeCloudOnly?: boolean;
}): Promise<LibrarySearchResponse> {
  const qs = new URLSearchParams();
  if (params.query?.trim()) qs.set('q', params.query.trim());
  if (params.category) qs.set('category', params.category);
  if (params.sort) qs.set('sort', params.sort);
  if (params.includeCloudOnly) qs.set('includeCloudOnly', 'true');
  const res = await fetch(`/api/ollama/library?${qs.toString()}`);
  return parseJsonOrThrow<LibrarySearchResponse>(res);
}

export async function inspectModel(model: string): Promise<Record<string, unknown>> {
  const res = await fetch('/api/ollama/models/show', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  return parseJsonOrThrow<Record<string, unknown>>(res);
}

export async function deleteModel(model: string): Promise<void> {
  const res = await fetch('/api/ollama/models/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  await parseJsonOrThrow(res);
}

export async function unloadModel(model: string): Promise<void> {
  const res = await fetch('/api/ollama/models/unload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  await parseJsonOrThrow(res);
}

export async function pullModelStream(
  model: string,
  onProgress: (event: PullProgressEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/ollama/models/pull', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
    signal,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `Pull failed (HTTP ${res.status})`);
  }

  await readSseStream<PullProgressEvent>(res, onProgress, signal);
}

export async function testWebSearch(
  query: string,
): Promise<{ query: string; providerUsed: string; results: SearchResultItem[] }> {
  const res = await fetch('/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  return parseJsonOrThrow(res);
}

export async function fetchChats(): Promise<ChatThread[]> {
  const res = await fetch('/api/chats');
  const data = await parseJsonOrThrow<{ chats: ChatThread[] }>(res);
  return data.chats;
}

export async function createChatThread(model: string, title?: string): Promise<ChatThread> {
  const res = await fetch('/api/chats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, title }),
  });
  return parseJsonOrThrow<ChatThread>(res);
}

export async function renameChatThread(id: string, title: string): Promise<ChatThread> {
  const res = await fetch(`/api/chats/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  return parseJsonOrThrow<ChatThread>(res);
}

export async function deleteChatThread(id: string): Promise<void> {
  const res = await fetch(`/api/chats/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow(res);
}

export async function streamChat(
  params: {
    chatId?: string;
    model: string;
    content?: string;
    searchMode: SearchMode;
    regenerate?: boolean;
    truncateFromMessageId?: string;
  },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || `Chat failed (HTTP ${res.status})`);
  }

  await readSseStream<ChatStreamEvent>(res, onEvent, signal);
}

async function readSseStream<T>(
  res: Response,
  onEvent: (event: T) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!res.body) throw new Error('Empty response stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const raw = line.slice(6).trim();
            if (!raw) continue;
            try {
              onEvent(JSON.parse(raw) as T);
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return '';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}
