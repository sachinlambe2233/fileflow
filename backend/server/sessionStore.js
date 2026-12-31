'use strict';

const crypto = require('crypto');
const {
  timingSafeEqualStr,
  normalizePairingCode,
  sanitizeDeviceLabel,
  isValidSessionId,
  isValidToken,
} = require('./security');

// Unambiguous uppercase alphanumeric alphabet (no 0/O/1/I)
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generatePairingCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function formatPairingCode(code) {
  if (!code || code.length !== 6) return code;
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

/**
 * In-memory ephemeral session store with single-use QR join tokens,
 * pairing codes, TTL expiration, and anti-replay protection.
 * No file data or permanent user records are ever stored.
 */
class SessionStore {
  constructor(options = {}) {
    this.unusedTtlMs = options.unusedTtlMs || 600_000;
    this.activeTtlMs = options.activeTtlMs || 7_200_000;
    this.cleanupIntervalMs = options.cleanupIntervalMs || 30_000;
    this.maxSessions = options.maxSessions || 5000;
    this.onExpire = typeof options.onExpire === 'function' ? options.onExpire : () => {};

    /** @type {Map<string, object>} */
    this.sessions = new Map();
    /** @type {Map<string, string>} pairingCode -> sessionId */
    this.codeIndex = new Map();
    /** @type {Set<string>} track expired IDs briefly so callers get explicit "expired" errors */
    this.expiredIds = new Map(); // sessionId -> expiredAt

    this.timer = setInterval(() => this.sweepExpired(), this.cleanupIntervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  _allocateUniqueCode() {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const code = generatePairingCode(6);
      if (!this.codeIndex.has(code)) return code;
    }
    throw new Error('Unable to allocate unique pairing code');
  }

  createSession({ hostLabel = 'Host Device', hostIp = 'unknown' } = {}) {
    if (this.sessions.size >= this.maxSessions) {
      this.sweepExpired();
      if (this.sessions.size >= this.maxSessions) {
        const err = new Error('Server is temporarily at session capacity. Please try again shortly.');
        err.statusCode = 503;
        throw err;
      }
    }

    const now = Date.now();
    const sessionId = crypto.randomBytes(16).toString('hex');
    const hostToken = crypto.randomBytes(24).toString('base64url');
    const joinToken = crypto.randomBytes(24).toString('base64url');
    const pairingCode = this._allocateUniqueCode();

    const session = {
      id: sessionId,
      pairingCode,
      hostToken,
      joinToken, // burned on first successful peer join (single-use)
      joinTokenUsed: false,
      peerToken: null, // issued only to the authorized paired peer for safe reconnects
      reconnectToken: null, // short-lived single-use token issued by host to re-pair disconnected peer
      reconnectTokenExpiresAt: 0,
      status: 'waiting', // waiting | paired | closed
      direction: null, // null | 'peer-to-host' | 'host-to-peer'
      createdAt: now,
      updatedAt: now,
      expiresAt: now + this.unusedTtlMs,
      host: {
        socketId: null,
        connected: false,
        label: sanitizeDeviceLabel(hostLabel, 'PC'),
        ip: hostIp,
        disconnectedAt: null,
      },
      peer: {
        socketId: null,
        connected: false,
        label: null,
        ip: null,
        disconnectedAt: null,
      },
    };

    this.sessions.set(sessionId, session);
    this.codeIndex.set(pairingCode, sessionId);

    return {
      session,
      hostToken,
      joinToken,
      pairingCode,
      formattedCode: formatPairingCode(pairingCode),
    };
  }

  getSession(sessionId) {
    if (!isValidSessionId(sessionId)) return null;
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this._expireSession(session);
      return null;
    }
    return session;
  }

  isRecentlyExpired(sessionId) {
    return isValidSessionId(sessionId) && this.expiredIds.has(sessionId);
  }

  lookupByCode(rawCode) {
    const code = normalizePairingCode(rawCode);
    if (!code || code.length !== 6) return { valid: false, reason: 'invalid_code' };
    const sessionId = this.codeIndex.get(code);
    if (!sessionId) return { valid: false, reason: 'not_found_or_expired' };
    const session = this.getSession(sessionId);
    if (!session) return { valid: false, reason: 'expired' };
    if (session.joinTokenUsed) return { valid: false, reason: 'already_paired' };
    return {
      valid: true,
      expiresAt: session.expiresAt,
      status: session.status,
      formattedCode: formatPairingCode(session.pairingCode),
    };
  }

  attachHost(sessionId, hostToken, socketId, deviceLabel) {
    if (!isValidSessionId(sessionId)) {
      return { ok: false, reason: 'invalid_session' };
    }
    const session = this.getSession(sessionId);
    if (!session) {
      return {
        ok: false,
        reason: this.isRecentlyExpired(sessionId) ? 'session_expired' : 'session_not_found',
      };
    }
    if (!isValidToken(hostToken) || !timingSafeEqualStr(session.hostToken, hostToken)) {
      return { ok: false, reason: 'unauthorized' };
    }

    const previousSocketId = session.host.socketId;
    session.host.socketId = socketId;
    session.host.connected = true;
    session.host.disconnectedAt = null;
    if (deviceLabel) {
      session.host.label = sanitizeDeviceLabel(deviceLabel, session.host.label);
    }
    session.updatedAt = Date.now();

    return { ok: true, session, previousSocketId };
  }

  /**
   * Issue a short-lived, single-use reconnect token for an existing paired session
   * so the disconnected mobile device can re-scan the active QR without creating a
   * duplicate session.
   */
  issueReconnectToken(sessionId, ttlMs = 300_000) {
    const session = this.getSession(sessionId);
    if (!session || session.status !== 'paired') {
      return { ok: false, reason: 'session_expired_or_unpaired' };
    }
    if (session.peer.connected) {
      return { ok: false, reason: 'peer_still_connected' };
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    session.reconnectToken = token;
    session.reconnectTokenExpiresAt = expiresAt;
    session.updatedAt = Date.now();
    return { ok: true, reconnectToken: token, expiresAt, session };
  }

  /**
   * Join a session as the paired peer using one of:
   *  1) Reconnect with valid peerToken (already paired device)
   *  2) Reconnect with valid single-use reconnectToken issued by host (when peer is disconnected)
   *  3) First-time join with valid single-use joinToken (from QR code)
   *  4) First-time join with valid 6-character manual pairingCode
   */
  joinPeer({ sessionId, joinToken, reconnectToken, pairingCode, peerToken, socketId, deviceLabel, peerIp }) {
    let session = null;

    if (pairingCode) {
      const code = normalizePairingCode(pairingCode);
      const id = this.codeIndex.get(code);
      if (!id) return { ok: false, reason: 'invalid_or_expired_code' };
      session = this.getSession(id);
      if (!session) return { ok: false, reason: 'session_expired' };
    } else if (sessionId) {
      if (!isValidSessionId(sessionId)) return { ok: false, reason: 'invalid_session' };
      session = this.getSession(sessionId);
      if (!session) {
        return {
          ok: false,
          reason: this.isRecentlyExpired(sessionId) ? 'session_expired' : 'session_not_found',
        };
      }
    } else {
      return { ok: false, reason: 'missing_credentials' };
    }

    // Path 1: Reconnecting peer with its issued peerToken
    if (peerToken && session.peerToken) {
      if (isValidToken(peerToken) && timingSafeEqualStr(session.peerToken, peerToken)) {
        const previousSocketId = session.peer.socketId;
        session.peer.socketId = socketId;
        session.peer.connected = true;
        session.peer.disconnectedAt = null;
        if (deviceLabel) {
          session.peer.label = sanitizeDeviceLabel(deviceLabel, session.peer.label || 'Mobile');
        }
        session.updatedAt = Date.now();
        session.expiresAt = Date.now() + this.activeTtlMs;
        return {
          ok: true,
          reconnected: true,
          session,
          peerToken: session.peerToken,
          previousSocketId,
        };
      }
      return { ok: false, reason: 'unauthorized' };
    }

    // Path 1b: Reconnecting via host-issued single-use reconnectToken (only if peer slot is disconnected)
    if (reconnectToken && session.status === 'paired') {
      if (session.peer.connected) {
        return { ok: false, reason: 'session_already_paired' };
      }
      if (
        !session.reconnectToken ||
        Date.now() > session.reconnectTokenExpiresAt ||
        !isValidToken(reconnectToken) ||
        !timingSafeEqualStr(session.reconnectToken, reconnectToken)
      ) {
        return { ok: false, reason: 'invalid_or_expired_reconnect' };
      }

      // Burn single-use reconnectToken & rotate peerToken exclusively for the reconnected device
      session.reconnectToken = null;
      session.reconnectTokenExpiresAt = 0;
      const rotatedPeerToken = crypto.randomBytes(24).toString('base64url');
      const previousSocketId = session.peer.socketId;
      session.peerToken = rotatedPeerToken;
      session.peer.socketId = socketId;
      session.peer.connected = true;
      session.peer.disconnectedAt = null;
      if (deviceLabel) {
        session.peer.label = sanitizeDeviceLabel(deviceLabel, session.peer.label || 'Mobile');
      }
      session.peer.ip = peerIp || session.peer.ip;
      session.updatedAt = Date.now();
      session.expiresAt = Date.now() + this.activeTtlMs;

      return {
        ok: true,
        reconnected: true,
        session,
        peerToken: rotatedPeerToken,
        previousSocketId,
      };
    }

    // Path 2 & 3: First-time join — reject if join token was already consumed
    if (session.joinTokenUsed || !session.joinToken) {
      return { ok: false, reason: 'session_already_paired' };
    }

    let authorized = false;
    if (joinToken && isValidToken(joinToken) && timingSafeEqualStr(session.joinToken, joinToken)) {
      authorized = true;
    } else if (
      pairingCode &&
      timingSafeEqualStr(session.pairingCode, normalizePairingCode(pairingCode))
    ) {
      authorized = true;
    }

    if (!authorized) {
      return { ok: false, reason: 'invalid_join_token' };
    }

    // Burn single-use QR join token & remove pairing code from lookup index immediately
    session.joinToken = null;
    session.joinTokenUsed = true;
    this.codeIndex.delete(session.pairingCode);

    // Issue ephemeral peerToken exclusively to the newly paired peer
    const issuedPeerToken = crypto.randomBytes(24).toString('base64url');
    session.peerToken = issuedPeerToken;
    session.status = 'paired';
    session.peer.socketId = socketId;
    session.peer.connected = true;
    session.peer.disconnectedAt = null;
    session.peer.label = sanitizeDeviceLabel(deviceLabel, 'Mobile Device');
    session.peer.ip = peerIp || null;
    session.updatedAt = Date.now();
    session.expiresAt = Date.now() + this.activeTtlMs;

    return {
      ok: true,
      reconnected: false,
      session,
      peerToken: issuedPeerToken,
      previousSocketId: null,
    };
  }

  verifyParticipantToken(sessionId, token) {
    const session = this.getSession(sessionId);
    if (!session || !isValidToken(token)) return null;
    if (timingSafeEqualStr(session.hostToken, token)) return { session, role: 'host' };
    if (session.peerToken && timingSafeEqualStr(session.peerToken, token)) {
      return { session, role: 'peer' };
    }
    return null;
  }

  setDirection(sessionId, direction) {
    const session = this.getSession(sessionId);
    if (!session) return null;
    if (direction !== null && direction !== 'peer-to-host' && direction !== 'host-to-peer') {
      return null;
    }
    session.direction = direction;
    session.updatedAt = Date.now();
    session.expiresAt = Date.now() + this.activeTtlMs;
    return session;
  }

  markDisconnected(sessionId, role, socketId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const slot = role === 'host' ? session.host : session.peer;
    if (slot.socketId !== socketId) return null;
    slot.connected = false;
    slot.socketId = null;
    slot.disconnectedAt = Date.now();
    session.updatedAt = Date.now();
    return session;
  }

  _recordExpiredId(sessionId) {
    this.expiredIds.set(sessionId, Date.now());
    // Hard cap prevents unbounded memory growth under churn DoS
    if (this.expiredIds.size > 10_000) {
      const oldestKey = this.expiredIds.keys().next().value;
      if (oldestKey !== undefined) this.expiredIds.delete(oldestKey);
    }
  }

  deleteSession(sessionId, reason = 'closed') {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);
    this.codeIndex.delete(session.pairingCode);
    if (reason === 'expired') {
      this._recordExpiredId(sessionId);
    }
    return true;
  }

  _expireSession(session) {
    this.sessions.delete(session.id);
    this.codeIndex.delete(session.pairingCode);
    this._recordExpiredId(session.id);
    try {
      this.onExpire(session);
    } catch {
      // ignore listener errors during cleanup
    }
  }

  sweepExpired() {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (now > session.expiresAt) {
        this._expireSession(session);
      }
    }
    // Keep recently-expired IDs for 30 minutes to show accurate expiry messages
    const expireCacheCutoff = now - 30 * 60_000;
    for (const [id, at] of this.expiredIds.entries()) {
      if (at < expireCacheCutoff) {
        this.expiredIds.delete(id);
      }
    }
  }

  getPublicSnapshot(session) {
    return {
      sessionId: session.id,
      status: session.status,
      direction: session.direction,
      expiresAt: session.expiresAt,
      host: {
        connected: session.host.connected,
        label: session.host.label,
      },
      peer: {
        connected: session.peer.connected,
        label: session.peer.label,
      },
    };
  }

  getStats() {
    let waiting = 0;
    let paired = 0;
    for (const session of this.sessions.values()) {
      if (session.status === 'waiting') waiting += 1;
      else if (session.status === 'paired') paired += 1;
    }
    return { total: this.sessions.size, waiting, paired };
  }

  destroy() {
    clearInterval(this.timer);
    this.sessions.clear();
    this.codeIndex.clear();
    this.expiredIds.clear();
  }
}

module.exports = {
  SessionStore,
  formatPairingCode,
};
