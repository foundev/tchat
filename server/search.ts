import * as cheerio from 'cheerio';
import net from 'node:net';
import type { AppSettings, SearchResultItem } from '../shared/types.js';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface WebSearchResponse {
  query: string;
  providerUsed: string;
  results: SearchResultItem[];
}

export interface FetchedPageResult {
  url: string;
  title: string;
  content: string;
  excerpt: string;
  charCount: number;
}

export function decodeDuckDuckGoUrl(rawHref: string): string {
  if (!rawHref) return '';
  let href = rawHref.trim();
  if (href.startsWith('//')) {
    href = `https:${href}`;
  } else if (href.startsWith('/')) {
    href = `https://duckduckgo.com${href}`;
  }

  try {
    const parsed = new URL(href);
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) {
      return decodeURIComponent(uddg);
    }
    return parsed.toString();
  } catch {
    return href;
  }
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipVersion === 6) {
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIP(mapped) === 4) {
        return isBlockedHostname(mapped);
      }
    }
  }

  return false;
}

export function parseDuckDuckGoHtml(html: string, maxResults: number): SearchResultItem[] {
  const $ = cheerio.load(html);
  const results: SearchResultItem[] = [];
  const seen = new Set<string>();

  $('.result').each((_, el) => {
    if (results.length >= maxResults) return false;
    const anchor = $(el).find('a.result__a').first();
    const title = anchor.text().replace(/\s+/g, ' ').trim();
    const rawHref = anchor.attr('href') || '';
    const url = decodeDuckDuckGoUrl(rawHref);
    const snippet = $(el).find('.result__snippet').first().text().replace(/\s+/g, ' ').trim();

    if (!title || !url || !/^https?:\/\//i.test(url)) return;
    if (seen.has(url)) return;
    seen.add(url);

    results.push({
      title,
      url,
      snippet: snippet || 'No snippet available.',
      source: extractDomain(url),
    });
  });

  if (results.length === 0) {
    // Fallback parser for DuckDuckGo Lite HTML structure
    $('a.result-link').each((_, el) => {
      if (results.length >= maxResults) return false;
      const title = $(el).text().replace(/\s+/g, ' ').trim();
      const rawHref = $(el).attr('href') || '';
      const url = decodeDuckDuckGoUrl(rawHref);
      const snippetRow = $(el).closest('tr').next('tr');
      const snippet = snippetRow.find('.result-snippet').text().replace(/\s+/g, ' ').trim();

      if (!title || !url || !/^https?:\/\//i.test(url)) return;
      if (seen.has(url)) return;
      seen.add(url);

      results.push({
        title,
        url,
        snippet: snippet || 'No snippet available.',
        source: extractDomain(url),
      });
    });
  }

  return results;
}

async function searchDuckDuckGo(
  query: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const form = new URLSearchParams({ q: query, kl: 'wt-wt' });

  try {
    const res = await fetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: form.toString(),
      signal: mergeSignals(signal, AbortSignal.timeout(10000)),
    });

    if (res.ok) {
      const html = await res.text();
      const parsed = parseDuckDuckGoHtml(html, maxResults);
      if (parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Try DuckDuckGo Lite fallback below
  }

  try {
    const liteUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
    const res = await fetch(liteUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html',
      },
      signal: mergeSignals(signal, AbortSignal.timeout(10000)),
    });
    if (res.ok) {
      const html = await res.text();
      const parsed = parseDuckDuckGoHtml(html, maxResults);
      if (parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Fall through to Instant Answer / Wikipedia fallback
  }

  // Fallback to DuckDuckGo Instant Answer API + Wikipedia
  const instantResults = await searchDuckDuckGoInstant(query, maxResults, signal);
  if (instantResults.length > 0) {
    return instantResults;
  }

  return searchWikipedia(query, maxResults, signal);
}

async function searchDuckDuckGoInstant(
  query: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
      signal: mergeSignals(signal, AbortSignal.timeout(8000)),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      Heading?: string;
      AbstractText?: string;
      AbstractURL?: string;
      RelatedTopics?: Array<{
        Text?: string;
        FirstURL?: string;
        Topics?: Array<{ Text?: string; FirstURL?: string }>;
      }>;
    };

    const results: SearchResultItem[] = [];
    if (data.AbstractText && data.AbstractURL) {
      results.push({
        title: data.Heading || query,
        url: data.AbstractURL,
        snippet: data.AbstractText,
        source: extractDomain(data.AbstractURL),
      });
    }

    const topics = data.RelatedTopics ?? [];
    for (const topic of topics) {
      if (results.length >= maxResults) break;
      if (topic.Text && topic.FirstURL) {
        results.push({
          title: topic.Text.split(' - ')[0] || topic.Text.slice(0, 80),
          url: topic.FirstURL,
          snippet: topic.Text,
          source: extractDomain(topic.FirstURL),
        });
      } else if (Array.isArray(topic.Topics)) {
        for (const sub of topic.Topics) {
          if (results.length >= maxResults) break;
          if (sub.Text && sub.FirstURL) {
            results.push({
              title: sub.Text.split(' - ')[0] || sub.Text.slice(0, 80),
              url: sub.FirstURL,
              snippet: sub.Text,
              source: extractDomain(sub.FirstURL),
            });
          }
        }
      }
    }
    return results;
  } catch {
    return [];
  }
}

async function searchWikipedia(
  query: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&utf8=1&srlimit=${maxResults}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'tchat-local-ollama-ui/1.0 (https://localhost)' },
    signal: mergeSignals(signal, AbortSignal.timeout(10000)),
  });
  if (!res.ok) {
    throw new Error(`Wikipedia search failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    query?: { search?: Array<{ title: string; snippet: string }> };
  };
  const hits = data.query?.search ?? [];
  return hits.slice(0, maxResults).map((hit) => {
    const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`;
    const cleanSnippet = cheerio.load(hit.snippet || '').text().replace(/\s+/g, ' ').trim();
    return {
      title: hit.title,
      url: pageUrl,
      snippet: cleanSnippet || 'Wikipedia article',
      source: 'en.wikipedia.org',
    };
  });
}

async function searchSearxng(
  query: string,
  baseUrl: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const host = baseUrl.trim().replace(/\/+$/, '');
  if (!host) {
    throw new Error('SearXNG URL is not configured in Settings.');
  }
  const url = `${host}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': DEFAULT_USER_AGENT },
    signal: mergeSignals(signal, AbortSignal.timeout(10000)),
  });
  if (!res.ok) {
    throw new Error(`SearXNG search failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title!.trim(),
      url: r.url!.trim(),
      snippet: (r.content || '').replace(/\s+/g, ' ').trim() || 'No snippet available.',
      source: extractDomain(r.url!),
    }));
}

async function searchBrave(
  query: string,
  apiKey: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  if (!apiKey.trim()) {
    throw new Error('Brave Search API key is not configured in Settings.');
  }
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey.trim(),
    },
    signal: mergeSignals(signal, AbortSignal.timeout(10000)),
  });
  if (!res.ok) {
    throw new Error(`Brave Search failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (data.web?.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title!.trim(),
      url: r.url!.trim(),
      snippet: (r.description || '').replace(/\s+/g, ' ').trim() || 'No snippet available.',
      source: extractDomain(r.url!),
    }));
}

async function searchTavily(
  query: string,
  apiKey: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  if (!apiKey.trim()) {
    throw new Error('Tavily API key is not configured in Settings.');
  }
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey.trim(),
      query,
      max_results: maxResults,
      search_depth: 'basic',
    }),
    signal: mergeSignals(signal, AbortSignal.timeout(12000)),
  });
  if (!res.ok) {
    throw new Error(`Tavily Search failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title!.trim(),
      url: r.url!.trim(),
      snippet: (r.content || '').replace(/\s+/g, ' ').trim() || 'No snippet available.',
      source: extractDomain(r.url!),
    }));
}

export async function performWebSearch(
  query: string,
  settings: AppSettings,
  maxResultsOverride?: number,
  signal?: AbortSignal,
): Promise<WebSearchResponse> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { query: '', providerUsed: settings.searchProvider, results: [] };
  }

  const maxResults = Math.min(10, Math.max(1, maxResultsOverride ?? settings.maxSearchResults ?? 5));
  let results: SearchResultItem[] = [];
  const provider = settings.searchProvider;

  if (provider === 'wikipedia') {
    results = await searchWikipedia(cleanQuery, maxResults, signal);
  } else if (provider === 'searxng') {
    results = await searchSearxng(cleanQuery, settings.searxngUrl, maxResults, signal);
  } else if (provider === 'brave') {
    results = await searchBrave(cleanQuery, settings.braveApiKey, maxResults, signal);
  } else if (provider === 'tavily') {
    results = await searchTavily(cleanQuery, settings.tavilyApiKey, maxResults, signal);
  } else {
    results = await searchDuckDuckGo(cleanQuery, maxResults, signal);
  }

  return {
    query: cleanQuery,
    providerUsed: provider,
    results,
  };
}

export async function fetchWebpage(
  rawUrl: string,
  maxChars = 8000,
  signal?: AbortSignal,
): Promise<FetchedPageResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`Access to local/private host "${parsed.hostname}" is blocked for security.`);
  }

  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: mergeSignals(signal, AbortSignal.timeout(12000)),
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch page (HTTP ${res.status})`);
  }

  // Re-check final URL after redirects
  try {
    const finalParsed = new URL(res.url);
    if (isBlockedHostname(finalParsed.hostname)) {
      throw new Error('Redirect to a local/private address was blocked.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('blocked')) throw err;
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await readLimitedText(res, 1_500_000);

  let title = parsed.hostname;
  let cleaned = '';

  if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
    const $ = cheerio.load(rawText);
    title = $('title').first().text().replace(/\s+/g, ' ').trim() || parsed.hostname;
    $('script, style, noscript, svg, iframe, nav, footer, aside, form, button').remove();

    const mainEl = $('main, article, [role="main"]').first();
    const sourceText = mainEl.length > 0 ? mainEl.text() : $('body').text();
    cleaned = sourceText.replace(/\s+/g, ' ').trim();
  } else {
    cleaned = rawText.replace(/\s+/g, ' ').trim();
  }

  const truncated =
    cleaned.length > maxChars ? `${cleaned.slice(0, maxChars).trim()}… [truncated]` : cleaned;

  return {
    url: res.url || parsed.toString(),
    title,
    content: truncated || 'No readable text extracted from this page.',
    excerpt: truncated.slice(0, 320),
    charCount: cleaned.length,
  };
}

export function getCurrentTimeInfo(): {
  iso: string;
  local: string;
  timezone: string;
} {
  const now = new Date();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return {
    iso: now.toISOString(),
    local: now.toLocaleString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }),
    timezone,
  };
}

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

async function readLimitedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        if (received + value.byteLength > maxBytes) {
          const remaining = maxBytes - received;
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
          }
          break;
        }
        chunks.push(value);
        received += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

function mergeSignals(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  if (!a) return b;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([a, b]);
  }
  return a;
}
