// Zero-dependency HTML entity decoding and HTML -> GitHub Flavored Markdown extraction

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  rarr: '→',
  larr: '←',
  times: '×',
};

export function decodeHtmlEntities(str) {
  if (!str) return '';
  return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) ? safeFromCodePoint(cp) : match;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) ? safeFromCodePoint(cp) : match;
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function safeFromCodePoint(cp) {
  try {
    return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  } catch {
    return '';
  }
}

export function stripHtmlTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAttr(tagHtml, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tagHtml);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

function removeTagBlocks(html, tagNames) {
  let out = html;
  for (const tag of tagNames) {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    out = out.replace(re, ' ');
  }
  return out;
}

function extractLargestBlock(html, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  let best = '';
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[1].length > best.length) {
      best = m[1];
    }
  }
  return best;
}

function convertTableToMarkdown(tableHtml) {
  const rows = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rm;
  while ((rm = rowRe.exec(tableHtml)) !== null) {
    const cells = [];
    const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let cm;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const text = stripHtmlTags(cm[2]).replace(/\|/g, '\\|');
      cells.push(text);
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return '';

  const colCount = Math.max(...rows.map((r) => r.length), 1);
  const header = Array.from({ length: colCount }, (_, i) => rows[0][i] || `Col ${i + 1}`);
  const sep = header.map(() => '---');
  const lines = [`| ${header.join(' | ')} |`, `| ${sep.join(' | ')} |`];
  for (let i = 1; i < rows.length; i++) {
    const line = Array.from({ length: colCount }, (_, c) => rows[i][c] || '');
    lines.push(`| ${line.join(' | ')} |`);
  }
  return `\n\n${lines.join('\n')}\n\n`;
}

export function htmlFragmentToMarkdown(fragment, baseUrl = '') {
  let html = String(fragment || '');
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  html = removeTagBlocks(html, ['script', 'style', 'noscript', 'svg', 'iframe', 'template']);

  // Preserve <pre><code> blocks using placeholders
  const codeBlocks = [];
  html = html.replace(
    /<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi,
    (_, codeAttrs, inner) => {
      const cls = codeAttrs ? extractAttr(codeAttrs, 'class') : '';
      const langMatch = /(?:language|lang)-([a-zA-Z0-9_+-]+)/.exec(cls);
      const lang = langMatch ? langMatch[1] : '';
      const decoded = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/^\n+|\n+$/g, '');
      const idx = codeBlocks.push(`\n\n\`\`\`${lang}\n${decoded}\n\`\`\`\n\n`) - 1;
      return `@@CODEBLOCK_${idx}@@`;
    },
  );

  // Convert tables
  const tableBlocks = [];
  html = html.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tbl) => {
    const md = convertTableToMarkdown(tbl);
    if (!md) return '';
    const idx = tableBlocks.push(md) - 1;
    return `@@TABLEBLOCK_${idx}@@`;
  });

  // Inline code
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return text ? `\`${text.replace(/`/g, '\\`')}\`` : '';
  });

  // Links
  html = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
    const text = stripHtmlTags(inner);
    const rawHref = extractAttr(attrs, 'href').trim();
    if (!text) return '';
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return text;
    try {
      const resolved = baseUrl ? new URL(rawHref, baseUrl).toString() : rawHref;
      if (/^https?:\/\//i.test(resolved)) {
        return `[${text}](${resolved})`;
      }
    } catch {
      // ignore invalid URL
    }
    return text;
  });

  // Headings
  for (let level = 1; level <= 6; level++) {
    const hashes = '#'.repeat(level);
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi');
    html = html.replace(re, (_, inner) => {
      const text = stripHtmlTags(inner);
      return text ? `\n\n${hashes} ${text}\n\n` : '';
    });
  }

  // Blockquotes
  html = html.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const text = stripHtmlTags(inner);
    if (!text) return '';
    return `\n\n> ${text}\n\n`;
  });

  // Formatting
  html = html.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => {
    const t = inner.trim();
    return t ? `**${t}**` : '';
  });
  html = html.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => {
    const t = inner.trim();
    return t ? `*${t}*` : '';
  });

  // Lists
  html = html.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
    const t = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' '))
      .replace(/[ \t]+/g, ' ')
      .trim();
    return t ? `\n- ${t}` : '';
  });

  // Block boundaries
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');
  html = html.replace(/<\/(p|div|section|article|ul|ol|dl|dt|dd|figure|figcaption)>/gi, '\n\n');

  // Strip remaining tags & decode entities
  let md = decodeHtmlEntities(html.replace(/<[^>]+>/g, ''));

  // Normalize lines while preserving placeholders
  md = md
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore code & table blocks
  md = md.replace(/@@CODEBLOCK_(\d+)@@/g, (_, idx) => codeBlocks[Number(idx)] ?? '');
  md = md.replace(/@@TABLEBLOCK_(\d+)@@/g, (_, idx) => tableBlocks[Number(idx)] ?? '');
  return md.replace(/\n{3,}/g, '\n\n').trim();
}

export function extractHtmlToMarkdown(html, pageUrl, focus = 'markdown') {
  const raw = String(html || '');

  // Extract page title (og:title or <title>)
  const ogTitleMatch =
    /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(raw) ||
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:title["'][^>]*>/i.exec(raw);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const title =
    (ogTitleMatch && decodeHtmlEntities(ogTitleMatch[1]).trim()) ||
    (titleMatch && stripHtmlTags(titleMatch[1])) ||
    safeHostname(pageUrl);

  const authorMatch =
    /<meta\b[^>]*name=["']author["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(raw) ||
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']author["'][^>]*>/i.exec(raw);
  const byline = authorMatch ? decodeHtmlEntities(authorMatch[1]).trim() : undefined;

  // Strip noisy non-content sections first
  const cleaned = removeTagBlocks(raw, [
    'script',
    'style',
    'noscript',
    'svg',
    'iframe',
    'nav',
    'footer',
    'aside',
    'form',
  ]);

  // Prefer <article>, then <main>, then <body>
  const articleBlock = extractLargestBlock(cleaned, 'article');
  const mainBlock = extractLargestBlock(cleaned, 'main');
  const bodyBlock = extractLargestBlock(cleaned, 'body') || cleaned;
  const scope =
    articleBlock.length > 250
      ? articleBlock
      : mainBlock.length > 250
        ? mainBlock
        : bodyBlock;

  // Extract resolved public links from main content
  const links = [];
  const seen = new Set();
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let lm;
  while ((lm = linkRe.exec(scope)) !== null && links.length < 40) {
    const rawHref = extractAttr(lm[1], 'href').trim();
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) continue;
    try {
      const resolved = new URL(rawHref, pageUrl).toString();
      if (!/^https?:\/\//i.test(resolved) || seen.has(resolved)) continue;
      const text = stripHtmlTags(lm[2]);
      if (!text || text.length < 2) continue;
      seen.add(resolved);
      links.push({ text: text.slice(0, 120), url: resolved });
    } catch {
      // skip invalid URL
    }
  }

  if (focus === 'links') {
    const markdown =
      links.length > 0
        ? links.map((l, i) => `${i + 1}. [${l.text}](${l.url})`).join('\n')
        : 'No public links found on this page.';
    return { title, byline, markdown, links };
  }

  if (focus === 'tables') {
    const tables = [];
    const tableRe = /<table\b[^>]*>[\s\S]*?<\/table>/gi;
    let tm;
    while ((tm = tableRe.exec(cleaned)) !== null && tables.length < 10) {
      const md = convertTableToMarkdown(tm[0]).trim();
      if (md) tables.push(`### Table ${tables.length + 1}\n\n${md}`);
    }
    const markdown =
      tables.length > 0 ? tables.join('\n\n') : 'No HTML tables found on this page.';
    return { title, byline, markdown, links };
  }

  const markdown = htmlFragmentToMarkdown(scope, pageUrl);
  return { title, byline, markdown, links };
}

function safeHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
