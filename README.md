<p align="center">
  <img src="docs/logo.svg" alt="FreeRouter Logo" width="96" />
</p>

<h1 align="center">FreeRouter</h1>

<p align="center">
  <strong>Turn your logged-in ChatGPT, Claude, Gemini, DeepSeek &amp; Perplexity browser tabs into a 100% local OpenAI-compatible API — zero API keys required.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-MIT-black?style=flat-square" alt="MIT License" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-black?style=flat-square" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/Local--Only-127.0.0.1-black?style=flat-square" alt="Local Only" />
  <img src="https://img.shields.io/badge/OpenAI--Compatible-%2Fv1-black?style=flat-square" alt="OpenAI Compatible" />
</p>

Use your already-logged-in **ChatGPT, Claude, Gemini, DeepSeek, and Perplexity** web sessions inside your own apps, scripts, or AI coding agents (like **OpenCode**, **Cursor**, **LangChain**, or the **OpenAI Python/JS SDK**) — without paying for separate API keys.

---

## The Problem

Millions of developers and everyday users already pay **$20/month** for ChatGPT Plus, Gemini Pro, or Claude Pro (or use generous free web tiers). Yet whenever you want to use an external app, terminal coding agent, or local Python script, every tool demands a **separate paid API key** with per-token billing.

### Why Standard Workarounds Fail
- **Why `<iframe>` fails:** ChatGPT, Claude, and Gemini block embedding with `X-Frame-Options: DENY` and strict Content Security Policies (`CSP`).
- **Why server-side cookie scraping fails:** Sending your browser session cookies to a remote server is a major privacy/security risk and immediately triggers Cloudflare / CAPTCHA / bot-detection blocks.

## What `FreeRouter` Solves

`FreeRouter` runs **100% locally on your machine (`127.0.0.1`)** using a **Local WebSocket Bridge + Companion MV3 Browser Extension**:
- **Zero credential handling:** Never extracts or stores your cookies or passwords—it reuses your live, logged-in browser tabs natively.
- **Drop-in OpenAI API:** Exposes `http://127.0.0.1:11480/v1/chat/completions` and `/v1/models`, so any OpenAI-compatible tool works out of the box.
- **Multi-Model Consensus:** Query ChatGPT, Claude, Gemini, DeepSeek, and Perplexity simultaneously and compare answers side-by-side.
- **Agent Tool-Calling:** Translates OpenAI `tools` schemas and `tool_calls` so coding agents like **OpenCode** can read/write files and run shell commands using your browser tabs.

### Whose Alternative Is This?
| If you currently use... | `FreeRouter` gives you... |
| --- | --- |
| **Paid OpenAI / Anthropic / Google API keys** | Zero per-token API bills by routing through your existing Free or Pro web subscriptions. |
| **OpenRouter / LiteLLM** (cloud gateways) | A single unified `/v1/chat/completions` endpoint running 100% offline/locally on `127.0.0.1`. |
| **Ollama / LM Studio** (local weights) | Access to frontier hosted models (Gemini, Claude, ChatGPT, Perplexity) without needing a heavy GPU. |

---

## Screenshots

### Developer Console & 5-Provider Multi-Model Consensus
![FreeRouter Dashboard](docs/dashboard.png)

### Running Inside OpenCode with Local Tool Calling (`Write`, `Shell`)
![OpenCode Integration](docs/opencode-demo.png)

---

## Architecture

```
Your App / OpenCode / Python SDK / Playground UI
        │
        │  HTTP & SSE (OpenAI-compatible)
        │  http://127.0.0.1:11480/v1/chat/completions
        ▼
┌───────────────────────────────────────────────────────┐
│             FreeRouter (Local Node Server)            │
│  • OpenAI HTTP & SSE API (:11480, auto-fallback)      │
│  • Per-Tab Parallel Pool + Delta Follow-Up Prompting  │
│  • Tool-Calling Middleware (tools -> tool_calls)      │
│  • Multi-Model Consensus (/v1/consensus)              │
│  • Local WebSocket Bridge (:9450)                     │
└───────────────────────────────────────────────────────┘
        │
        │  ws://127.0.0.1:9450 (Loopback-only)
        ▼
┌───────────────────────────────────────────────────────┐
│      Companion Browser Extension (MV3)                │
│  • background.js: Tab discovery, auto-inject & cache  │
│  • content.js + adapters.js:                          │
│    Selects model/effort, pastes images, injects text, │
│    and streams responses via MutationObserver         │
└───────────────────────────────────────────────────────┘
        │
        ▼
  Your Already-Logged-In Browser Tabs:
  chatgpt.com • claude.ai • gemini.google.com
  chat.deepseek.com • perplexity.ai
```

---

## Key Features

- **OpenAI-Compatible API:** Supports `GET /v1/models`, `POST /v1/chat/completions` (both `stream: true` SSE and `stream: false` JSON), and `POST /v1/consensus`.
- **Auto-Discovered Sub-Models & Lock Status:** Automatically scans open tabs for unlocked and `🔒` locked models (e.g., `gemini/4-hydrogen`, `gemini/4-neon`, `claude/sonnet-5.5`, `claude/haiku-5.5`) and registers them in `/v1/models`.
- **Thinking / Effort Selection:** Supports OpenAI's `reasoning_effort` (`low`, `medium`, `high`, `extra`, `max`, `think`) to toggle Gemini's Thinking Level, Claude's Effort, and ChatGPT's Think mode.
- **Multi-Tab Parallel Pool:** Open multiple tabs of the same provider (e.g., 2+ Gemini tabs) to run concurrent requests in parallel instead of queuing.
- **Delta Follow-Up Prompting:** Remembers conversation prefixes per tab and sends only new messages on follow-up turns, keeping prompts fast and compact.
- **Agent Tool-Calling (`tools` -> `tool_calls`):** Injects tool definitions as fenced ```` ```tool_call ```` blocks and parses responses into OpenAI `tool_calls` (with automatic JSON newline/trailing-comma repair).
- **Multimodal Image Paste:** Converts base64 `image_url` message parts into synthetic clipboard paste events into the chat box.
- **Strict Local-Only Guardrail:** Refuses to bind to non-loopback addresses (`0.0.0.0`, public IPs).

---

## Complete Setup Guide

### Prerequisites
- **Node.js >= 20** (`node -v`)
- **Chrome, Edge, Brave, or Arc** (any Chromium-based browser supporting Manifest V3)

### Step 1: Clone & Start the Local Server

```bash
git clone https://github.com/Deepak-Sahu-2376/FreeRouter.git
cd FreeRouter
npm install
npm start
```

You should see:
```text
  FreeRouter is running (local-only mode)
  • OpenAI API:      http://127.0.0.1:11480/v1
  • Playground UI:   http://127.0.0.1:11480/
  • Extension WS:    ws://127.0.0.1:9450
```

*(If port `11480` is busy, the server automatically picks the next free port, or you can pass `--port 8787`.)*

### Step 2: Load the Browser Extension
1. Open `chrome://extensions/` (or `edge://extensions/`).
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked** and select the `extension/` folder inside this repository.
4. Open and log into one or more supported AI sites in your browser:
   - [chatgpt.com](https://chatgpt.com/)
   - [claude.ai](https://claude.ai/)
   - [gemini.google.com](https://gemini.google.com/)
   - [chat.deepseek.com](https://chat.deepseek.com/)
   - [www.perplexity.ai](https://www.perplexity.ai/)
5. Click the **FreeRouter Bridge** icon in your toolbar to confirm it shows **Connected** and lists your open tabs.

---

## How to Use It

### 1. Built-In Developer Console & Playground
Open `http://127.0.0.1:11480/` in your browser:
- Click **↻ Refresh Models** to scan unlocked and `🔒` locked models across your open tabs.
- Select **1 provider** for single chat, or **multiple providers** (or **Select Online**) for live side-by-side consensus.
- Pick a sub-model and **Thinking** level per provider, then press `Ctrl+Enter` (or click **Send Prompt**).

### 2. Use with OpenCode (Terminal / Desktop Coding Agent)
Create `~/.config/opencode/opencode.json` (or `./opencode.json` in any project):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "freerouter": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "FreeRouter (Local Browser)",
      "options": {
        "baseURL": "http://127.0.0.1:11480/v1",
        "apiKey": "local-browser-bridge"
      },
      "models": {
        "chatgpt": { "name": "ChatGPT (Browser)" },
        "claude": { "name": "Claude (Browser)" },
        "claude/sonnet-5.5": { "name": "Claude Sonnet 5.5" },
        "claude/haiku-5.5": { "name": "Claude Haiku 5.5" },
        "gemini": { "name": "Gemini (Browser)" },
        "gemini/4-hydrogen": { "name": "Gemini 4 Hydrogen" },
        "gemini/4-neon": { "name": "Gemini 4 Neon" },
        "deepseek": { "name": "DeepSeek (Browser)" },
        "perplexity": { "name": "Perplexity (Browser)" }
      }
    }
  },
  "model": "freerouter/gemini"
}
```
Restart OpenCode and select **FreeRouter (Local Browser)** from the model picker.

### 3. Use with the Official Python `openai` SDK

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:11480/v1",
    api_key="local-browser-bridge",
)

stream = client.chat.completions.create(
    model="gemini/4-neon",  # or "chatgpt", "claude/sonnet-5.5", "deepseek", "perplexity", "consensus"
    reasoning_effort="high",
    messages=[{"role": "user", "content": "Explain WebSockets in 2 sentences."}],
    stream=True,
)

for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)
```

### 4. Use with `curl`

**Streaming Chat Completion:**
```bash
curl -N http://127.0.0.1:11480/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "chatgpt",
    "stream": true,
    "messages": [{"role": "user", "content": "Write a haiku about local AI."}]
  }'
```

**Discover Live Models (Refresh):**
```bash
curl -s -X POST http://127.0.0.1:11480/v1/models/refresh | python3 -m json.tool
```

**Multi-Model Consensus:**
```bash
curl -s http://127.0.0.1:11480/v1/consensus \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "Compare SQLite vs PostgreSQL for a local desktop app.",
    "providers": ["chatgpt", "claude", "gemini"],
    "stream": false
  }' | python3 -m json.tool
```

---

## CLI Options & Configuration

```text
Usage:
  node server/index.js [options]

Options:
  -p, --port <port>       HTTP API & Playground port (default: 11480, auto-increments if busy)
      --ws-port <port>    Extension WebSocket bridge port (default: 9450)
      --timeout <ms>      Request timeout in milliseconds (default: 180000)
      --host <host>       Loopback host only: 127.0.0.1 | localhost | ::1 (default: 127.0.0.1)
  -h, --help              Show help
```

Environment variables (`HTTP_PORT`, `WS_PORT`, `REQUEST_TIMEOUT_MS`, `HOST`) are also supported.

---

## API Reference

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | Built-in Developer Console & Consensus Playground UI |
| `GET` | `/health` | Server & extension connection health |
| `GET` | `/api/status` | Connected extension clients and open provider tabs |
| `GET` | `/v1/models` | OpenAI-compatible list of providers and discovered sub-models |
| `POST` | `/v1/models/refresh` | Triggers live model-picker discovery across open browser tabs |
| `POST` | `/v1/chat/completions` | OpenAI chat completions (`stream`, `reasoning_effort`, `tools`, `image_url`) |
| `POST` | `/v1/consensus` | Query multiple open AI tabs concurrently (`stream: true/false`) |

---

## Troubleshooting

- **Extension shows `Disconnected`:** Make sure `npm start` is running and the WS port in the extension popup matches `--ws-port` (default `9450`).
- **Tab shows `offline` or `Default tab model`:** Refresh the AI tab once or click **↻ Refresh Models** in the dashboard (the extension auto-injects into open tabs).
- **Rate limits or CAPTCHA:** Because requests use your real browser session, you are subject to each platform's normal free/Pro message limits. Switch to another open provider tab if one hits a cap.
- **DOM changes:** AI web apps update their UI occasionally; selectors live in [extension/adapters.js](extension/adapters.js).

---

## Tests

```bash
npm test
```

Runs the full automated test suite (`node --test tests/*.test.js`) with a mock WebSocket extension client.

---

## Security, Terms of Service & Disclaimer

- **Local-only guardrail:** `FreeRouter` is built strictly for **local-only personal automation (`127.0.0.1`)**. The server refuses non-loopback `HOST` bindings. **Never** expose this proxy to the public internet or operate it as a shared/multi-user API reseller.
- **No affiliation:** This is an independent open-source project and is **not affiliated with, endorsed by, or sponsored by** OpenAI, Anthropic, Google, DeepSeek, or Perplexity. All product names and trademarks belong to their respective owners.
- **User responsibility:** Automated interaction with web interfaces may be restricted by individual providers' Terms of Service. You are responsible for how you use this tool and for complying with the Terms of Service of any service you connect to; excessive automated traffic can trigger rate limits, CAPTCHAs, or account restrictions.
- **No warranty:** Provided "as is" under the MIT License without warranty of any kind.

---

## Support the Project & Contribute

If **FreeRouter** saved you from paying for separate API keys or helped you power OpenCode, Python scripts, or local apps using your existing subscriptions:

- **Give this repo a Star ⭐** — it helps other developers discover FreeRouter and keeps the project growing!
- **Add new AI adapters** — want Grok, Mistral, Kimi, or Qwen? Adding a provider takes ~15 lines in [extension/adapters.js](extension/adapters.js).
- **Report UI/DOM changes** — AI web apps update their selectors occasionally; opening an issue or PR keeps the bridge rock-solid for everyone.
- **Share what you build** — built a cool workflow, IDE setup, or consensus experiment with FreeRouter? Open a Discussion or PR to showcase it!

---

## License

[MIT](LICENSE)
