#!/usr/bin/env node
'use strict';

/**
 * Mock provider binaries for testing chat2api without live API quota.
 *
 * Usage as codex:   node mock-providers.js codex exec [args...] -
 * Usage as claude:  node mock-providers.js claude -p [args...] -
 *
 * Set CODEX_PATH="node test/mock-providers.js codex"
 * Set CLAUDE_PATH="node test/mock-providers.js claude"
 */

const readline = require('readline');

const [provider, ...args] = process.argv.slice(2);

const rl = readline.createInterface({ input: process.stdin });
let prompt = '';
rl.on('line', (line) => { prompt += line + '\n'; });
rl.on('close', () => {
  if (provider === 'codex') mockCodex(args, prompt);
  else if (provider === 'claude') mockClaude(args, prompt);
  else {
    console.error(`Unknown mock provider: ${provider}`);
    process.exit(1);
  }
});

function mockCodex(args, prompt) {
  const isResume = args.includes('resume');
  const resumeIdx = args.indexOf('resume');
  const resumedThreadId = isResume ? args[resumeIdx + 1] : null;
  const threadId = resumedThreadId || 'mock-codex-' + Date.now();
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

  emit({ type: 'thread.started', thread_id: threadId });
  emit({ type: 'turn.started' });

  const itemId = 'item-1';
  const fullText = isResume
    ? `[codex] Resumed ${resumedThreadId}. You said: ${prompt.trim().slice(0, 80)}`
    : `[codex] Echo: ${prompt.trim().slice(0, 200)}`;

  emit({ type: 'item.started', item: { id: itemId, type: 'agent_message', text: '' } });
  const third = Math.ceil(fullText.length / 3);
  for (let i = 1; i <= 3; i++) {
    emit({ type: 'item.updated', item: { id: itemId, type: 'agent_message', text: fullText.slice(0, third * i) } });
  }
  emit({ type: 'item.completed', item: { id: itemId, type: 'agent_message', text: fullText } });
  emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 20 } });
}

function mockClaude(args, prompt) {
  const isResume = args.includes('--resume');
  const resumeIdx = args.indexOf('--resume');
  const resumedSessionId = isResume ? args[resumeIdx + 1] : null;
  const sessionId = resumedSessionId || 'mock-claude-' + Date.now();
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

  emit({
    type: 'system', subtype: 'init', session_id: sessionId,
    model: 'claude-haiku-4-5-20251001', cwd: process.cwd(),
    tools: [], permissionMode: 'default',
  });

  const fullText = isResume
    ? `[claude] Resumed ${resumedSessionId}. You said: ${prompt.trim().slice(0, 80)}`
    : `[claude] Echo: ${prompt.trim().slice(0, 200)}`;

  // Stream in 3 chunks via assistant events with growing text.
  const third = Math.ceil(fullText.length / 3);
  for (let i = 1; i <= 3; i++) {
    emit({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: fullText.slice(0, third * i) }],
      },
      session_id: sessionId,
    });
  }

  emit({
    type: 'result', subtype: 'success', is_error: false,
    result: fullText, session_id: sessionId,
    usage: { input_tokens: 10, output_tokens: 20 },
    total_cost_usd: 0.001,
  });
}
