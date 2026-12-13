import * as cheerio from 'cheerio';
import type {
  LibraryModel,
  LibrarySearchResponse,
  OllamaModel,
  OllamaRunningModel,
  OllamaStatusResponse,
  PullProgressEvent,
  RecommendedModel,
} from '../shared/types.js';
import { normalizeOllamaUrl } from './storage.js';

export const RECOMMENDED_MODELS: RecommendedModel[] = [
  {
    name: 'gemma4:e4b',
    label: 'Gemma 4 E4B',
    size: '~9.5 GB',
    description:
      'Google DeepMind’s compact Gemma 4 model with native tools, thinking, vision, and audio.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'vision'],
  },
  {
    name: 'qwen3.5:9b',
    label: 'Qwen 3.5 9B',
    size: '~6.6 GB',
    description:
      'Fast, capable everyday 9B local model with strong tool calling, coding, and thinking.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'balanced'],
  },
  {
    name: 'bonsai-2:4b',
    label: 'Bonsai 2 4B',
    size: '~3.2 GB',
    description:
      'Prism ML’s ternary-weight 4B model delivering compact footprint with vision, tools, and thinking.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'lightweight'],
  },
  {
    name: 'mimo-v2.6:9b',
    label: 'MiMo V2.6 9B',
    size: '~6.6 GB',
    description:
      'Xiaomi MiMo’s 9B model tuned for code, search, and multi-step agentic workflows.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'coding'],
  },
  {
    name: 'inkling-2-mini',
    label: 'Inkling 2 Mini',
    size: '~19 GB',
    description:
      'Thinking Machines’ 26B MoE (5.4B active) model built for fast reasoning and tool workflows.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'moe'],
  },
  {
    name: 'nemotron-3.5-lightning',
    label: 'Nemotron 3.5 Lightning',
    size: '~19 GB',
    description:
      'NVIDIA’s 30B MoE (3B active) model built for high-throughput local agentic reasoning.',
    supportsTools: true,
    supportsThinking: true,
    tags: ['tools', 'thinking', 'fast'],
  },
  {
    name: 'qwen3.8:27b',
    label: 'Qwen 3.8 27B',
    size: '~18 GB',
    description:
      'High-capability 27B model for coding, deep research, and long-horizon agent tasks.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'research'],
  },
  {
    name: 'qwen4',
    label: 'Qwen 4 (35B-A3B)',
    size: '~36 GB',
    description:
      'Alibaba’s flagship open MoE with 1M context, built for long multi-step coding and agents.',
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    tags: ['tools', 'thinking', 'flagship'],
  },
];

interface LibraryCacheEntry {
  expiresAt: number;
  data: LibrarySearchResponse;
}

const libraryCache = new Map<string, LibraryCacheEntry>();
const LIBRARY_CACHE_TTL_MS = 5 * 60 * 1000;

export function parseOllamaLibraryHtml(html: string): LibraryModel[] {
  const $ = cheerio.load(html);
  const models: LibraryModel[] = [];
  const seen = new Set<string>();

  $('a[href^="/library/"]').each((_, el) => {
    const $a = $(el);
    const href = ($a.attr('href') || '').trim();
    const nameFromHref = href.replace(/^\/library\//, '').split('/')[0];
    const name = ($a.find('h2').first().text().trim() || nameFromHref).trim();
    if (!name || seen.has(name)) return;
    seen.add(name);

    const description = $a.find('p').first().text().replace(/\s+/g, ' ').trim();
    const updatedEl = $a.find('span[title^="Updated"]').first();
    const updated = updatedEl.text().trim() || undefined;
    const updatedTitle = updatedEl.attr('title') || undefined;

    const pullsEl = $a.find('span[title$="downloads"]').first();
    const pulls = pullsEl.text().trim() || undefined;

    const capabilities: string[] = [];
    $a.find('span.text-indigo-600').each((__, cap) => {
      const text = $(cap).text().trim().toLowerCase();
      if (text && !capabilities.includes(text)) {
        capabilities.push(text);
      }
    });

    const isCloud = $a
      .find('span.text-cyan-500')
      .toArray()
      .some((s) => $(s).text().trim().toLowerCase() === 'cloud');

    const sizes: string[] = [];
    $a.find('span.text-blue-600').each((__, sz) => {
      const text = $(sz).text().trim();
      if (text && !sizes.includes(text)) {
        sizes.push(text);
      }
    });

    const isCloudOnly = isCloud && !pulls && sizes.length === 0;

    models.push({
      name,
      description,
      capabilities,
      sizes,
      pulls,
      updated,
      updatedTitle,
      isCloud,
      isCloudOnly,
      url: `https://ollama.com/library/${encodeURIComponent(name)}`,
    });
  });

  return models;
}

export async function fetchOllamaLibrary(options: {
  query?: string;
  category?: string;
  sort?: 'popular' | 'newest';
  includeCloudOnly?: boolean;
}): Promise<LibrarySearchResponse> {
  const query = (options.query || '').trim();
  const category = (options.category || '').trim().toLowerCase();
  const sort = options.sort === 'newest' ? 'newest' : 'popular';
  const includeCloudOnly = Boolean(options.includeCloudOnly);

  const cacheKey = `${query}|${category}|${sort}|${includeCloudOnly}`;
  const cached = libraryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (category && ['tools', 'thinking', 'vision', 'embedding'].includes(category)) {
    params.set('c', category);
  }
  params.set('o', sort);

  try {
    const res = await fetch(`https://ollama.com/search?${params.toString()}`, {
      headers: {
        'User-Agent': 'tchat-local-ollama-ui/1.0',
        Accept: 'text/html',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      throw new Error(`ollama.com returned HTTP ${res.status}`);
    }

    const html = await res.text();
    let models = parseOllamaLibraryHtml(html);

    if (!includeCloudOnly) {
      models = models.filter((m) => !m.isCloudOnly);
    }

    const result: LibrarySearchResponse = {
      source: 'live',
      models,
    };
    libraryCache.set(cacheKey, {
      expiresAt: Date.now() + LIBRARY_CACHE_TTL_MS,
      data: result,
    });
    return result;
  } catch (err) {
    // Graceful offline fallback using our current curated catalog
    const qLower = query.toLowerCase();
    const fallbackModels: LibraryModel[] = RECOMMENDED_MODELS.filter((r) => {
      if (category === 'tools' && !r.supportsTools) return false;
      if (category === 'thinking' && !r.supportsThinking) return false;
      if (category === 'vision' && !r.supportsVision) return false;
      if (qLower) {
        return (
          r.name.toLowerCase().includes(qLower) ||
          r.label.toLowerCase().includes(qLower) ||
          r.description.toLowerCase().includes(qLower)
        );
      }
      return true;
    }).map((r) => ({
      name: r.name,
      description: r.description,
      capabilities: [
        ...(r.supportsTools ? ['tools'] : []),
        ...(r.supportsThinking ? ['thinking'] : []),
        ...(r.supportsVision ? ['vision'] : []),
      ],
      sizes: [],
      isCloud: false,
      isCloudOnly: false,
      url: `https://ollama.com/library/${encodeURIComponent(r.name.split(':')[0])}`,
    }));

    return {
      source: 'fallback',
      models: fallbackModels,
      error: err instanceof Error ? err.message : 'Unable to reach ollama.com',
    };
  }
}

export async function getOllamaStatus(baseUrl: string): Promise<OllamaStatusResponse> {
  const host = normalizeOllamaUrl(baseUrl);
  try {
    const res = await fetch(`${host}/api/version`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) {
      return {
        connected: false,
        baseUrl: host,
        error: `Ollama returned HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as { version?: string };
    return {
      connected: true,
      baseUrl: host,
      version: data.version,
    };
  } catch (err) {
    return {
      connected: false,
      baseUrl: host,
      error: err instanceof Error ? err.message : 'Unable to reach Ollama',
    };
  }
}

export async function listOllamaModels(baseUrl: string): Promise<OllamaModel[]> {
  const host = normalizeOllamaUrl(baseUrl);
  const res = await fetch(`${host}/api/tags`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Ollama models (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { models?: OllamaModel[] };
  return data.models ?? [];
}

export async function listRunningOllamaModels(baseUrl: string): Promise<OllamaRunningModel[]> {
  const host = normalizeOllamaUrl(baseUrl);
  try {
    const res = await fetch(`${host}/api/ps`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { models?: OllamaRunningModel[] };
    return data.models ?? [];
  } catch {
    return [];
  }
}

export async function showOllamaModel(
  baseUrl: string,
  model: string,
): Promise<Record<string, unknown>> {
  const host = normalizeOllamaUrl(baseUrl);
  const res = await fetch(`${host}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to inspect model "${model}" (HTTP ${res.status})`);
  }
  return (await res.json()) as Record<string, unknown>;
}

export async function deleteOllamaModel(baseUrl: string, model: string): Promise<void> {
  const host = normalizeOllamaUrl(baseUrl);
  const res = await fetch(`${host}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to delete model "${model}" (HTTP ${res.status})`);
  }
}

export async function unloadOllamaModel(baseUrl: string, model: string): Promise<void> {
  const host = normalizeOllamaUrl(baseUrl);
  const res = await fetch(`${host}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, prompt: '', keep_alive: 0 }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to unload model "${model}" (HTTP ${res.status})`);
  }
}

export async function streamPullOllamaModel(
  baseUrl: string,
  model: string,
  onProgress: (event: PullProgressEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const host = normalizeOllamaUrl(baseUrl);
  const res = await fetch(`${host}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true }),
    signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Ollama pull failed with HTTP ${res.status}`);
  }

  if (!res.body) {
    throw new Error('Ollama returned an empty response stream');
  }

  for await (const obj of readNdjsonStream<Record<string, unknown>>(res.body, signal)) {
    if (typeof obj.error === 'string' && obj.error) {
      throw new Error(obj.error);
    }
    const total = typeof obj.total === 'number' ? obj.total : undefined;
    const completed = typeof obj.completed === 'number' ? obj.completed : undefined;
    const percent =
      total && total > 0 && completed !== undefined
        ? Math.min(100, Math.round((completed / total) * 100))
        : undefined;
    const status = typeof obj.status === 'string' ? obj.status : 'pulling';
    onProgress({
      status,
      digest: typeof obj.digest === 'string' ? obj.digest : undefined,
      total,
      completed,
      percent,
      done: status === 'success',
    });
  }
}

export async function* readNdjsonStream<T>(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<T, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      if (signal?.aborted) {
        break;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) {
          yield JSON.parse(line) as T;
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    const trailing = buffer.trim();
    if (trailing && !signal?.aborted) {
      yield JSON.parse(trailing) as T;
    }
  } finally {
    reader.releaseLock();
  }
}
