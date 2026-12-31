'use strict';

/**
 * In-memory store mapping client-supplied session IDs to provider thread IDs.
 * Keys are namespaced by provider (e.g. "codex:abc123") to avoid collisions
 * when the same session ID is used across providers.
 *
 * Sessions expire after `ttlMs` of inactivity (default 1 hour).
 */
class SessionStore {
  constructor(ttlMs = 60 * 60 * 1000) {
    this.ttlMs = ttlMs;
    this.map = new Map(); // "provider:sessionId" -> { threadId, updatedAt }
  }

  _key(provider, sessionId) {
    return `${provider}:${sessionId}`;
  }

  get(provider, sessionId) {
    const key = this._key(provider, sessionId);
    const entry = this.map.get(key);
    if (!entry) return null;
    if (Date.now() - entry.updatedAt > this.ttlMs) {
      this.map.delete(key);
      return null;
    }
    return entry.threadId;
  }

  set(provider, sessionId, threadId) {
    this.map.set(this._key(provider, sessionId), { threadId, updatedAt: Date.now() });
  }
}

module.exports = { SessionStore };
