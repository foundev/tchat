import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  HardDrive,
  Info,
  Loader2,
  PowerOff,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  LibraryModel,
  OllamaModel,
  OllamaRunningModel,
  PullProgressEvent,
  RecommendedModel,
} from '@shared/types';
import {
  deleteModel,
  fetchOllamaLibrary,
  formatBytes,
  inspectModel,
  pullModelStream,
  unloadModel,
} from '../api';

interface ModelManagerModalProps {
  open: boolean;
  onClose: () => void;
  connected: boolean;
  baseUrl: string;
  models: OllamaModel[];
  running: OllamaRunningModel[];
  recommended: RecommendedModel[];
  selectedModel: string;
  initialModelTag?: string | null;
  onSelectModel: (model: string) => void;
  onRefreshModels: () => Promise<void>;
}

type LibraryFilter = 'tools' | 'popular' | 'newest' | 'thinking' | 'vision';

export const ModelManagerModal: React.FC<ModelManagerModalProps> = ({
  open,
  onClose,
  connected,
  baseUrl,
  models,
  running,
  selectedModel,
  initialModelTag,
  onSelectModel,
  onRefreshModels,
}) => {
  const [pullInput, setPullInput] = useState('');
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [pullProgress, setPullProgress] = useState<PullProgressEvent | null>(null);
  const [pullError, setPullError] = useState<string | null>(null);
  const [busyModel, setBusyModel] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [inspected, setInspected] = useState<{
    model: string;
    loading: boolean;
    data?: Record<string, unknown>;
    error?: string;
  } | null>(null);

  // Live Ollama Library state
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('tools');
  const [librarySearch, setLibrarySearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [includeCloudOnly, setIncludeCloudOnly] = useState(false);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [librarySource, setLibrarySource] = useState<'live' | 'fallback'>('live');
  const [libraryModels, setLibraryModels] = useState<LibraryModel[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  const pullAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open && initialModelTag) {
      setPullInput(initialModelTag);
    }
  }, [open, initialModelTag]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(librarySearch), 300);
    return () => clearTimeout(timer);
  }, [librarySearch]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const loadLibrary = async () => {
      setLibraryLoading(true);
      setLibraryError(null);
      try {
        const category =
          libraryFilter === 'tools' || libraryFilter === 'thinking' || libraryFilter === 'vision'
            ? libraryFilter
            : '';
        const sort = libraryFilter === 'newest' ? 'newest' : 'popular';
        const res = await fetchOllamaLibrary({
          query: debouncedSearch,
          category,
          sort,
          includeCloudOnly,
        });
        if (!cancelled) {
          setLibraryModels(res.models);
          setLibrarySource(res.source);
          setLibraryError(res.error ?? null);
        }
      } catch (err) {
        if (!cancelled) {
          setLibraryError(err instanceof Error ? err.message : 'Failed to load library');
        }
      } finally {
        if (!cancelled) {
          setLibraryLoading(false);
        }
      }
    };

    void loadLibrary();
    return () => {
      cancelled = true;
    };
  }, [open, libraryFilter, debouncedSearch, includeCloudOnly]);

  if (!open) return null;

  const installedNames = new Set(models.map((m) => m.name));
  const runningMap = new Map(running.map((r) => [r.name, r]));

  const isTagInstalled = (tag: string) =>
    installedNames.has(tag) || (!tag.includes(':') && installedNames.has(`${tag}:latest`));

  const startPull = async (tag: string) => {
    const clean = tag.trim();
    if (!clean || pullingModel) return;
    setPullError(null);
    setPullingModel(clean);
    setPullProgress({ status: 'starting pull…' });

    const controller = new AbortController();
    pullAbortRef.current = controller;

    try {
      await pullModelStream(
        clean,
        (evt) => {
          setPullProgress(evt);
          if (evt.error) {
            setPullError(evt.error);
          }
        },
        controller.signal,
      );

      if (!controller.signal.aborted) {
        await onRefreshModels();
        setPullInput('');
        if (!selectedModel) {
          onSelectModel(clean);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setPullError(err instanceof Error ? err.message : 'Failed to pull model');
      }
    } finally {
      pullAbortRef.current = null;
      setPullingModel(null);
    }
  };

  const cancelPull = () => {
    pullAbortRef.current?.abort();
    setPullingModel(null);
    setPullProgress(null);
  };

  const handleDelete = async (name: string) => {
    setBusyModel(name);
    try {
      await deleteModel(name);
      setConfirmDelete(null);
      if (inspected?.model === name) setInspected(null);
      await onRefreshModels();
    } catch (err) {
      setPullError(err instanceof Error ? err.message : 'Failed to delete model');
    } finally {
      setBusyModel(null);
    }
  };

  const handleUnload = async (name: string) => {
    setBusyModel(name);
    try {
      await unloadModel(name);
      await onRefreshModels();
    } catch (err) {
      setPullError(err instanceof Error ? err.message : 'Failed to unload model');
    } finally {
      setBusyModel(null);
    }
  };

  const handleInspect = async (name: string) => {
    if (inspected?.model === name) {
      setInspected(null);
      return;
    }
    setInspected({ model: name, loading: true });
    try {
      const data = await inspectModel(name);
      setInspected({ model: name, loading: false, data });
    } catch (err) {
      setInspected({
        model: name,
        loading: false,
        error: err instanceof Error ? err.message : 'Inspect failed',
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">Ollama Model Manager</h2>
              <p className="text-xs text-zinc-400">
                {connected ? `Connected to ${baseUrl}` : `Disconnected (${baseUrl})`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onRefreshModels()}
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              title="Refresh installed models"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {/* Pull bar */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <label className="mb-2 block text-xs font-medium text-zinc-300">
              Pull any model tag from the Ollama library
            </label>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void startPull(pullInput);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={pullInput}
                onChange={(e) => setPullInput(e.target.value)}
                placeholder="e.g. gemma4:e4b, qwen3.5:9b, bonsai-2:4b, qwen4, inkling-2-mini"
                disabled={!connected || Boolean(pullingModel)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!connected || !pullInput.trim() || Boolean(pullingModel)}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pullingModel ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                <span>Pull</span>
              </button>
            </form>

            {/* Active Pull Progress */}
            {pullingModel && pullProgress && (
              <div className="mt-3 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-medium text-indigo-200">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                    <span>Pulling {pullingModel}</span>
                  </div>
                  <button
                    type="button"
                    onClick={cancelPull}
                    className="rounded-md px-2 py-0.5 text-zinc-300 hover:bg-zinc-800 hover:text-white"
                  >
                    Cancel
                  </button>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-zinc-300">
                  <span className="truncate">{pullProgress.status}</span>
                  <span className="shrink-0 font-mono">
                    {pullProgress.completed !== undefined && pullProgress.total
                      ? `${formatBytes(pullProgress.completed)} / ${formatBytes(pullProgress.total)} (${pullProgress.percent ?? 0}%)`
                      : pullProgress.percent !== undefined
                        ? `${pullProgress.percent}%`
                        : ''}
                  </span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-zinc-900">
                  <div
                    className="h-full rounded-full bg-indigo-500 transition-all duration-200"
                    style={{ width: `${pullProgress.percent ?? 8}%` }}
                  />
                </div>
              </div>
            )}

            {pullError && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{pullError}</span>
              </div>
            )}
          </div>

          {/* Installed Models */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Installed Locally ({models.length})
              </h3>
              {running.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                  <Cpu className="h-3.5 w-3.5" />
                  {running.length} loaded in memory
                </span>
              )}
            </div>

            {models.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-5 text-center text-sm text-zinc-500">
                No models installed in Ollama yet. Pull any tag above or browse the live Ollama
                library below.
              </div>
            ) : (
              <div className="space-y-2">
                {models.map((m) => {
                  const isRunning = runningMap.has(m.name);
                  const isSelected = selectedModel === m.name;
                  const isBusy = busyModel === m.name;

                  return (
                    <div
                      key={m.name}
                      className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-mono text-sm font-medium text-zinc-100">
                              {m.name}
                            </span>
                            {isRunning && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                Loaded
                              </span>
                            )}
                            {isSelected && (
                              <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                                Active
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                            <span>{formatBytes(m.size)}</span>
                            {m.details?.parameter_size && <span>· {m.details.parameter_size}</span>}
                            {m.details?.quantization_level && (
                              <span>· {m.details.quantization_level}</span>
                            )}
                            {m.details?.family && <span>· {m.details.family}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectModel(m.name);
                              onClose();
                            }}
                            className="rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-indigo-600 hover:text-white"
                          >
                            Use
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleInspect(m.name)}
                            title="Inspect model info"
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          >
                            <Info className="h-4 w-4" />
                          </button>
                          {isRunning && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleUnload(m.name)}
                              title="Unload from memory"
                              className="rounded-lg p-1.5 text-amber-400 hover:bg-zinc-800 disabled:opacity-50"
                            >
                              <PowerOff className="h-4 w-4" />
                            </button>
                          )}
                          {confirmDelete === m.name ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDelete(m.name)}
                                className="rounded-lg bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-500"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelete(null)}
                                className="rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDelete(m.name)}
                              title="Delete model"
                              className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-400 disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {inspected?.model === m.name && (
                        <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400">
                          {inspected.loading ? (
                            <div className="inline-flex items-center gap-2">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading model details…
                            </div>
                          ) : inspected.error ? (
                            <div className="text-red-400">{inspected.error}</div>
                          ) : (
                            <div className="space-y-1.5">
                              {Array.isArray(inspected.data?.capabilities) && (
                                <div>
                                  <span className="text-zinc-500">Capabilities: </span>
                                  <span className="text-zinc-200">
                                    {(inspected.data.capabilities as string[]).join(', ')}
                                  </span>
                                </div>
                              )}
                              {Boolean(inspected.data?.details) && (
                                <div className="font-mono text-[11px] text-zinc-300">
                                  {JSON.stringify(inspected.data?.details)}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Live Ollama Library Browser */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Browse Ollama Library
                </h3>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    librarySource === 'live'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {librarySource === 'live' ? 'Live · ollama.com' : 'Offline fallback'}
                </span>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200">
                <input
                  type="checkbox"
                  checked={includeCloudOnly}
                  onChange={(e) => setIncludeCloudOnly(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>Include cloud-only</span>
              </label>
            </div>

            {/* Search + Filters */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={librarySearch}
                  onChange={(e) => setLibrarySearch(e.target.value)}
                  placeholder="Search ollama.com (e.g. gemma4, qwen, deepseek, llama)…"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900/80 py-1.5 pr-7 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
                {librarySearch && (
                  <button
                    type="button"
                    onClick={() => setLibrarySearch('')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'tools', label: 'Tools' },
                    { id: 'popular', label: 'Popular' },
                    { id: 'newest', label: 'Newest' },
                    { id: 'thinking', label: 'Thinking' },
                    { id: 'vision', label: 'Vision' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setLibraryFilter(f.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      libraryFilter === f.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {libraryError && (
              <div className="text-xs text-amber-300">
                Couldn&apos;t reach ollama.com ({libraryError}); showing local fallback catalog.
              </div>
            )}

            {libraryLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                <span>Fetching latest models from ollama.com…</span>
              </div>
            ) : libraryModels.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-8 text-center text-xs text-zinc-500">
                No matching models found. Try another search term or pull a custom tag above.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {libraryModels.map((item) => {
                  const alreadyInstalled = isTagInstalled(item.name);
                  const isPullingThis = pullingModel === item.name;

                  return (
                    <div
                      key={item.name}
                      className="flex flex-col justify-between rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-3.5"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 truncate font-mono text-sm font-medium text-zinc-100 hover:text-indigo-300"
                              >
                                <span className="truncate">{item.name}</span>
                                <ExternalLink className="h-3 w-3 shrink-0 text-zinc-500" />
                              </a>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                              {item.pulls && <span>{item.pulls} pulls</span>}
                              {item.updated && (
                                <span title={item.updatedTitle}>· updated {item.updated}</span>
                              )}
                            </div>
                          </div>

                          {alreadyInstalled ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-400">
                              <Check className="h-3.5 w-3.5" />
                              Installed
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={!connected || Boolean(pullingModel)}
                              onClick={() => void startPull(item.name)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 transition hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {isPullingThis ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5" />
                              )}
                              <span>Pull</span>
                            </button>
                          )}
                        </div>

                        {item.description && (
                          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-zinc-400">
                            {item.description}
                          </p>
                        )}
                      </div>

                      <div className="mt-3 space-y-2">
                        {/* Clickable parameter size tags */}
                        {item.sizes.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1">
                            {item.sizes.slice(0, 6).map((sz) => {
                              const fullTag = `${item.name}:${sz}`;
                              const szInstalled = isTagInstalled(fullTag);
                              return (
                                <button
                                  key={sz}
                                  type="button"
                                  disabled={!connected || Boolean(pullingModel)}
                                  onClick={() => void startPull(fullTag)}
                                  title={`Pull ${fullTag}`}
                                  className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] transition disabled:opacity-50 ${
                                    szInstalled
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-zinc-800/90 text-zinc-300 hover:bg-indigo-600 hover:text-white'
                                  }`}
                                >
                                  :{sz}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Capabilities */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.capabilities.includes('tools') && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                              <Wrench className="h-3 w-3" />
                              Tools
                            </span>
                          )}
                          {item.capabilities.includes('thinking') && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-purple-500/15 px-2 py-0.5 text-[10px] font-medium text-purple-300">
                              <Brain className="h-3 w-3" />
                              Thinking
                            </span>
                          )}
                          {item.capabilities.includes('vision') && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-teal-500/15 px-2 py-0.5 text-[10px] font-medium text-teal-300">
                              <Eye className="h-3 w-3" />
                              Vision
                            </span>
                          )}
                          {item.isCloud && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-cyan-500/15 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                              <Cloud className="h-3 w-3" />
                              {item.isCloudOnly ? 'Cloud' : 'Local + Cloud'}
                            </span>
                          )}
                          {item.capabilities.length === 0 && !item.isCloud && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-400">
                              <Sparkles className="h-3 w-3" />
                              Local
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
