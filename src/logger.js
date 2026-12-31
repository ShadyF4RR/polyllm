'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Request logging — writes JSONL audit logs to a file.
 *
 * Config (env):
 *   POLYLLM_LOG_FILE  – path to log file (default: empty = disabled)
 *   POLYLLM_LOG_BODY  – set to "1" to include request/response bodies (default: off)
 *
 * Each line is a JSON object:
 *   { ts, method, path, provider, model, alias, status, latency_ms, 
 *     input_tokens, output_tokens, error, session_id, fallback_used }
 */

const CONFIG = {
  logFile: process.env.POLYLLM_LOG_FILE || '',
  logBody: process.env.POLYLLM_LOG_BODY === '1',
};

let stream = null;

function init() {
  if (!CONFIG.logFile) return;
  try {
    const dir = path.dirname(CONFIG.logFile);
    if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    stream = fs.createWriteStream(CONFIG.logFile, { flags: 'a' });
  } catch (err) {
    console.error(`Failed to open log file ${CONFIG.logFile}: ${err.message}`);
  }
}

// Init on module load.
init();

/**
 * Log a request record. All fields are optional.
 */
function log(record) {
  if (!stream) return;
  const entry = {
    ts: new Date().toISOString(),
    ...record,
  };
  try {
    stream.write(JSON.stringify(entry) + '\n');
  } catch { /* never let logging crash the server */ }
}

/** Flush and close the log stream (for graceful shutdown). */
function close() {
  if (stream) {
    stream.end();
    stream = null;
  }
}

module.exports = { log, close, isEnabled: () => !!CONFIG.logFile, logBody: CONFIG.logBody };
