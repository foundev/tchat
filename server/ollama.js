import { decodeHtmlEntities, stripHtmlTags } from './htmlExtract.js';
import { normalizeOllamaUrl } from './storage.js';

export const RECOMMENDED_MODELS = [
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

const libraryCache = new Map();
const LIBRARY_CACHE_TTL_MS = 5 * 60 * 1000;

export function parseOllamaLibraryHtml(html) {
  const models = [];
  const seen = new Set();
  const cardRe = /<a\b[^>]*href="\/library\/([^"/?#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;

  while ((m = cardRe.exec(String(html || ''))) !== null) {
    const slug = decodeHtmlEntities(m[1]).trim();
    const inner = m[2];
    const h2Match = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(inner);
    const name = (h2Match ? stripHtmlTags(h2Match[1]) : slug).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const descMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(inner);
    const description = descMatch ? stripHtmlTags(descMatch[1]) : '';

    const updMatch = /<span\b[^>]*title="(Updated[^"]*)"[^>]*>([\s\S]*?)<\/span>/i.exec(inner);
    const updatedTitle = updMatch ? decodeHtmlEntities(updMatch[1]).trim() : undefined;
    const updated = updMatch ? stripHtmlTags(updMatch[2]) || undefined : undefined;

    const pullsMatch = /<span\b[^>]*title="[^"]*downloads"[^>]*>([\s\S]*?)<\/span>/i.exec(inner);
    const pulls = pullsMatch ? stripHtmlTags(pullsMatch[1]) || undefined : undefined;

    const capabilities = [];
    const capRe = /<span\b[^>]*class="[^"]*text-indigo-600[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
    let cm;
    while ((cm = capRe.exec(inner)) !== null) {
      const cap = stripHtmlTags(cm[1]).toLowerCase();
      if (cap && !capabilities.includes(cap)) capabilities.push(cap);
    }

    const isCloud = /<span\b[^>]*class="[^"]*text-cyan-500[^"]*"[^>]*>\s*cloud\s*<\/span>/i.test(
      inner,
    );

    const sizes = [];
    const sizeRe = /<span\b[^>]*class="[^"]*text-blue-600[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
    let sm;
    while ((sm = sizeRe.exec(inner)) !== null) {
      const sz = stripHtmlTags(sm[1]);
      if (sz && !sizes.includes(sz)) sizes.push(sz);
    }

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
  }

  return models;
}

export async function fetchOllamaLibrary({
  query = '',
  category = '',
  sort = 'popular',
  includeCloudOnly = false,
} = {}) {
  const cleanQuery = query.trim();
  const cleanCat = category.trim().toLowerCase();
  const cleanSort = sort === 'newest' ? 'newest' : 'popular';
  const cacheKey = `${cleanQuery}|${cleanCat}|${cleanSort}|${Boolean(includeCloudOnly)}`;

  const cached = libraryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const params = new URLSearchParams();
  if (cleanQuery) params.set('q', cleanQuery);
  if (['tools', 'thinking', 'vision', 'embedding'].includes(cleanCat)) {
    params.set('c', cleanCat);
  }
  params.set('o', cleanSort);

  try {
    const res = await fetch(`https://ollama.com/search?${params.toString()}`, {
      headers: {
        'User-Agent': 'tchat-local-ollama-ui/2.0',
        Accept: 'text/html',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`ollama.com returned HTTP ${res.status}`);

    const html = await res.text();
    let models = parseOllamaLibraryHtml(html);
    if (!includeCloudOnly) {
      models = models.filter((m) => !m.isCloudOnly);
    }

    const result = { source: 'live', models };
    libraryCache.set(cacheKey, { expiresAt: Date.now() + LIBRARY_CACHE_TTL_MS, data: result });
    return result;
  } catch (err) {
    const qLower = cleanQuery.toLowerCase();
    const fallbackModels = RECOMMENDED_MODELS.filter((r) => {
      if (cleanCat === 'tools' && !r.supportsTools) return false;
      if (cleanCat === 'thinking' && !r.supportsThinking) return false;
      if (cleanCat === 'vision' && !r.supportsVision) return false;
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

export async function getOllamaStatus(baseUrl) {
  const host = normalizeOllamaUrl(baseUrl);
  try {
    const res = await fetch(`${host}/api/version`, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) {
      return { connected: false, baseUrl: host, error: `Ollama returned HTTP ${res.status}` };
    }
    const data = await res.json();
    return { connected: true, baseUrl: host, version: data.version };
  } catch (err) {
    return {
      connected: false,
      baseUrl: host,
      error: err instanceof Error ? err.message : 'Unable to reach Ollama',
    };
  }
}

export async function listOllamaModels(baseUrl) {
  const host = normalizeOllamaUrl(baseUrl);
  const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Failed to fetch Ollama models (HTTP ${res.status})`);
  const data = await res.json();
  return data.models ?? [];
}

export async function listRunningOllamaModels(baseUrl) {
  const host = normalizeOllamaUrl(baseUrl);
  try {
    const res = await fetch(`${host}/api/ps`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return [];
    const data = await res.json();
    return data.models ?? [];
  } catch {
    return [];
  }
}

export async function showOllamaModel(baseUrl, model) {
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
  return res.json();
}

export async function deleteOllamaModel(baseUrl, model) {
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

export async function unloadOllamaModel(baseUrl, model) {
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

export async function streamPullOllamaModel(baseUrl, model, onProgress, signal) {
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
  if (!res.body) throw new Error('Ollama returned an empty response stream');

  for await (const obj of readNdjsonStream(res.body, signal)) {
    if (typeof obj.error === 'string' && obj.error) throw new Error(obj.error);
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

export async function* readNdjsonStream(body, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line) yield JSON.parse(line);
        newlineIdx = buffer.indexOf('\n');
      }
    }

    const trailing = buffer.trim();
    if (trailing && !signal?.aborted) yield JSON.parse(trailing);
  } finally {
    reader.releaseLock();
  }
}
