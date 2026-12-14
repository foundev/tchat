import crypto from 'node:crypto';
import { readNdjsonStream } from './ollama.js';
import { getCurrentTimeInfo, performWebSearch } from './search.js';
import { extractWebpage, extractWebpages } from './extract.js';
import { loadAttachmentImageBase64 } from './attachments.js';
import { normalizeOllamaUrl } from './storage.js';

const MAX_TOOL_ROUNDS = 5;

const OLLAMA_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the web for up-to-date information, news, documentation, facts, or answers. Use clear, concise search queries.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query string to look up on the web.' },
          max_results: {
            type: 'number',
            description: 'Optional maximum number of search results to return (1 to 8).',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_webpage',
      description:
        'Extract clean structured Markdown, tables, or links from a single public webpage URL.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The full http:// or https:// URL to extract.' },
          focus: {
            type: 'string',
            enum: ['markdown', 'links', 'tables'],
            description: 'What to extract: "markdown" (default), "tables", or "links".',
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'extract_webpages',
      description:
        'Extract clean Markdown content from multiple public URLs (up to 5) in parallel. Ideal after web_search to compare several sources.',
      parameters: {
        type: 'object',
        properties: {
          urls: {
            type: 'array',
            items: { type: 'string' },
            description: 'Array of 1 to 5 public http:// or https:// URLs to extract.',
          },
          focus: {
            type: 'string',
            enum: ['markdown', 'links', 'tables'],
            description: 'Optional extraction mode ("markdown", "links", or "tables").',
          },
        },
        required: ['urls'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_current_time',
      description: 'Get the current local date, time, and timezone.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

export class ThinkTagStreamParser {
  constructor() {
    this.inThink = false;
    this.carry = '';
  }

  push(chunk) {
    if (!chunk) return { content: '', thinking: '' };
    let data = this.carry + chunk;
    this.carry = '';
    let content = '';
    let thinking = '';

    while (data.length > 0) {
      if (!this.inThink) {
        const openIdx = data.indexOf('<think>');
        if (openIdx !== -1) {
          content += data.slice(0, openIdx);
          data = data.slice(openIdx + '<think>'.length);
          this.inThink = true;
          continue;
        }
        const partial = trailingPrefixMatch(data, '<think>');
        if (partial > 0) {
          content += data.slice(0, data.length - partial);
          this.carry = data.slice(data.length - partial);
        } else {
          content += data;
        }
        break;
      } else {
        const closeIdx = data.indexOf('</think>');
        if (closeIdx !== -1) {
          thinking += data.slice(0, closeIdx);
          data = data.slice(closeIdx + '</think>'.length);
          this.inThink = false;
          continue;
        }
        const partial = trailingPrefixMatch(data, '</think>');
        if (partial > 0) {
          thinking += data.slice(0, data.length - partial);
          this.carry = data.slice(data.length - partial);
        } else {
          thinking += data;
        }
        break;
      }
    }

    return { content, thinking };
  }

  flush() {
    if (!this.carry) return { content: '', thinking: '' };
    const rest = this.carry;
    this.carry = '';
    return this.inThink ? { content: '', thinking: rest } : { content: rest, thinking: '' };
  }
}

function trailingPrefixMatch(text, tag) {
  const maxLen = Math.min(text.length, tag.length - 1);
  for (let len = maxLen; len >= 1; len--) {
    if (text.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

export function shouldAutoSearchFallback(prompt, hasAttachments = false) {
  if (hasAttachments) return false;
  const trimmed = String(prompt || '').trim();
  if (trimmed.length < 8) return false;
  const greetingOnly =
    /^(hi|hello|hey|yo|sup|thanks|thank you|ok|okay|cool|nice|good morning|good evening|bye)[!.\s]*$/i;
  if (greetingOnly.test(trimmed)) return false;
  return true;
}

export function isToolsUnsupportedError(message) {
  const lower = String(message || '').toLowerCase();
  return (
    lower.includes('does not support tools') ||
    lower.includes('tools are not supported') ||
    lower.includes('tool calling is not supported') ||
    (lower.includes('support') && lower.includes('tool'))
  );
}

export function formatDocumentAttachmentsContext(attachments) {
  const docs = (attachments || []).filter((a) => a.kind === 'document' && a.extractedText);
  if (docs.length === 0) return '';

  return docs
    .map((doc) => {
      const metaParts = [];
      if (doc.pageCount) metaParts.push(`${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}`);
      if (doc.charCount) metaParts.push(`${doc.charCount.toLocaleString()} chars`);
      const meta = metaParts.length > 0 ? ` (${metaParts.join(', ')})` : '';
      return `[Attached file: ${doc.name}${meta}]\n${doc.extractedText}\n[/Attached file: ${doc.name}]`;
    })
    .join('\n\n');
}

async function buildOllamaWireHistory(history) {
  const wire = [];

  for (const msg of history) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;

    let content = msg.content || '';
    let images;

    if (msg.role === 'user' && Array.isArray(msg.attachments) && msg.attachments.length > 0) {
      const docBlock = formatDocumentAttachmentsContext(msg.attachments);
      if (docBlock) {
        content = content.trim()
          ? `${content.trim()}\n\n${docBlock}`
          : `Please analyze the attached file(s):\n\n${docBlock}`;
      } else if (!content.trim()) {
        content = 'Please analyze the attached image(s).';
      }

      const imageAttachments = msg.attachments.filter((a) => a.kind === 'image');
      if (imageAttachments.length > 0) {
        const loaded = await Promise.all(
          imageAttachments.map((img) => loadAttachmentImageBase64(img.id)),
        );
        const valid = loaded.filter(Boolean);
        if (valid.length > 0) images = valid;
      }
    }

    wire.push({ role: msg.role, content, ...(images ? { images } : {}) });
  }

  return wire;
}

export async function runAgenticChat({
  chatId,
  model,
  history,
  settings,
  searchMode,
  onEvent,
  signal,
}) {
  const messageId = crypto.randomUUID();
  const host = normalizeOllamaUrl(settings.ollamaBaseUrl);

  const toolActivities = [];
  const collectedSources = [];
  let accumulatedContent = '';
  let accumulatedThinking = '';
  let finalStats;

  onEvent({ type: 'meta', chatId, messageId, model });

  const addSources = (items) => {
    const existing = new Set(collectedSources.map((s) => s.url));
    let added = false;
    for (const item of items) {
      if (!existing.has(item.url)) {
        existing.add(item.url);
        collectedSources.push(item);
        added = true;
      }
    }
    if (added) onEvent({ type: 'sources', sources: [...collectedSources] });
  };

  const buildSystemPrompt = (extraContext) => {
    const timeInfo = getCurrentTimeInfo();
    const parts = [
      (settings.systemPrompt || '').trim(),
      `Current local date & time: ${timeInfo.local} (${timeInfo.timezone}).`,
    ];
    if (extraContext) parts.push(extraContext);
    return parts.filter(Boolean).join('\n\n');
  };

  const baseHistory = await buildOllamaWireHistory(history);
  const latestUserMsg = [...history].reverse().find((m) => m.role === 'user');
  const latestUserPrompt = latestUserMsg?.content?.trim() || '';
  const latestHasAttachments = Boolean(latestUserMsg?.attachments?.length);

  const runSearchAugmented = async (reason) => {
    let searchContext = '';
    if (latestUserPrompt) {
      const activity = {
        id: crypto.randomUUID(),
        name: 'web_search',
        status: 'running',
        args: { query: latestUserPrompt },
      };
      toolActivities.push(activity);
      onEvent({ type: 'tool_start', activity: { ...activity } });
      const started = Date.now();
      try {
        const res = await performWebSearch(
          latestUserPrompt,
          settings,
          settings.maxSearchResults,
          signal,
        );
        activity.status = 'completed';
        activity.durationMs = Date.now() - started;
        activity.results = res.results;
        activity.summary = `Found ${res.results.length} result${res.results.length === 1 ? '' : 's'} via ${res.providerUsed}`;
        onEvent({ type: 'tool_end', activity: { ...activity } });
        addSources(res.results);

        if (res.results.length > 0) {
          const formatted = res.results
            .map((r, idx) => `[${idx + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`)
            .join('\n\n');
          searchContext =
            `Web search results for the user's latest message are provided below. Use them to give an accurate, grounded answer and cite relevant sources as markdown links [Title](URL).\n\n${formatted}`;
        }
      } catch (err) {
        activity.status = 'error';
        activity.durationMs = Date.now() - started;
        activity.error = err instanceof Error ? err.message : 'Search failed';
        onEvent({ type: 'tool_end', activity: { ...activity } });
      }
    }

    if (reason) onEvent({ type: 'meta', chatId, messageId, model, fallbackMode: reason });

    const messages = [
      { role: 'system', content: buildSystemPrompt(searchContext) },
      ...baseHistory,
    ];

    const round = await streamSingleOllamaRound({
      host,
      model,
      messages,
      settings,
      includeTools: false,
      signal,
      onContent: (delta) => {
        accumulatedContent += delta;
        onEvent({ type: 'token', delta });
      },
      onThinking: (delta) => {
        accumulatedThinking += delta;
        onEvent({ type: 'thinking', delta });
      },
    });
    finalStats = round.stats;
  };

  if (searchMode === 'always') {
    await runSearchAugmented();
  } else if (searchMode === 'off') {
    const messages = [{ role: 'system', content: buildSystemPrompt() }, ...baseHistory];
    const round = await streamSingleOllamaRound({
      host,
      model,
      messages,
      settings,
      includeTools: false,
      signal,
      onContent: (delta) => {
        accumulatedContent += delta;
        onEvent({ type: 'token', delta });
      },
      onThinking: (delta) => {
        accumulatedThinking += delta;
        onEvent({ type: 'thinking', delta });
      },
    });
    finalStats = round.stats;
  } else {
    const messages = [{ role: 'system', content: buildSystemPrompt() }, ...baseHistory];

    for (let roundIdx = 0; roundIdx < MAX_TOOL_ROUNDS; roundIdx++) {
      if (signal?.aborted) break;

      let roundResult;
      try {
        roundResult = await streamSingleOllamaRound({
          host,
          model,
          messages,
          settings,
          includeTools: roundIdx < MAX_TOOL_ROUNDS - 1,
          signal,
          onContent: (delta) => {
            accumulatedContent += delta;
            onEvent({ type: 'token', delta });
          },
          onThinking: (delta) => {
            accumulatedThinking += delta;
            onEvent({ type: 'thinking', delta });
          },
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (roundIdx === 0 && isToolsUnsupportedError(errMsg)) {
          if (shouldAutoSearchFallback(latestUserPrompt, latestHasAttachments)) {
            await runSearchAugmented('search-augmented');
          } else {
            onEvent({ type: 'meta', chatId, messageId, model, fallbackMode: 'standard' });
            const fallbackRound = await streamSingleOllamaRound({
              host,
              model,
              messages,
              settings,
              includeTools: false,
              signal,
              onContent: (delta) => {
                accumulatedContent += delta;
                onEvent({ type: 'token', delta });
              },
              onThinking: (delta) => {
                accumulatedThinking += delta;
                onEvent({ type: 'thinking', delta });
              },
            });
            finalStats = fallbackRound.stats;
          }
          break;
        }
        throw err;
      }

      finalStats = roundResult.stats;
      if (!roundResult.toolCalls.length || signal?.aborted) break;

      messages.push({
        role: 'assistant',
        content: roundResult.rawContent,
        tool_calls: roundResult.toolCalls,
      });

      for (const tc of roundResult.toolCalls) {
        if (signal?.aborted) break;
        const fnName = tc.function?.name || 'unknown';
        const args = parseToolArgs(tc.function?.arguments);
        const activity = {
          id: crypto.randomUUID(),
          name: fnName,
          status: 'running',
          args,
        };
        toolActivities.push(activity);
        onEvent({ type: 'tool_start', activity: { ...activity } });

        const started = Date.now();
        let toolOutputForModel = '';

        try {
          if (fnName === 'web_search') {
            const query = String(args.query ?? '').trim();
            const maxRes =
              typeof args.max_results === 'number' ? args.max_results : settings.maxSearchResults;
            const searchRes = await performWebSearch(query, settings, maxRes, signal);
            activity.status = 'completed';
            activity.durationMs = Date.now() - started;
            activity.results = searchRes.results;
            activity.summary = `Found ${searchRes.results.length} result${searchRes.results.length === 1 ? '' : 's'} via ${searchRes.providerUsed}`;
            addSources(searchRes.results);

            toolOutputForModel =
              searchRes.results.length === 0
                ? `No web search results found for query: "${query}".`
                : searchRes.results
                    .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`)
                    .join('\n\n');
          } else if (fnName === 'fetch_webpage') {
            const url = String(args.url ?? '').trim();
            const focus = parseFocus(args.focus);
            const page = await extractWebpage(url, settings, { focus, signal });
            activity.status = 'completed';
            activity.durationMs = Date.now() - started;
            activity.fetchedPage = {
              url: page.url,
              title: page.title,
              excerpt: page.excerpt,
              charCount: page.charCount,
              provider: page.providerUsed,
              byline: page.byline,
            };
            activity.summary = `Extracted "${page.title}" (${page.charCount.toLocaleString()} chars · ${page.providerUsed})`;
            addSources([{ title: page.title, url: page.url, snippet: page.excerpt }]);
            toolOutputForModel = [
              `Title: ${page.title}`,
              page.byline ? `Author: ${page.byline}` : '',
              `URL: ${page.url}`,
              `Extractor: ${page.providerUsed}`,
              '',
              page.content,
            ]
              .filter(Boolean)
              .join('\n');
          } else if (fnName === 'extract_webpages') {
            const rawUrls = Array.isArray(args.urls)
              ? args.urls.map((u) => String(u ?? '').trim()).filter(Boolean)
              : [];
            const focus = parseFocus(args.focus);
            const batch = await extractWebpages(rawUrls, settings, { focus, signal });
            const summaries = [];
            const newSources = [];
            const outputBlocks = [];
            let successCount = 0;

            for (const item of batch) {
              if (item.ok && item.page) {
                successCount++;
                summaries.push({
                  url: item.page.url,
                  title: item.page.title,
                  excerpt: item.page.excerpt,
                  charCount: item.page.charCount,
                  provider: item.page.providerUsed,
                  byline: item.page.byline,
                });
                newSources.push({
                  title: item.page.title,
                  url: item.page.url,
                  snippet: item.page.excerpt,
                });
                outputBlocks.push(`## ${item.page.title}\nURL: ${item.page.url}\n\n${item.page.content}`);
              } else {
                summaries.push({
                  url: item.url,
                  title: item.url,
                  excerpt: '',
                  charCount: 0,
                  error: item.error || 'Failed to extract',
                });
                outputBlocks.push(`## ${item.url}\nError: ${item.error || 'Extraction failed'}`);
              }
            }

            activity.status = successCount > 0 ? 'completed' : 'error';
            activity.durationMs = Date.now() - started;
            activity.extractedPages = summaries;
            activity.summary = `Extracted ${successCount}/${batch.length} page${batch.length === 1 ? '' : 's'}`;
            if (successCount === 0) activity.error = 'All URL extractions failed';
            if (newSources.length > 0) addSources(newSources);
            toolOutputForModel = outputBlocks.join('\n\n---\n\n') || 'No URLs provided.';
          } else if (fnName === 'get_current_time') {
            const time = getCurrentTimeInfo();
            activity.status = 'completed';
            activity.durationMs = Date.now() - started;
            activity.summary = time.local;
            toolOutputForModel = JSON.stringify(time);
          } else {
            throw new Error(`Unknown tool "${fnName}"`);
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Tool execution error';
          activity.status = 'error';
          activity.durationMs = Date.now() - started;
          activity.error = errMsg;
          toolOutputForModel = `Tool error (${fnName}): ${errMsg}`;
        }

        onEvent({ type: 'tool_end', activity: { ...activity } });
        messages.push({ role: 'tool', tool_name: fnName, content: toolOutputForModel });
      }
    }
  }

  const assistantMessage = {
    id: messageId,
    role: 'assistant',
    content: accumulatedContent.trim(),
    thinking: accumulatedThinking.trim() || undefined,
    createdAt: Date.now(),
    model,
    toolActivities: toolActivities.length > 0 ? toolActivities : undefined,
    sources: collectedSources.length > 0 ? collectedSources : undefined,
    stats: finalStats,
  };

  onEvent({ type: 'done', stats: finalStats, message: assistantMessage });
  return assistantMessage;
}

export function buildOllamaOptions(settings) {
  const opts = {};
  if (settings.temperature !== null && settings.temperature !== undefined && settings.temperature !== '') {
    const temp = Number(settings.temperature);
    if (Number.isFinite(temp)) opts.temperature = temp;
  }
  if (settings.topP !== null && settings.topP !== undefined && settings.topP !== '') {
    const topP = Number(settings.topP);
    if (Number.isFinite(topP)) opts.top_p = topP;
  }
  const numCtx = Number(settings.numCtx);
  if (Number.isFinite(numCtx) && numCtx > 0) {
    opts.num_ctx = Math.round(numCtx);
  }
  return Object.keys(opts).length > 0 ? opts : undefined;
}

async function streamSingleOllamaRound({
  host,
  model,
  messages,
  settings,
  includeTools,
  signal,
  onContent,
  onThinking,
}) {
  const options = buildOllamaOptions(settings);
  const payload = {
    model,
    messages,
    stream: true,
    ...(options ? { options } : {}),
  };
  if (includeTools) payload.tools = OLLAMA_TOOLS;

  const res = await fetch(`${host}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    let errorMsg = `Ollama returned HTTP ${res.status}`;
    try {
      const errBody = await res.text();
      if (errBody) {
        try {
          const parsed = JSON.parse(errBody);
          errorMsg = parsed.error || errBody;
        } catch {
          errorMsg = errBody;
        }
      }
    } catch {
      // keep default
    }
    throw new Error(errorMsg);
  }
  if (!res.body) throw new Error('Ollama returned an empty stream.');

  const thinkParser = new ThinkTagStreamParser();
  const toolCalls = [];
  let rawContent = '';
  let stats;

  for await (const chunk of readNdjsonStream(res.body, signal)) {
    if (chunk.error) throw new Error(chunk.error);
    if (chunk.message?.thinking) onThinking(chunk.message.thinking);

    if (chunk.message?.content) {
      rawContent += chunk.message.content;
      const split = thinkParser.push(chunk.message.content);
      if (split.thinking) onThinking(split.thinking);
      if (split.content) onContent(split.content);
    }

    if (Array.isArray(chunk.message?.tool_calls) && chunk.message.tool_calls.length > 0) {
      toolCalls.push(...chunk.message.tool_calls);
    }

    if (chunk.done) {
      const flushed = thinkParser.flush();
      if (flushed.thinking) onThinking(flushed.thinking);
      if (flushed.content) onContent(flushed.content);

      const evalDurationMs = chunk.eval_duration ? Math.round(chunk.eval_duration / 1e6) : undefined;
      const totalDurationMs = chunk.total_duration
        ? Math.round(chunk.total_duration / 1e6)
        : undefined;
      const tokensPerSecond =
        chunk.eval_count && chunk.eval_duration && chunk.eval_duration > 0
          ? Number((chunk.eval_count / (chunk.eval_duration / 1e9)).toFixed(1))
          : undefined;

      stats = {
        evalCount: chunk.eval_count,
        promptEvalCount: chunk.prompt_eval_count,
        evalDurationMs,
        totalDurationMs,
        tokensPerSecond,
      };
    }
  }

  return { rawContent, toolCalls, stats };
}

function parseFocus(value) {
  return value === 'links' || value === 'tables' ? value : 'markdown';
}

function parseToolArgs(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }
  return raw;
}
