import { describe, expect, it } from 'vitest';
import {
  decodeDuckDuckGoUrl,
  isBlockedHostname,
  parseDuckDuckGoHtml,
} from './search.js';
import {
  ThinkTagStreamParser,
  isToolsUnsupportedError,
  shouldAutoSearchFallback,
} from './chatService.js';
import { parseOllamaLibraryHtml, readNdjsonStream } from './ollama.js';
import { normalizeOllamaUrl } from './storage.js';

describe('search utilities', () => {
  it('decodes DuckDuckGo redirect links cleanly', () => {
    const raw = '//duckduckgo.com/l/?uddg=https%3A%2F%2Follama.com%2Flibrary&rut=abc';
    expect(decodeDuckDuckGoUrl(raw)).toBe('https://ollama.com/library');
    expect(decodeDuckDuckGoUrl('https://example.com/page')).toBe('https://example.com/page');
  });

  it('parses organic results from DuckDuckGo HTML', () => {
    const sampleHtml = `
      <div class="results">
        <div class="result">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Follama.com%2F">Ollama</a>
          <a class="result__snippet">Run large language models locally.</a>
        </div>
        <div class="result">
          <a class="result__a" href="https://github.com/ollama/ollama">Ollama GitHub</a>
          <a class="result__snippet">Get up and running with open models.</a>
        </div>
      </div>
    `;
    const items = parseDuckDuckGoHtml(sampleHtml, 5);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: 'Ollama',
      url: 'https://ollama.com/',
      snippet: 'Run large language models locally.',
      source: 'ollama.com',
    });
    expect(items[1].url).toBe('https://github.com/ollama/ollama');
  });

  it('blocks private, loopback, and link-local hosts for SSRF protection', () => {
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('sub.localhost')).toBe(true);
    expect(isBlockedHostname('127.0.0.1')).toBe(true);
    expect(isBlockedHostname('10.0.0.5')).toBe(true);
    expect(isBlockedHostname('192.168.1.10')).toBe(true);
    expect(isBlockedHostname('172.16.0.1')).toBe(true);
    expect(isBlockedHostname('169.254.169.254')).toBe(true);
    expect(isBlockedHostname('::1')).toBe(true);
    expect(isBlockedHostname('::ffff:127.0.0.1')).toBe(true);

    expect(isBlockedHostname('ollama.com')).toBe(false);
    expect(isBlockedHostname('8.8.8.8')).toBe(false);
  });
});

describe('ThinkTagStreamParser', () => {
  it('splits streamed <think> blocks even across chunk boundaries', () => {
    const parser = new ThinkTagStreamParser();
    const chunks = ['Hello <th', 'ink>step 1\nstep 2</th', 'ink> world!'];
    let content = '';
    let thinking = '';

    for (const c of chunks) {
      const out = parser.push(c);
      content += out.content;
      thinking += out.thinking;
    }
    const tail = parser.flush();
    content += tail.content;
    thinking += tail.thinking;

    expect(thinking).toBe('step 1\nstep 2');
    expect(content).toBe('Hello  world!');
  });
});

describe('chatService helpers', () => {
  it('detects Ollama unsupported-tools errors accurately', () => {
    expect(isToolsUnsupportedError('registry.ollama.ai/library/gemma3:4b does not support tools')).toBe(true);
    expect(isToolsUnsupportedError('model not found')).toBe(false);
  });

  it('skips auto-search fallback for short greetings only', () => {
    expect(shouldAutoSearchFallback('hi')).toBe(false);
    expect(shouldAutoSearchFallback('Hello!')).toBe(false);
    expect(shouldAutoSearchFallback('What is the latest Ollama release?')).toBe(true);
  });

  it('normalizes Ollama base URLs', () => {
    expect(normalizeOllamaUrl('127.0.0.1:11434/')).toBe('http://127.0.0.1:11434');
    expect(normalizeOllamaUrl('http://localhost:11434///')).toBe('http://localhost:11434');
  });
});

describe('readNdjsonStream', () => {
  it('reads chunked NDJSON payloads cleanly', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"status":"pulling"}\n{"status":"down'));
        controller.enqueue(encoder.encode('loading","completed":50,"total":100}\n'));
        controller.close();
      },
    });

    const items: Array<Record<string, unknown>> = [];
    for await (const obj of readNdjsonStream<Record<string, unknown>>(stream)) {
      items.push(obj);
    }

    expect(items).toEqual([
      { status: 'pulling' },
      { status: 'downloading', completed: 50, total: 100 },
    ]);
  });
});

describe('parseOllamaLibraryHtml', () => {
  it('parses local and cloud-only models with capabilities, sizes, and pull counts', () => {
    const sample = `
      <ul>
        <li>
          <a href="/library/bonsai-2">
            <h2><span>bonsai-2</span></h2>
            <span title="Updated October 16, 2026">1mo</span>
            <span class="text-indigo-600">vision</span>
            <span class="text-indigo-600">tools</span>
            <span class="text-indigo-600">thinking</span>
            <p>Ternary-weight vision models.</p>
            <span title="289,880 downloads">289.9K</span>
            <span class="text-blue-600">4b</span>
            <span class="text-blue-600">9b</span>
          </a>
        </li>
        <li>
          <a href="/library/deepseek-v4.1-flash">
            <h2><span>deepseek-v4.1-flash</span></h2>
            <span title="Updated December 11, 2026">2d</span>
            <span class="text-indigo-600">tools</span>
            <span class="text-cyan-500">cloud</span>
            <p>Cloud model.</p>
          </a>
        </li>
      </ul>
    `;
    const parsed = parseOllamaLibraryHtml(sample);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      name: 'bonsai-2',
      capabilities: ['vision', 'tools', 'thinking'],
      sizes: ['4b', '9b'],
      pulls: '289.9K',
      updated: '1mo',
      isCloud: false,
      isCloudOnly: false,
    });
    expect(parsed[1]).toMatchObject({
      name: 'deepseek-v4.1-flash',
      capabilities: ['tools'],
      isCloud: true,
      isCloudOnly: true,
    });
  });
});
