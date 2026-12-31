'use strict';

const http = require('http');
const crypto = require('crypto');
const { resolveProvider, listAllModels, PROVIDERS } = require('./src/providers');
const { SessionStore } = require('./src/sessions');
const { messagesToPrompt, lastUserMessage, extractSystemPrompt } = require('./src/translate');
const aliases = require('./src/aliases');
const logger = require('./src/logger');
const rateLimit = require('./src/ratelimit');
const fallback = require('./src/fallback');

// ---------------------------------------------------------------------------
// Configuration (all via environment variables)
// ---------------------------------------------------------------------------

const CONFIG = {
  port: parseInt(process.env.PORT || '8080', 10),
  host: process.env.HOST || '127.0.0.1',
  apiKey: process.env.POLYLLM_KEY || '',            // empty = no auth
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

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    ...extraHeaders,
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

/** Get a client identifier for rate limiting (API key or IP). */
function getClientId(req) {
  if (CONFIG.apiKey) {
    const header = req.headers.authorization || '';
    return header.replace('Bearer ', '') || req.socket.remoteAddress;
  }
  return req.socket.remoteAddress || 'unknown';
}

/**
 * Execute a completion with fallback chain support and per-provider thread
 * continuity.
 *
 * Each provider in the chain maintains its own thread for the session:
 * - If the provider already has a thread for this session, it resumes it
 *   (only the newest user message is sent).
 * - If not, it starts a fresh thread with the full flattened history.
 * - After success, the thread ID is stored under that provider's namespace.
 *
 * This means failover and failback both preserve each provider's native
 * agentic context (tool calls, file changes, etc.).
 */
async function executeWithFallback({
  providerName,
  model,
  body,
  messages,
  systemPrompt,
  sessionId,
  wantsStream,
  onDelta,
}) {
  const chain = [
    { provider: providerName, model },
    ...fallback.getChain(providerName),
  ];

  // Pre-compute both prompt variants — used depending on whether each
  // provider has an existing thread.
  const fullPrompt = messagesToPrompt(messages);
  const lastMessage = lastUserMessage(messages);

  let lastError = null;
  const attempts = [];

  for (let i = 0; i < chain.length; i++) {
    const attempt = chain[i];
    const isPrimary = i === 0;
    const attemptProviderName = attempt.provider;
    const attemptProvider = PROVIDERS[attemptProviderName];
    if (!attemptProvider) {
      attempts.push({ provider: attemptProviderName, error: 'unknown provider' });
      continue;
    }

    // Resolve the model for this attempt.
    let attemptModel = attempt.model || model;
    if (!isPrimary && !attempt.model) {
      attemptModel = undefined; // let provider use its default
    }

    const attemptIsCli = attemptProviderName === 'codex' || attemptProviderName === 'claude';

    // Look up this provider's own thread for the session.
    const attemptThreadId = sessionId
      ? sessions.get(attemptProviderName, sessionId)
      : null;

    // Compute the prompt for this specific attempt.
    let attemptPrompt = '';
    let attemptBody = null;
    if (attemptIsCli) {
      attemptPrompt = attemptThreadId ? lastMessage : fullPrompt;
      if (!attemptPrompt.trim()) {
        attempts.push({ provider: attemptProviderName, error: 'empty prompt' });
        continue;
      }
    } else {
      attemptBody = { ...body, model: attemptModel || body.model };
    }

    try {
      const result = wantsStream
        ? attemptIsCli
          ? await attemptProvider.streamComplete({
              prompt: attemptPrompt,
              model: attemptModel,
              threadId: attemptThreadId || undefined,
              systemPrompt,
              onDelta,
            })
          : await attemptProvider.streamComplete({ body: attemptBody, onDelta })
        : attemptIsCli
          ? await attemptProvider.complete({
              prompt: attemptPrompt,
              model: attemptModel,
              threadId: attemptThreadId || undefined,
              systemPrompt,
            })
          : await attemptProvider.complete({ body: attemptBody });

      // Store the thread ID under THIS provider's namespace.
      if (sessionId && result.threadId) {
        sessions.set(attemptProviderName, sessionId, result.threadId);
      }

      return {
        result,
        providerName: attemptProviderName,
        model: result.model || attemptModel || model,
        fallbackUsed: !isPrimary,
        attempts,
        threadResumed: !!attemptThreadId,
      };
    } catch (err) {
      lastError = err;
      attempts.push({ provider: attemptProviderName, error: err.message });
      // Continue to next fallback.
    }
  }

  // All attempts failed.
  const errMsg = attempts.length > 1
    ? `All providers failed. Attempts: ${attempts.map((a) => `${a.provider}: ${a.error}`).join('; ')}`
    : lastError?.message || 'Unknown error';
  throw new Error(errMsg);
}

async function handleChatCompletions(req, res) {
  const startTime = Date.now();
  const requestId = crypto.randomUUID();
  const clientId = getClientId(req);

  // --- Rate limiting ---
  const rate = rateLimit.check(clientId);
  if (!rate.allowed) {
    logger.log({
      method: 'POST',
      path: '/v1/chat/completions',
      status: 429,
      latency_ms: Date.now() - startTime,
      error: 'rate_limited',
      client: clientId,
    });
    res.writeHead(429, {
      'Content-Type': 'application/json',
      'Retry-After': Math.ceil(rate.retryAfterMs / 1000),
      'X-RateLimit-Remaining': '0',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({
      error: {
        message: `Rate limit exceeded. Retry after ${Math.ceil(rate.retryAfterMs / 1000)}s.`,
        type: 'rate_limit_error',
        code: 'rate_limit_exceeded',
      },
    }));
    return;
  }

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

  const originalModel = body.model || '';
  // --- Model alias resolution ---
  const model = aliases.resolveAlias(originalModel);
  const aliasUsed = model !== originalModel ? originalModel : null;

  const wantsStream = body.stream === true;
  const sessionId = req.headers['x-polyllm-session'] || null;
  const explicitProvider = req.headers['x-polyllm-provider'] || null;

  // Resolve which provider handles this request (after alias resolution).
  const { name: providerName } = resolveProvider(model, explicitProvider);

  const systemPrompt = extractSystemPrompt(messages);

  // Update body.model to the resolved model for HTTP providers.
  if (model) body.model = model;

  // --- Streaming path ---
  if (wantsStream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'X-RateLimit-Remaining': String(rate.remaining),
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
      const { result, providerName: usedProvider, model: usedModel, fallbackUsed, attempts, threadResumed } =
        await executeWithFallback({
          providerName,
          model: model || undefined,
          body,
          messages,
          systemPrompt,
          sessionId,
          wantsStream: true,
          onDelta,
        });

      // Flush anything not yet streamed.
      if (!emittedAny && result.text) onDelta(result.text);

      logger.log({
        method: 'POST',
        path: '/v1/chat/completions',
        provider: usedProvider,
        model: usedModel,
        alias: aliasUsed,
        status: 200,
        latency_ms: Date.now() - startTime,
        streaming: true,
        fallback_used: fallbackUsed,
        attempts: attempts.length,
        thread_resumed: threadResumed,
        session_id: sessionId,
        input_tokens: result.usage?.input_tokens || result.usage?.prompt_tokens || 0,
        output_tokens: result.usage?.output_tokens || result.usage?.completion_tokens || 0,
      });

      res.write(`data: ${JSON.stringify({
        ...sseChunk(requestId, usedModel || responseModel, {}),
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (err) {
      logger.log({
        method: 'POST',
        path: '/v1/chat/completions',
        provider: providerName,
        model,
        alias: aliasUsed,
        status: 502,
        latency_ms: Date.now() - startTime,
        streaming: true,
        error: err.message,
        session_id: sessionId,
      });
      res.write(`data: ${JSON.stringify({ error: { message: err.message, type: 'server_error' } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    }
    return;
  }

  // --- Non-streaming path ---
  try {
    const { result, providerName: usedProvider, model: usedModel, fallbackUsed, attempts, threadResumed } =
      await executeWithFallback({
        providerName,
        model: model || undefined,
        body,
        messages,
        systemPrompt,
        sessionId,
        wantsStream: false,
        onDelta: null,
      });

    logger.log({
      method: 'POST',
      path: '/v1/chat/completions',
      provider: usedProvider,
      model: usedModel,
      alias: aliasUsed,
      status: 200,
      latency_ms: Date.now() - startTime,
      streaming: false,
      fallback_used: fallbackUsed,
      attempts: attempts.length,
      thread_resumed: threadResumed,
      session_id: sessionId,
      input_tokens: result.usage?.input_tokens || result.usage?.prompt_tokens || 0,
      output_tokens: result.usage?.output_tokens || result.usage?.completion_tokens || 0,
    });

    sendJson(res, 200, chatCompletionResponse(
      requestId,
      usedModel || model || `${usedProvider}-default`,
      result.text,
      result.threadId,
      usedProvider,
      result.usage
    ), {
      'X-RateLimit-Remaining': String(rate.remaining),
    });
  } catch (err) {
    logger.log({
      method: 'POST',
      path: '/v1/chat/completions',
      provider: providerName,
      model,
      alias: aliasUsed,
      status: 502,
      latency_ms: Date.now() - startTime,
      streaming: false,
      error: err.message,
      session_id: sessionId,
    });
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
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-polyllm-session, x-polyllm-provider',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  if (path === '/health') {
    sendJson(res, 200, {
      status: 'ok',
      providers: Object.keys(PROVIDERS),
      features: {
        aliases: Object.keys(aliases.listAliases()).length > 0,
        logging: logger.isEnabled(),
        rate_limit: rateLimit.isEnabled(),
        fallback: Object.keys(fallback.listChains()).length > 0,
      },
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
    // Include aliases as models too.
    for (const [alias, target] of Object.entries(aliases.listAliases())) {
      data.push({ id: alias, object: 'model', created: 0, owned_by: 'alias', alias_of: target });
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
  const aliasList = aliases.listAliases();
  const fallbackChains = fallback.listChains();
  console.log(`polyllm listening on http://${CONFIG.host}:${CONFIG.port}`);
  console.log(`  Providers    : ${Object.keys(PROVIDERS).join(', ')}`);
  console.log(`  Auth         : ${CONFIG.apiKey ? 'enabled' : 'disabled'}`);
  console.log(`  Aliases      : ${Object.keys(aliasList).length > 0 ? Object.keys(aliasList).join(', ') : 'none'}`);
  console.log(`  Rate limit   : ${rateLimit.isEnabled() ? `${rateLimit.config.maxRequests} req/${rateLimit.config.windowMs / 1000}s` : 'disabled'}`);
  console.log(`  Logging      : ${logger.isEnabled() ? 'enabled' : 'disabled'}`);
  console.log(`  Fallbacks    : ${Object.keys(fallbackChains).length > 0 ? Object.entries(fallbackChains).map(([k, v]) => `${k}→${v.map((e) => typeof e === 'string' ? e : e.provider).join('→')}`).join(', ') : 'none'}`);
  console.log(`  Endpoints    : POST /v1/chat/completions, GET /v1/models, GET /health`);
});

// Graceful shutdown.
process.on('SIGINT', () => { logger.close(); process.exit(0); });
process.on('SIGTERM', () => { logger.close(); process.exit(0); });
