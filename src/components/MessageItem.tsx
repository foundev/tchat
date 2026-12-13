import React, { useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import type { ChatMessage, ToolActivity } from '@shared/types';
import { MarkdownRenderer } from './MarkdownRenderer';

interface MessageItemProps {
  message: ChatMessage;
  isStreaming?: boolean;
  isLastAssistant?: boolean;
  onRegenerate?: () => void;
  onEditResend?: (messageId: string, newContent: string) => void;
}

export const MessageItem: React.FC<MessageItemProps> = ({
  message,
  isStreaming = false,
  isLastAssistant = false,
  onRegenerate,
  onEditResend,
}) => {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);
  const [thinkOpen, setThinkOpen] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  if (message.role === 'user') {
    return (
      <div className="group flex justify-end gap-3">
        <div className="flex max-w-[82%] flex-col items-end">
          {editing ? (
            <div className="w-full min-w-[280px] rounded-2xl border border-indigo-500/40 bg-zinc-900 p-3 shadow-lg">
              <textarea
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                rows={3}
                className="w-full resize-none bg-transparent text-sm text-zinc-100 outline-none"
                autoFocus
              />
              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setEditDraft(message.content);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const trimmed = editDraft.trim();
                    if (trimmed && onEditResend) {
                      setEditing(false);
                      onEditResend(message.id, trimmed);
                    }
                  }}
                  className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  Save &amp; Resend
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl rounded-tr-sm bg-indigo-600/90 px-4 py-2.5 text-sm leading-relaxed text-white shadow-sm">
              <div className="whitespace-pre-wrap break-words">{message.content}</div>
            </div>
          )}

          {!editing && (
            <div className="mt-1 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
              <button
                type="button"
                onClick={handleCopy}
                title="Copy message"
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
              {onEditResend && !isStreaming && (
                <button
                  type="button"
                  onClick={() => {
                    setEditDraft(message.content);
                    setEditing(true);
                  }}
                  title="Edit & resend"
                  className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-zinc-300">
          <User className="h-4 w-4" />
        </div>
      </div>
    );
  }

  // Assistant message
  const hasTools = Boolean(message.toolActivities && message.toolActivities.length > 0);
  const hasSources = Boolean(message.sources && message.sources.length > 0);
  const hasThinking = Boolean(message.thinking && message.thinking.trim().length > 0);

  return (
    <div className="group flex items-start gap-3">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-indigo-500/30 bg-indigo-500/15 text-indigo-300">
        <Sparkles className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <span className="font-medium text-zinc-200">{message.model || 'Assistant'}</span>
          {isStreaming && (
            <span className="inline-flex items-center gap-1 text-indigo-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              generating
            </span>
          )}
        </div>

        {/* Thinking block */}
        {hasThinking && (
          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60">
            <button
              type="button"
              onClick={() => setThinkOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800/60 hover:text-zinc-200"
            >
              <span className="inline-flex items-center gap-2">
                <Brain className="h-3.5 w-3.5 text-purple-400" />
                <span>{isStreaming && !message.content ? 'Thinking…' : 'Thought process'}</span>
              </span>
              {thinkOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {thinkOpen && (
              <div className="border-t border-zinc-800/80 px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-zinc-400">
                {message.thinking}
              </div>
            )}
          </div>
        )}

        {/* Tool activity cards */}
        {hasTools && (
          <div className="space-y-1.5">
            {message.toolActivities!.map((act) => (
              <ToolActivityCard key={act.id} activity={act} />
            ))}
          </div>
        )}

        {/* Main response markdown */}
        {message.content ? (
          <MarkdownRenderer content={message.content} />
        ) : isStreaming ? (
          !hasTools && !hasThinking ? (
            <div className="inline-flex items-center gap-2 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span>Waiting for model response…</span>
            </div>
          ) : null
        ) : null}

        {/* Error banner */}
        {message.error && (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{message.error}</span>
          </div>
        )}

        {/* Sources strip */}
        {hasSources && (
          <div className="pt-1">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              <Globe className="h-3 w-3" />
              <span>Sources ({message.sources!.length})</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {message.sources!.slice(0, 6).map((src, idx) => (
                <a
                  key={src.url}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group/src flex flex-col justify-between rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-2.5 transition hover:border-indigo-500/40 hover:bg-zinc-900"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="line-clamp-2 text-xs font-medium text-zinc-200 group-hover/src:text-indigo-300">
                      <span className="mr-1 text-zinc-500">[{idx + 1}]</span>
                      {src.title}
                    </span>
                    <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-zinc-500 group-hover/src:text-indigo-400" />
                  </div>
                  <span className="mt-1.5 truncate text-[11px] text-zinc-500">
                    {src.source || safeDomain(src.url)}
                  </span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Footer actions & metrics */}
        {!isStreaming && (message.content || message.error) && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-zinc-500">
            {message.content && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-zinc-800 hover:text-zinc-200"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            )}
            {isLastAssistant && onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-zinc-800 hover:text-zinc-200"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Regenerate</span>
              </button>
            )}
            {message.stats?.tokensPerSecond !== undefined && (
              <span className="ml-auto font-mono text-[11px] text-zinc-500">
                {message.stats.tokensPerSecond} tok/s
                {message.stats.evalCount ? ` · ${message.stats.evalCount} tokens` : ''}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const ToolActivityCard: React.FC<{ activity: ToolActivity }> = ({ activity }) => {
  const [expanded, setExpanded] = useState(false);

  const icon =
    activity.name === 'web_search' ? (
      <Search className="h-3.5 w-3.5 text-sky-400" />
    ) : activity.name === 'fetch_webpage' ? (
      <FileText className="h-3.5 w-3.5 text-emerald-400" />
    ) : (
      <Clock className="h-3.5 w-3.5 text-amber-400" />
    );

  const label =
    activity.name === 'web_search'
      ? `Web search: "${String(activity.args.query ?? '')}"`
      : activity.name === 'fetch_webpage'
        ? `Read page: ${String(activity.args.url ?? '')}`
        : activity.name === 'get_current_time'
          ? 'Check current date & time'
          : activity.name;

  const hasDetails = Boolean(
    (activity.results && activity.results.length > 0) || activity.fetchedPage || activity.error,
  );

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/75 text-xs">
      <button
        type="button"
        disabled={!hasDetails}
        onClick={() => hasDetails && setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-zinc-800/50 disabled:cursor-default"
      >
        {activity.status === 'running' ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
        ) : activity.status === 'error' ? (
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
        ) : (
          icon
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-zinc-200">{label}</span>
        {activity.summary && (
          <span className="hidden shrink-0 text-zinc-500 sm:inline">{activity.summary}</span>
        )}
        {activity.durationMs !== undefined && (
          <span className="shrink-0 font-mono text-[11px] text-zinc-600">
            {(activity.durationMs / 1000).toFixed(1)}s
          </span>
        )}
        {hasDetails &&
          (expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ))}
      </button>

      {expanded && hasDetails && (
        <div className="border-t border-zinc-800/80 bg-zinc-950/60 px-3 py-2.5 space-y-2">
          {activity.error && <div className="text-red-400">{activity.error}</div>}
          {activity.results && activity.results.length > 0 && (
            <ul className="space-y-2">
              {activity.results.map((r) => (
                <li key={r.url} className="space-y-0.5">
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-indigo-400 hover:underline"
                  >
                    <span>{r.title}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <p className="line-clamp-2 text-[11px] text-zinc-400">{r.snippet}</p>
                </li>
              ))}
            </ul>
          )}
          {activity.fetchedPage && (
            <div className="space-y-1">
              <div className="font-medium text-zinc-200">{activity.fetchedPage.title}</div>
              <p className="text-[11px] leading-relaxed text-zinc-400">
                {activity.fetchedPage.excerpt}…
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function safeDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
