'use strict';

const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

function parseIntEnv(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseCsvEnv(value) {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function isPrivateIPv4(ip) {
  if (ip.startsWith('10.')) return true;
  if (ip.startsWith('192.168.')) return true;
  const parts = ip.split('.').map(Number);
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

/**
 * Detect the best local LAN IPv4 address for mobile QR testing on the same Wi-Fi.
 * Skips loopback, link-local, and virtual adapter names when a real Wi-Fi/Ethernet
 * interface is available.
 */
function getLanAddress() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(interfaces)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (iface.address.startsWith('169.254.')) continue;

      const lower = name.toLowerCase();
      let score = 0;
      if (isPrivateIPv4(iface.address)) score += 10;
      if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan')) score += 20;
      if (lower.includes('ethernet') || lower.startsWith('eth') || lower.startsWith('en')) score += 15;
      if (
        lower.includes('virtual') ||
        lower.includes('vmware') ||
        lower.includes('vbox') ||
        lower.includes('docker') ||
        lower.includes('vethernet') ||
        lower.includes('wsl') ||
        lower.includes('hyper-v')
      ) {
        score -= 30;
      }
      if (iface.address.startsWith('192.168.')) score += 5;

      candidates.push({ name, address: iface.address, score });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].address;
}

function normalizeOrigin(origin) {
  if (!origin) return '';
  try {
    const parsed = new URL(origin);
    return parsed.origin;
  } catch {
    return '';
  }
}

const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
const isProd = nodeEnv === 'production';
const port = parseIntEnv(process.env.PORT, 3000, 1, 65535);
const host = process.env.HOST || '0.0.0.0';
const tlsCertPath = process.env.TLS_CERT_PATH || '';
const tlsKeyPath = process.env.TLS_KEY_PATH || '';
const tlsEnabled = Boolean(
  tlsCertPath && tlsKeyPath && fs.existsSync(tlsCertPath) && fs.existsSync(tlsKeyPath)
);

const publicOrigin = normalizeOrigin(process.env.PUBLIC_ORIGIN);
const allowedOrigins = new Set([
  ...(publicOrigin ? [publicOrigin] : []),
  ...parseCsvEnv(process.env.ALLOWED_ORIGINS).map(normalizeOrigin).filter(Boolean),
]);

const stunUrls = parseCsvEnv(
  process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302,stun:stun.cloudflare.com:3478'
);
const turnUrls = parseCsvEnv(process.env.TURN_URLS);
const turnUsername = process.env.TURN_USERNAME || '';
const turnCredential = process.env.TURN_CREDENTIAL || '';
const turnSharedSecret = process.env.TURN_SHARED_SECRET || '';
const turnCredentialTtlSeconds = parseIntEnv(
  process.env.TURN_CREDENTIAL_TTL_SECONDS,
  3600,
  60,
  86400
);

const config = {
  nodeEnv,
  isProd,
  host,
  port,
  trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  tlsEnabled,
  tlsCertPath,
  tlsKeyPath,
  publicOrigin,
  allowedOrigins,
  lanIp: getLanAddress(),
  protocol: tlsEnabled ? 'https' : 'http',
  sessionUnusedTtlMs: parseIntEnv(process.env.SESSION_UNUSED_TTL_MS, 600_000, 30_000, 3_600_000),
  sessionActiveTtlMs: parseIntEnv(process.env.SESSION_ACTIVE_TTL_MS, 7_200_000, 60_000, 86_400_000),
  sessionCleanupIntervalMs: parseIntEnv(process.env.SESSION_CLEANUP_INTERVAL_MS, 30_000, 5_000, 300_000),
  rateLimitWindowMs: parseIntEnv(process.env.RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 600_000),
  rateLimitApiMax: parseIntEnv(process.env.RATE_LIMIT_API_MAX, 60, 5, 1000),
  rateLimitSessionCreateMax: parseIntEnv(process.env.RATE_LIMIT_SESSION_CREATE_MAX, 20, 2, 200),
  rateLimitSocketEventsMax: parseIntEnv(process.env.RATE_LIMIT_SOCKET_EVENTS_MAX, 240, 20, 2000),
  defaultChunkSize: parseIntEnv(process.env.DEFAULT_CHUNK_SIZE, 262_144, 16_384, 1_048_576),
  maxSessions: parseIntEnv(process.env.MAX_ACTIVE_SESSIONS, 5000, 50, 50_000),
  stunUrls,
  turnUrls,
  turnUsername,
  turnCredential,
  turnSharedSecret,
  turnCredentialTtlSeconds,
  isTurnConfigured() {
    if (turnUrls.length === 0) return false;
    return Boolean(turnSharedSecret || (turnUsername && turnCredential));
  },
  /**
   * Build ICE server configuration for a session.
   * Uses coturn REST ephemeral HMAC-SHA1 credentials when TURN_SHARED_SECRET is set.
   */
  buildIceConfig(sessionTag = 'peer') {
    const iceServers = [];

    if (stunUrls.length > 0) {
      iceServers.push({ urls: stunUrls });
    }

    let turnActive = false;
    if (turnUrls.length > 0) {
      if (turnSharedSecret) {
        const expiry = Math.floor(Date.now() / 1000) + turnCredentialTtlSeconds;
        const safeTag = String(sessionTag).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'peer';
        const username = `${expiry}:${safeTag}`;
        const credential = crypto
          .createHmac('sha1', turnSharedSecret)
          .update(username)
          .digest('base64');
        iceServers.push({ urls: turnUrls, username, credential });
        turnActive = true;
      } else if (turnUsername && turnCredential) {
        iceServers.push({ urls: turnUrls, username: turnUsername, credential: turnCredential });
        turnActive = true;
      }
    }

    return {
      iceServers,
      turnConfigured: turnActive,
      iceCandidatePoolSize: 10,
    };
  },
  /**
   * Resolve the origin embedded in QR joining URLs so mobile phones on the same Wi-Fi
   * receive a reachable LAN address instead of `localhost`.
   */
  resolvePublicOrigin(req) {
    if (publicOrigin) return publicOrigin;

    const forwardedHttps = this.trustProxy && req.get('x-forwarded-proto') === 'https';
    const reqProto = req.secure || forwardedHttps ? 'https' : protocolFallback();
    const rawHost = String(req.get('host') || '').trim();
    // Validate Host header syntax strictly to defend against Host header injection into QR URLs
    const safeHost = /^[a-zA-Z0-9.\-:\[\]]{1,253}$/.test(rawHost) ? rawHost : `localhost:${port}`;
    const hostname = safeHost.split(':')[0];

    const isLocalhost =
      hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';

    if (!isProd && isLocalhost && config.lanIp) {
      const portPart = safeHost.includes(':') ? `:${safeHost.split(':')[1]}` : `:${port}`;
      return `${reqProto}://${config.lanIp}${portPart}`;
    }

    return `${reqProto}://${safeHost}`;
  },
};

function protocolFallback() {
  return tlsEnabled ? 'https' : 'http';
}

module.exports = config;
