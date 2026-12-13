import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  Download,
  Globe,
  HardDrive,
  Loader2,
  Menu,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Square,
  WifiOff,
  Wrench,
} from 'lucide-react';
import type {
  AppSettings,
  ChatMessage,
  ChatStreamEvent,
  ChatThread,
  OllamaModel,
  OllamaRunningModel,
  OllamaStatusResponse,
  RecommendedModel,
  SearchMode,
} from '@shared/types';
import {
  deleteChatThread,
  fetchChats,
  fetchModels,
  fetchOllamaStatus,
  fetchSettings,
  formatBytes,
  renameChatThread,
  streamChat,
  updateSettings,
} from './api';
import { Sidebar } from './components/Sidebar';
import { MessageItem } from './components/MessageItem';
import { ModelManagerModal } from './components/ModelManagerModal';
import { SettingsModal } from './components/SettingsModal';

const DEFAULT_CLIENT_SETTINGS: AppSettings = {
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  defaultModel: '',
  systemPrompt: '',
  temperature: 0.7,
  topP: 0.9,
  numCtx: 8192,
  searchMode: 'auto',
  searchProvider: 'duckduckgo',
  maxSearchResults: 5,
  searxngUrl: '',
  braveApiKey: '',
  tavilyApiKey: '',
};

const STARTER_PROMPTS = [
  {
    title: 'Web-grounded tech lookup',
    prompt: 'Search the web for the latest Ollama release features and summarize what is new.',
  },
  {
    title: 'Compare frameworks with sources',
    prompt: 'Compare SQLite and DuckDB for local analytics in 2026 and cite current docs.',
  },
  {
    title: 'Read & summarize a webpage',
    prompt: 'Fetch https://ollama.com and explain the main workflows Ollama highlights.',
  },
  {
    title: 'Local coding assistant',
    prompt: 'Write a clean TypeScript async retry helper with exponential backoff and AbortSignal support.',
  },
];

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_CLIENT_SETTINGS);
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatusResponse | null>(null);
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [runningModels, setRunningModels] = useState<OllamaRunningModel[]>([]);
  const [recommended, setRecommended] = useState<RecommendedModel[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('auto');

  const [chats, setChats] = useState<ChatThread[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [draftMessages, setDraftMessages] = useState<ChatMessage[]>([]);

  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [refreshingOllama, setRefreshingOllama] = useState(false);

  const [modelsModalOpen, setModelsModalOpen] = useState(false);
  const [initialPullTag, setInitialPullTag] = useState<string | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);

  const streamAbortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? null,
    [chats, activeChatId],
  );

  const displayedMessages = activeChat ? activeChat.messages : draftMessages;

  const refreshOllama = useCallback(async () => {
    setRefreshingOllama(true);
    try {
      const [status, modelsRes] = await Promise.all([fetchOllamaStatus(), fetchModels()]);
      setOllamaStatus(status);
      setModels(modelsRes.models || []);
      setRunningModels(modelsRes.running || []);
      setRecommended(modelsRes.recommended || []);

      setSelectedModel((prev) => {
        if (prev && modelsRes.models.some((m) => m.name === prev)) return prev;
        return modelsRes.models[0]?.name || '';
      });
    } catch {
      setOllamaStatus({
        connected: false,
        baseUrl: settings.ollamaBaseUrl,
        error: 'Unable to reach local server',
      });
    } finally {
      setRefreshingOllama(false);
    }
  }, [settings.ollamaBaseUrl]);

  const refreshChats = useCallback(async () => {
    try {
      const list = await fetchChats();
      setChats(list);
    } catch {
      // ignore
    }
  }, []);

  // Initial load
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [loadedSettings, loadedChats, status, modelsRes] = await Promise.all([
          fetchSettings(),
          fetchChats(),
          fetchOllamaStatus(),
          fetchModels(),
        ]);
        if (!mounted) return;
        setSettings(loadedSettings);
        setSearchMode(loadedSettings.searchMode);
        setChats(loadedChats);
        setOllamaStatus(status);
        setModels(modelsRes.models || []);
        setRunningModels(modelsRes.running || []);
        setRecommended(modelsRes.recommended || []);

        const preferred =
          loadedSettings.defaultModel &&
          modelsRes.models.some((m) => m.name === loadedSettings.defaultModel)
            ? loadedSettings.defaultModel
            : modelsRes.models[0]?.name || '';
        setSelectedModel(preferred);
      } catch {
        // handled via status state
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  // Close model dropdown when clicking outside
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Auto-scroll chat feed
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [displayedMessages.length, isStreaming, displayedMessages[displayedMessages.length - 1]?.content]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const handleSelectModel = (modelName: string) => {
    setSelectedModel(modelName);
    setModelDropdownOpen(false);
    void updateSettings({ defaultModel: modelName }).then(setSettings).catch(() => {});
  };

  const handleNewChat = () => {
    if (isStreaming) {
      streamAbortRef.current?.abort();
    }
    setActiveChatId(null);
    setDraftMessages([]);
    setFallbackNotice(null);
    textareaRef.current?.focus();
  };

  const handleSelectChat = (id: string) => {
    if (isStreaming) {
      streamAbortRef.current?.abort();
    }
    setActiveChatId(id);
    setDraftMessages([]);
    setFallbackNotice(null);
    const found = chats.find((c) => c.id === id);
    if (found?.model && models.some((m) => m.name === found.model)) {
      setSelectedModel(found.model);
    }
  };

  const handleRenameChat = async (id: string, title: string) => {
    const updated = await renameChatThread(id, title);
    setChats((prev) => prev.map((c) => (c.id === id ? updated : c)));
  };

  const handleDeleteChat = async (id: string) => {
    await deleteChatThread(id);
    setChats((prev) => prev.filter((c) => c.id !== id));
    if (activeChatId === id) {
      setActiveChatId(null);
      setDraftMessages([]);
    }
  };

  const runStreamRequest = async (opts: {
    content?: string;
    regenerate?: boolean;
    truncateFromMessageId?: string;
  }) => {
    if (!selectedModel) {
      setModelsModalOpen(true);
      return;
    }

    setIsStreaming(true);
    setFallbackNotice(null);

    const tempAssistantId = `pending-${Date.now()}`;
    setStreamingMsgId(tempAssistantId);

    const optimisticAssistant: ChatMessage = {
      id: tempAssistantId,
      role: 'assistant',
      content: '',
      thinking: '',
      createdAt: Date.now(),
      model: selectedModel,
      toolActivities: [],
      sources: [],
    };

    const currentChatId = activeChatId;

    const applyLocalMessages = (updater: (msgs: ChatMessage[]) => ChatMessage[]) => {
      if (currentChatId) {
        setChats((prev) =>
          prev.map((c) => (c.id === currentChatId ? { ...c, messages: updater(c.messages) } : c)),
        );
      } else {
        setDraftMessages(updater);
      }
    };

    if (opts.regenerate) {
      applyLocalMessages((msgs) => {
        const next = [...msgs];
        while (next.length > 0 && next[next.length - 1].role === 'assistant') {
          next.pop();
        }
        return [...next, optimisticAssistant];
      });
    } else if (opts.truncateFromMessageId && opts.content) {
      const userMsg: ChatMessage = {
        id: `local-user-${Date.now()}`,
        role: 'user',
        content: opts.content,
        createdAt: Date.now(),
      };
      applyLocalMessages((msgs) => {
        const idx = msgs.findIndex((m) => m.id === opts.truncateFromMessageId);
        const prefix = idx >= 0 ? msgs.slice(0, idx) : msgs;
        return [...prefix, userMsg, optimisticAssistant];
      });
    } else if (opts.content) {
      const userMsg: ChatMessage = {
        id: `local-user-${Date.now()}`,
        role: 'user',
        content: opts.content,
        createdAt: Date.now(),
      };
      applyLocalMessages((msgs) => [...msgs, userMsg, optimisticAssistant]);
    }

    const controller = new AbortController();
    streamAbortRef.current = controller;

    let resolvedChatId = currentChatId;
    let activeAssistantId = tempAssistantId;

    const updateAssistant = (fn: (m: ChatMessage) => ChatMessage) => {
      const mapper = (msgs: ChatMessage[]) =>
        msgs.map((m) => (m.id === activeAssistantId || m.id === tempAssistantId ? fn(m) : m));
      if (currentChatId) {
        setChats((prev) =>
          prev.map((c) => (c.id === currentChatId ? { ...c, messages: mapper(c.messages) } : c)),
        );
      } else {
        setDraftMessages(mapper);
      }
    };

    try {
      await streamChat(
        {
          chatId: currentChatId ?? undefined,
          model: selectedModel,
          content: opts.content,
          searchMode,
          regenerate: opts.regenerate,
          truncateFromMessageId: opts.truncateFromMessageId,
        },
        (event: ChatStreamEvent) => {
          if (event.type === 'meta') {
            resolvedChatId = event.chatId;
            if (event.fallbackMode === 'search-augmented') {
              setFallbackNotice(
                `${event.model} doesn't support native tool calling — using automatic web search grounding.`,
              );
            }
          } else if (event.type === 'tool_start') {
            updateAssistant((m) => ({
              ...m,
              toolActivities: [...(m.toolActivities ?? []), event.activity],
            }));
          } else if (event.type === 'tool_end') {
            updateAssistant((m) => ({
              ...m,
              toolActivities: (m.toolActivities ?? []).map((a) =>
                a.id === event.activity.id ? event.activity : a,
              ),
            }));
          } else if (event.type === 'sources') {
            updateAssistant((m) => ({ ...m, sources: event.sources }));
          } else if (event.type === 'thinking') {
            updateAssistant((m) => ({ ...m, thinking: (m.thinking ?? '') + event.delta }));
          } else if (event.type === 'token') {
            updateAssistant((m) => ({ ...m, content: m.content + event.delta }));
          } else if (event.type === 'done') {
            activeAssistantId = event.message.id;
            updateAssistant(() => event.message);
          } else if (event.type === 'error') {
            updateAssistant((m) => ({ ...m, error: event.error }));
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : 'Streaming failed';
        updateAssistant((m) => ({ ...m, error: message }));
      }
    } finally {
      streamAbortRef.current = null;
      setIsStreaming(false);
      setStreamingMsgId(null);
      await refreshChats();
      if (resolvedChatId) {
        setActiveChatId(resolvedChatId);
        setDraftMessages([]);
      }
      // Refresh running models badge quietly
      fetchModels()
        .then((res) => setRunningModels(res.running || []))
        .catch(() => {});
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || isStreaming) return;
    setInput('');
    await runStreamRequest({ content: text });
  };

  const handleStop = () => {
    streamAbortRef.current?.abort();
  };

  const handleRegenerate = () => {
    if (isStreaming || !activeChatId) return;
    void runStreamRequest({ regenerate: true });
  };

  const handleEditResend = (messageId: string, newContent: string) => {
    if (isStreaming) return;
    void runStreamRequest({
      content: newContent,
      truncateFromMessageId: messageId,
    });
  };

  const runningSet = useMemo(() => new Set(runningModels.map((r) => r.name)), [runningModels]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Sidebar */}
      <Sidebar
        open={sidebarOpen}
        chats={chats}
        activeChatId={activeChatId}
        ollamaStatus={ollamaStatus}
        installedModelCount={models.length}
        onNewChat={handleNewChat}
        onSelectChat={handleSelectChat}
        onRenameChat={handleRenameChat}
        onDeleteChat={handleDeleteChat}
        onOpenModels={() => setModelsModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onCloseMobile={() => {
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}
      />

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col bg-zinc-950">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950/90 px-4 py-2.5 backdrop-blur">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              title="Toggle sidebar"
            >
              <Menu className="h-4 w-4" />
            </button>

            {/* Model selector dropdown */}
            {models.length > 0 ? (
              <div className="relative" ref={dropdownRef}>
                <button
                  type="button"
                  onClick={() => setModelDropdownOpen((v) => !v)}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-sm font-medium text-zinc-100 transition hover:border-zinc-700 hover:bg-zinc-800/80"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      runningSet.has(selectedModel) ? 'bg-emerald-400' : 'bg-indigo-400'
                    }`}
                  />
                  <span className="max-w-[200px] truncate font-mono text-xs sm:max-w-[260px]">
                    {selectedModel || 'Select model'}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                </button>

                {modelDropdownOpen && (
                  <div className="absolute left-0 z-30 mt-1.5 w-72 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
                    <div className="max-h-64 overflow-y-auto p-1.5">
                      {models.map((m) => {
                        const isLoaded = runningSet.has(m.name);
                        const isSelected = m.name === selectedModel;
                        return (
                          <button
                            key={m.name}
                            type="button"
                            onClick={() => handleSelectModel(m.name)}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition ${
                              isSelected
                                ? 'bg-indigo-600/20 text-indigo-200'
                                : 'text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 truncate font-mono font-medium">
                                {isLoaded && (
                                  <span
                                    title="Loaded in memory"
                                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                                  />
                                )}
                                <span className="truncate">{m.name}</span>
                              </div>
                              <div className="text-[10px] text-zinc-500">
                                {formatBytes(m.size)}
                                {m.details?.parameter_size ? ` · ${m.details.parameter_size}` : ''}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <div className="border-t border-zinc-800 p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setModelDropdownOpen(false);
                          setModelsModalOpen(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-indigo-400 transition hover:bg-indigo-500/15"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Pull or manage models…</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setModelsModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Pull an Ollama model</span>
              </button>
            )}
          </div>

          {/* Right controls: Search Mode pill + Refresh + Models + Settings */}
          <div className="flex items-center gap-2">
            <div
              className="inline-flex items-center rounded-xl border border-zinc-800 bg-zinc-900 p-0.5 text-xs"
              title="Web search tool mode"
            >
              {(
                [
                  { id: 'auto', label: 'Auto Search', icon: Wrench },
                  { id: 'always', label: 'Always Web', icon: Globe },
                  { id: 'off', label: 'Offline', icon: WifiOff },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setSearchMode(id);
                    void updateSettings({ searchMode: id }).then(setSettings).catch(() => {});
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium transition ${
                    searchMode === id
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void refreshOllama()}
              disabled={refreshingOllama}
              title="Refresh Ollama models & status"
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${refreshingOllama ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => setModelsModalOpen(true)}
              title="Manage & pull Ollama models"
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <HardDrive className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              title="Settings"
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Fallback notice banner */}
        {fallbackNotice && (
          <div className="flex items-center justify-between border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-200">
            <span>{fallbackNotice}</span>
            <button
              type="button"
              onClick={() => setFallbackNotice(null)}
              className="text-amber-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Chat Canvas */}
        <main className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-3xl">
            {displayedMessages.length === 0 ? (
              <EmptyState
                ollamaStatus={ollamaStatus}
                models={models}
                recommended={recommended}
                searchProvider={settings.searchProvider}
                onRetryConnection={() => void refreshOllama()}
                onOpenModels={(tag) => {
                  setInitialPullTag(tag ?? null);
                  setModelsModalOpen(true);
                }}
                onOpenSettings={() => setSettingsModalOpen(true)}
                onPickPrompt={(prompt) => void handleSend(prompt)}
              />
            ) : (
              <div className="space-y-6 pb-4">
                {displayedMessages.map((msg, idx) => {
                  const isLast = idx === displayedMessages.length - 1;
                  const isMsgStreaming =
                    isStreaming && (msg.id === streamingMsgId || (isLast && msg.role === 'assistant'));
                  return (
                    <MessageItem
                      key={msg.id}
                      message={msg}
                      isStreaming={isMsgStreaming}
                      isLastAssistant={isLast && msg.role === 'assistant'}
                      onRegenerate={handleRegenerate}
                      onEditResend={handleEditResend}
                    />
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>
        </main>

        {/* Composer */}
        <footer className="border-t border-zinc-800/80 bg-zinc-950/95 px-4 py-3">
          <div className="mx-auto max-w-3xl">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/90 p-2 shadow-lg transition focus-within:border-indigo-500/60">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  models.length === 0
                    ? 'Pull an Ollama model first to start chatting…'
                    : `Message ${selectedModel}… (Enter to send, Shift+Enter for new line)`
                }
                disabled={isStreaming}
                className="max-h-44 w-full resize-none bg-transparent px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-60"
              />
              <div className="mt-1.5 flex items-center justify-between px-1.5">
                <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                  <span className="inline-flex items-center gap-1 rounded-md bg-zinc-950 px-2 py-0.5 text-zinc-400">
                    <Search className="h-3 w-3 text-sky-400" />
                    {searchMode === 'off'
                      ? 'Search off'
                      : `${searchMode === 'always' ? 'Always' : 'Auto'} · ${settings.searchProvider}`}
                  </span>
                  {selectedModel && (
                    <span className="hidden font-mono text-zinc-500 sm:inline">
                      {selectedModel}
                    </span>
                  )}
                </div>

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-500"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={!input.trim() || !ollamaStatus?.connected}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                    title="Send message"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </footer>
      </div>

      {/* Modals */}
      <ModelManagerModal
        open={modelsModalOpen}
        onClose={() => {
          setModelsModalOpen(false);
          setInitialPullTag(null);
        }}
        connected={Boolean(ollamaStatus?.connected)}
        baseUrl={settings.ollamaBaseUrl}
        models={models}
        running={runningModels}
        recommended={recommended}
        selectedModel={selectedModel}
        initialModelTag={initialPullTag}
        onSelectModel={handleSelectModel}
        onRefreshModels={refreshOllama}
      />

      <SettingsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        settings={settings}
        onSaved={(next) => {
          setSettings(next);
          setSearchMode(next.searchMode);
          void refreshOllama();
        }}
      />
    </div>
  );
}

interface EmptyStateProps {
  ollamaStatus: OllamaStatusResponse | null;
  models: OllamaModel[];
  recommended: RecommendedModel[];
  searchProvider: string;
  onRetryConnection: () => void;
  onOpenModels: (tag?: string) => void;
  onOpenSettings: () => void;
  onPickPrompt: (prompt: string) => void;
}

const EmptyState: React.FC<EmptyStateProps> = ({
  ollamaStatus,
  models,
  recommended,
  searchProvider,
  onRetryConnection,
  onOpenModels,
  onOpenSettings,
  onPickPrompt,
}) => {
  if (ollamaStatus === null) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-zinc-500">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
        <p className="mt-3 text-sm">Connecting to Ollama…</p>
      </div>
    );
  }

  if (!ollamaStatus.connected) {
    return (
      <div className="mx-auto mt-14 max-w-lg rounded-2xl border border-red-500/30 bg-red-500/5 p-6 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/15 text-red-400">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <h2 className="mt-3 text-base font-semibold text-zinc-100">
          Cannot reach Ollama at {ollamaStatus.baseUrl}
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
          Make sure the Ollama service is running locally (<code className="text-zinc-300">ollama serve</code>), or update the host URL in Settings.
        </p>
        {ollamaStatus.error && (
          <p className="mt-2 font-mono text-[11px] text-red-300">{ollamaStatus.error}</p>
        )}
        <div className="mt-5 flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={onRetryConnection}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry Connection
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-xl border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            Open Settings
          </button>
        </div>
      </div>
    );
  }

  if (models.length === 0) {
    return (
      <div className="mx-auto mt-10 max-w-2xl space-y-5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-400">
          <Download className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">
            Connected to Ollama{ollamaStatus.version ? ` v${ollamaStatus.version}` : ''}
          </h1>
          <p className="mt-1.5 text-sm text-zinc-400">
            No models are installed yet. Pull a local model to start chatting with web search tools.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
          {recommended.slice(0, 4).map((rec) => (
            <button
              key={rec.name}
              type="button"
              onClick={() => onOpenModels(rec.name)}
              className="group rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 transition hover:border-indigo-500/50 hover:bg-zinc-900"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-100 group-hover:text-indigo-300">
                  {rec.label}
                </span>
                <span className="font-mono text-xs text-zinc-500">{rec.size}</span>
              </div>
              <div className="mt-0.5 font-mono text-xs text-indigo-400">{rec.name}</div>
              <p className="mt-1.5 text-xs text-zinc-400">{rec.description}</p>
            </button>
          ))}
        </div>

        <div>
          <button
            type="button"
            onClick={() => onOpenModels()}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500"
          >
            <Download className="h-4 w-4" />
            <span>Open Model Manager &amp; Pull a Model</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto mt-10 max-w-2xl space-y-6">
      <div className="text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-500/30 bg-indigo-500/15 text-indigo-300">
          <Sparkles className="h-6 w-6" />
        </div>
        <h1 className="mt-3 text-xl font-semibold text-zinc-100">Local Ollama Chat + Search</h1>
        <p className="mt-1.5 text-sm text-zinc-400">
          Chat locally against your installed Ollama models with live web search ({searchProvider})
          and webpage reading tools.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {STARTER_PROMPTS.map((item) => (
          <button
            key={item.title}
            type="button"
            onClick={() => onPickPrompt(item.prompt)}
            className="group rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-3.5 text-left transition hover:border-indigo-500/40 hover:bg-zinc-900"
          >
            <div className="text-xs font-medium text-zinc-200 group-hover:text-indigo-300">
              {item.title}
            </div>
            <p className="mt-1 line-clamp-2 text-xs text-zinc-500">{item.prompt}</p>
          </button>
        ))}
      </div>
    </div>
  );
};
