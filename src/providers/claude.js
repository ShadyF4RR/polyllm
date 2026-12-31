'use strict';

const { spawn } = require('child_process');
const readline = require('readline');

/**
 * Claude Code CLI provider.
 * Runs `claude -p --output-format stream-json --verbose` and parses JSONL events.
 *
 * Event types:
 *   system    / init      – session start (session_id, model, tools)
 *   assistant             – assistant message with content[].text
 *   user                  – tool results
 *   result                – final result (result text, usage, session_id)
 *
 * Config (env):
 *   CLAUDE_PATH       – binary name/path (default: "claude")
 *   CLAUDE_CWD        – working directory
 *   CLAUDE_TIMEOUT_MS – kill timeout (default: 600000)
 *   CLAUDE_EXTRA_ARGS – extra flags appended to every call
 */

const CONFIG = {
  claudePath: process.env.CLAUDE_PATH || 'claude',
  cwd: process.env.CLAUDE_CWD || process.cwd(),
  timeoutMs: parseInt(process.env.CLAUDE_TIMEOUT_MS || '600000', 10),
  extraArgs: (process.env.CLAUDE_EXTRA_ARGS || '').split(/\s+/).filter(Boolean),
};

// Known Claude model aliases → full model IDs.
// The CLI accepts short names like "haiku" or "sonnet" too.
const KNOWN_MODELS = [
  'claude-opus-4-6',
  'claude-sonnet-4-6',
  'claude-haiku-4-5-20251001',
  'claude-sonnet-4-5-20250929',
  'claude-opus-4-5-20251101',
  'claude-3-5-haiku-20241022',
];

function listModels() {
  return KNOWN_MODELS;
}

/**
 * @param {object} opts
 * @param {string} opts.prompt       Prompt text (sent as positional arg via stdin)
 * @param {string} [opts.model]      Model override (--model)
 * @param {string} [opts.threadId]   Resume session (--resume)
 * @param {string} [opts.systemPrompt] System prompt (--system-prompt)
 * @param {(event: object) => void} [opts.onEvent]
 * @returns {Promise<{text: string, threadId: string|null, usage: object|null, model: string}>}
 */
function runClaude(opts) {
  const { prompt, model, threadId, systemPrompt, onEvent } = opts;

  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];

    if (model) args.push('--model', model);
    if (threadId) args.push('--resume', threadId);
    if (systemPrompt) args.push('--system-prompt', systemPrompt);
    if (CONFIG.extraArgs.length) args.push(...CONFIG.extraArgs);

    // Prompt via stdin to avoid shell-escaping issues.
    args.push('-');

    const pathParts = CONFIG.claudePath.split(/\s+/).filter(Boolean);
    const command = pathParts[0];
    const prefixArgs = pathParts.slice(1);

    let child;
    try {
      child = spawn(command, [...prefixArgs, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        cwd: CONFIG.cwd,
      });
    } catch (err) {
      reject(new Error(`Failed to spawn claude: ${err.message}`));
      return;
    }

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`claude timed out after ${CONFIG.timeoutMs}ms`));
    }, CONFIG.timeoutMs);

    let sessionId = null;
    let resultText = '';
    let usage = null;
    let fatalError = null;
    let modelUsed = model || 'claude-default';
    let stderrBuf = '';
    // Track the latest assistant message text for streaming deltas.
    let latestAssistantText = '';

    child.stderr.on('data', (d) => {
      stderrBuf += d.toString();
      if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-8192);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let event;
      try { event = JSON.parse(trimmed); } catch { return; }

      if (onEvent) {
        try { onEvent(event); } catch { /* noop */ }
      }

      switch (event.type) {
        case 'system':
          if (event.subtype === 'init') {
            sessionId = event.session_id || null;
            if (event.model) modelUsed = event.model;
          }
          break;

        case 'assistant': {
          // Full assistant message — extract text content.
          const content = event.message && event.message.content;
          if (Array.isArray(content)) {
            const text = content
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text)
              .join('');
            if (text) latestAssistantText = text;
          }
          if (event.session_id) sessionId = event.session_id;
          break;
        }

        case 'result':
          sessionId = event.session_id || sessionId;
          if (event.is_error) {
            fatalError = event.result || 'claude returned an error';
          } else {
            resultText = event.result || latestAssistantText;
          }
          if (event.usage) usage = event.usage;
          break;
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`claude spawn error: ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      rl.close();
      if (fatalError) { reject(new Error(fatalError)); return; }
      if (code !== 0 && !resultText && !latestAssistantText) {
        reject(new Error(`claude exited with code ${code}${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`));
        return;
      }
      resolve({
        text: resultText || latestAssistantText,
        threadId: sessionId,
        usage,
        model: modelUsed,
      });
    });

    child.stdin.on('error', () => { /* EPIPE */ });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

module.exports = {
  name: 'claude',
  listModels,

  async complete({ prompt, model, threadId, systemPrompt }) {
    return runClaude({ prompt, model, threadId, systemPrompt });
  },

  async streamComplete({ prompt, model, threadId, systemPrompt, onDelta }) {
    let emittedLength = 0;
    const result = await runClaude({
      prompt,
      model,
      threadId,
      systemPrompt,
      onEvent: (event) => {
        if (event.type === 'assistant') {
          const content = event.message && event.message.content;
          if (Array.isArray(content)) {
            const text = content
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text)
              .join('');
            if (text.length > emittedLength) {
              onDelta(text.slice(emittedLength));
              emittedLength = text.length;
            }
          }
        }
      },
    });
    // Flush anything not yet streamed.
    if (result.text.length > emittedLength) {
      onDelta(result.text.slice(emittedLength));
    }
    return result;
  },
};
