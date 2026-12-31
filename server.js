'use strict';

const http = require('http');
const crypto = require('crypto');
const { resolveProvider, listAllModels, PROVIDERS } = require('./src/providers');
const { SessionStore } = require('./src/sessions');
const { messagesToPrompt, lastUserMessage, extractSystemPrompt } = require('./src/translate');

// ---------------------------------------------------------------------------
// Configuration (all via environment variables)
// ---------------------------------------------------------------------------

const CONFIG = {
  port: parseInt(process.env.PORT || '8080', 10),
  host: process.env.HOST || '127.0.0.1',
  apiKey: process.env.CHAT2API_KEY || '',           // empty = no auth
};

const sessions = new SessionStore();

// ---------------------------------------------------------------------------
// OpenAI response helpers
// ---------------------------------------------------------------------------

function chatCompletionResponse(id, model, text, threadId, provider, usage) {
  return {
    id: `chatcmpl-${id}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: 'stop',
      },
    ],
    usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    // Extra fields (ignored by OpenAI clients):
    codex_thread_id: threadId || undefined,
    provider,
  };
}

function sseChunk(id, model, delta) {
  return {
    id: `chatcmpl-${id}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: null }],
  };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function sendError(res, status, message, type = 'server_error') {
  sendJson(res, status, {
    error: { message, type, code: null },
  });
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function checkAuth(req) {
  if (!CONFIG.apiKey) return true;
  const header = req.headers.authorization || '';
  return header === `Bearer ${CONFIG.apiKey}`;
}

async function handleChatCompletions(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (err) {
    sendError(res, 400, `Invalid JSON body: ${err.message}`, 'invalid_request_error');
    return;
  }

  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    sendError(res, 400, '"messages" must be a non-empty array', 'invalid_request_error');
    return;
  }

  const model = body.model || '';
  const wantsStream = body.stream === true;
  const sessionId = req.headers['x-chat2api-session'] || null;
  const explicitProvider = req.headers['x-chat2api-provider'] || null;

  // Resolve which provider handles this request.
  const { name: providerName, provider } = resolveProvider(model, explicitProvider);

  // Session lookup is namespaced per provider.
  const existingThreadId = sessionId ? sessions.get(providerName, sessionId) : null;

  const requestId = crypto.randomUUID();

  // CLI-based providers (codex, claude) need a flattened prompt string.
  // HTTP-based providers (mistral, ollama) take the original messages.
  const isCliProvider = providerName === 'codex' || providerName === 'claude';

  let prompt = '';
  let systemPrompt = '';
  if (isCliProvider) {
    prompt = existingThreadId
      ? lastUserMessage(messages)
      : messagesToPrompt(messages);
    systemPrompt = extractSystemPrompt(messages);
    if (!prompt.trim()) {
      sendError(res, 400, 'Could not extract any text from messages', 'invalid_request_error');
      return;
    }
  }

  if (wantsStream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(': stream start\n\n');

    const responseModel = model || `${providerName}-default`;
    let emittedAny = false;
    const onDelta = (delta) => {
      if (delta) {
        res.write(`data: ${JSON.stringify(sseChunk(requestId, responseModel, { content: delta }))}\n\n`);
        emittedAny = true;
      }
    };

    try {
      const result = isCliProvider
        ? await provider.streamComplete({ prompt, model: model || undefined, threadId: existingThreadId || undefined, systemPrompt, onDelta })
        : await provider.streamComplete({ body, onDelta });

      if (sessionId && result.threadId) sessions.set(providerName, sessionId, result.threadId);

      // Flush anything not yet streamed.
      if (!emittedAny && result.text) onDelta(result.text);

      res.write(`data: ${JSON.stringify({
        ...sseChunk(requestId, result.model || responseModel, {}),
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (err) {
      res.write(`data: ${JSON.stringify({ error: { message: err.message, type: 'server_error' } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    }
    return;
  }

  // Non-streaming path.
  try {
    const result = isCliProvider
      ? await provider.complete({ prompt, model: model || undefined, threadId: existingThreadId || undefined, systemPrompt })
      : await provider.complete({ body });

    if (sessionId && result.threadId) sessions.set(providerName, sessionId, result.threadId);

    sendJson(res, 200, chatCompletionResponse(
      requestId,
      result.model || model || `${providerName}-default`,
      result.text,
      result.threadId,
      providerName,
      result.usage
    ));
  } catch (err) {
    sendError(res, 502, err.message);
  }
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-chat2api-session, x-chat2api-provider',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  if (path === '/health') {
    sendJson(res, 200, {
      status: 'ok',
      providers: Object.keys(PROVIDERS),
    });
    return;
  }

  if (!checkAuth(req)) {
    sendError(res, 401, 'Invalid or missing API key', 'authentication_error');
    return;
  }

  if (path === '/v1/models' && req.method === 'GET') {
    const allModels = await listAllModels();
    const data = [];
    for (const [providerName, models] of Object.entries(allModels)) {
      for (const id of models) {
        data.push({ id, object: 'model', created: 0, owned_by: providerName });
      }
    }
    sendJson(res, 200, { object: 'list', data });
    return;
  }

  if (path === '/v1/chat/completions' && req.method === 'POST') {
    await handleChatCompletions(req, res);
    return;
  }

  sendError(res, 404, `Not found: ${req.method} ${path}`, 'not_found');
});

server.listen(CONFIG.port, CONFIG.host, () => {
  console.log(`chat2api listening on http://${CONFIG.host}:${CONFIG.port}`);
  console.log(`  Providers    : ${Object.keys(PROVIDERS).join(', ')}`);
  console.log(`  Auth         : ${CONFIG.apiKey ? 'enabled' : 'disabled'}`);
  console.log(`  Endpoints    : POST /v1/chat/completions, GET /v1/models, GET /health`);
});
