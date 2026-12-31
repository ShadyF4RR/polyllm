<img src="assets/icon.svg" width="64" height="64" alt="">

# polyllm

**One OpenAI-compatible API for all your AI providers.**

polyllm is a zero-dependency Node.js server that sits in front of multiple AI backends — **Codex CLI**, **Claude Code CLI**, **Mistral API**, and **Ollama** — and exposes them all through a single OpenAI-compatible endpoint. Point any OpenAI-compatible client (Open WebUI, LibreChat, Continue, curl, your own app) at polyllm and switch between providers just by changing the model name.

```
                 ┌─────────────────┐
  OpenAI client ─▶│     polyllm     │
  (any tool)     │  :8080/v1/...   │
                 └────┬───┬───┬───┘
                      │   │   │
              ┌───────┘   │   └────────┐
              ▼           ▼            ▼
         ┌─────────┐ ┌─────────┐ ┌──────────┐
         │  Codex  │ │ Claude  │ │ Mistral  │
         │   CLI   │ │   CLI   │ │   API    │
         └─────────┘ └─────────┘ └──────────┘
              ▼
         ┌─────────┐
         │  Ollama │
         │ (local) │
         └─────────┘
```

## Features

- **Multi-provider** — Codex, Claude, Mistral, Ollama behind one API
- **Auto-detection** — provider is chosen from the model name (`gpt-*` → Codex, `claude-*` → Claude, etc.)
- **Streaming** — SSE token-by-token streaming for all providers
- **Session continuity** — multi-turn conversations via `x-polyllm-session` header
- **Model aliases** — map friendly names like `fast` or `smart` to any provider model
- **Fallback chains** — automatically retry with backup providers on failure
- **Rate limiting** — token bucket rate limiter with per-client tracking
- **Request logging** — JSONL audit log with latency, tokens, provider, and fallback info
- **Zero dependencies** — pure Node.js 18+, no `npm install` needed
- **Optional auth** — set `POLYLLM_KEY` to require a bearer token
- **CORS enabled** — works with browser-based clients out of the box

## Quick Start

```bash
# Clone and run — no npm install needed
git clone https://github.com/ShadyF4RR/polyllm.git
cd polyllm
node server.js
```

The server listens on `http://127.0.0.1:8080`.

```bash
# Test it
curl -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-6.3-astra","messages":[{"role":"user","content":"Hello!"}]}'
```

## Providers

### Codex (OpenAI)

Uses the [Codex CLI](https://github.com/openai/codex) via `codex exec --json`. Uses your existing ChatGPT/Codex authentication.

```bash
# Requires: codex CLI installed and logged in
codex login   # first-time setup
```

| Env var | Default | Description |
|---|---|---|
| `CODEX_PATH` | `codex` | Codex binary path |
| `CODEX_CWD` | `process.cwd()` | Working directory for the agent |
| `CODEX_SANDBOX` | *(empty)* | `read-only`, `workspace-write`, `danger-full-access` |
| `CODEX_TIMEOUT_MS` | `600000` | Request timeout |
| `CODEX_EXTRA_ARGS` | *(empty)* | Extra flags for every call |

**Model detection:** `gpt-*`, `o1*`, `o3*`, `o4-*`, `codex-*`

### Claude (Anthropic)

Uses the [Claude Code CLI](https://docs.anthropic.com/claude-code) via `claude -p --output-format stream-json`.

```bash
# Requires: Claude Code CLI installed and logged in
claude login   # first-time setup (run /login inside claude)
```

| Env var | Default | Description |
|---|---|---|
| `CLAUDE_PATH` | `claude` | Claude CLI binary path |
| `CLAUDE_CWD` | `process.cwd()` | Working directory |
| `CLAUDE_TIMEOUT_MS` | `600000` | Request timeout |
| `CLAUDE_EXTRA_ARGS` | *(empty)* | Extra flags for every call |

**Model detection:** `claude-*`, or short aliases `haiku`, `sonnet`, `opus`

### Mistral

Proxies to the [Mistral API](https://docs.mistral.ai/) at `https://api.mistral.ai/v1`. The API is OpenAI-compatible, so requests pass through directly.

```bash
# Requires: Mistral API key
# Get one at https://console.mistral.ai/
export MISTRAL_API_KEY="your-key-here"
```

| Env var | Default | Description |
|---|---|---|
| `MISTRAL_API_KEY` | *(required)* | Your Mistral API key |
| `MISTRAL_BASE_URL` | `https://api.mistral.ai/v1` | API base URL |

**Model detection:** `mistral-*`, `codestral-*`, `ministral-*`, `open-mistral-*`, `pixtral-*`

### Ollama (local models)

Proxies to a local [Ollama](https://ollama.ai/) instance's OpenAI-compatible endpoint.

```bash
# Requires: Ollama running with at least one model
ollama serve
ollama pull llama3
```

| Env var | Default | Description |
|---|---|---|
| `OLLAMA_BASE_URL` | `http://localhost:11434/v1` | Ollama API base URL |

**Model detection:** `llama*`, `qwen*`, `deepseek*`, `phi*`, `gemma*`, or any name containing `:` (e.g. `llama3:8b`)

## API Reference

### `POST /v1/chat/completions`

OpenAI-compatible chat completions.

```bash
curl -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer your-polyllm-key' \
  -d '{
    "model": "claude-sonnet-4-6",
    "messages": [
      {"role": "system", "content": "You are a helpful assistant."},
      {"role": "user", "content": "Explain quantum computing in one sentence."}
    ],
    "stream": false
  }'
```

**Request headers:**

| Header | Description |
|---|---|
| `Authorization: Bearer <key>` | Required when `POLYLLM_KEY` is set |
| `x-polyllm-session: <id>` | Enable multi-turn session continuity |
| `x-polyllm-provider: <name>` | Force a specific provider (`codex`, `claude`, `mistral`, `ollama`) |

**Response** (non-streaming):

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1798717559,
  "model": "claude-sonnet-4-6",
  "provider": "claude",
  "choices": [{
    "index": 0,
    "message": {"role": "assistant", "content": "..."},
    "finish_reason": "stop"
  }],
  "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
  "codex_thread_id": "..."
}
```

### `GET /v1/models`

Lists all available models from all providers, grouped by `owned_by`.

```bash
curl http://127.0.0.1:8080/v1/models
```

### `GET /health`

Health check. No authentication required.

```bash
curl http://127.0.0.1:8080/health
# {
#   "status": "ok",
#   "providers": ["codex", "claude", "mistral", "ollama"],
#   "features": {
#     "aliases": true,
#     "logging": true,
#     "rate_limit": true,
#     "fallback": true
#   }
# }
```

## Multi-Turn Conversations

Send an `x-polyllm-session` header with any unique ID. The first request starts a new conversation thread; follow-up requests resume it.

```bash
# Turn 1
curl -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'x-polyllm-session: my-conv-1' \
  -d '{"model":"gpt-6.3-astra","messages":[{"role":"user","content":"What is 2+2?"}]}'

# Turn 2 — resumes the same thread, only sends the new message
curl -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'x-polyllm-session: my-conv-1' \
  -d '{"model":"gpt-6.3-astra","messages":[
    {"role":"user","content":"What is 2+2?"},
    {"role":"assistant","content":"4"},
    {"role":"user","content":"And 3+3?"}
  ]}'
```

Sessions are namespaced per provider and expire after 1 hour of inactivity. They are stored in memory and lost on restart.

## Configuration

| Env var | Default | Description |
|---|---|---|
| `PORT` | `8080` | Listen port |
| `HOST` | `127.0.0.1` | Listen address (use `0.0.0.0` for LAN access) |
| `POLYLLM_KEY` | *(empty)* | Require `Authorization: Bearer <key>` when set |
| `POLYLLM_ALIASES` | *(empty)* | JSON map of alias → model ID |
| `POLYLLM_ALIASES_FILE` | *(empty)* | Path to JSON file with aliases |
| `POLYLLM_FALLBACK` | *(empty)* | JSON map of provider → fallback chain |
| `POLYLLM_RATE_LIMIT` | `0` (off) | Max requests per window |
| `POLYLLM_RATE_WINDOW_MS` | `60000` | Rate limit window in ms |
| `POLYLLM_RATE_BURST` | same as limit | Burst allowance |
| `POLYLLM_LOG_FILE` | *(empty)* | Path to JSONL request log |
| `POLYLLM_LOG_BODY` | off | Set to `1` to log request/response bodies |

Provider-specific variables are documented in each provider section above.

## Advanced Features

### Model Aliases

Map friendly names to any provider model. Aliases are resolved before provider detection, so an alias can point to any provider.

```bash
export POLYLLM_ALIASES='{"fast":"claude-haiku-4-5-20251001","smart":"gpt-6.3-astra","cheap":"mistral-small-latest"}'
```

Or use a file:

```bash
export POLYLLM_ALIASES_FILE=/etc/polyllm/aliases.json
```

```json
{
  "fast": "claude-haiku-4-5-20251001",
  "smart": "gpt-6.3-astra",
  "cheap": "mistral-small-latest",
  "local": "llama3:8b"
}
```

Aliases appear in `GET /v1/models` with `owned_by: "alias"` and an `alias_of` field. Chained aliases are supported (alias → alias → model).

### Fallback Chains

Automatically retry with backup providers when the primary fails. Works across provider types (e.g., HTTP → CLI).

```bash
# Simple format — uses the fallback provider's default model:
export POLYLLM_FALLBACK='{"claude":["codex","mistral"],"mistral":["ollama"]}'

# Detailed format — explicit model per fallback:
export POLYLLM_FALLBACK='{"claude":[{"provider":"codex","model":"gpt-6.3-astra"},{"provider":"mistral","model":"mistral-large-latest"}]}'
```

When a request to `claude` fails, polyllm tries `codex`, then `mistral`. The response includes the actual provider used. The log records `fallback_used: true` and the number of attempts.

### Per-Provider Thread Continuity

When using `x-polyllm-session` with fallback chains, **each provider maintains its own independent thread** for the session:

```
Session "conv-1":
  claude:abc123  ← Claude's thread (tool calls, file edits, reasoning)
  codex:def456   ← Codex's thread (separate agentic context)
  mistral:—      ← HTTP provider (stateless, no thread)
```

- **Failover**: Claude fails → Codex resumes *its own* thread (or starts fresh with full text history)
- **Failback**: Claude recovers → resumes *its original* thread with all agentic context intact
- **Switching**: Using `claude-*` then `gpt-*` models in the same session gives each provider its own thread

This means tool calls, file modifications, and reasoning traces are preserved per provider. The text message history is always shared (flattened into the prompt for fresh threads). The log records `thread_resumed: true/false` for each request.

### Rate Limiting

Token bucket rate limiter with per-client tracking (by API key or IP).

```bash
export POLYLLM_RATE_LIMIT=60          # max requests per window
export POLYLLM_RATE_WINDOW_MS=60000   # window size (default: 1 minute)
export POLYLLM_RATE_BURST=90          # burst allowance (default: same as limit)
```

When exceeded, returns `429 Too Many Requests` with `Retry-After` and `X-RateLimit-Remaining` headers. All responses include `X-RateLimit-Remaining`.

### Request Logging

JSONL audit log with one entry per request.

```bash
export POLYLLM_LOG_FILE=/var/log/polyllm/requests.jsonl
# Optional: include request/response bodies (default: off)
export POLYLLM_LOG_BODY=1
```

Each log entry contains:

```json
{
  "ts": "2026-01-01T12:00:00.000Z",
  "method": "POST",
  "path": "/v1/chat/completions",
  "provider": "claude",
  "model": "claude-haiku-4-5-20251001",
  "alias": "fast",
  "status": 200,
  "latency_ms": 1234,
  "streaming": false,
  "fallback_used": false,
  "attempts": 0,
  "session_id": "my-conv-1",
  "input_tokens": 100,
  "output_tokens": 50
}
```

## Running in the Background

### Linux (systemd)

Create `/etc/systemd/system/polyllm.service`:

```ini
[Unit]
Description=polyllm - OpenAI-compatible AI provider bridge
After=network.target

[Service]
Type=simple
User=youruser
WorkingDirectory=/opt/polyllm
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
Environment=PORT=8080
Environment=HOST=0.0.0.0
Environment=POLYLLM_KEY=your-secret-key
Environment=MISTRAL_API_KEY=your-mistral-key
Environment=POLYLLM_ALIASES={"fast":"claude-haiku-4-5-20251001","smart":"gpt-6.3-astra"}
Environment=POLYLLM_FALLBACK={"claude":["codex"]}
Environment=POLYLLM_RATE_LIMIT=60
Environment=POLYLLM_LOG_FILE=/var/log/polyllm/requests.jsonl

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable polyllm
sudo systemctl start polyllm
sudo systemctl status polyllm
```

### macOS (launchd)

Create `~/Library/LaunchAgents/com.polyllm.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.polyllm</string>
  <key>ProgramArguments</key>
  <array><string>/usr/local/bin/node</string><string>/Users/you/polyllm/server.js</string></array>
  <key>WorkingDirectory</key><string>/Users/you/polyllm</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/polyllm.log</string>
  <key>StandardErrorPath</key><string>/tmp/polyllm.err</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key><string>8080</string>
    <key>POLYLLM_KEY</key><string>your-secret-key</string>
  </dict>
</dict>
</plist>
```

```bash
launchctl load ~/Library/LaunchAgents/com.polyllm.plist
```

### Windows (Task Scheduler)

```powershell
# Run as administrator
$action = New-ScheduledTaskAction -Execute "node.exe" -Argument "C:\path\to\polyllm\server.js" -WorkingDirectory "C:\path\to\polyllm"
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERNAME" -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "polyllm" -Action $action -Trigger $trigger -Principal $principal -Settings $settings
Start-ScheduledTask -TaskName "polyllm"
```

Or simply use `nssm` (Non-Sucking Service Manager):

```powershell
nssm install polyllm "C:\Program Files\nodejs\node.exe" "C:\path\to\polyllm\server.js"
nssm set polyllm AppDirectory "C:\path\to\polyllm"
nssm set polyllm AppEnvironmentExtra "PORT=8080" "POLYLLM_KEY=your-secret"
nssm start polyllm
```

### Docker

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY . .
EXPOSE 8080
ENV PORT=8080 HOST=0.0.0.0
CMD ["node", "server.js"]
```

```bash
docker build -t polyllm .
docker run -d --name polyllm -p 8080:8080 \
  -e POLYLLM_KEY=your-secret \
  -e MISTRAL_API_KEY=your-mistral-key \
  --restart unless-stopped \
  polyllm
```

### pm2 (any platform)

```bash
npm install -g pm2
pm2 start server.js --name polyllm
pm2 save
pm2 startup   # follow the instructions shown
```

## Using with OpenAI Clients

Point any OpenAI-compatible client at your polyllm instance:

| Client | Base URL | API Key |
|---|---|---|
| Open WebUI | `http://your-server:8080/v1` | Your `POLYLLM_KEY` |
| LibreChat | `http://your-server:8080/v1` | Your `POLYLLM_KEY` |
| Continue | `http://your-server:8080/v1` | Your `POLYLLM_KEY` |
| curl / code | `http://your-server:8080/v1` | Your `POLYLLM_KEY` |

Then use any supported model name — polyllm routes it to the right provider automatically.

## Development

```bash
# Run with mock providers (no API quota needed):
CODEX_PATH="node test/mock-providers.js codex" \
CLAUDE_PATH="node test/mock-providers.js claude" \
PORT=8399 node server.js
```

## Limitations

- Image inputs (`image_url` content parts) are not forwarded to CLI-based providers.
- Token usage may be zero for CLI-based providers (Codex/Claude CLI don't always expose per-request counts).
- Tool calls made by agentic providers (Codex, Claude) execute with whatever sandbox/permission settings those CLIs use. Set `CODEX_SANDBOX=read-only` to restrict.
- Sessions are in-memory and lost on restart.
- Mistral and Ollama providers are stateless proxies — session continuity is not applicable.

## License

MIT

Created in [T3 Code](https://t3.codes).
