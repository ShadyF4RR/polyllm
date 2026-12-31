'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Codex CLI provider.
 * Runs `codex exec --json` and parses the JSONL event stream.
 *
 * Config (env):
 *   CODEX_PATH        – binary name/path (default: "codex")
 *   CODEX_CWD         – working directory for the agent
 *   CODEX_SANDBOX     – read-only | workspace-write | danger-full-access
 *   CODEX_TIMEOUT_MS  – kill timeout (default: 600000)
 *   CODEX_EXTRA_ARGS  – extra flags appended to every call
 */

const CONFIG = {
  codexPath: process.env.CODEX_PATH || 'codex',
  cwd: process.env.CODEX_CWD || process.cwd(),
  sandbox: process.env.CODEX_SANDBOX || '',
  timeoutMs: parseInt(process.env.CODEX_TIMEOUT_MS || '600000', 10),
  extraArgs: (process.env.CODEX_EXTRA_ARGS || '').split(/\s+/).filter(Boolean),
};

function listModels() {
  try {
    const cachePath = path.join(os.homedir(), '.codex', 'models_cache.json');
    const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const slugs = (cache.models || [])
      .filter((m) => m.visibility === 'list' || m.supported_in_api)
      .map((m) => m.slug)
      .filter(Boolean);
    if (slugs.length) return slugs;
  } catch { /* fall through */ }
  return ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-5.6-luna'];
}

/**
 * @param {object} opts
 * @param {string} opts.prompt       Prompt text (sent via stdin)
 * @param {string} [opts.model]      Model override (-m)
 * @param {string} [opts.threadId]   Resume an existing thread
 * @param {(event: object) => void} [opts.onEvent]
 * @returns {Promise<{text: string, threadId: string|null, usage: object|null, model: string}>}
 */
function runExec(opts) {
  const { prompt, model, threadId, onEvent } = opts;

  return new Promise((resolve, reject) => {
    const args = ['exec'];
    if (threadId) args.push('resume', threadId);
    args.push('-');
    args.push('--json', '--ephemeral', '--skip-git-repo-check', '--color', 'never');
    if (model) args.push('-m', model);
    if (CONFIG.cwd) args.push('-C', CONFIG.cwd);
    if (CONFIG.sandbox) args.push('-s', CONFIG.sandbox);
    if (CONFIG.extraArgs.length) args.push(...CONFIG.extraArgs);

    const pathParts = CONFIG.codexPath.split(/\s+/).filter(Boolean);
    const command = pathParts[0];
    const prefixArgs = pathParts.slice(1);

    let child;
    try {
      child = spawn(command, [...prefixArgs, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      reject(new Error(`Failed to spawn codex: ${err.message}`));
      return;
    }

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`codex exec timed out after ${CONFIG.timeoutMs}ms`));
    }, CONFIG.timeoutMs);

    let threadIdSeen = null;
    const agentTexts = [];
    let usage = null;
    let fatalError = null;
    let stderrBuf = '';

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
        try { onEvent(event); } catch { /* listener errors must not kill the stream */ }
      }

      switch (event.type) {
        case 'thread.started':
          threadIdSeen = event.thread_id || null;
          break;
        case 'item.completed': {
          const item = event.item;
          if (item && item.type === 'agent_message' && typeof item.text === 'string') {
            agentTexts.push(item.text);
          }
          break;
        }
        case 'turn.completed':
          if (event.usage) usage = event.usage;
          break;
        case 'turn.failed':
          fatalError = (event.error && event.error.message) || 'codex turn failed';
          break;
        case 'error':
          fatalError = event.message || 'codex error';
          break;
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`codex spawn error: ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      rl.close();
      if (fatalError) { reject(new Error(fatalError)); return; }
      if (code !== 0 && agentTexts.length === 0) {
        reject(new Error(`codex exited with code ${code}${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`));
        return;
      }
      resolve({
        text: agentTexts.join('\n\n'),
        threadId: threadIdSeen,
        usage,
        model: model || 'codex-default',
      });
    });

    child.stdin.on('error', () => { /* EPIPE when codex exits early */ });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

module.exports = {
  name: 'codex',
  listModels,

  async complete({ prompt, model, threadId }) {
    return runExec({ prompt, model, threadId });
  },

  async streamComplete({ prompt, model, threadId, onDelta }) {
    const emitted = new Map();
    const result = await runExec({
      prompt,
      model,
      threadId,
      onEvent: (event) => {
        if (event.type === 'item.updated' || event.type === 'item.completed') {
          const item = event.item;
          if (item && item.type === 'agent_message' && typeof item.text === 'string') {
            const key = item.id || 'agent';
            const prev = emitted.get(key) || 0;
            if (item.text.length > prev) {
              emitted.set(key, item.text.length);
              onDelta(item.text.slice(prev));
            }
          }
        }
      },
    });
    return result;
  },
};
