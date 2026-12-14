# tchat

A minimal-dependency, zero-build **Ollama Chat PWA** (Vanilla JS + Vanilla CSS + Node.js built-ins) with web search, webpage extraction, file/image attachments, and Tailscale HTTPS + iOS Home Screen support.

## Why Vanilla JS + Minimal Dependencies?

- **Zero build step** — runs directly with `node server/index.js`.
- **Only 3 direct dependencies** (`unpdf`, `mammoth`, `read-excel-file`) for binary PDF, Word, and Excel extraction. Everything else—HTTP server, multipart uploads, HTML→Markdown extraction, Markdown rendering, SVG icons, and tests (`node --test`)—uses Node.js and browser built-ins.
- **0 `npm audit` vulnerabilities** (with `.npmrc` `omit=optional`).

## Features

- **Ollama-first local chat**: Auto-connects to `http://127.0.0.1:11434`, lists installed models (`/api/tags`), highlights loaded models (`/api/ps`), and streams responses with token-speed stats and collapsible thinking traces (`thinking` / `<think>`).
- **Live Model Manager**: Pull any Ollama model tag with live download progress & cancellation, browse/search `ollama.com` live with capability & size filters, inspect model metadata, unload models from RAM/VRAM, or delete unused models.
- **Web Search & Extraction Tools**:
  - `web_search` — works out-of-the-box with **DuckDuckGo** (no API key, Wikipedia fallback), plus optional **Wikipedia**, **SearXNG**, **Brave Search**, and **Tavily**.
  - `fetch_webpage` & `extract_webpages` — extracts single or batch (up to 5) public URLs to clean GitHub Flavored Markdown (or focused `tables` / `links`) locally, or optionally via **Jina Reader** (JS-rendered SPAs), **Tavily Extract**, or **Firecrawl**.
  - SSRF protection blocks `localhost`, private LANs, link-local, and Tailscale (`100.64.0.0/10`, `*.ts.net`, `fd*`) addresses so web tools cannot probe your tailnet.
- **File & Image Attachments**:
  - Attach via paperclip button (supports iOS Photo Library, Camera, and Files app), drag-and-drop, or clipboard paste.
  - **Images** (`PNG`, `JPG`, `WebP`, `GIF`) are passed natively to multimodal Ollama vision models.
  - **Documents** (`PDF`, `DOCX`, `XLSX`, `CSV/TSV`, Markdown, JSON, code/text) are extracted locally and injected cleanly into your prompt context.
- **Installable iOS & Desktop PWA**: Standalone display mode, `100dvh` + safe-area insets for Dynamic Island / notch / home bar, mobile slide-over drawer, PNG `apple-touch-icon`, manifest, and app-shell Service Worker.

## Getting Started

Requires **Node.js 20+** and [Ollama](https://ollama.com) running locally (`ollama serve`).

```bash
npm install
npm start
```

Open `http://127.0.0.1:3001` in your browser.

> **Windows PowerShell tip**: If PowerShell blocks `npm.ps1`, run `npm.cmd install` and `node server/index.js` (or `.\start.cmd`).

## Deploying Over Tailscale & Installing on iOS (PWA)

iOS Safari requires **HTTPS** to install a standalone PWA with Service Worker support. **`tailscale serve`** gives you automatic, trusted TLS certificates (`https://<your-machine>.<your-tailnet>.ts.net`) while keeping `tchat` safely bound to `127.0.0.1`:

1. Start `tchat` locally (binds to `127.0.0.1:3001` by default):
   ```bash
   node server/index.js
   ```
   *(Optional: set `TCHAT_ACCESS_TOKEN` for an extra login token screen on top of Tailscale ACLs:)*
   ```powershell
   $env:TCHAT_ACCESS_TOKEN = "your-long-secret-token"
   node server/index.js
   ```

2. Expose it privately to your tailnet over HTTPS:
   ```bash
   tailscale serve --bg 3001
   ```
   *(Make sure HTTPS Certificates are enabled in your Tailscale Admin Console under DNS.)*

3. On your **iPhone / iPad** (connected to Tailscale):
   - Open `https://<your-machine>.<your-tailnet>.ts.net` in **Safari**.
   - Tap the **Share** button → **Add to Home Screen** → **Add**.
   - Launch **tchat** from your Home Screen for a full-screen app experience with camera/photo & Files attachment support.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address (keep `127.0.0.1` with `tailscale serve`; set `0.0.0.0` only if binding directly) |
| `PORT` | `3001` | HTTP server port |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Default Ollama API URL (also configurable in Settings) |
| `TCHAT_ACCESS_TOKEN` | *(unset)* | Optional access token enabling a cookie-based unlock screen and `Authorization: Bearer` API protection |

## Tests

```bash
npm test
```

## License

[MIT](LICENSE)
