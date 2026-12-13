import crypto from 'node:crypto';
import type {
  AppSettings,
  ChatMessage,
  ChatStreamEvent,
  MessageStats,
  SearchMode,
  SearchResultItem,
  ToolActivity,
} from '../shared/types.js';
import { readNdjsonStream } from './ollama.js';
import { fetchWebpage, getCurrentTimeInfo, performWebSearch } from './search.js';
import { normalizeOllamaUrl } from './storage.js';

interface OllamaToolCall {
  function: {
    name: string;
    arguments: Record<string, unknown> | string;
  };
}

interface OllamaWireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
}

interface OllamaChatChunk {
  model?: string;
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
    tool_calls?: OllamaToolCall[];
  };
  done?: boolean;
  error?: string;
  eval_count?: number;
  prompt_eval_count?: number;
  eval_duration?: number;
  total_duration?: number;
}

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
          query: {
            type: 'string',
            description: 'The search query string to look up on the web.',
          },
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
        'Fetch and extract readable text content from a specific public webpage URL (for example, a link returned by web_search or provided by the user).',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'The full http:// or https:// URL to fetch and read.',
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_current_time',
      description: 'Get the current local date, time, and timezone.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

/**
 * Splits inline <think>...</think> tags from streamed model content into
 * separate thinking and visible content deltas.
 */
export class ThinkTagStreamParser {
  private inThink = false;
  private carry = '';

  push(chunk: string): { content: string; thinking: string } {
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

  flush(): { content: string; thinking: string } {
    if (!this.carry) return { content: '', thinking: '' };
    const rest = this.carry;
    this.carry = '';
    return this.inThink ? { content: '', thinking: rest } : { content: rest, thinking: '' };
  }
}

function trailingPrefixMatch(text: string, tag: string): number {
  const maxLen = Math.min(text.length, tag.length - 1);
  for (let len = maxLen; len >= 1; len--) {
    if (text.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

export function shouldAutoSearchFallback(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length < 8) return false;
  const greetingOnly =
    /^(hi|hello|hey|yo|sup|thanks|thank you|ok|okay|cool|nice|good morning|good evening|bye)[!.\s]*$/i;
  if (greetingOnly.test(trimmed)) return false;
  return true;
}

export function isToolsUnsupportedError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('does not support tools') ||
    lower.includes('tools are not supported') ||
    lower.includes('tool calling is not supported') ||
    (lower.includes('support') && lower.includes('tool'))
  );
}

export interface RunChatOptions {
  chatId: string;
  model: string;
  history: ChatMessage[];
  settings: AppSettings;
  searchMode: SearchMode;
  onEvent: (event: ChatStreamEvent) => void;
  signal?: AbortSignal;
}

export async function runAgenticChat(options: RunChatOptions): Promise<ChatMessage> {
  const { chatId, model, history, settings, searchMode, onEvent, signal } = options;
  const messageId = crypto.randomUUID();
  const host = normalizeOllamaUrl(settings.ollamaBaseUrl);

  const toolActivities: ToolActivity[] = [];
  const collectedSources: SearchResultItem[] = [];
  let accumulatedContent = '';
  let accumulatedThinking = '';
  let finalStats: MessageStats | undefined;

  onEvent({ type: 'meta', chatId, messageId, model });

  const addSources = (items: SearchResultItem[]) => {
    const existing = new Set(collectedSources.map((s) => s.url));
    let added = false;
    for (const item of items) {
      if (!existing.has(item.url)) {
        existing.add(item.url);
        collectedSources.push(item);
        added = true;
      }
    }
    if (added) {
      onEvent({ type: 'sources', sources: [...collectedSources] });
    }
  };

  const buildSystemPrompt = (extraContext?: string) => {
    const timeInfo = getCurrentTimeInfo();
    const parts = [
      settings.systemPrompt.trim(),
      `Current local date & time: ${timeInfo.local} (${timeInfo.timezone}).`,
    ];
    if (extraContext) {
      parts.push(extraContext);
    }
    return parts.filter(Boolean).join('\n\n');
  };

  const baseHistory: OllamaWireMessage[] = history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));

  const latestUserPrompt =
    [...history].reverse().find((m) => m.role === 'user')?.content?.trim() || '';

  const runSearchAugmented = async (reason?: string) => {
    let searchContext = '';
    if (latestUserPrompt) {
      const activity: ToolActivity = {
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
            .map(
              (r, idx) =>
                `[${idx + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`,
            )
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

    if (reason) {
      onEvent({ type: 'meta', chatId, messageId, model, fallbackMode: reason });
    }

    const messages: OllamaWireMessage[] = [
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
    const messages: OllamaWireMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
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
  } else {
    // searchMode === 'auto' -> native Ollama tool calling with graceful fallback
    const messages: OllamaWireMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      ...baseHistory,
    ];

    for (let roundIdx = 0; roundIdx < MAX_TOOL_ROUNDS; roundIdx++) {
      if (signal?.aborted) break;

      let roundResult: OllamaRoundResult;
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
          // Selected Ollama model doesn't support native function calling:
          // fall back seamlessly to Search-Augmented Generation or standard chat.
          if (shouldAutoSearchFallback(latestUserPrompt)) {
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

      if (!roundResult.toolCalls.length || signal?.aborted) {
        break;
      }

      // Append assistant turn with tool_calls for the next Ollama round
      messages.push({
        role: 'assistant',
        content: roundResult.rawContent,
        tool_calls: roundResult.toolCalls,
      });

      // Execute each requested tool call
      for (const tc of roundResult.toolCalls) {
        if (signal?.aborted) break;
        const fnName = tc.function?.name || 'unknown';
        const args = parseToolArgs(tc.function?.arguments);
        const activity: ToolActivity = {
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

            if (searchRes.results.length === 0) {
              toolOutputForModel = `No web search results found for query: "${query}".`;
            } else {
              toolOutputForModel = searchRes.results
                .map(
                  (r, i) =>
                    `[${i + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`,
                )
                .join('\n\n');
            }
          } else if (fnName === 'fetch_webpage') {
            const url = String(args.url ?? '').trim();
            const page = await fetchWebpage(url, 8000, signal);
            activity.status = 'completed';
            activity.durationMs = Date.now() - started;
            activity.fetchedPage = {
              url: page.url,
              title: page.title,
              excerpt: page.excerpt,
              charCount: page.charCount,
            };
            activity.summary = `Read "${page.title}" (${page.charCount.toLocaleString()} chars)`;
            addSources([
              {
                title: page.title,
                url: page.url,
                snippet: page.excerpt,
              },
            ]);
            toolOutputForModel = `Title: ${page.title}\nURL: ${page.url}\n\nContent:\n${page.content}`;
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
        messages.push({
          role: 'tool',
          tool_name: fnName,
          content: toolOutputForModel,
        });
      }
    }
  }

  const assistantMessage: ChatMessage = {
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

interface OllamaRoundResult {
  rawContent: string;
  toolCalls: OllamaToolCall[];
  stats?: MessageStats;
}

async function streamSingleOllamaRound(params: {
  host: string;
  model: string;
  messages: OllamaWireMessage[];
  settings: AppSettings;
  includeTools: boolean;
  signal?: AbortSignal;
  onContent: (delta: string) => void;
  onThinking: (delta: string) => void;
}): Promise<OllamaRoundResult> {
  const { host, model, messages, settings, includeTools, signal, onContent, onThinking } = params;

  const payload: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    options: {
      temperature: settings.temperature,
      top_p: settings.topP,
      num_ctx: settings.numCtx,
    },
  };

  if (includeTools) {
    payload.tools = OLLAMA_TOOLS;
  }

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
          const parsed = JSON.parse(errBody) as { error?: string };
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

  if (!res.body) {
    throw new Error('Ollama returned an empty stream.');
  }

  const thinkParser = new ThinkTagStreamParser();
  const toolCalls: OllamaToolCall[] = [];
  let rawContent = '';
  let stats: MessageStats | undefined;

  for await (const chunk of readNdjsonStream<OllamaChatChunk>(res.body, signal)) {
    if (chunk.error) {
      throw new Error(chunk.error);
    }

    if (chunk.message?.thinking) {
      onThinking(chunk.message.thinking);
    }

    if (chunk.message?.content) {
      rawContent += chunk.message.content;
      const split = thinkParser.push(chunk.message.content);
      if (split.thinking) onThinking(split.thinking);
      if (split.content) onContent(split.content);
    }

    if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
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

function parseToolArgs(raw: Record<string, unknown> | string | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}
