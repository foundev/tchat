import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Globe,
  Loader2,
  Save,
  Search,
  Server,
  Sliders,
  X,
  XCircle,
} from 'lucide-react';
import type { AppSettings, SearchMode, SearchProvider } from '@shared/types';
import { fetchOllamaStatus, testWebSearch, updateSettings } from '../api';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSaved: (next: AppSettings) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  settings,
  onSaved,
}) => {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [connTest, setConnTest] = useState<{
    state: 'idle' | 'testing' | 'ok' | 'error';
    message?: string;
  }>({ state: 'idle' });
  const [searchTest, setSearchTest] = useState<{
    state: 'idle' | 'testing' | 'ok' | 'error';
    message?: string;
  }>({ state: 'idle' });

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setConnTest({ state: 'idle' });
      setSearchTest({ state: 'idle' });
    }
  }, [open, settings]);

  if (!open) return null;

  const handleTestOllama = async () => {
    setConnTest({ state: 'testing' });
    try {
      const status = await fetchOllamaStatus(draft.ollamaBaseUrl);
      if (status.connected) {
        setConnTest({
          state: 'ok',
          message: `Connected! Ollama v${status.version || 'unknown'}`,
        });
      } else {
        setConnTest({ state: 'error', message: status.error || 'Unable to connect' });
      }
    } catch (err) {
      setConnTest({
        state: 'error',
        message: err instanceof Error ? err.message : 'Connection failed',
      });
    }
  };

  const handleTestSearch = async () => {
    setSearchTest({ state: 'testing' });
    try {
      // Save search settings first so server tests the selected provider/keys
      const saved = await updateSettings(draft);
      onSaved(saved);
      const res = await testWebSearch('Ollama local LLM');
      setSearchTest({
        state: 'ok',
        message: `Returned ${res.results.length} results via ${res.providerUsed}`,
      });
    } catch (err) {
      setSearchTest({
        state: 'error',
        message: err instanceof Error ? err.message : 'Search failed',
      });
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const saved = await updateSettings(draft);
      onSaved(saved);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <form
        onSubmit={handleSave}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-800 text-zinc-200">
              <Sliders className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">Settings</h2>
              <p className="text-xs text-zinc-400">
                Configure Ollama host, search tools, and generation defaults
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {/* Ollama Connection */}
          <section className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <Server className="h-3.5 w-3.5" />
              <span>Ollama Connection</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.ollamaBaseUrl}
                onChange={(e) => setDraft({ ...draft, ollamaBaseUrl: e.target.value })}
                placeholder="http://127.0.0.1:11434"
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleTestOllama()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
              >
                {connTest.state === 'testing' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Test</span>
              </button>
            </div>
            {connTest.state === 'ok' && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>{connTest.message}</span>
              </div>
            )}
            {connTest.state === 'error' && (
              <div className="flex items-center gap-1.5 text-xs text-red-400">
                <XCircle className="h-3.5 w-3.5" />
                <span>{connTest.message}</span>
              </div>
            )}
          </section>

          {/* Search Tools */}
          <section className="space-y-3 border-t border-zinc-800/80 pt-5">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <Globe className="h-3.5 w-3.5" />
              <span>Search Tools</span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">Default Search Mode</label>
                <select
                  value={draft.searchMode}
                  onChange={(e) => setDraft({ ...draft, searchMode: e.target.value as SearchMode })}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="auto">Auto (Native Tools + Fallback)</option>
                  <option value="always">Always Search Web</option>
                  <option value="off">Off (Offline Local Only)</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">Search Provider</label>
                <select
                  value={draft.searchProvider}
                  onChange={(e) =>
                    setDraft({ ...draft, searchProvider: e.target.value as SearchProvider })
                  }
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="duckduckgo">DuckDuckGo (No API Key)</option>
                  <option value="wikipedia">Wikipedia (No API Key)</option>
                  <option value="searxng">SearXNG (Self-Hosted)</option>
                  <option value="brave">Brave Search (API Key)</option>
                  <option value="tavily">Tavily Search (API Key)</option>
                </select>
              </div>
            </div>

            {draft.searchProvider === 'searxng' && (
              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">SearXNG Instance URL</label>
                <input
                  type="text"
                  value={draft.searxngUrl}
                  onChange={(e) => setDraft({ ...draft, searxngUrl: e.target.value })}
                  placeholder="http://localhost:8080"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            )}

            {draft.searchProvider === 'brave' && (
              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">Brave Search API Key</label>
                <input
                  type="password"
                  value={draft.braveApiKey}
                  onChange={(e) => setDraft({ ...draft, braveApiKey: e.target.value })}
                  placeholder="BSA..."
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            )}

            {draft.searchProvider === 'tavily' && (
              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">Tavily API Key</label>
                <input
                  type="password"
                  value={draft.tavilyApiKey}
                  onChange={(e) => setDraft({ ...draft, tavilyApiKey: e.target.value })}
                  placeholder="tvly-..."
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <label className="text-xs text-zinc-400">
                  Max results: <span className="font-mono text-zinc-200">{draft.maxSearchResults}</span>
                </label>
                <input
                  type="range"
                  min={1}
                  max={10}
                  value={draft.maxSearchResults}
                  onChange={(e) => setDraft({ ...draft, maxSearchResults: Number(e.target.value) })}
                  className="accent-indigo-500"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleTestSearch()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
              >
                {searchTest.state === 'testing' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                <span>Test Search</span>
              </button>
            </div>

            {searchTest.state === 'ok' && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>{searchTest.message}</span>
              </div>
            )}
            {searchTest.state === 'error' && (
              <div className="flex items-center gap-1.5 text-xs text-red-400">
                <XCircle className="h-3.5 w-3.5" />
                <span>{searchTest.message}</span>
              </div>
            )}
          </section>

          {/* Model Parameters */}
          <section className="space-y-3 border-t border-zinc-800/80 pt-5">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Generation Defaults
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-zinc-400">System Prompt</label>
              <textarea
                rows={4}
                value={draft.systemPrompt}
                onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <div className="mb-1 flex justify-between text-xs text-zinc-400">
                  <span>Temperature</span>
                  <span className="font-mono text-zinc-200">{draft.temperature.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={draft.temperature}
                  onChange={(e) => setDraft({ ...draft, temperature: Number(e.target.value) })}
                  className="w-full accent-indigo-500"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-xs text-zinc-400">
                  <span>Top P</span>
                  <span className="font-mono text-zinc-200">{draft.topP.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={draft.topP}
                  onChange={(e) => setDraft({ ...draft, topP: Number(e.target.value) })}
                  className="w-full accent-indigo-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs text-zinc-400">Context Window</label>
                <select
                  value={draft.numCtx}
                  onChange={(e) => setDraft({ ...draft, numCtx: Number(e.target.value) })}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none"
                >
                  <option value={4096}>4,096 tokens</option>
                  <option value={8192}>8,192 tokens</option>
                  <option value={16384}>16,384 tokens</option>
                  <option value={32768}>32,768 tokens</option>
                  <option value={65536}>65,536 tokens</option>
                </select>
              </div>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-xs font-medium text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            <span>Save Settings</span>
          </button>
        </div>
      </form>
    </div>
  );
};
