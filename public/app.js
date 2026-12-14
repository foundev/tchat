import { icon } from './icons.js';
import { escapeHtml, renderMarkdown } from './markdown.js';

// Register PWA service worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

const STARTER_PROMPTS = [
  {
    title: 'Web-grounded tech lookup',
    prompt: 'Search the web for the latest Ollama release features and summarize what is new.',
  },
  {
    title: 'Compare tools with sources',
    prompt: 'Compare SQLite and DuckDB for local analytics and cite current docs.',
  },
  {
    title: 'Extract & summarize a webpage',
    prompt: 'Fetch https://ollama.com and summarize the key capabilities highlighted there.',
  },
  {
    title: 'Local coding assistant',
    prompt: 'Write a clean JavaScript async retry helper with exponential backoff and AbortSignal.',
  },
];

const state = {
  authRequired: false,
  tailscaleUser: null,
  settings: {
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    defaultModel: '',
    systemPrompt: '',
    temperature: null,
    topP: null,
    numCtx: 0,
    searchMode: 'auto',
    searchProvider: 'duckduckgo',
    maxSearchResults: 5,
    searxngUrl: '',
    braveApiKey: '',
    tavilyApiKey: '',
    extractProvider: 'local',
    jinaApiKey: '',
    firecrawlApiKey: '',
    maxExtractChars: 12000,
  },
  ollamaStatus: null,
  models: [],
  running: [],
  recommended: [],
  selectedModel: '',
  searchMode: 'auto',
  chats: [],
  activeChatId: null,
  draftMessages: [],
  chatFilter: '',
  pendingAttachments: [],
  uploading: false,
  isStreaming: false,
  streamAbort: null,
  fallbackNotice: null,
  sidebarCollapsedDesktop: false,
  sidebarOpenMobile: false,
  dropdownOpen: false,
  activeModal: null, // 'models' | 'settings' | null
  // Model manager modal state
  pullInput: '',
  pullingModel: null,
  pullProgress: null,
  pullError: null,
  pullAbort: null,
  inspectedModel: null,
  confirmDeleteModel: null,
  libraryFilter: 'tools',
  libraryQuery: '',
  libraryIncludeCloud: false,
  libraryLoading: false,
  librarySource: 'live',
  libraryModels: [],
  libraryError: null,
  libraryDebounce: null,
};

const $ = (id) => document.getElementById(id);

function formatBytes(bytes) {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return '';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatRelativeTime(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'now';
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function safeDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.authRequired) {
    showAuthScreen();
    throw new Error('Authentication required');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

async function readSse(res, onEvent, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';
      for (const chunk of chunks) {
        for (const line of chunk.split('\n')) {
          if (line.startsWith('data: ')) {
            const raw = line.slice(6).trim();
            if (!raw) continue;
            try {
              onEvent(JSON.parse(raw));
            } catch {
              // ignore malformed line
            }
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function getActiveChat() {
  return state.chats.find((c) => c.id === state.activeChatId) || null;
}

function getDisplayedMessages() {
  const chat = getActiveChat();
  return chat ? chat.messages : state.draftMessages;
}

// --- Static icon bootstrapping ---
function initStaticIcons() {
  $('sidebar-close-btn').innerHTML = icon('x', 18);
  $('new-chat-btn').innerHTML = `${icon('plus', 16)}<span>New Chat</span>`;
  $('chat-search-icon').innerHTML = icon('search', 14);
  $('menu-btn').innerHTML = icon('menu', 18);
  $('refresh-btn').innerHTML = icon('refresh', 17);
  $('header-models-btn').innerHTML = icon('hardDrive', 17);
  $('header-settings-btn').innerHTML = icon('settings', 17);
  $('attach-btn').innerHTML = `${icon('paperclip', 15)}<span>Attach</span>`;
  $('send-btn').innerHTML = icon('arrowUp', 18);
  $('drop-icon').innerHTML = icon('upload', 36);
}

// --- Auth screen ---
function showAuthScreen() {
  $('auth-screen').classList.remove('hidden');
  $('auth-token-input').focus();
}

function hideAuthScreen() {
  $('auth-screen').classList.add('hidden');
  $('auth-error').classList.add('hidden');
  $('auth-token-input').value = '';
}

// --- Sidebar & Header rendering ---
function renderSidebar() {
  const sidebar = $('sidebar');
  const backdrop = $('sidebar-backdrop');
  const isMobile = window.innerWidth <= 768;

  if (isMobile) {
    sidebar.classList.remove('collapsed');
    sidebar.classList.toggle('mobile-open', state.sidebarOpenMobile);
    backdrop.classList.toggle('hidden', !state.sidebarOpenMobile);
  } else {
    sidebar.classList.remove('mobile-open');
    backdrop.classList.add('hidden');
    sidebar.classList.toggle('collapsed', state.sidebarCollapsedDesktop);
  }

  // Ollama status pill
  const statusEl = $('ollama-status-pill');
  if (state.ollamaStatus?.connected) {
    const v = state.ollamaStatus.version ? `v${escapeHtml(state.ollamaStatus.version)}` : 'online';
    statusEl.innerHTML = `<span class="dot dot-green"></span><span>Ollama ${v}</span>`;
  } else if (state.ollamaStatus) {
    statusEl.innerHTML = `<span class="dot dot-red"></span><span>Ollama offline</span>`;
  } else {
    statusEl.innerHTML = `<span class="dot dot-muted"></span><span>Connecting…</span>`;
  }

  // Chat list
  const q = state.chatFilter.trim().toLowerCase();
  const filtered = q
    ? state.chats.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          (c.model || '').toLowerCase().includes(q) ||
          (c.messages || []).some((m) => (m.content || '').toLowerCase().includes(q)),
      )
    : state.chats;

  const listEl = $('chat-list');
  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="chat-empty-note">${q ? 'No matching chats.' : 'No conversations yet.'}</div>`;
  } else {
    listEl.innerHTML = filtered
      .map((c) => {
        const active = c.id === state.activeChatId ? 'active' : '';
        return `
          <div class="chat-item ${active}" data-chat-id="${escapeHtml(c.id)}">
            ${icon('message', 14)}
            <div class="chat-item-body">
              <div class="chat-item-title">${escapeHtml(c.title)}</div>
              <div class="chat-item-meta">
                <span class="chat-item-model">${escapeHtml(c.model || 'no model')}</span>
                <span>·</span>
                <span>${formatRelativeTime(c.updatedAt)}</span>
              </div>
            </div>
            <div class="chat-item-actions">
              <button type="button" class="icon-btn icon-btn-sm" data-rename-chat="${escapeHtml(c.id)}" title="Rename">${icon('pencil', 13)}</button>
              <button type="button" class="icon-btn icon-btn-sm danger" data-delete-chat="${escapeHtml(c.id)}" title="Delete">${icon('trash', 13)}</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Footer buttons
  const modelsBtn = $('sidebar-models-btn');
  modelsBtn.className = `sidebar-action ${state.models.length === 0 ? 'highlight' : ''}`;
  modelsBtn.innerHTML = `<span class="sidebar-action-left">${icon('hardDrive', 15)}<span>Models &amp; Pull</span></span><span class="count-pill">${state.models.length}</span>`;

  $('sidebar-settings-btn').innerHTML = `<span class="sidebar-action-left">${icon('settings', 15)}<span>Settings</span></span>`;

  const tsBadge = $('tailscale-badge');
  if (state.tailscaleUser) {
    tsBadge.classList.remove('hidden');
    tsBadge.innerHTML = `${icon('shield', 13)}<span>Tailscale: ${escapeHtml(state.tailscaleUser.login)}</span>`;
  } else {
    tsBadge.classList.add('hidden');
  }
}

function renderHeader() {
  const runningSet = new Set(state.running.map((r) => r.name));
  const pickerBtn = $('model-picker-btn');
  const dropdown = $('model-dropdown');

  if (state.models.length === 0) {
    pickerBtn.className = 'model-picker-btn cta';
    pickerBtn.innerHTML = `${icon('download', 14)}<span class="model-picker-label">Pull a model</span>`;
    dropdown.classList.add('hidden');
  } else {
    pickerBtn.className = 'model-picker-btn';
    const dotCls = runningSet.has(state.selectedModel) ? 'dot-green' : 'dot-indigo';
    pickerBtn.innerHTML = `<span class="dot ${dotCls}"></span><span class="model-picker-label">${escapeHtml(state.selectedModel || 'Select model')}</span>${icon('chevronDown', 14)}`;

    if (state.dropdownOpen) {
      dropdown.classList.remove('hidden');
      dropdown.innerHTML = `
        <div class="dropdown-list">
          ${state.models
            .map((m) => {
              const isLoaded = runningSet.has(m.name);
              const active = m.name === state.selectedModel ? 'active' : '';
              const sub = [formatBytes(m.size), m.details?.parameter_size].filter(Boolean).join(' · ');
              return `
                <button type="button" class="dropdown-item ${active}" data-select-model="${escapeHtml(m.name)}">
                  <span class="dropdown-item-name">
                    ${isLoaded ? '<span class="dot dot-green" title="Loaded in memory"></span>' : ''}
                    <span>${escapeHtml(m.name)}</span>
                  </span>
                  <span class="dropdown-item-sub">${escapeHtml(sub)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="dropdown-footer">
          <button type="button" data-open-models="1">${icon('download', 14)}<span>Pull or manage models…</span></button>
        </div>
      `;
    } else {
      dropdown.classList.add('hidden');
    }
  }

  // Search mode segmented control
  document.querySelectorAll('#search-mode-group .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.searchMode);
  });

  // Composer meta chip
  const modeLabel =
    state.searchMode === 'off'
      ? 'Offline'
      : `${state.searchMode === 'always' ? 'Always Web' : 'Auto'} · ${state.settings.searchProvider}`;
  $('search-chip').textContent = modeLabel;

  // Fallback banner
  const banner = $('fallback-banner');
  if (state.fallbackNotice) {
    banner.classList.remove('hidden');
    $('fallback-banner-text').textContent = state.fallbackNotice;
  } else {
    banner.classList.add('hidden');
  }

  updateComposerState();
}

function updateComposerState() {
  const input = $('composer-input');
  const sendBtn = $('send-btn');
  const stopBtn = $('stop-btn');

  input.disabled = state.isStreaming;
  input.placeholder =
    state.models.length === 0
      ? 'Pull an Ollama model first to start chatting…'
      : `Message ${state.selectedModel}…`;

  sendBtn.classList.toggle('hidden', state.isStreaming);
  stopBtn.classList.toggle('hidden', !state.isStreaming);
  sendBtn.disabled =
    (!input.value.trim() && state.pendingAttachments.length === 0) ||
    state.uploading ||
    !state.ollamaStatus?.connected;

  // Pending attachments strip
  const strip = $('pending-attachments');
  if (state.pendingAttachments.length === 0 && !state.uploading) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
  } else {
    strip.classList.remove('hidden');
    const chips = state.pendingAttachments
      .map((att) => {
        const thumb =
          att.kind === 'image' && att.previewUrl
            ? `<img src="${escapeHtml(att.previewUrl)}" alt="${escapeHtml(att.name)}"/>`
            : icon('fileText', 16);
        const sub =
          att.kind === 'image'
            ? formatBytes(att.size)
            : att.pageCount
              ? `${att.pageCount}p · ${(att.charCount || 0).toLocaleString()} chars`
              : `${(att.charCount || 0).toLocaleString()} chars`;
        return `
          <div class="pending-chip">
            ${thumb}
            <div>
              <div class="pending-chip-name">${escapeHtml(att.name)}</div>
              <div class="pending-chip-sub">${escapeHtml(sub)}</div>
            </div>
            <button type="button" class="icon-btn icon-btn-sm" data-remove-att="${escapeHtml(att.id)}" title="Remove">${icon('x', 13)}</button>
          </div>
        `;
      })
      .join('');
    const loading = state.uploading
      ? `<div class="pending-chip">${icon('refresh', 14, 'spin')}<span>Extracting…</span></div>`
      : '';
    strip.innerHTML = chips + loading;
  }
}

// --- Chat Canvas rendering ---
function renderToolActivityHtml(act) {
  const label =
    act.name === 'web_search'
      ? `Web search: "${act.args?.query || ''}"`
      : act.name === 'fetch_webpage'
        ? `Extract page: ${act.args?.url || ''}`
        : act.name === 'extract_webpages'
          ? `Extract ${Array.isArray(act.args?.urls) ? act.args.urls.length : 0} pages`
          : act.name === 'get_current_time'
            ? 'Check current date & time'
            : act.name;

  const statusIcon =
    act.status === 'running'
      ? icon('refresh', 14, 'spin')
      : act.name === 'web_search'
        ? icon('search', 14)
        : icon('fileText', 14);

  const meta = [
    act.summary || '',
    act.durationMs !== undefined ? `${(act.durationMs / 1000).toFixed(1)}s` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  let bodyHtml = '';
  if (act.error) {
    bodyHtml += `<div style="color:var(--red)">${escapeHtml(act.error)}</div>`;
  }
  if (Array.isArray(act.results) && act.results.length > 0) {
    bodyHtml += `<div class="tool-result-list">${act.results
      .map(
        (r) => `
          <div class="tool-result-item">
            <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.title)}</a>
            <div class="tool-result-snippet">${escapeHtml(r.snippet)}</div>
          </div>
        `,
      )
      .join('')}</div>`;
  }
  if (act.fetchedPage) {
    bodyHtml += `<div class="tool-result-list"><div class="tool-result-item"><a href="${escapeHtml(act.fetchedPage.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(act.fetchedPage.title)}</a><div class="tool-result-snippet">${escapeHtml(act.fetchedPage.excerpt)}…</div></div></div>`;
  }
  if (Array.isArray(act.extractedPages) && act.extractedPages.length > 0) {
    bodyHtml += `<div class="tool-result-list">${act.extractedPages
      .map(
        (p) => `
          <div class="tool-result-item">
            <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.title)}</a>
            <div class="tool-result-snippet">${p.error ? escapeHtml(p.error) : escapeHtml(p.excerpt)}</div>
          </div>
        `,
      )
      .join('')}</div>`;
  }

  return `
    <details class="panel">
      <summary>
        ${statusIcon}
        <span class="panel-summary-text">${escapeHtml(label)}</span>
        ${meta ? `<span class="panel-summary-meta">${escapeHtml(meta)}</span>` : ''}
      </summary>
      ${bodyHtml ? `<div class="panel-body">${bodyHtml}</div>` : ''}
    </details>
  `;
}

function renderMessageHtml(msg, idx, total) {
  const isLast = idx === total - 1;
  const isMsgStreaming = state.isStreaming && isLast && msg.role === 'assistant';

  if (msg.role === 'user') {
    const images = (msg.attachments || []).filter((a) => a.kind === 'image');
    const docs = (msg.attachments || []).filter((a) => a.kind === 'document');

    const imgHtml =
      images.length > 0
        ? `<div class="att-images">${images
            .map(
              (img) => `
                <a class="att-img-card" href="${escapeHtml(img.previewUrl)}" target="_blank" rel="noopener noreferrer">
                  <img src="${escapeHtml(img.previewUrl)}" alt="${escapeHtml(img.name)}"/>
                  <div class="att-img-name">${escapeHtml(img.name)}</div>
                </a>
              `,
            )
            .join('')}</div>`
        : '';

    const docHtml =
      docs.length > 0
        ? `<div class="att-docs">${docs
            .map((d) => {
              const meta = d.pageCount
                ? `${d.pageCount}p`
                : d.charCount
                  ? `${Math.ceil(d.charCount / 1000)}k chars`
                  : formatBytes(d.size);
              return `<button type="button" class="att-doc-pill" data-toggle-doc="${escapeHtml(msg.id)}:${escapeHtml(d.id)}">${icon('paperclip', 13)}<span>${escapeHtml(d.name)}</span><span style="color:var(--text-dim)">${escapeHtml(meta)}</span></button>`;
            })
            .join('')}</div>${docs
            .map(
              (d) =>
                `<div class="att-doc-preview hidden" id="doc-preview-${escapeHtml(msg.id)}-${escapeHtml(d.id)}">${escapeHtml((d.extractedText || '').slice(0, 3000))}</div>`,
            )
            .join('')}`
        : '';

    return `
      <div class="msg-row user" data-msg-id="${escapeHtml(msg.id)}">
        <div class="msg-user-col">
          ${imgHtml}
          ${docHtml}
          ${msg.content ? `<div class="msg-bubble-user">${escapeHtml(msg.content)}</div>` : ''}
          <div class="msg-actions">
            <button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(msg.id)}">${icon('copy', 13)}<span>Copy</span></button>
            ${
              !state.isStreaming && msg.content
                ? `<button type="button" class="msg-action-btn" data-edit-msg="${escapeHtml(msg.id)}">${icon('pencil', 13)}<span>Edit</span></button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  // Assistant message
  const isActivelyThinking = isMsgStreaming && !msg.content && Boolean(msg.thinking && msg.thinking.trim());
  const thinkingHtml =
    msg.thinking && msg.thinking.trim()
      ? `
        <details class="panel"${isActivelyThinking ? ' open' : ''}>
          <summary>
            ${isActivelyThinking ? icon('refresh', 14, 'spin') : icon('brain', 14)}
            <span class="panel-summary-text">${isActivelyThinking ? 'Thinking…' : 'Thought process'}</span>
            <span class="panel-summary-meta">${msg.thinking.trim().length.toLocaleString()} chars</span>
          </summary>
          <div class="panel-body">${escapeHtml(msg.thinking)}</div>
        </details>
      `
      : '';

  const toolsHtml = (msg.toolActivities || []).map(renderToolActivityHtml).join('');
  const anyToolRunning = (msg.toolActivities || []).some((a) => a.status === 'running');

  const contentHtml = msg.content
    ? `<div class="markdown">${renderMarkdown(msg.content)}</div>`
    : isMsgStreaming && !anyToolRunning && !isActivelyThinking
      ? `<div class="status-line">${icon('refresh', 14, 'spin')}<span>${escapeHtml(msg.statusText || `Waiting for ${msg.model || 'Ollama'}…`)}</span></div>`
      : '';

  const errorHtml = msg.error
    ? `<div class="inline-error" style="margin:0">${escapeHtml(msg.error)}</div>`
    : '';

  const sourcesHtml =
    Array.isArray(msg.sources) && msg.sources.length > 0
      ? `
        <div class="sources-wrap">
          <div class="sources-label">${icon('globe', 12)}<span>Sources (${msg.sources.length})</span></div>
          <div class="sources-grid">
            ${msg.sources
              .slice(0, 6)
              .map(
                (s, sIdx) => `
                  <a class="source-card" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
                    <div class="source-card-title">[${sIdx + 1}] ${escapeHtml(s.title)}</div>
                    <div class="source-card-domain">${escapeHtml(s.source || safeDomain(s.url))}</div>
                  </a>
                `,
              )
              .join('')}
          </div>
        </div>
      `
      : '';

  const footerHtml =
    !isMsgStreaming && (msg.content || msg.error)
      ? `
        <div class="msg-actions">
          ${msg.content ? `<button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(msg.id)}">${icon('copy', 13)}<span>Copy</span></button>` : ''}
          ${isLast && state.activeChatId ? `<button type="button" class="msg-action-btn" data-regen="1">${icon('refresh', 13)}<span>Regenerate</span></button>` : ''}
          ${
            msg.stats?.tokensPerSecond !== undefined
              ? `<span class="msg-stats">${msg.stats.tokensPerSecond} tok/s${msg.stats.evalCount ? ` · ${msg.stats.evalCount} tok` : ''}</span>`
              : ''
          }
        </div>
      `
      : '';

  return `
    <div class="msg-row assistant" data-msg-id="${escapeHtml(msg.id)}">
      <div class="msg-avatar">${icon('spark', 15)}</div>
      <div class="msg-assistant-col">
        <div class="msg-head">
          <span class="msg-model-name">${escapeHtml(msg.model || 'Assistant')}</span>
          ${isMsgStreaming ? `<span style="color:var(--accent-text)">generating…</span>` : ''}
        </div>
        ${thinkingHtml}
        ${toolsHtml}
        ${contentHtml}
        ${errorHtml}
        ${sourcesHtml}
        ${footerHtml}
      </div>
    </div>
  `;
}

function renderCanvas(scrollToBottom = false) {
  const canvas = $('chat-canvas');
  const messages = getDisplayedMessages();

  if (messages.length === 0) {
    if (state.ollamaStatus === null) {
      canvas.innerHTML = `<div class="empty-wrap"><div class="empty-icon">${icon('refresh', 22, 'spin')}</div><p>Connecting to Ollama…</p></div>`;
      return;
    }

    if (!state.ollamaStatus.connected) {
      canvas.innerHTML = `
        <div class="empty-wrap">
          <div class="empty-icon error">${icon('info', 22)}</div>
          <div>
            <h1>Cannot reach Ollama</h1>
            <p>Make sure Ollama is running at <code>${escapeHtml(state.ollamaStatus.baseUrl)}</code>, or update the host URL in Settings.</p>
            ${state.ollamaStatus.error ? `<p style="color:var(--red);font-family:var(--mono);font-size:11.5px">${escapeHtml(state.ollamaStatus.error)}</p>` : ''}
          </div>
          <div class="row-inline">
            <button type="button" class="btn btn-primary" data-retry-ollama="1">${icon('refresh', 14)}<span>Retry Connection</span></button>
            <button type="button" class="btn" data-open-settings="1">Settings</button>
          </div>
        </div>
      `;
      return;
    }

    if (state.models.length === 0) {
      canvas.innerHTML = `
        <div class="empty-wrap">
          <div class="empty-icon">${icon('download', 22)}</div>
          <div>
            <h1>Connected to Ollama ${state.ollamaStatus.version ? `v${escapeHtml(state.ollamaStatus.version)}` : ''}</h1>
            <p>No local models are installed yet. Pick a current model below or browse the live Ollama library.</p>
          </div>
          <div class="starter-grid">
            ${state.recommended
              .slice(0, 4)
              .map(
                (r) => `
                  <button type="button" class="starter-card" data-open-models="${escapeHtml(r.name)}">
                    <div class="starter-card-head"><span>${escapeHtml(r.label)}</span><span style="color:var(--text-dim);font-family:var(--mono);font-size:11px">${escapeHtml(r.size)}</span></div>
                    <div class="starter-card-tag">${escapeHtml(r.name)}</div>
                    <div class="starter-card-desc">${escapeHtml(r.description)}</div>
                  </button>
                `,
              )
              .join('')}
          </div>
          <button type="button" class="btn btn-primary" data-open-models="">${icon('download', 15)}<span>Browse Ollama Library &amp; Pull</span></button>
        </div>
      `;
      return;
    }

    canvas.innerHTML = `
      <div class="empty-wrap">
        <div class="empty-icon">${icon('spark', 22)}</div>
        <div>
          <h1>Local Ollama Chat + Search</h1>
          <p>Chat locally with <strong>${escapeHtml(state.selectedModel)}</strong>, web search (${escapeHtml(state.settings.searchProvider)}), webpage extraction, and file/image attachments.</p>
        </div>
        <div class="starter-grid">
          ${STARTER_PROMPTS.map(
            (s) => `
              <button type="button" class="starter-card" data-starter-prompt="${escapeHtml(s.prompt)}">
                <div class="starter-card-head"><span>${escapeHtml(s.title)}</span></div>
                <div class="starter-card-desc">${escapeHtml(s.prompt)}</div>
              </button>
            `,
          ).join('')}
        </div>
      </div>
    `;
    return;
  }

  canvas.innerHTML = messages.map((m, i) => renderMessageHtml(m, i, messages.length)).join('');
  if (scrollToBottom) {
    const scroll = $('chat-scroll');
    scroll.scrollTop = scroll.scrollHeight;
  }
}

// --- Modals ---
function closeModal() {
  state.activeModal = null;
  $('modal-root').classList.add('hidden');
  $('modal-root').innerHTML = '';
}

function openModelsModal(prefillTag = '') {
  state.activeModal = 'models';
  if (prefillTag) state.pullInput = prefillTag;
  renderModal();
  void loadOllamaLibrary();
}

function openSettingsModal() {
  state.activeModal = 'settings';
  renderModal();
}

async function loadOllamaLibrary() {
  state.libraryLoading = true;
  state.libraryError = null;
  if (state.activeModal === 'models') renderModal();

  try {
    const category = ['tools', 'thinking', 'vision'].includes(state.libraryFilter)
      ? state.libraryFilter
      : '';
    const sort = state.libraryFilter === 'newest' ? 'newest' : 'popular';
    const qs = new URLSearchParams();
    if (state.libraryQuery.trim()) qs.set('q', state.libraryQuery.trim());
    if (category) qs.set('category', category);
    qs.set('sort', sort);
    if (state.libraryIncludeCloud) qs.set('includeCloudOnly', 'true');

    const res = await apiJson(`/api/ollama/library?${qs.toString()}`);
    state.libraryModels = res.models || [];
    state.librarySource = res.source || 'live';
    state.libraryError = res.error || null;
  } catch (err) {
    state.libraryError = err instanceof Error ? err.message : 'Failed to load library';
  } finally {
    state.libraryLoading = false;
    if (state.activeModal === 'models') renderModal();
  }
}

function isModelInstalled(tag) {
  const names = new Set(state.models.map((m) => m.name));
  return names.has(tag) || (!tag.includes(':') && names.has(`${tag}:latest`));
}

function renderModelsModalHtml() {
  const runningSet = new Set(state.running.map((r) => r.name));
  const connected = Boolean(state.ollamaStatus?.connected);

  const progressHtml =
    state.pullingModel && state.pullProgress
      ? `
        <div class="card-box" style="margin-top:10px;border-color:rgba(99,102,241,0.4);background:var(--accent-soft)">
          <div class="row-inline" style="justify-content:space-between;font-size:12px">
            <span class="row-inline">${icon('refresh', 14, 'spin')}<strong>Pulling ${escapeHtml(state.pullingModel)}</strong></span>
            <button type="button" class="btn btn-sm" data-cancel-pull="1">Cancel</button>
          </div>
          <div class="row-inline" style="justify-content:space-between;font-size:11px;color:var(--text-2);margin-top:6px">
            <span>${escapeHtml(state.pullProgress.status || 'pulling')}</span>
            <span style="font-family:var(--mono)">${
              state.pullProgress.total && state.pullProgress.completed !== undefined
                ? `${formatBytes(state.pullProgress.completed)} / ${formatBytes(state.pullProgress.total)} (${state.pullProgress.percent ?? 0}%)`
                : state.pullProgress.percent !== undefined
                  ? `${state.pullProgress.percent}%`
                  : ''
            }</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${state.pullProgress.percent ?? 8}%"></div></div>
        </div>
      `
      : '';

  const installedHtml =
    state.models.length === 0
      ? `<div class="card-box" style="text-align:center;color:var(--text-dim);font-size:13px;border-style:dashed">No models installed yet. Pull a model above or pick one from the live Ollama library below.</div>`
      : state.models
          .map((m) => {
            const isLoaded = runningSet.has(m.name);
            const isActive = m.name === state.selectedModel;
            const sub = [
              formatBytes(m.size),
              m.details?.parameter_size,
              m.details?.quantization_level,
              m.details?.family,
            ]
              .filter(Boolean)
              .join(' · ');
            const isInspected = state.inspectedModel?.name === m.name;

            return `
              <div class="card-box">
                <div class="row-inline" style="justify-content:space-between;flex-wrap:wrap">
                  <div>
                    <div class="row-inline" style="gap:6px">
                      <span style="font-family:var(--mono);font-size:13px;font-weight:600">${escapeHtml(m.name)}</span>
                      ${isLoaded ? '<span class="badge badge-green">Loaded</span>' : ''}
                      ${isActive ? '<span class="badge badge-tools">Active</span>' : ''}
                    </div>
                    <div style="font-size:11.5px;color:var(--text-dim);margin-top:3px">${escapeHtml(sub)}</div>
                  </div>
                  <div class="row-inline" style="gap:6px">
                    <button type="button" class="btn btn-sm" data-use-model="${escapeHtml(m.name)}">Use</button>
                    <button type="button" class="icon-btn icon-btn-sm" data-inspect-model="${escapeHtml(m.name)}" title="Inspect">${icon('info', 15)}</button>
                    ${isLoaded ? `<button type="button" class="icon-btn icon-btn-sm" data-unload-model="${escapeHtml(m.name)}" title="Unload from memory">${icon('power', 15)}</button>` : ''}
                    ${
                      state.confirmDeleteModel === m.name
                        ? `<button type="button" class="btn btn-sm btn-danger" data-confirm-delete-model="${escapeHtml(m.name)}">Delete</button><button type="button" class="btn btn-sm" data-cancel-delete-model="1">Cancel</button>`
                        : `<button type="button" class="icon-btn icon-btn-sm danger" data-ask-delete-model="${escapeHtml(m.name)}" title="Delete">${icon('trash', 15)}</button>`
                    }
                  </div>
                </div>
                ${
                  isInspected
                    ? `<div style="margin-top:10px;padding:8px 10px;border-radius:9px;background:var(--bg);font-size:11.5px;color:var(--text-muted)">${
                        state.inspectedModel.loading
                          ? 'Loading details…'
                          : state.inspectedModel.error
                            ? `<span style="color:var(--red)">${escapeHtml(state.inspectedModel.error)}</span>`
                            : `${
                                Array.isArray(state.inspectedModel.data?.capabilities)
                                  ? `<div><strong>Capabilities:</strong> ${escapeHtml(state.inspectedModel.data.capabilities.join(', '))}</div>`
                                  : ''
                              }<div style="font-family:var(--mono);margin-top:4px;word-break:break-all">${escapeHtml(JSON.stringify(state.inspectedModel.data?.details || {}))}</div>`
                      }</div>`
                    : ''
                }
              </div>
            `;
          })
          .join('');

  const libraryCards = state.libraryLoading
    ? `<div style="text-align:center;padding:24px;color:var(--text-dim);font-size:12.5px">${icon('refresh', 15, 'spin')} Fetching latest models from ollama.com…</div>`
    : state.libraryModels.length === 0
      ? `<div class="card-box" style="text-align:center;color:var(--text-dim);font-size:12.5px;border-style:dashed">No matching models found.</div>`
      : `<div class="lib-grid">${state.libraryModels
          .map((item) => {
            const installed = isModelInstalled(item.name);
            const caps = [
              item.capabilities.includes('tools') ? '<span class="badge badge-tools">Tools</span>' : '',
              item.capabilities.includes('thinking') ? '<span class="badge badge-thinking">Thinking</span>' : '',
              item.capabilities.includes('vision') ? '<span class="badge badge-vision">Vision</span>' : '',
              item.isCloud
                ? `<span class="badge badge-cloud">${item.isCloudOnly ? 'Cloud' : 'Local + Cloud'}</span>`
                : '',
            ]
              .filter(Boolean)
              .join('');

            const sizes = (item.sizes || [])
              .slice(0, 6)
              .map(
                (sz) =>
                  `<button type="button" class="size-pill" ${!connected || state.pullingModel ? 'disabled' : ''} data-pull-tag="${escapeHtml(`${item.name}:${sz}`)}" title="Pull ${escapeHtml(item.name)}:${escapeHtml(sz)}">:${escapeHtml(sz)}</button>`,
              )
              .join('');

            return `
              <div class="card-box" style="display:flex;flex-direction:column;justify-content:space-between;gap:10px">
                <div>
                  <div class="row-inline" style="justify-content:space-between;align-items:flex-start">
                    <div style="min-width:0">
                      <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--text);font-family:var(--mono);font-size:13px;font-weight:600;text-decoration:none">${escapeHtml(item.name)}</a>
                      <div style="font-size:11px;color:var(--text-dim);margin-top:2px">
                        ${[item.pulls ? `${item.pulls} pulls` : '', item.updated ? `updated ${item.updated}` : ''].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    ${
                      installed
                        ? `<span class="badge badge-green">Installed</span>`
                        : `<button type="button" class="btn btn-sm" ${!connected || state.pullingModel ? 'disabled' : ''} data-pull-tag="${escapeHtml(item.name)}">${icon('download', 13)}<span>Pull</span></button>`
                    }
                  </div>
                  ${item.description ? `<p style="margin:8px 0 0;font-size:12px;color:var(--text-muted);line-height:1.45">${escapeHtml(item.description)}</p>` : ''}
                </div>
                <div style="display:flex;flex-direction:column;gap:6px">
                  ${sizes ? `<div class="row-inline" style="flex-wrap:wrap;gap:4px">${sizes}</div>` : ''}
                  ${caps ? `<div class="row-inline" style="flex-wrap:wrap;gap:5px">${caps}</div>` : ''}
                </div>
              </div>
            `;
          })
          .join('')}</div>`;

  return `
    <div class="modal">
      <div class="modal-header">
        <div>
          <div class="modal-title">Ollama Model Manager</div>
          <div class="modal-sub">${connected ? `Connected to ${escapeHtml(state.settings.ollamaBaseUrl)}` : `Disconnected (${escapeHtml(state.settings.ollamaBaseUrl)})`}</div>
        </div>
        <button type="button" class="icon-btn" data-close-modal="1">${icon('x', 18)}</button>
      </div>
      <div class="modal-body">
        <div class="card-box">
          <div class="field">
            <label for="pull-model-input">Pull any model tag from Ollama</label>
            <form id="pull-model-form" class="row-inline">
              <input id="pull-model-input" class="input" type="text" value="${escapeHtml(state.pullInput)}" placeholder="e.g. gemma4:e4b, qwen3.5:9b, bonsai-2:4b, qwen4" ${!connected || state.pullingModel ? 'disabled' : ''}/>
              <button type="submit" class="btn btn-primary" ${!connected || state.pullingModel ? 'disabled' : ''}>${icon('download', 15)}<span>Pull</span></button>
            </form>
          </div>
          ${progressHtml}
          ${state.pullError ? `<div class="inline-error" style="margin-top:10px;margin-bottom:0">${escapeHtml(state.pullError)}</div>` : ''}
        </div>

        <div>
          <div class="section-title">
            <span>Installed Locally (${state.models.length})</span>
            ${state.running.length > 0 ? `<span style="color:var(--green)">${state.running.length} loaded in memory</span>` : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:8px">${installedHtml}</div>
        </div>

        <div>
          <div class="section-title">
            <span class="row-inline">
              <span>Browse Ollama Library</span>
              <span class="badge ${state.librarySource === 'live' ? 'badge-green' : 'badge-amber'}">${state.librarySource === 'live' ? 'Live · ollama.com' : 'Offline fallback'}</span>
            </span>
            <label class="row-inline" style="font-size:11.5px;text-transform:none;font-weight:400;cursor:pointer">
              <input id="lib-cloud-toggle" type="checkbox" ${state.libraryIncludeCloud ? 'checked' : ''}/>
              <span>Include cloud-only</span>
            </label>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px">
            <input id="lib-search-input" class="input input-sm" type="search" value="${escapeHtml(state.libraryQuery)}" placeholder="Search ollama.com (e.g. gemma4, qwen, deepseek, llama)…"/>
            <div class="filter-bar">
              ${['tools', 'popular', 'newest', 'thinking', 'vision']
                .map(
                  (f) =>
                    `<button type="button" class="filter-pill ${state.libraryFilter === f ? 'active' : ''}" data-lib-filter="${f}">${f[0].toUpperCase() + f.slice(1)}</button>`,
                )
                .join('')}
            </div>
          </div>

          ${state.libraryError ? `<div style="font-size:12px;color:var(--amber);margin-bottom:8px">${escapeHtml(state.libraryError)}</div>` : ''}
          ${libraryCards}
        </div>
      </div>
    </div>
  `;
}

function renderSettingsModalHtml() {
  const s = state.settings;
  return `
    <form id="settings-form" class="modal">
      <div class="modal-header">
        <div>
          <div class="modal-title">Settings</div>
          <div class="modal-sub">Ollama host, search tools, webpage extraction, and model defaults</div>
        </div>
        <button type="button" class="icon-btn" data-close-modal="1">${icon('x', 18)}</button>
      </div>
      <div class="modal-body">
        <div>
          <div class="section-title"><span>Ollama Connection</span></div>
          <div class="row-inline">
            <input id="set-ollama-url" class="input" type="url" value="${escapeHtml(s.ollamaBaseUrl)}" placeholder="http://127.0.0.1:11434"/>
            <button type="button" class="btn" id="test-ollama-btn">Test</button>
          </div>
          <div id="test-ollama-msg" style="font-size:12px;margin-top:6px"></div>
        </div>

        <div>
          <div class="section-title"><span>Search Tools</span></div>
          <div class="field-grid">
            <div class="field">
              <label for="set-search-mode">Default Mode</label>
              <select id="set-search-mode" class="select">
                <option value="auto" ${s.searchMode === 'auto' ? 'selected' : ''}>Auto (Native Tools + Fallback)</option>
                <option value="always" ${s.searchMode === 'always' ? 'selected' : ''}>Always Search Web</option>
                <option value="off" ${s.searchMode === 'off' ? 'selected' : ''}>Off (Offline Local)</option>
              </select>
            </div>
            <div class="field">
              <label for="set-search-provider">Search Provider</label>
              <select id="set-search-provider" class="select">
                <option value="duckduckgo" ${s.searchProvider === 'duckduckgo' ? 'selected' : ''}>DuckDuckGo (No API Key)</option>
                <option value="wikipedia" ${s.searchProvider === 'wikipedia' ? 'selected' : ''}>Wikipedia (No API Key)</option>
                <option value="searxng" ${s.searchProvider === 'searxng' ? 'selected' : ''}>SearXNG (Self-Hosted)</option>
                <option value="brave" ${s.searchProvider === 'brave' ? 'selected' : ''}>Brave Search (API Key)</option>
                <option value="tavily" ${s.searchProvider === 'tavily' ? 'selected' : ''}>Tavily Search (API Key)</option>
              </select>
            </div>
          </div>
          <div class="field-grid" style="margin-top:10px">
            <div class="field">
              <label for="set-searxng-url">SearXNG URL (if selected)</label>
              <input id="set-searxng-url" class="input input-sm" type="text" value="${escapeHtml(s.searxngUrl || '')}" placeholder="http://localhost:8080"/>
            </div>
            <div class="field">
              <label for="set-brave-key">Brave API Key (if selected)</label>
              <input id="set-brave-key" class="input input-sm" type="password" value="${escapeHtml(s.braveApiKey || '')}" placeholder="BSA..."/>
            </div>
          </div>
          <div class="field-grid" style="margin-top:10px">
            <div class="field">
              <label for="set-tavily-key">Tavily API Key (search &amp; extract)</label>
              <input id="set-tavily-key" class="input input-sm" type="password" value="${escapeHtml(s.tavilyApiKey || '')}" placeholder="tvly-..."/>
            </div>
            <div class="field">
              <label for="set-max-results">Max Search Results (${s.maxSearchResults})</label>
              <input id="set-max-results" type="range" min="1" max="10" value="${s.maxSearchResults}"/>
            </div>
          </div>
          <div class="row-inline" style="margin-top:10px;justify-content:space-between">
            <div id="test-search-msg" style="font-size:12px"></div>
            <button type="button" class="btn btn-sm" id="test-search-btn">Test Search</button>
          </div>
        </div>

        <div>
          <div class="section-title"><span>Web Page Extraction</span></div>
          <div class="field-grid">
            <div class="field">
              <label for="set-extract-provider">Extractor Backend</label>
              <select id="set-extract-provider" class="select">
                <option value="local" ${s.extractProvider === 'local' ? 'selected' : ''}>Local HTML → Markdown (No Key)</option>
                <option value="jina" ${s.extractProvider === 'jina' ? 'selected' : ''}>Jina Reader (JS-rendered pages)</option>
                <option value="tavily" ${s.extractProvider === 'tavily' ? 'selected' : ''}>Tavily Extract (Uses Tavily key)</option>
                <option value="firecrawl" ${s.extractProvider === 'firecrawl' ? 'selected' : ''}>Firecrawl Scrape (API Key)</option>
              </select>
            </div>
            <div class="field">
              <label for="set-max-extract">Max Extracted Chars</label>
              <select id="set-max-extract" class="select">
                ${[6000, 12000, 20000, 32000]
                  .map(
                    (n) =>
                      `<option value="${n}" ${s.maxExtractChars === n ? 'selected' : ''}>${n.toLocaleString()} chars</option>`,
                  )
                  .join('')}
              </select>
            </div>
          </div>
          <div class="field-grid" style="margin-top:10px">
            <div class="field">
              <label for="set-jina-key">Jina API Key (optional)</label>
              <input id="set-jina-key" class="input input-sm" type="password" value="${escapeHtml(s.jinaApiKey || '')}" placeholder="jina_..."/>
            </div>
            <div class="field">
              <label for="set-firecrawl-key">Firecrawl API Key (if selected)</label>
              <input id="set-firecrawl-key" class="input input-sm" type="password" value="${escapeHtml(s.firecrawlApiKey || '')}" placeholder="fc-..."/>
            </div>
          </div>
          <div class="row-inline" style="margin-top:10px;justify-content:space-between">
            <div id="test-extract-msg" style="font-size:12px"></div>
            <button type="button" class="btn btn-sm" id="test-extract-btn">Test Extractor</button>
          </div>
        </div>

        <div>
          <div class="section-title"><span>Generation Defaults</span></div>
          <div class="field">
            <label for="set-system-prompt">System Prompt</label>
            <textarea id="set-system-prompt" class="textarea" rows="3">${escapeHtml(s.systemPrompt || '')}</textarea>
          </div>
          <div class="field-grid" style="margin-top:10px">
            <div class="field">
              <label for="set-temp">Temperature override <span style="color:var(--text-dim)">(blank = model default)</span></label>
              <input id="set-temp" class="input input-sm" type="number" min="0" max="2" step="0.05" value="${s.temperature ?? ''}" placeholder="Model default"/>
            </div>
            <div class="field">
              <label for="set-top-p">Top P override <span style="color:var(--text-dim)">(blank = model default)</span></label>
              <input id="set-top-p" class="input input-sm" type="number" min="0.05" max="1" step="0.05" value="${s.topP ?? ''}" placeholder="Model default"/>
            </div>
          </div>
          <div class="field" style="margin-top:10px">
            <label for="set-ctx">Context Window</label>
            <select id="set-ctx" class="select">
              <option value="0" ${!s.numCtx || Number(s.numCtx) === 0 ? 'selected' : ''}>Ollama Default (Auto)</option>
              ${[8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576]
                .map(
                  (n) =>
                    `<option value="${n}" ${Number(s.numCtx) === n ? 'selected' : ''}>${n.toLocaleString()} tokens</option>`,
                )
                .join('')}
            </select>
          </div>
        </div>

        ${
          state.authRequired
            ? `<div style="border-top:1px solid var(--border);padding-top:14px"><button type="button" class="btn btn-danger btn-sm" id="logout-btn">Sign Out</button></div>`
            : ''
        }
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal="1">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Settings</button>
      </div>
    </form>
  `;
}

function renderModal() {
  const root = $('modal-root');
  if (!state.activeModal) {
    root.classList.add('hidden');
    root.innerHTML = '';
    return;
  }

  root.classList.remove('hidden');
  const activeElId = document.activeElement?.id;
  const selStart = document.activeElement?.selectionStart;

  if (state.activeModal === 'models') {
    root.innerHTML = renderModelsModalHtml();
    bindModelsModalEvents();
  } else if (state.activeModal === 'settings') {
    root.innerHTML = renderSettingsModalHtml();
    bindSettingsModalEvents();
  }

  if (activeElId && $(activeElId)) {
    const el = $(activeElId);
    el.focus();
    if (typeof selStart === 'number' && typeof el.setSelectionRange === 'function') {
      try {
        el.setSelectionRange(selStart, selStart);
      } catch {
        // ignore
      }
    }
  }
}

function readSettingsFormDraft() {
  return {
    ollamaBaseUrl: $('set-ollama-url').value.trim(),
    searchMode: $('set-search-mode').value,
    searchProvider: $('set-search-provider').value,
    searxngUrl: $('set-searxng-url').value.trim(),
    braveApiKey: $('set-brave-key').value.trim(),
    tavilyApiKey: $('set-tavily-key').value.trim(),
    maxSearchResults: Number($('set-max-results').value),
    extractProvider: $('set-extract-provider').value,
    maxExtractChars: Number($('set-max-extract').value),
    jinaApiKey: $('set-jina-key').value.trim(),
    firecrawlApiKey: $('set-firecrawl-key').value.trim(),
    systemPrompt: $('set-system-prompt').value,
    temperature: $('set-temp').value.trim() === '' ? null : Number($('set-temp').value),
    topP: $('set-top-p').value.trim() === '' ? null : Number($('set-top-p').value),
    numCtx: Number($('set-ctx').value),
  };
}

function bindModelsModalEvents() {
  $('pull-model-input')?.addEventListener('input', (e) => {
    state.pullInput = e.target.value;
  });

  $('pull-model-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    void startModelPull(state.pullInput);
  });

  $('lib-search-input')?.addEventListener('input', (e) => {
    state.libraryQuery = e.target.value;
    clearTimeout(state.libraryDebounce);
    state.libraryDebounce = setTimeout(() => void loadOllamaLibrary(), 320);
  });

  $('lib-cloud-toggle')?.addEventListener('change', (e) => {
    state.libraryIncludeCloud = e.target.checked;
    void loadOllamaLibrary();
  });
}

function bindSettingsModalEvents() {
  $('settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const updated = await apiJson('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(readSettingsFormDraft()),
      });
      state.settings = updated;
      state.searchMode = updated.searchMode;
      closeModal();
      await refreshOllama();
      renderHeader();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to save settings');
    }
  });

  $('test-ollama-btn')?.addEventListener('click', async () => {
    const out = $('test-ollama-msg');
    out.style.color = 'var(--text-muted)';
    out.textContent = 'Testing…';
    try {
      const url = $('set-ollama-url').value.trim();
      const status = await apiJson(`/api/ollama/status?baseUrl=${encodeURIComponent(url)}`);
      out.style.color = status.connected ? 'var(--green)' : 'var(--red)';
      out.textContent = status.connected
        ? `Connected! Ollama v${status.version || 'unknown'}`
        : status.error || 'Cannot reach Ollama';
    } catch (err) {
      out.style.color = 'var(--red)';
      out.textContent = err instanceof Error ? err.message : 'Failed';
    }
  });

  $('test-search-btn')?.addEventListener('click', async () => {
    const out = $('test-search-msg');
    out.style.color = 'var(--text-muted)';
    out.textContent = 'Searching…';
    try {
      state.settings = await apiJson('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(readSettingsFormDraft()),
      });
      const res = await apiJson('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'Ollama local LLM' }),
      });
      out.style.color = 'var(--green)';
      out.textContent = `OK — ${res.results.length} results via ${res.providerUsed}`;
    } catch (err) {
      out.style.color = 'var(--red)';
      out.textContent = err instanceof Error ? err.message : 'Search failed';
    }
  });

  $('test-extract-btn')?.addEventListener('click', async () => {
    const out = $('test-extract-msg');
    out.style.color = 'var(--text-muted)';
    out.textContent = 'Extracting…';
    try {
      state.settings = await apiJson('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(readSettingsFormDraft()),
      });
      const res = await apiJson('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://ollama.com' }),
      });
      out.style.color = 'var(--green)';
      out.textContent = `OK — "${res.title}" (${res.charCount.toLocaleString()} chars · ${res.providerUsed})`;
    } catch (err) {
      out.style.color = 'var(--red)';
      out.textContent = err instanceof Error ? err.message : 'Extraction failed';
    }
  });

  $('logout-btn')?.addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    closeModal();
    showAuthScreen();
  });
}

// --- Core Actions ---
async function refreshOllama() {
  try {
    const [status, modelsRes] = await Promise.all([
      apiJson('/api/ollama/status'),
      fetch('/api/ollama/models').then((r) => r.json()),
    ]);
    state.ollamaStatus = status;
    state.models = modelsRes.models || [];
    state.running = modelsRes.running || [];
    state.recommended = modelsRes.recommended || [];

    if (!state.selectedModel || !state.models.some((m) => m.name === state.selectedModel)) {
      const pref = state.settings.defaultModel;
      state.selectedModel =
        pref && state.models.some((m) => m.name === pref)
          ? pref
          : state.models[0]?.name || '';
    }
  } catch {
    state.ollamaStatus = {
      connected: false,
      baseUrl: state.settings.ollamaBaseUrl,
      error: 'Unable to reach server',
    };
  }
  renderSidebar();
  renderHeader();
  if (getDisplayedMessages().length === 0) renderCanvas();
  if (state.activeModal === 'models') renderModal();
}

async function refreshChats() {
  try {
    const res = await apiJson('/api/chats');
    state.chats = res.chats || [];
    renderSidebar();
  } catch {
    // ignore
  }
}

async function startModelPull(tag) {
  const clean = String(tag || '').trim();
  if (!clean || state.pullingModel) return;
  state.pullError = null;
  state.pullingModel = clean;
  state.pullProgress = { status: 'starting pull…', percent: 4 };
  renderModal();

  const controller = new AbortController();
  state.pullAbort = controller;

  try {
    const res = await fetch('/api/ollama/models/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: clean }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Pull failed (HTTP ${res.status})`);
    }
    await readSse(
      res,
      (evt) => {
        state.pullProgress = evt;
        if (evt.error) state.pullError = evt.error;
        if (state.activeModal === 'models') renderModal();
      },
      controller.signal,
    );
    if (!controller.signal.aborted) {
      state.pullInput = '';
      await refreshOllama();
      if (!state.selectedModel) {
        selectModel(clean);
      }
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      state.pullError = err instanceof Error ? err.message : 'Model pull failed';
    }
  } finally {
    state.pullAbort = null;
    state.pullingModel = null;
    if (state.activeModal === 'models') renderModal();
  }
}

function selectModel(name) {
  state.selectedModel = name;
  state.dropdownOpen = false;
  renderHeader();
  if (getDisplayedMessages().length === 0) renderCanvas();
  apiJson('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaultModel: name }),
  })
    .then((s) => {
      state.settings = s;
    })
    .catch(() => {});
}

async function handleUploadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  state.uploading = true;
  $('upload-error').classList.add('hidden');
  updateComposerState();

  try {
    const form = new FormData();
    for (const f of files) form.append('files', f);
    const res = await apiJson('/api/attachments', { method: 'POST', body: form });
    if (Array.isArray(res.attachments) && res.attachments.length > 0) {
      state.pendingAttachments.push(...res.attachments);
    }
    if (Array.isArray(res.errors) && res.errors.length > 0) {
      const errEl = $('upload-error');
      errEl.textContent = res.errors.map((e) => `${e.file}: ${e.error}`).join(' · ');
      errEl.classList.remove('hidden');
    }
  } catch (err) {
    const errEl = $('upload-error');
    errEl.textContent = err instanceof Error ? err.message : 'Upload failed';
    errEl.classList.remove('hidden');
  } finally {
    state.uploading = false;
    $('file-input').value = '';
    updateComposerState();
  }
}

async function runChatStream({ content, attachments = [], regenerate = false, truncateFromMessageId }) {
  if (!state.selectedModel) {
    openModelsModal();
    return;
  }

  state.isStreaming = true;
  state.fallbackNotice = null;
  renderHeader();

  const tempId = `pending-${Date.now()}`;
  const assistantMsg = {
    id: tempId,
    role: 'assistant',
    content: '',
    thinking: '',
    statusText: `Sending to ${state.selectedModel}…`,
    createdAt: Date.now(),
    model: state.selectedModel,
    toolActivities: [],
    sources: [],
  };

  const activeChat = getActiveChat();
  const targetList = activeChat ? activeChat.messages : state.draftMessages;

  if (regenerate) {
    while (targetList.length > 0 && targetList[targetList.length - 1].role === 'assistant') {
      targetList.pop();
    }
    targetList.push(assistantMsg);
  } else if (truncateFromMessageId) {
    const idx = targetList.findIndex((m) => m.id === truncateFromMessageId);
    if (idx >= 0) targetList.splice(idx);
    targetList.push({
      id: `local-user-${Date.now()}`,
      role: 'user',
      content: content || '',
      createdAt: Date.now(),
    });
    targetList.push(assistantMsg);
  } else {
    targetList.push({
      id: `local-user-${Date.now()}`,
      role: 'user',
      content: content || '',
      ...(attachments.length > 0 ? { attachments } : {}),
      createdAt: Date.now(),
    });
    targetList.push(assistantMsg);
  }

  renderCanvas(true);

  const controller = new AbortController();
  state.streamAbort = controller;
  let resolvedChatId = state.activeChatId;

  // Throttle canvas redraws slightly during fast token streams (~24fps)
  let renderScheduled = false;
  const scheduleStreamRender = () => {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      renderCanvas(true);
    });
  };

  try {
    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatId: state.activeChatId || undefined,
        model: state.selectedModel,
        content,
        attachments,
        searchMode: state.searchMode,
        regenerate,
        truncateFromMessageId,
      }),
      signal: controller.signal,
    });

    if (res.status === 401) {
      showAuthScreen();
      throw new Error('Authentication required');
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Chat failed (HTTP ${res.status})`);
    }

    await readSse(
      res,
      (evt) => {
        if (evt.type === 'meta') {
          resolvedChatId = evt.chatId;
          if (evt.fallbackMode === 'search-augmented') {
            state.fallbackNotice = `${evt.model} doesn't support native tools — using automatic web search grounding.`;
            renderHeader();
          }
        } else if (evt.type === 'status') {
          assistantMsg.statusText =
            evt.elapsedSec !== undefined ? `${evt.status} (${evt.elapsedSec}s)` : evt.status;
          renderCanvas(true);
        } else if (evt.type === 'tool_start') {
          assistantMsg.statusText = '';
          assistantMsg.toolActivities.push(evt.activity);
          renderCanvas(true);
        } else if (evt.type === 'tool_end') {
          const i = assistantMsg.toolActivities.findIndex((a) => a.id === evt.activity.id);
          if (i >= 0) assistantMsg.toolActivities[i] = evt.activity;
          if (!assistantMsg.toolActivities.some((a) => a.status === 'running')) {
            assistantMsg.statusText = `Reading tool results with ${state.selectedModel}…`;
          }
          renderCanvas(true);
        } else if (evt.type === 'sources') {
          assistantMsg.sources = evt.sources;
          renderCanvas(true);
        } else if (evt.type === 'thinking') {
          assistantMsg.statusText = '';
          assistantMsg.thinking += evt.delta;
          scheduleStreamRender();
        } else if (evt.type === 'token') {
          assistantMsg.statusText = '';
          assistantMsg.content += evt.delta;
          scheduleStreamRender();
        } else if (evt.type === 'done' && evt.message) {
          Object.assign(assistantMsg, evt.message);
        } else if (evt.type === 'error') {
          assistantMsg.error = evt.error;
          renderCanvas(true);
        }
      },
      controller.signal,
    );
  } catch (err) {
    if (!controller.signal.aborted) {
      assistantMsg.error = err instanceof Error ? err.message : 'Streaming failed';
    }
  } finally {
    state.streamAbort = null;
    state.isStreaming = false;
    const localError = assistantMsg.error;
    await refreshChats();
    if (resolvedChatId) {
      state.activeChatId = resolvedChatId;
      state.draftMessages = [];
      // Ensure client-side network errors stay visible even if server couldn't persist them
      if (localError) {
        const synced = state.chats.find((c) => c.id === resolvedChatId);
        if (synced && !synced.messages.some((m) => m.error)) {
          synced.messages.push({ ...assistantMsg, statusText: '' });
        }
      }
    }
    renderSidebar();
    renderHeader();
    renderCanvas(true);
    fetch('/api/ollama/models')
      .then((r) => r.json())
      .then((d) => {
        state.running = d.running || [];
        renderHeader();
      })
      .catch(() => {});
  }
}

async function handleSend(overridePrompt) {
  const input = $('composer-input');
  const text = (overridePrompt ?? input.value).trim();
  const attachments = overridePrompt ? [] : [...state.pendingAttachments];
  if ((!text && attachments.length === 0) || state.isStreaming || state.uploading) return;

  if (!overridePrompt) {
    input.value = '';
    input.style.height = 'auto';
    state.pendingAttachments = [];
    $('upload-error').classList.add('hidden');
  }
  await runChatStream({ content: text, attachments });
}

// --- Event Wiring ---
function bindGlobalEvents() {
  // Sidebar toggle
  $('menu-btn').addEventListener('click', () => {
    if (window.innerWidth <= 768) {
      state.sidebarOpenMobile = !state.sidebarOpenMobile;
    } else {
      state.sidebarCollapsedDesktop = !state.sidebarCollapsedDesktop;
    }
    renderSidebar();
  });

  $('sidebar-close-btn').addEventListener('click', () => {
    state.sidebarOpenMobile = false;
    renderSidebar();
  });
  $('sidebar-backdrop').addEventListener('click', () => {
    state.sidebarOpenMobile = false;
    renderSidebar();
  });
  window.addEventListener('resize', () => renderSidebar());

  // New chat & search
  $('new-chat-btn').addEventListener('click', () => {
    if (state.isStreaming) state.streamAbort?.abort();
    state.activeChatId = null;
    state.draftMessages = [];
    state.fallbackNotice = null;
    state.sidebarOpenMobile = false;
    renderSidebar();
    renderHeader();
    renderCanvas();
    $('composer-input').focus();
  });

  $('chat-search-input').addEventListener('input', (e) => {
    state.chatFilter = e.target.value;
    renderSidebar();
  });

  // Sidebar chat item clicks (delegated)
  $('chat-list').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-delete-chat]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.deleteChat;
      await apiJson(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.chats = state.chats.filter((c) => c.id !== id);
      if (state.activeChatId === id) {
        state.activeChatId = null;
        state.draftMessages = [];
      }
      renderSidebar();
      renderCanvas();
      return;
    }

    const renBtn = e.target.closest('[data-rename-chat]');
    if (renBtn) {
      e.stopPropagation();
      const id = renBtn.dataset.renameChat;
      const existing = state.chats.find((c) => c.id === id);
      const next = window.prompt('Rename chat:', existing?.title || '');
      if (next && next.trim()) {
        const updated = await apiJson(`/api/chats/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: next.trim() }),
        });
        state.chats = state.chats.map((c) => (c.id === id ? updated : c));
        renderSidebar();
      }
      return;
    }

    const item = e.target.closest('[data-chat-id]');
    if (item) {
      if (state.isStreaming) state.streamAbort?.abort();
      state.activeChatId = item.dataset.chatId;
      state.draftMessages = [];
      state.fallbackNotice = null;
      state.sidebarOpenMobile = false;
      const found = getActiveChat();
      if (found?.model && state.models.some((m) => m.name === found.model)) {
        state.selectedModel = found.model;
      }
      renderSidebar();
      renderHeader();
      renderCanvas(true);
    }
  });

  // Header & sidebar buttons
  $('sidebar-models-btn').addEventListener('click', () => {
    state.sidebarOpenMobile = false;
    renderSidebar();
    openModelsModal();
  });
  $('header-models-btn').addEventListener('click', () => openModelsModal());
  $('sidebar-settings-btn').addEventListener('click', () => {
    state.sidebarOpenMobile = false;
    renderSidebar();
    openSettingsModal();
  });
  $('header-settings-btn').addEventListener('click', () => openSettingsModal());
  $('refresh-btn').addEventListener('click', () => void refreshOllama());

  // Model picker dropdown
  $('model-picker-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.models.length === 0) {
      openModelsModal();
      return;
    }
    state.dropdownOpen = !state.dropdownOpen;
    renderHeader();
  });

  $('model-dropdown').addEventListener('click', (e) => {
    const sel = e.target.closest('[data-select-model]');
    if (sel) {
      selectModel(sel.dataset.selectModel);
      return;
    }
    if (e.target.closest('[data-open-models]')) {
      state.dropdownOpen = false;
      renderHeader();
      openModelsModal();
    }
  });

  document.addEventListener('click', (e) => {
    if (state.dropdownOpen && !$('model-picker-wrap').contains(e.target)) {
      state.dropdownOpen = false;
      renderHeader();
    }
  });

  // Search mode segmented buttons
  $('search-mode-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    state.searchMode = btn.dataset.mode;
    renderHeader();
    apiJson('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ searchMode: state.searchMode }),
    })
      .then((s) => {
        state.settings = s;
      })
      .catch(() => {});
  });

  $('fallback-banner-close').addEventListener('click', () => {
    state.fallbackNotice = null;
    renderHeader();
  });

  // Composer events
  const composer = $('composer-input');
  composer.addEventListener('input', () => {
    composer.style.height = 'auto';
    composer.style.height = `${Math.min(composer.scrollHeight, 170)}px`;
    updateComposerState();
  });

  composer.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  });

  composer.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length > 0) {
      e.preventDefault();
      void handleUploadFiles(files);
    }
  });

  $('send-btn').addEventListener('click', () => void handleSend());
  $('stop-btn').addEventListener('click', () => state.streamAbort?.abort());
  $('attach-btn').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    if (e.target.files?.length) void handleUploadFiles(e.target.files);
  });

  $('pending-attachments').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove-att]');
    if (rm) {
      state.pendingAttachments = state.pendingAttachments.filter((a) => a.id !== rm.dataset.removeAtt);
      updateComposerState();
    }
  });

  // Drag-and-drop files onto main column
  let dragDepth = 0;
  const mainCol = $('main-col');
  const overlay = $('drop-overlay');
  mainCol.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    if (e.dataTransfer?.types?.includes('Files')) overlay.classList.remove('hidden');
  });
  mainCol.addEventListener('dragover', (e) => e.preventDefault());
  mainCol.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.classList.add('hidden');
  });
  mainCol.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.add('hidden');
    if (e.dataTransfer?.files?.length) void handleUploadFiles(e.dataTransfer.files);
  });

  // Chat canvas delegated actions
  $('chat-canvas').addEventListener('click', async (e) => {
    const copyCode = e.target.closest('.code-copy-btn');
    if (copyCode) {
      const code = copyCode.closest('.code-block')?.querySelector('pre code')?.textContent || '';
      await navigator.clipboard.writeText(code).catch(() => {});
      copyCode.textContent = 'Copied';
      setTimeout(() => {
        copyCode.textContent = 'Copy';
      }, 1500);
      return;
    }

    const copyMsg = e.target.closest('[data-copy-msg]');
    if (copyMsg) {
      const msg = getDisplayedMessages().find((m) => m.id === copyMsg.dataset.copyMsg);
      if (msg?.content) {
        await navigator.clipboard.writeText(msg.content).catch(() => {});
        copyMsg.querySelector('span').textContent = 'Copied';
        setTimeout(() => {
          copyMsg.querySelector('span').textContent = 'Copy';
        }, 1500);
      }
      return;
    }

    const editBtn = e.target.closest('[data-edit-msg]');
    if (editBtn) {
      const msg = getDisplayedMessages().find((m) => m.id === editBtn.dataset.editMsg);
      if (!msg) return;
      const next = window.prompt('Edit message and resend:', msg.content);
      if (next && next.trim()) {
        void runChatStream({ content: next.trim(), truncateFromMessageId: msg.id });
      }
      return;
    }

    if (e.target.closest('[data-regen]')) {
      void runChatStream({ regenerate: true });
      return;
    }

    const toggleDoc = e.target.closest('[data-toggle-doc]');
    if (toggleDoc) {
      const [msgId, docId] = toggleDoc.dataset.toggleDoc.split(':');
      const el = $(`doc-preview-${msgId}-${docId}`);
      el?.classList.toggle('hidden');
      return;
    }

    const starter = e.target.closest('[data-starter-prompt]');
    if (starter) {
      void handleSend(starter.dataset.starterPrompt);
      return;
    }

    const openModels = e.target.closest('[data-open-models]');
    if (openModels) {
      openModelsModal(openModels.dataset.openModels || '');
      return;
    }

    if (e.target.closest('[data-open-settings]')) {
      openSettingsModal();
      return;
    }

    if (e.target.closest('[data-retry-ollama]')) {
      void refreshOllama();
    }
  });

  // Modal delegated actions
  $('modal-root').addEventListener('click', async (e) => {
    if (e.target === $('modal-root') || e.target.closest('[data-close-modal]')) {
      closeModal();
      return;
    }

    const pullTag = e.target.closest('[data-pull-tag]');
    if (pullTag) {
      void startModelPull(pullTag.dataset.pullTag);
      return;
    }

    if (e.target.closest('[data-cancel-pull]')) {
      state.pullAbort?.abort();
      state.pullingModel = null;
      state.pullProgress = null;
      renderModal();
      return;
    }

    const useModel = e.target.closest('[data-use-model]');
    if (useModel) {
      selectModel(useModel.dataset.useModel);
      closeModal();
      return;
    }

    const inspectBtn = e.target.closest('[data-inspect-model]');
    if (inspectBtn) {
      const name = inspectBtn.dataset.inspectModel;
      if (state.inspectedModel?.name === name) {
        state.inspectedModel = null;
        renderModal();
        return;
      }
      state.inspectedModel = { name, loading: true };
      renderModal();
      try {
        const data = await apiJson('/api/ollama/models/show', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: name }),
        });
        state.inspectedModel = { name, loading: false, data };
      } catch (err) {
        state.inspectedModel = {
          name,
          loading: false,
          error: err instanceof Error ? err.message : 'Inspect failed',
        };
      }
      renderModal();
      return;
    }

    const unloadBtn = e.target.closest('[data-unload-model]');
    if (unloadBtn) {
      try {
        await apiJson('/api/ollama/models/unload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: unloadBtn.dataset.unloadModel }),
        });
        await refreshOllama();
      } catch (err) {
        state.pullError = err instanceof Error ? err.message : 'Unload failed';
        renderModal();
      }
      return;
    }

    const askDel = e.target.closest('[data-ask-delete-model]');
    if (askDel) {
      state.confirmDeleteModel = askDel.dataset.askDeleteModel;
      renderModal();
      return;
    }

    if (e.target.closest('[data-cancel-delete-model]')) {
      state.confirmDeleteModel = null;
      renderModal();
      return;
    }

    const confDel = e.target.closest('[data-confirm-delete-model]');
    if (confDel) {
      const name = confDel.dataset.confirmDeleteModel;
      try {
        await apiJson('/api/ollama/models/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: name }),
        });
        state.confirmDeleteModel = null;
        if (state.inspectedModel?.name === name) state.inspectedModel = null;
        await refreshOllama();
      } catch (err) {
        state.pullError = err instanceof Error ? err.message : 'Delete failed';
        renderModal();
      }
      return;
    }

    const libFilter = e.target.closest('[data-lib-filter]');
    if (libFilter) {
      state.libraryFilter = libFilter.dataset.libFilter;
      void loadOllamaLibrary();
    }
  });

  // Auth form
  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = $('auth-token-input').value.trim();
    const errEl = $('auth-error');
    errEl.classList.add('hidden');
    try {
      await apiJson('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      hideAuthScreen();
      await bootstrapApp();
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : 'Invalid token';
      errEl.classList.remove('hidden');
    }
  });

  // Escape key closes modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.activeModal) closeModal();
  });
}

async function bootstrapApp() {
  const auth = await fetch('/api/auth/status').then((r) => r.json());
  state.authRequired = Boolean(auth.authRequired);
  state.tailscaleUser = auth.tailscaleUser || null;

  if (auth.authRequired && !auth.authenticated) {
    showAuthScreen();
    return;
  }

  hideAuthScreen();
  try {
    state.settings = await apiJson('/api/settings');
    state.searchMode = state.settings.searchMode || 'auto';
  } catch {
    // ignore
  }
  await Promise.all([refreshOllama(), refreshChats()]);
  renderCanvas();
}

initStaticIcons();
bindGlobalEvents();
renderSidebar();
renderHeader();
renderCanvas();
void bootstrapApp();
