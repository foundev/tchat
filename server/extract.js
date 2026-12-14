import { extractHtmlToMarkdown } from './htmlExtract.js';
import { isBlockedHostname } from './search.js';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export { extractHtmlToMarkdown };

function validatePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`Access to local/private host "${parsed.hostname}" is blocked for security.`);
  }
  return parsed;
}

async function extractWithLocal(parsed, maxChars, focus, signal) {
  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept:
        'text/html,application/xhtml+xml,text/markdown,text/plain,application/json;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: mergeSignals(signal, AbortSignal.timeout(14000)),
  });

  if (!res.ok) throw new Error(`Failed to fetch page (HTTP ${res.status})`);

  const finalUrl = res.url || parsed.toString();
  try {
    const finalParsed = new URL(finalUrl);
    if (isBlockedHostname(finalParsed.hostname)) {
      throw new Error('Redirect to a local/private address was blocked.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('blocked')) throw err;
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await readLimitedText(res, 2_000_000);

  if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
    const parsedDoc = extractHtmlToMarkdown(rawText, finalUrl, focus);
    const full = parsedDoc.markdown || 'No readable content extracted from this page.';
    const truncated =
      full.length > maxChars ? `${full.slice(0, maxChars).trim()}\n\n… [truncated]` : full;
    return {
      url: finalUrl,
      title: parsedDoc.title,
      byline: parsedDoc.byline,
      content: truncated,
      excerpt: truncated.replace(/[#*`>\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320),
      charCount: full.length,
      providerUsed: 'local',
      links: parsedDoc.links.slice(0, 15),
    };
  }

  const cleaned = rawText.trim();
  const truncated =
    cleaned.length > maxChars ? `${cleaned.slice(0, maxChars).trim()}\n\n… [truncated]` : cleaned;
  return {
    url: finalUrl,
    title: parsed.hostname,
    content: truncated || 'Empty response body.',
    excerpt: truncated.slice(0, 320),
    charCount: cleaned.length,
    providerUsed: 'local',
  };
}

async function extractWithJina(parsed, apiKey, maxChars, signal) {
  const headers = { Accept: 'application/json', 'X-Return-Format': 'markdown' };
  if ((apiKey || '').trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  const res = await fetch(`https://r.jina.ai/${parsed.toString()}`, {
    headers,
    signal: mergeSignals(signal, AbortSignal.timeout(20000)),
  });
  if (!res.ok) throw new Error(`Jina Reader returned HTTP ${res.status}`);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let title = parsed.hostname;
  let content = '';

  if (contentType.includes('application/json')) {
    const data = await res.json();
    title = data.data?.title?.trim() || parsed.hostname;
    content = (data.data?.content || '').trim();
  } else {
    content = (await res.text()).trim();
    const titleMatch = /^Title:\s*(.+)$/m.exec(content);
    if (titleMatch) title = titleMatch[1].trim();
  }

  const truncated =
    content.length > maxChars ? `${content.slice(0, maxChars).trim()}\n\n… [truncated]` : content;

  return {
    url: parsed.toString(),
    title,
    content: truncated || 'No content returned by Jina Reader.',
    excerpt: truncated.replace(/[#*`>\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320),
    charCount: content.length,
    providerUsed: 'jina',
  };
}

async function extractWithTavily(urls, apiKey, maxCharsPerPage, signal) {
  if (!(apiKey || '').trim()) throw new Error('Tavily API key is not configured in Settings.');
  const res = await fetch('https://api.tavily.com/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey.trim(), urls }),
    signal: mergeSignals(signal, AbortSignal.timeout(20000)),
  });
  if (!res.ok) throw new Error(`Tavily Extract failed with HTTP ${res.status}`);

  const data = await res.json();
  const resultMap = new Map();
  for (const r of data.results ?? []) resultMap.set(r.url, (r.raw_content || '').trim());
  const failMap = new Map();
  for (const f of data.failed_results ?? []) failMap.set(f.url, f.error || 'Extraction failed');

  return urls.map((url) => {
    const raw = resultMap.get(url);
    if (raw) {
      const truncated =
        raw.length > maxCharsPerPage
          ? `${raw.slice(0, maxCharsPerPage).trim()}\n\n… [truncated]`
          : raw;
      return {
        url,
        ok: true,
        page: {
          url,
          title: safeHostname(url),
          content: truncated,
          excerpt: truncated.replace(/\s+/g, ' ').trim().slice(0, 320),
          charCount: raw.length,
          providerUsed: 'tavily',
        },
      };
    }
    return { url, ok: false, error: failMap.get(url) || 'No content extracted' };
  });
}

async function extractWithFirecrawl(parsed, apiKey, maxChars, signal) {
  if (!(apiKey || '').trim()) throw new Error('Firecrawl API key is not configured in Settings.');
  const res = await fetch('https://api.firecrawl.dev/v1/scrape', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey.trim()}`,
    },
    body: JSON.stringify({ url: parsed.toString(), formats: ['markdown'] }),
    signal: mergeSignals(signal, AbortSignal.timeout(25000)),
  });
  if (!res.ok) throw new Error(`Firecrawl Scrape failed with HTTP ${res.status}`);
  const data = await res.json();
  const markdown = (data.data?.markdown || '').trim();
  const title = data.data?.metadata?.title?.trim() || parsed.hostname;
  const truncated =
    markdown.length > maxChars
      ? `${markdown.slice(0, maxChars).trim()}\n\n… [truncated]`
      : markdown;

  return {
    url: data.data?.metadata?.sourceURL || parsed.toString(),
    title,
    content: truncated || 'No markdown content returned by Firecrawl.',
    excerpt: truncated.replace(/[#*`>\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320),
    charCount: markdown.length,
    providerUsed: 'firecrawl',
  };
}

export async function extractWebpage(rawUrl, settings, options = {}) {
  const parsed = validatePublicUrl(rawUrl);
  const maxChars = options.maxChars ?? settings.maxExtractChars ?? 12000;
  const focus = options.focus ?? 'markdown';
  const provider = settings.extractProvider || 'local';

  if (focus !== 'markdown' || provider === 'local') {
    return extractWithLocal(parsed, maxChars, focus, options.signal);
  }

  if (provider === 'jina') {
    try {
      return await extractWithJina(parsed, settings.jinaApiKey, maxChars, options.signal);
    } catch {
      return extractWithLocal(parsed, maxChars, focus, options.signal);
    }
  }

  if (provider === 'tavily') {
    const batch = await extractWithTavily(
      [parsed.toString()],
      settings.tavilyApiKey,
      maxChars,
      options.signal,
    );
    const first = batch[0];
    if (first?.ok && first.page) return first.page;
    throw new Error(first?.error || 'Tavily extraction failed');
  }

  if (provider === 'firecrawl') {
    return extractWithFirecrawl(parsed, settings.firecrawlApiKey, maxChars, options.signal);
  }

  return extractWithLocal(parsed, maxChars, focus, options.signal);
}

export async function extractWebpages(rawUrls, settings, options = {}) {
  const uniqueUrls = Array.from(
    new Set((rawUrls || []).map((u) => String(u || '').trim()).filter(Boolean)),
  ).slice(0, 5);
  if (uniqueUrls.length === 0) return [];

  const totalBudget = settings.maxExtractChars ?? 12000;
  const perPageBudget = Math.max(2500, Math.floor(totalBudget / Math.min(uniqueUrls.length, 3)));

  if (settings.extractProvider === 'tavily' && (options.focus ?? 'markdown') === 'markdown') {
    const validUrls = [];
    const invalidResults = [];
    for (const u of uniqueUrls) {
      try {
        validUrls.push(validatePublicUrl(u).toString());
      } catch (err) {
        invalidResults.push({
          url: u,
          ok: false,
          error: err instanceof Error ? err.message : 'Invalid URL',
        });
      }
    }
    const batch =
      validUrls.length > 0
        ? await extractWithTavily(validUrls, settings.tavilyApiKey, perPageBudget, options.signal)
        : [];
    return [...batch, ...invalidResults];
  }

  return Promise.all(
    uniqueUrls.map(async (url) => {
      try {
        const page = await extractWebpage(url, settings, {
          maxChars: perPageBudget,
          focus: options.focus ?? 'markdown',
          signal: options.signal,
        });
        return { url: page.url, ok: true, page };
      } catch (err) {
        return { url, ok: false, error: err instanceof Error ? err.message : 'Extraction failed' };
      }
    }),
  );
}

function safeHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

async function readLimitedText(res, maxBytes) {
  if (!res.body) return (await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        if (received + value.byteLength > maxBytes) {
          const remaining = maxBytes - received;
          if (remaining > 0) chunks.push(value.subarray(0, remaining));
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

function mergeSignals(a, b) {
  if (!a) return b;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
  return a;
}
