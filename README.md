# tchat

A local Chat UI with web search tools that connects to **Ollama** (`http://127.0.0.1:11434`) by default.

## Features

- **Ollama-first local chat**: Auto-connects to your local Ollama server, lists all installed models (`/api/tags`), displays currently loaded models (`/api/ps`), and streams responses with token-speed stats and reasoning/thinking trace support.
- **Built-in Model Manager**: Pull any Ollama model directly from the UI with real-time download progress and cancellation, browse/search the live `ollama.com` library with capability & size filters, inspect model capabilities, unload models from RAM/VRAM, or delete unused models.
- **Web Search & Webpage Reading Tools**:
  - `web_search` — works out-of-the-box with **DuckDuckGo** (no API key required, with Wikipedia fallback), plus optional **Wikipedia**, **SearXNG**, **Brave Search**, and **Tavily** providers in Settings.
  - `fetch_webpage` — fetches and extracts clean readable text from public URLs (with local/private network SSRF protection).
  - `get_current_time` — provides current local date/time for time-sensitive questions.
  - **Auto / Always / Offline modes**: Uses native Ollama tool calling in `Auto` mode and automatically falls back to Search-Augmented Generation when a model doesn't support native tools.
- **Persistent Local Conversations**: Saved in `data/chats.json` with instant sidebar search across chat titles and messages, rename, delete, edit & resend, and regenerate.

## Getting Started

Make sure [Ollama](https://ollama.com) is installed and running (`ollama serve`).

```bash
# Install dependencies
npm install

# Run in development (frontend on http://localhost:5173, backend on http://127.0.0.1:3001)
npm run dev
```

Or build and run the single-port production server (`http://127.0.0.1:3001`):

```bash
npm run build
npm start
```

> **Windows PowerShell tip**: If PowerShell blocks `npm.ps1` due to execution policy, use `npm.cmd` instead (e.g., `npm.cmd run dev` or `npm.cmd run build; npm.cmd start`).

## Environment Variables

- `OLLAMA_HOST` — Override default Ollama URL (defaults to `http://127.0.0.1:11434`; can also be changed anytime in **Settings**).
- `PORT` — Backend server port (defaults to `3001`).

## License

[MIT](LICENSE)
