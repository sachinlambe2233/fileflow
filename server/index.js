'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const helmet = require('helmet');
const { Server: SocketIOServer } = require('socket.io');

const config = require('./config');
const { SessionStore } = require('./sessionStore');
const { generateQrSvg } = require('./qr');
const { attachSignaling } = require('./signaling');
const {
  SlidingWindowRateLimiter,
  isAllowedOrigin,
  sanitizeDeviceLabel,
  createExpressRateLimit,
  createCspDirectives,
  isValidSessionId,
} = require('./security');

function createFileFlowServer(overrides = {}) {
  const effectiveConfig = { ...config, ...overrides };
  const app = express();

  if (effectiveConfig.trustProxy) {
    app.set('trust proxy', 1);
  }

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: createCspDirectives(effectiveConfig.tlsEnabled),
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'no-referrer' },
    })
  );

  // Restrict powerful browser APIs — allow camera exclusively for same-origin QR scanning
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  });

  // Strict JSON size cap — no files are ever uploaded to the server
  app.use(express.json({ limit: '64kb' }));

  const apiLimiter = new SlidingWindowRateLimiter(
    effectiveConfig.rateLimitWindowMs,
    effectiveConfig.rateLimitApiMax
  );
  const createLimiter = new SlidingWindowRateLimiter(
    effectiveConfig.rateLimitWindowMs,
    effectiveConfig.rateLimitSessionCreateMax
  );

  let signalingHandle = null;
  const sessionStore = new SessionStore({
    unusedTtlMs: effectiveConfig.sessionUnusedTtlMs,
    activeTtlMs: effectiveConfig.sessionActiveTtlMs,
    cleanupIntervalMs: effectiveConfig.sessionCleanupIntervalMs,
    maxSessions: effectiveConfig.maxSessions,
    onExpire: (session) => {
      if (signalingHandle) signalingHandle.notifyExpired(session);
    },
  });

  // Origin check helper for API routes
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const origin = req.get('origin');
    if (origin && !isAllowedOrigin(origin, req.get('host'), effectiveConfig)) {
      return res.status(403).json({ error: 'Cross-origin request blocked by security policy.' });
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Session-Token');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  app.use('/api', createExpressRateLimit(apiLimiter, effectiveConfig.trustProxy));

  // Health endpoint (safe, no secrets)
  app.get('/api/health', (_req, res) => {
    const stats = sessionStore.getStats();
    res.json({
      status: 'ok',
      service: 'FileFlow',
      version: '1.0.0',
      uptimeSeconds: Math.floor(process.uptime()),
      activeSessions: stats.total,
      turnConfigured: effectiveConfig.isTurnConfigured(),
      tlsEnabled: effectiveConfig.tlsEnabled,
    });
  });

  // Safe public client configuration
  app.get('/api/config', (req, res) => {
    const publicOrigin = effectiveConfig.resolvePublicOrigin(req);
    res.json({
      defaultChunkSize: effectiveConfig.defaultChunkSize,
      unusedTtlMs: effectiveConfig.sessionUnusedTtlMs,
      activeTtlMs: effectiveConfig.sessionActiveTtlMs,
      turnConfigured: effectiveConfig.isTurnConfigured(),
      tlsEnabled: effectiveConfig.tlsEnabled,
      publicOrigin,
      lanIp: effectiveConfig.isProd ? null : effectiveConfig.lanIp,
      isProd: effectiveConfig.isProd,
    });
  });

  // Create a new short-lived QR pairing session
  app.post('/api/sessions', createExpressRateLimit(createLimiter, effectiveConfig.trustProxy), async (req, res) => {
    try {
      const hostLabel = sanitizeDeviceLabel(req.body?.deviceLabel, 'PC');
      const created = sessionStore.createSession({
        hostLabel,
        hostIp: req.ip,
      });

      const baseOrigin = effectiveConfig.resolvePublicOrigin(req);
      // Place the short-lived joinToken in the URL hash fragment so it is NOT sent
      // in HTTP server access logs or Referer headers when scanned by mobile cameras.
      const joinUrl = `${baseOrigin}/join?s=${created.session.id}#t=${created.joinToken}`;
      const qrSvg = await generateQrSvg(joinUrl);
      const iceConfig = effectiveConfig.buildIceConfig(`host-${created.session.id.slice(0, 8)}`);

      return res.status(201).json({
        sessionId: created.session.id,
        hostToken: created.hostToken,
        pairingCode: created.pairingCode,
        formattedCode: created.formattedCode,
        joinUrl,
        qrSvg,
        expiresAt: created.session.expiresAt,
        ttlMs: effectiveConfig.sessionUnusedTtlMs,
        iceConfig,
        networkInfo: {
          baseOrigin,
          usingLanIp: Boolean(
            !effectiveConfig.publicOrigin &&
              !effectiveConfig.isProd &&
              effectiveConfig.lanIp &&
              baseOrigin.includes(effectiveConfig.lanIp)
          ),
          turnConfigured: iceConfig.turnConfigured,
          tlsEnabled: effectiveConfig.tlsEnabled || baseOrigin.startsWith('https://'),
        },
      });
    } catch (err) {
      const code = err.statusCode || 500;
      return res.status(code).json({
        error: code === 503 ? err.message : 'Could not create a pairing session.',
      });
    }
  });

  // Validate a manual 6-character pairing code without exposing secrets
  app.get('/api/sessions/lookup/:code', (req, res) => {
    const result = sessionStore.lookupByCode(req.params.code);
    if (!result.valid) {
      return res.status(404).json({ valid: false, reason: result.reason });
    }
    return res.json(result);
  });

  // Authenticated session status endpoint
  app.get('/api/sessions/:id/status', (req, res) => {
    const sessionId = req.params.id;
    const token = req.get('x-session-token');
    if (!isValidSessionId(sessionId)) {
      return res.status(400).json({ error: 'Invalid session identifier.' });
    }
    if (sessionStore.isRecentlyExpired(sessionId)) {
      return res.status(410).json({ error: 'Session expired.', reason: 'session_expired' });
    }
    const verified = sessionStore.verifyParticipantToken(sessionId, token);
    if (!verified) {
      return res.status(401).json({ error: 'Unauthorized or invalid session.' });
    }
    return res.json({
      role: verified.role,
      snapshot: sessionStore.getPublicSnapshot(verified.session),
    });
  });

  // Authenticated session termination & immediate memory wipe
  app.delete('/api/sessions/:id', (req, res) => {
    const sessionId = req.params.id;
    const token = req.get('x-session-token');
    const verified = sessionStore.verifyParticipantToken(sessionId, token);
    if (!verified) {
      return res.status(401).json({ error: 'Unauthorized or invalid session.' });
    }
    sessionStore.deleteSession(sessionId, 'closed');
    return res.json({ ok: true });
  });

  // Unknown API route
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Serve locally installed client libraries for offline-capable & split-host support
  const jsqrPath = path.resolve(__dirname, '..', 'node_modules', 'jsqr', 'dist', 'jsQR.js');
  const socketIoClientPath = path.resolve(
    __dirname,
    '..',
    'node_modules',
    'socket.io',
    'client-dist',
    'socket.io.min.js'
  );
  app.get('/vendor/jsqr.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.sendFile(jsqrPath);
  });
  app.get('/vendor/socket.io.min.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.sendFile(socketIoClientPath);
  });

  // Static frontend assets
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(
    express.static(publicDir, {
      index: false,
      maxAge: effectiveConfig.isProd ? '1h' : 0,
      etag: true,
    })
  );

  // SPA entry routes
  const indexHtml = path.join(publicDir, 'index.html');
  app.get(['/', '/join', '/join/:code'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(indexHtml);
  });

  // Safe error handler — never leak stack traces, paths, or internal config
  app.use((err, _req, res, _next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request payload.' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload exceeds allowed limit.' });
    }
    return res.status(500).json({ error: 'An internal server error occurred.' });
  });

  // Create HTTP or HTTPS server
  const server = effectiveConfig.tlsEnabled
    ? https.createServer(
        {
          cert: fs.readFileSync(effectiveConfig.tlsCertPath),
          key: fs.readFileSync(effectiveConfig.tlsKeyPath),
        },
        app
      )
    : http.createServer(app);

  // Socket.IO signaling server with strict origin checks and message size cap
  const io = new SocketIOServer(server, {
    maxHttpBufferSize: 128 * 1024, // 128 KB max for SDP/ICE JSON — never file data
    pingTimeout: 25_000,
    pingInterval: 10_000,
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      const hostHeader = req.headers.host;
      if (isAllowedOrigin(origin, hostHeader, effectiveConfig)) {
        return callback(null, true);
      }
      return callback('Origin not allowed', false);
    },
  });

  io.engine.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin, req.headers.host, effectiveConfig)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
    }
    next();
  });

  signalingHandle = attachSignaling(io, sessionStore, effectiveConfig);

  function close() {
    return new Promise((resolve) => {
      apiLimiter.destroy();
      createLimiter.destroy();
      if (signalingHandle) signalingHandle.destroy();
      sessionStore.destroy();
      io.close(() => {
        server.close(() => resolve());
      });
    });
  }

  return { app, server, io, sessionStore, close, config: effectiveConfig };
}

if (require.main === module) {
  const instance = createFileFlowServer();
  const { server, config: cfg, close } = instance;

  server.listen(cfg.port, cfg.host, () => {
    const scheme = cfg.tlsEnabled ? 'https' : 'http';
    console.log('');
    console.log('  ⚡ FileFlow Server Running');
    console.log(`     Local URL   : ${scheme}://localhost:${cfg.port}`);
    if (cfg.lanIp) {
      console.log(`     Network URL : ${scheme}://${cfg.lanIp}:${cfg.port}`);
    }
    if (cfg.publicOrigin) {
      console.log(`     Public Origin: ${cfg.publicOrigin}`);
    }
    console.log(`     Mode        : ${cfg.nodeEnv}`);
    console.log(`     TURN Relay  : ${cfg.isTurnConfigured() ? 'Configured' : 'Not configured (STUN only)'}`);
    console.log(`     TLS / HTTPS : ${cfg.tlsEnabled ? 'Enabled' : 'Disabled (HTTP local mode)'}`);
    console.log('');
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n  Received ${signal}. Closing FileFlow gracefully...`);
    await close();
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = {
  createFileFlowServer,
};
