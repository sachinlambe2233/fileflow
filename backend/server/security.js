'use strict';

const crypto = require('crypto');

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Constant-time string comparison using SHA-256 digests so neither content nor length
 * leaks via timing differences.
 */
function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * In-memory sliding-window rate limiter with periodic pruning.
 */
class SlidingWindowRateLimiter {
  constructor(windowMs, maxHits) {
    this.windowMs = windowMs;
    this.maxHits = maxHits;
    this.buckets = new Map();
    this.pruneInterval = setInterval(() => this.prune(), Math.max(windowMs, 30_000));
    if (this.pruneInterval.unref) this.pruneInterval.unref();
  }

  allow(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const id = String(key || 'unknown');
    let hits = this.buckets.get(id);
    if (!hits) {
      hits = [];
      this.buckets.set(id, hits);
    }
    while (hits.length > 0 && hits[0] <= cutoff) {
      hits.shift();
    }
    if (hits.length >= this.maxHits) {
      return {
        allowed: false,
        retryAfterMs: Math.max(1000, hits[0] + this.windowMs - now),
        remaining: 0,
      };
    }
    hits.push(now);
    return {
      allowed: true,
      retryAfterMs: 0,
      remaining: Math.max(0, this.maxHits - hits.length),
    };
  }

  prune() {
    const cutoff = Date.now() - this.windowMs;
    for (const [key, hits] of this.buckets.entries()) {
      while (hits.length > 0 && hits[0] <= cutoff) {
        hits.shift();
      }
      if (hits.length === 0) {
        this.buckets.delete(key);
      }
    }
  }

  destroy() {
    clearInterval(this.pruneInterval);
    this.buckets.clear();
  }
}

function getClientIp(reqOrSocket, trustProxy = false) {
  if (!reqOrSocket) return 'unknown';
  // Only trust X-Forwarded-For when explicitly running behind a trusted reverse proxy
  if (trustProxy) {
    if (typeof reqOrSocket.ip === 'string' && reqOrSocket.ip) return reqOrSocket.ip;
    const xff = reqOrSocket.headers && reqOrSocket.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return (
    reqOrSocket.socket?.remoteAddress ||
    reqOrSocket.connection?.remoteAddress ||
    reqOrSocket.handshake?.address ||
    (typeof reqOrSocket.ip === 'string' && reqOrSocket.ip) ||
    'unknown'
  );
}

function isLocalHostname(hostname) {
  if (!hostname) return false;
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1') return true;
  if (clean.startsWith('10.') || clean.startsWith('192.168.')) return true;
  const parts = clean.split('.').map(Number);
  if (parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (clean.endsWith('.local')) return true;
  return false;
}

/**
 * Validate HTTP/WebSocket Origin headers to defend against CSWSH and unauthorized cross-origin access.
 */
function isAllowedOrigin(origin, reqHost, config) {
  // Non-browser clients / same-origin navigations may omit Origin
  if (!origin) return true;

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  if (config.allowedOrigins.has(parsed.origin)) {
    return true;
  }

  if (reqHost && parsed.host.toLowerCase() === String(reqHost).toLowerCase()) {
    return true;
  }

  // In development, permit local/LAN origins targeting the app port
  if (!config.isProd && isLocalHostname(parsed.hostname)) {
    return true;
  }

  return false;
}

/**
 * Strip path traversal, control chars, Unicode bidi overrides, and Windows reserved names.
 */
function sanitizeFilename(input) {
  if (typeof input !== 'string') return 'file';
  let name = input.replace(/[/\\]/g, '_');
  // Strip ASCII control characters and Unicode bidi override/isolate controls
  name = name.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '');
  name = name.replace(/[<>:"|?*]/g, '_');
  name = name.trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (!name || name === '.' || name === '..') name = 'file';
  if (RESERVED_WINDOWS_NAMES.test(name)) {
    name = `_${name}`;
  }
  if (name.length > 180) {
    const lastDot = name.lastIndexOf('.');
    if (lastDot > 120 && name.length - lastDot <= 16) {
      const ext = name.slice(lastDot);
      name = `${name.slice(0, 180 - ext.length)}${ext}`;
    } else {
      name = name.slice(0, 180);
    }
  }
  return name;
}

function sanitizeDeviceLabel(input, fallback = 'Unknown Device') {
  if (typeof input !== 'string') return fallback;
  const clean = input
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, 64);
  return clean || fallback;
}

function isValidSessionId(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

function isValidToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(value);
}

function normalizePairingCode(value) {
  if (typeof value !== 'string') return '';
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function isValidPairingCode(value) {
  const code = normalizePairingCode(value);
  return /^[A-HJ-NP-Z2-9]{6}$/.test(code);
}

function isValidSdp(sdp) {
  if (!sdp || typeof sdp !== 'object') return false;
  if (sdp.type !== 'offer' && sdp.type !== 'answer' && sdp.type !== 'pranswer') return false;
  if (typeof sdp.sdp !== 'string' || sdp.sdp.length === 0 || sdp.sdp.length > 65_536) return false;
  return true;
}

function isValidIceCandidate(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.candidate === '' || candidate.candidate === null) return true; // end-of-candidates signal
  if (typeof candidate.candidate !== 'string' || candidate.candidate.length > 4096) return false;
  if (candidate.sdpMid !== undefined && candidate.sdpMid !== null && typeof candidate.sdpMid !== 'string') {
    return false;
  }
  if (
    candidate.sdpMLineIndex !== undefined &&
    candidate.sdpMLineIndex !== null &&
    (!Number.isInteger(candidate.sdpMLineIndex) || candidate.sdpMLineIndex < 0 || candidate.sdpMLineIndex > 64)
  ) {
    return false;
  }
  return true;
}

function createExpressRateLimit(limiter, trustProxy = false) {
  return (req, res, next) => {
    const result = limiter.allow(getClientIp(req, trustProxy));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
      return res.status(429).json({
        error: 'Too many requests. Please slow down and try again shortly.',
        retryAfterMs: result.retryAfterMs,
      });
    }
    return next();
  };
}

function createCspDirectives(enableUpgradeInsecure = false) {
  return {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
    imgSrc: ["'self'", 'data:', 'blob:'],
    connectSrc: ["'self'", 'ws:', 'wss:'],
    mediaSrc: ["'self'", 'blob:'],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    frameAncestors: ["'none'"],
    formAction: ["'self'"],
    upgradeInsecureRequests: enableUpgradeInsecure ? [] : null,
  };
}

module.exports = {
  SlidingWindowRateLimiter,
  timingSafeEqualStr,
  getClientIp,
  isAllowedOrigin,
  sanitizeFilename,
  sanitizeDeviceLabel,
  isValidSessionId,
  isValidToken,
  normalizePairingCode,
  isValidPairingCode,
  isValidSdp,
  isValidIceCandidate,
  createExpressRateLimit,
  createCspDirectives,
};
