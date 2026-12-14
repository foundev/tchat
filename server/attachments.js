import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { extractText as extractPdfText } from 'unpdf';
import mammoth from 'mammoth';
import readXlsxFile from 'read-excel-file/node';
import { htmlFragmentToMarkdown } from './htmlExtract.js';

const ATTACHMENTS_DIR = path.resolve(process.cwd(), 'data', 'attachments');
const MAX_STORED_TEXT_CHARS = 32_000;

const IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.sql',
  '.graphql',
  '.env',
  '.ini',
  '.cfg',
  '.conf',
  '.log',
  '.diff',
  '.patch',
]);

async function ensureDir() {
  await fs.mkdir(ATTACHMENTS_DIR, { recursive: true });
}

function isValidId(id) {
  return /^[0-9a-f-]{36}$/i.test(String(id || ''));
}

export function isImageFile(mimeType, fileName) {
  const lowerMime = (mimeType || '').toLowerCase();
  if (IMAGE_MIME_TYPES.has(lowerMime)) return true;
  const ext = path.extname(fileName || '').toLowerCase();
  return ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext);
}

export function rowsToMarkdownTable(rows, maxRows = 120) {
  if (!rows || rows.length === 0) return '(empty spreadsheet)';
  const sliced = rows.slice(0, maxRows);
  const colCount = Math.max(...sliced.map((r) => r.length), 1);
  const normalizeCell = (v) =>
    String(v ?? '')
      .replace(/\|/g, '\\|')
      .replace(/\r?\n/g, ' ')
      .trim();

  const header = Array.from({ length: colCount }, (_, i) =>
    normalizeCell(sliced[0]?.[i]) || `Col ${i + 1}`,
  );
  const divider = header.map(() => '---');
  const lines = [`| ${header.join(' | ')} |`, `| ${divider.join(' | ')} |`];

  for (let r = 1; r < sliced.length; r++) {
    const cells = Array.from({ length: colCount }, (_, i) => normalizeCell(sliced[r]?.[i]));
    lines.push(`| ${cells.join(' | ')} |`);
  }

  if (rows.length > maxRows) {
    lines.push('', `… (${rows.length - maxRows} additional rows omitted)`);
  }
  return lines.join('\n');
}

export function parseCsvToRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

export async function extractDocumentContent(buffer, fileName, mimeType) {
  const ext = path.extname(fileName || '').toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase();

  // PDF
  if (ext === '.pdf' || lowerMime === 'application/pdf') {
    const { totalPages, text } = await extractPdfText(new Uint8Array(buffer), {
      mergePages: false,
    });
    const pages = Array.isArray(text) ? text : [String(text || '')];
    const formatted = pages
      .map((pageText, idx) =>
        pages.length > 1 ? `--- Page ${idx + 1} ---\n${pageText.trim()}` : pageText.trim(),
      )
      .filter(Boolean)
      .join('\n\n');
    return {
      text: formatted || '(PDF contained no selectable text)',
      pageCount: totalPages,
    };
  }

  // Word (.docx)
  if (
    ext === '.docx' ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    try {
      const htmlRes = await mammoth.convertToHtml({ buffer });
      if (htmlRes.value && htmlRes.value.trim()) {
        const md = htmlFragmentToMarkdown(htmlRes.value);
        if (md) return { text: md };
      }
    } catch {
      // fall back to raw text
    }
    const raw = await mammoth.extractRawText({ buffer });
    return { text: raw.value.trim() || '(DOCX contained no readable text)' };
  }

  // Excel (.xlsx)
  if (
    ext === '.xlsx' ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    const sheets = await readXlsxFile(buffer);
    if (sheets.length === 0) return { text: '(empty workbook)' };
    const formatted = sheets
      .map((s) =>
        sheets.length > 1
          ? `### Sheet: ${s.sheet}\n\n${rowsToMarkdownTable(s.data)}`
          : rowsToMarkdownTable(s.data),
      )
      .join('\n\n');
    return { text: formatted };
  }

  // CSV / TSV
  if (ext === '.csv' || lowerMime === 'text/csv') {
    return { text: rowsToMarkdownTable(parseCsvToRows(buffer.toString('utf8'), ',')) };
  }
  if (ext === '.tsv' || lowerMime === 'text/tab-separated-values') {
    return { text: rowsToMarkdownTable(parseCsvToRows(buffer.toString('utf8'), '\t')) };
  }

  // Text / code / JSON / Markdown
  if (
    TEXT_EXTENSIONS.has(ext) ||
    lowerMime.startsWith('text/') ||
    lowerMime.includes('json') ||
    lowerMime.includes('xml') ||
    lowerMime.includes('javascript')
  ) {
    return { text: buffer.toString('utf8').trim() };
  }

  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (!sample.includes(0)) {
    return { text: buffer.toString('utf8').trim() };
  }

  throw new Error(
    `Unsupported binary file type "${ext || mimeType}". Supported formats: Images (PNG/JPG/WebP/GIF), PDF, DOCX, XLSX, CSV/TSV, Markdown, JSON, and text/code files.`,
  );
}

export async function processAndStoreAttachment({ buffer, originalName, mimeType }) {
  await ensureDir();
  const id = crypto.randomUUID();
  const safeName = path.basename(originalName || 'attachment').slice(0, 180);
  const ext = path.extname(safeName).toLowerCase().replace(/[^a-z0-9.]/g, '') || '';
  const isImage = isImageFile(mimeType, safeName);

  const storedFileName = `${id}${ext || (isImage ? '.png' : '.bin')}`;
  await fs.writeFile(path.join(ATTACHMENTS_DIR, storedFileName), buffer);

  const meta = {
    id,
    name: safeName,
    mimeType: mimeType || (isImage ? 'image/png' : 'application/octet-stream'),
    size: buffer.byteLength,
    kind: isImage ? 'image' : 'document',
    fileName: storedFileName,
  };
  await fs.writeFile(path.join(ATTACHMENTS_DIR, `${id}.json`), JSON.stringify(meta, null, 2), 'utf8');

  if (isImage) {
    return {
      id,
      name: safeName,
      mimeType: meta.mimeType,
      size: meta.size,
      kind: 'image',
      previewUrl: `/api/attachments/${id}/raw`,
    };
  }

  const extracted = await extractDocumentContent(buffer, safeName, meta.mimeType);
  const fullText = extracted.text || '';
  const truncated = fullText.length > MAX_STORED_TEXT_CHARS;
  const storedText = truncated
    ? `${fullText.slice(0, MAX_STORED_TEXT_CHARS).trim()}\n\n… [truncated]`
    : fullText;

  return {
    id,
    name: safeName,
    mimeType: meta.mimeType,
    size: meta.size,
    kind: 'document',
    extractedText: storedText,
    excerpt: storedText.replace(/\s+/g, ' ').trim().slice(0, 260),
    charCount: fullText.length,
    pageCount: extracted.pageCount,
    truncated,
  };
}

export async function getStoredAttachmentFile(id) {
  if (!isValidId(id)) return null;
  try {
    const raw = await fs.readFile(path.join(ATTACHMENTS_DIR, `${id}.json`), 'utf8');
    const meta = JSON.parse(raw);
    const filePath = path.join(ATTACHMENTS_DIR, path.basename(meta.fileName));
    await fs.access(filePath);
    return { meta, filePath };
  } catch {
    return null;
  }
}

export async function loadAttachmentImageBase64(id) {
  const found = await getStoredAttachmentFile(id);
  if (!found || found.meta.kind !== 'image') return null;
  try {
    const buf = await fs.readFile(found.filePath);
    return buf.toString('base64');
  } catch {
    return null;
  }
}
