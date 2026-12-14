import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeDuckDuckGoUrl,
  isBlockedHostname,
  parseDuckDuckGoHtml,
} from './search.js';
import { extractHtmlToMarkdown } from './htmlExtract.js';
import { parseOllamaLibraryHtml, readNdjsonStream } from './ollama.js';
import {
  ThinkTagStreamParser,
  buildOllamaOptions,
  formatDocumentAttachmentsContext,
  isToolsUnsupportedError,
  shouldAutoSearchFallback,
} from './chatService.js';
import {
  extractDocumentContent,
  parseCsvToRows,
  rowsToMarkdownTable,
} from './attachments.js';
import { normalizeOllamaUrl } from './storage.js';
import { renderMarkdown } from '../public/markdown.js';

describe('search and SSRF protection', () => {
  it('decodes DuckDuckGo redirect links cleanly', () => {
    const raw = '//duckduckgo.com/l/?uddg=https%3A%2F%2Follama.com%2Flibrary&rut=abc';
    assert.equal(decodeDuckDuckGoUrl(raw), 'https://ollama.com/library');
    assert.equal(decodeDuckDuckGoUrl('https://example.com/page'), 'https://example.com/page');
  });

  it('parses organic DuckDuckGo HTML results', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Follama.com%2F">Ollama</a>
        <a class="result__snippet">Run local AI models.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://github.com/ollama/ollama">Ollama GitHub</a>
        <a class="result__snippet">Open source repository.</a>
      </div>
    `;
    const items = parseDuckDuckGoHtml(html, 5);
    assert.equal(items.length, 2);
    assert.equal(items[0].url, 'https://ollama.com/');
    assert.equal(items[0].snippet, 'Run local AI models.');
    assert.equal(items[1].source, 'github.com');
  });

  it('blocks localhost, private LANs, and Tailscale tailnet hosts', () => {
    for (const host of [
      'localhost',
      'sub.localhost',
      '127.0.0.1',
      '10.0.0.5',
      '192.168.1.10',
      '172.16.0.1',
      '169.254.169.254',
      '100.64.12.34',
      'mybox.tailnet.ts.net',
      '::1',
      'fd7a:115c:a1e0::1',
      '::ffff:127.0.0.1',
    ]) {
      assert.equal(isBlockedHostname(host), true, `Expected ${host} to be blocked`);
    }

    assert.equal(isBlockedHostname('ollama.com'), false);
    assert.equal(isBlockedHostname('8.8.8.8'), false);
  });
});

describe('zero-dependency HTML to Markdown extractor', () => {
  const sample = `
    <!doctype html>
    <html>
      <head><title>Local AI Guide</title><meta name="author" content="Ada"/></head>
      <body>
        <nav><a href="/home">Home</a></nav>
        <article>
          <h1>Running Models Locally</h1>
          <p>Ollama runs open-weight models locally with tool calling and vision.</p>
          <p>Read more at <a href="https://ollama.com/library">Ollama Library</a>.</p>
          <table>
            <thead><tr><th>Model</th><th>Capabilities</th></tr></thead>
            <tbody><tr><td>gemma4:e4b</td><td>vision, tools, thinking</td></tr></tbody>
          </table>
          <pre><code class="language-bash">ollama pull gemma4:e4b</code></pre>
        </article>
        <footer>Copyright 2026</footer>
      </body>
    </html>
  `;

  it('extracts clean Markdown with headings, tables, and code fences while stripping nav/footer', () => {
    const out = extractHtmlToMarkdown(sample, 'https://example.com/guide', 'markdown');
    assert.equal(out.title, 'Local AI Guide');
    assert.equal(out.byline, 'Ada');
    assert.match(out.markdown, /# Running Models Locally/);
    assert.match(out.markdown, /\| gemma4:e4b \| vision, tools, thinking \|/);
    assert.match(out.markdown, /```bash\nollama pull gemma4:e4b\n```/);
    assert.doesNotMatch(out.markdown, /Copyright 2026/);
  });

  it('extracts tables and links in focused modes', () => {
    const tables = extractHtmlToMarkdown(sample, 'https://example.com/guide', 'tables');
    assert.match(tables.markdown, /\| Model \| Capabilities \|/);

    const links = extractHtmlToMarkdown(sample, 'https://example.com/guide', 'links');
    assert.match(links.markdown, /\[Ollama Library\]\(https:\/\/ollama\.com\/library\)/);
  });
});

describe('Ollama library parser and NDJSON reader', () => {
  it('parses live Ollama library HTML cards', () => {
    const html = `
      <a href="/library/bonsai-2">
        <h2><span>bonsai-2</span></h2>
        <span title="Updated October 16, 2026">1mo</span>
        <span class="text-indigo-600">vision</span>
        <span class="text-indigo-600">tools</span>
        <span class="text-indigo-600">thinking</span>
        <p>Ternary vision models.</p>
        <span title="289,880 downloads">289.9K</span>
        <span class="text-blue-600">4b</span>
        <span class="text-blue-600">9b</span>
      </a>
      <a href="/library/deepseek-v4.1-flash">
        <h2><span>deepseek-v4.1-flash</span></h2>
        <span title="Updated December 11, 2026">2d</span>
        <span class="text-indigo-600">tools</span>
        <span class="text-cyan-500">cloud</span>
        <p>Cloud model.</p>
      </a>
    `;
    const models = parseOllamaLibraryHtml(html);
    assert.equal(models.length, 2);
    assert.deepEqual(models[0].capabilities, ['vision', 'tools', 'thinking']);
    assert.deepEqual(models[0].sizes, ['4b', '9b']);
    assert.equal(models[0].isCloudOnly, false);
    assert.equal(models[1].isCloudOnly, true);
  });

  it('reads chunked NDJSON streams cleanly', async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode('{"status":"pulling"}\n{"status":"down'));
        controller.enqueue(enc.encode('loading","completed":50,"total":100}\n'));
        controller.close();
      },
    });
    const out = [];
    for await (const obj of readNdjsonStream(stream)) out.push(obj);
    assert.deepEqual(out, [
      { status: 'pulling' },
      { status: 'downloading', completed: 50, total: 100 },
    ]);
  });
});

describe('ThinkTagStreamParser and chat helpers', () => {
  it('splits streamed <think> blocks across chunk boundaries', () => {
    const parser = new ThinkTagStreamParser();
    let content = '';
    let thinking = '';
    for (const chunk of ['Hello <th', 'ink>step 1\nstep 2</th', 'ink> world!']) {
      const out = parser.push(chunk);
      content += out.content;
      thinking += out.thinking;
    }
    const tail = parser.flush();
    assert.equal(thinking + tail.thinking, 'step 1\nstep 2');
    assert.equal(content + tail.content, 'Hello  world!');
  });

  it('detects unsupported tools errors and auto-search fallback heuristics', () => {
    assert.equal(isToolsUnsupportedError('model does not support tools'), true);
    assert.equal(isToolsUnsupportedError('model not found'), false);
    assert.equal(shouldAutoSearchFallback('hi'), false);
    assert.equal(shouldAutoSearchFallback('Summarize this PDF', true), false);
    assert.equal(shouldAutoSearchFallback('What is the latest Ollama release?'), true);
    assert.equal(normalizeOllamaUrl('127.0.0.1:11434/'), 'http://127.0.0.1:11434');

    const autoOpts = buildOllamaOptions({ temperature: null, topP: null, numCtx: 0 });
    assert.equal(autoOpts, undefined);
    const customOpts = buildOllamaOptions({ temperature: 0.5, topP: null, numCtx: 262144 });
    assert.deepEqual(customOpts, { temperature: 0.5, num_ctx: 262144 });
  });
});

describe('document attachments extraction', () => {
  it('parses quoted CSV into GFM Markdown table and rejects unknown binary', async () => {
    const rows = parseCsvToRows('Name,Notes\n"Alice","Likes, commas"\n');
    const md = rowsToMarkdownTable(rows);
    assert.match(md, /\| Alice \| Likes, commas \|/);

    const csvOut = await extractDocumentContent(
      Buffer.from('a,b\n1,2\n', 'utf8'),
      'data.csv',
      'text/csv',
    );
    assert.match(csvOut.text, /\| 1 \| 2 \|/);

    await assert.rejects(
      () => extractDocumentContent(Buffer.from([0, 1, 2, 3]), 'x.bin', 'application/octet-stream'),
      /Unsupported binary file type/,
    );

    const ctx = formatDocumentAttachmentsContext([
      {
        id: '1',
        name: 'notes.pdf',
        kind: 'document',
        pageCount: 2,
        charCount: 100,
        extractedText: 'Summary text.',
      },
    ]);
    assert.match(ctx, /\[Attached file: notes\.pdf \(2 pages, 100 chars\)\]/);
  });
});

describe('safe frontend Markdown renderer', () => {
  it('escapes raw HTML and blocks javascript: URLs against XSS', () => {
    const rendered = renderMarkdown(
      '# Title\n\n<script>alert(1)</script> [click](javascript:alert(1)) [ok](https://ollama.com)',
    );
    assert.doesNotMatch(rendered, /<script>/i);
    assert.match(rendered, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(rendered, /href="javascript:/i);
    assert.match(rendered, /href="https:\/\/ollama\.com"/);
  });
});
