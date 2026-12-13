export type SearchMode = 'auto' | 'always' | 'off';

export type SearchProvider = 'duckduckgo' | 'wikipedia' | 'searxng' | 'brave' | 'tavily';

export interface AppSettings {
  ollamaBaseUrl: string;
  defaultModel: string;
  systemPrompt: string;
  temperature: number;
  topP: number;
  numCtx: number;
  searchMode: SearchMode;
  searchProvider: SearchProvider;
  maxSearchResults: number;
  searxngUrl: string;
  braveApiKey: string;
  tavilyApiKey: string;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source?: string;
}

export interface ToolActivity {
  id: string;
  name: 'web_search' | 'fetch_webpage' | 'get_current_time' | string;
  status: 'running' | 'completed' | 'error';
  args: Record<string, unknown>;
  summary?: string;
  results?: SearchResultItem[];
  fetchedPage?: {
    url: string;
    title: string;
    excerpt: string;
    charCount: number;
  };
  error?: string;
  durationMs?: number;
}

export interface MessageStats {
  evalCount?: number;
  promptEvalCount?: number;
  evalDurationMs?: number;
  totalDurationMs?: number;
  tokensPerSecond?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  createdAt: number;
  model?: string;
  toolActivities?: ToolActivity[];
  sources?: SearchResultItem[];
  stats?: MessageStats;
  error?: string;
}

export interface ChatThread {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface OllamaModelDetails {
  parent_model?: string;
  format?: string;
  family?: string;
  families?: string[] | null;
  parameter_size?: string;
  quantization_level?: string;
}

export interface OllamaModel {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details?: OllamaModelDetails;
}

export interface OllamaRunningModel {
  name: string;
  model: string;
  size: number;
  size_vram?: number;
  expires_at?: string;
  details?: OllamaModelDetails;
}

export interface OllamaStatusResponse {
  connected: boolean;
  baseUrl: string;
  version?: string;
  error?: string;
}

export interface PullProgressEvent {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
  percent?: number;
  error?: string;
  done?: boolean;
}

export type ChatStreamEvent =
  | { type: 'meta'; chatId: string; messageId: string; model: string; fallbackMode?: string }
  | { type: 'tool_start'; activity: ToolActivity }
  | { type: 'tool_end'; activity: ToolActivity }
  | { type: 'thinking'; delta: string }
  | { type: 'token'; delta: string }
  | { type: 'sources'; sources: SearchResultItem[] }
  | { type: 'done'; stats?: MessageStats; message: ChatMessage }
  | { type: 'error'; error: string };

export interface RecommendedModel {
  name: string;
  label: string;
  size: string;
  description: string;
  supportsTools: boolean;
  supportsThinking?: boolean;
  supportsVision?: boolean;
  tags: string[];
}

export interface LibraryModel {
  name: string;
  description: string;
  capabilities: string[];
  sizes: string[];
  pulls?: string;
  updated?: string;
  updatedTitle?: string;
  isCloud: boolean;
  isCloudOnly: boolean;
  url: string;
}

export interface LibrarySearchResponse {
  source: 'live' | 'fallback';
  models: LibraryModel[];
  error?: string;
}
