import net from 'node:net';
import { decodeHtmlEntities, stripHtmlTags } from './htmlExtract.js';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function decodeDuckDuckGoUrl(rawHref) {
  if (!rawHref) return '';
  let href = decodeHtmlEntities(String(rawHref)).trim();
  if (href.startsWith('//')) {
    href = `https:${href}`;
  } else if (href.startsWith('/')) {
    href = `https://duckduckgo.com${href}`;
  }

  try {
    const parsed = new URL(href);
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) return decodeURIComponent(uddg);
    return parsed.toString();
  } catch {
    return href;
  }
}

/**
 * SSRF protection: blocks localhost, LAN private ranges, link-local,
 * AND Tailscale CGNAT (100.64.0.0/10) + *.ts.net hostnames so web tools
 * cannot probe machines on the user's Tailscale tailnet.
 */
export function isBlockedHostname(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.ts.net')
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
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  } else if (ipVersion === 6) {
    if (lower === '::1' || lower === '::') return true;
    if (
      lower.startsWith('fc') ||
      lower.startsWith('fd') || // ULA (includes Tailscale IPv6 fd7a:115c:a1e0::/48)
      lower.startsWith('fe80')
    ) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIP(mapped) === 4) return isBlockedHostname(mapped);
    }
  }

  return false;
}

export function parseDuckDuckGoHtml(html, maxResults) {
  const raw = String(html || '');
  const results = [];
  const seen = new Set();

  // Standard html.duckduckgo.com results
  const anchorRe = /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i;

  const anchors = [];
  let m;
  while ((m = anchorRe.exec(raw)) !== null) {
    anchors.push({ index: m.index, end: anchorRe.lastIndex, href: m[1], inner: m[2] });
  }

  for (let i = 0; i < anchors.length && results.length < maxResults; i++) {
    const item = anchors[i];
    const nextStart = anchors[i + 1]?.index ?? Math.min(raw.length, item.end + 2000);
    const slice = raw.slice(item.end, nextStart);
    const title = stripHtmlTags(item.inner);
    const url = decodeDuckDuckGoUrl(item.href);
    const sm = snippetRe.exec(slice);
    const snippet = sm ? stripHtmlTags(sm[1]) : 'No snippet available.';

    if (!title || !url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    results.push({ title, url, snippet, source: extractDomain(url) });
  }

  if (results.length === 0) {
    // Fallback parser for DuckDuckGo Lite HTML
    const liteRe = /<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*result-link[^"]*"[^>]*>([\s\S]*?)<\/a>|<a\b[^>]*class="[^"]*result-link[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const liteSnippetRe = /class="[^"]*result-snippet[^"]*"[^>]*>([\s\S]*?)<\/td>/i;
    const liteMatches = [];
    let lm;
    while ((lm = liteRe.exec(raw)) !== null) {
      liteMatches.push({
        index: lm.index,
        end: liteRe.lastIndex,
        href: lm[1] || lm[3],
        inner: lm[2] || lm[4],
      });
    }
    for (let i = 0; i < liteMatches.length && results.length < maxResults; i++) {
      const item = liteMatches[i];
      const nextStart = liteMatches[i + 1]?.index ?? Math.min(raw.length, item.end + 1500);
      const slice = raw.slice(item.end, nextStart);
      const title = stripHtmlTags(item.inner);
      const url = decodeDuckDuckGoUrl(item.href);
      const sm = liteSnippetRe.exec(slice);
      const snippet = sm ? stripHtmlTags(sm[1]) : 'No snippet available.';
      if (!title || !url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      results.push({ title, url, snippet, source: extractDomain(url) });
    }
  }

  return results;
}

async function searchDuckDuckGo(query, maxResults, signal) {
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
      const parsed = parseDuckDuckGoHtml(await res.text(), maxResults);
      if (parsed.length > 0) return parsed;
    }
  } catch {
    // fall through to Lite
  }

  try {
    const res = await fetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'text/html' },
      signal: mergeSignals(signal, AbortSignal.timeout(10000)),
    });
    if (res.ok) {
      const parsed = parseDuckDuckGoHtml(await res.text(), maxResults);
      if (parsed.length > 0) return parsed;
    }
  } catch {
    // fall through to Instant Answer
  }

  const instant = await searchDuckDuckGoInstant(query, maxResults, signal);
  if (instant.length > 0) return instant;

  return searchWikipedia(query, maxResults, signal);
}

async function searchDuckDuckGoInstant(query, maxResults, signal) {
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
      signal: mergeSignals(signal, AbortSignal.timeout(8000)),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const results = [];

    if (data.AbstractText && data.AbstractURL) {
      results.push({
        title: data.Heading || query,
        url: data.AbstractURL,
        snippet: data.AbstractText,
        source: extractDomain(data.AbstractURL),
      });
    }

    for (const topic of data.RelatedTopics ?? []) {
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

async function searchWikipedia(query, maxResults, signal) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&utf8=1&srlimit=${maxResults}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'tchat-local-ollama-ui/2.0 (https://localhost)' },
    signal: mergeSignals(signal, AbortSignal.timeout(10000)),
  });
  if (!res.ok) throw new Error(`Wikipedia search failed with HTTP ${res.status}`);
  const data = await res.json();
  return (data.query?.search ?? []).slice(0, maxResults).map((hit) => ({
    title: hit.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
    snippet: stripHtmlTags(hit.snippet || '') || 'Wikipedia article',
    source: 'en.wikipedia.org',
  }));
}

async function searchSearxng(query, baseUrl, maxResults, signal) {
  const host = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!host) throw new Error('SearXNG URL is not configured in Settings.');
  const res = await fetch(`${host}/search?q=${encodeURIComponent(query)}&format=json`, {
    headers: { Accept: 'application/json', 'User-Agent': DEFAULT_USER_AGENT },
    signal: mergeSignals(signal, AbortSignal.timeout(10000)),
  });
  if (!res.ok) throw new Error(`SearXNG search failed with HTTP ${res.status}`);
  const data = await res.json();
  return (data.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title.trim(),
      url: r.url.trim(),
      snippet: (r.content || '').replace(/\s+/g, ' ').trim() || 'No snippet available.',
      source: extractDomain(r.url),
    }));
}

async function searchBrave(query, apiKey, maxResults, signal) {
  if (!(apiKey || '').trim()) throw new Error('Brave Search API key is not configured in Settings.');
  const res = await fetch(
    `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`,
    {
      headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey.trim() },
      signal: mergeSignals(signal, AbortSignal.timeout(10000)),
    },
  );
  if (!res.ok) throw new Error(`Brave Search failed with HTTP ${res.status}`);
  const data = await res.json();
  return (data.web?.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title.trim(),
      url: r.url.trim(),
      snippet: (r.description || '').replace(/\s+/g, ' ').trim() || 'No snippet available.',
      source: extractDomain(r.url),
    }));
}

async function searchTavily(query, apiKey, maxResults, signal) {
  if (!(apiKey || '').trim()) throw new Error('Tavily API key is not configured in Settings.');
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
  if (!res.ok) throw new Error(`Tavily Search failed with HTTP ${res.status}`);
  const data = await res.json();
  return (data.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title.trim(),
      url: r.url.trim(),
      snippet: (r.content || '').replace(/\s+/g, ' ').trim() || 'No snippet available.',
      source: extractDomain(r.url),
    }));
}

export async function performWebSearch(query, settings, maxResultsOverride, signal) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { query: '', providerUsed: settings.searchProvider, results: [] };

  const maxResults = Math.min(10, Math.max(1, maxResultsOverride ?? settings.maxSearchResults ?? 5));
  const provider = settings.searchProvider || 'duckduckgo';
  let results = [];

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

  return { query: cleanQuery, providerUsed: provider, results };
}

export function getCurrentTimeInfo() {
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

export function extractDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function mergeSignals(a, b) {
  if (!a) return b;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
  return a;
}
