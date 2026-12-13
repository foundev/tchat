import React, { useMemo, useState } from 'react';
import {
  Check,
  HardDrive,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Settings,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatThread, OllamaStatusResponse } from '@shared/types';

interface SidebarProps {
  open: boolean;
  chats: ChatThread[];
  activeChatId: string | null;
  ollamaStatus: OllamaStatusResponse | null;
  installedModelCount: number;
  onNewChat: () => void;
  onSelectChat: (id: string) => void;
  onRenameChat: (id: string, title: string) => Promise<void>;
  onDeleteChat: (id: string) => Promise<void>;
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onCloseMobile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  chats,
  activeChatId,
  ollamaStatus,
  installedModelCount,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onOpenModels,
  onOpenSettings,
  onCloseMobile,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const filteredChats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter((chat) => {
      if (chat.title.toLowerCase().includes(q)) return true;
      if (chat.model.toLowerCase().includes(q)) return true;
      return chat.messages.some((m) => m.content.toLowerCase().includes(q));
    });
  }, [chats, searchQuery]);

  if (!open) return null;

  const commitRename = async (id: string) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (trimmed) {
      await onRenameChat(id, trimmed);
    }
  };

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950">
      {/* Brand + Ollama Status */}
      <div className="flex items-center justify-between border-b border-zinc-800/70 px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
            <Terminal className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-zinc-100">tchat</div>
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  ollamaStatus?.connected ? 'bg-emerald-400' : 'bg-red-400'
                }`}
              />
              <span>
                {ollamaStatus?.connected
                  ? `Ollama ${ollamaStatus.version ? `v${ollamaStatus.version}` : 'online'}`
                  : 'Ollama offline'}
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 md:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* New Chat + Search */}
      <div className="space-y-2.5 p-3">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500"
        >
          <Plus className="h-4 w-4" />
          <span>New Chat</span>
        </button>

        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats & messages…"
            className="w-full rounded-xl border border-zinc-800/90 bg-zinc-900/80 py-1.5 pr-7 pl-8 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-indigo-500/60 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Chat list */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {filteredChats.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-zinc-500">
            {searchQuery ? 'No matching conversations.' : 'No conversations yet.'}
          </div>
        ) : (
          <div className="space-y-1">
            {filteredChats.map((chat) => {
              const isActive = chat.id === activeChatId;
              const isRenaming = renamingId === chat.id;

              return (
                <div
                  key={chat.id}
                  onClick={() => {
                    if (!isRenaming) {
                      onSelectChat(chat.id);
                      onCloseMobile();
                    }
                  }}
                  className={`group flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-xs transition ${
                    isActive
                      ? 'bg-zinc-800/90 text-zinc-100'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <div className="min-w-0 flex-1">
                    {isRenaming ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void commitRename(chat.id);
                        }}
                        className="flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          autoFocus
                          onBlur={() => void commitRename(chat.id)}
                          className="w-full rounded bg-zinc-950 px-1.5 py-0.5 text-xs text-zinc-100 outline-none ring-1 ring-indigo-500"
                        />
                        <button
                          type="submit"
                          className="text-emerald-400 hover:text-emerald-300"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <div className="truncate font-medium">{chat.title}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-500">
                          <span className="truncate font-mono">{chat.model || 'no model'}</span>
                          <span>·</span>
                          <span className="shrink-0">{formatRelativeTime(chat.updatedAt)}</span>
                        </div>
                      </>
                    )}
                  </div>

                  {!isRenaming && (
                    <div
                      className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(chat.id);
                          setRenameDraft(chat.title);
                        }}
                        title="Rename chat"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeleteChat(chat.id)}
                        title="Delete chat"
                        className="rounded p-1 text-zinc-400 hover:bg-red-500/20 hover:text-red-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom toolbar */}
      <div className="space-y-1.5 border-t border-zinc-800/80 p-3">
        <button
          type="button"
          onClick={onOpenModels}
          className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition ${
            installedModelCount === 0
              ? 'border border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
              : 'bg-zinc-900/80 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <HardDrive className="h-3.5 w-3.5" />
            <span>Models &amp; Pull</span>
          </span>
          <span className="rounded-md bg-zinc-950/80 px-1.5 py-0.5 font-mono text-[11px]">
            {installedModelCount}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Settings className="h-3.5 w-3.5" />
          <span>Settings</span>
        </button>
      </div>
    </aside>
  );
};

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}
