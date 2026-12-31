'use strict';

const {
  SlidingWindowRateLimiter,
  getClientIp,
  isValidSdp,
  isValidIceCandidate,
} = require('./security');
const { generateQrSvg } = require('./qr');

const ROOM_PREFIX = 'session:';

function roomFor(sessionId) {
  return `${ROOM_PREFIX}${sessionId}`;
}

/**
 * Register Socket.IO real-time signaling handlers.
 * The server relays ONLY encrypted WebRTC handshake/ICE metadata — never file bytes.
 */
function attachSignaling(io, sessionStore, config) {
  const eventLimiter = new SlidingWindowRateLimiter(
    config.rateLimitWindowMs,
    config.rateLimitSocketEventsMax
  );

  io.on('connection', (socket) => {
    const clientIp = getClientIp(socket.request, config.trustProxy);
    socket.data.sessionId = null;
    socket.data.role = null;

    function allowEvent() {
      const check = eventLimiter.allow(`${clientIp}:${socket.id}`);
      if (!check.allowed) {
        socket.emit('session:error', {
          code: 'rate_limited',
          message: 'Too many signaling events. Please wait a moment.',
        });
        return false;
      }
      return true;
    }

    function sendAck(ack, payload) {
      if (typeof ack === 'function') ack(payload);
    }

    function leaveCurrentRoom({ closeSession = false } = {}) {
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return;

      socket.leave(roomFor(sessionId));
      socket.data.sessionId = null;
      socket.data.role = null;

      if (closeSession) {
        const session = sessionStore.getSession(sessionId);
        if (session) {
          socket.to(roomFor(sessionId)).emit('session:closed', {
            by: role,
            message:
              role === 'host'
                ? 'The host ended this session.'
                : 'The paired device disconnected and ended the session.',
          });
          sessionStore.deleteSession(sessionId, 'closed');
        }
        return;
      }

      const updated = sessionStore.markDisconnected(sessionId, role, socket.id);
      if (updated) {
        socket.to(roomFor(sessionId)).emit('peer:disconnected', {
          role,
          snapshot: sessionStore.getPublicSnapshot(updated),
          message:
            role === 'host'
              ? 'Host connection interrupted. Waiting to reconnect…'
              : 'Paired device connection interrupted. Waiting to reconnect…',
        });
      }
    }

    function getCounterpartSocketId(session, senderRole) {
      return senderRole === 'host' ? session.peer.socketId : session.host.socketId;
    }

    // ------------------------------------------------------------------
    // Host joins its newly created session (or reconnects with hostToken)
    // ------------------------------------------------------------------
    socket.on('host:join', (payload, ack) => {
      if (!allowEvent()) return sendAck(ack, { ok: false, error: 'rate_limited' });
      const { sessionId, hostToken, deviceLabel } = payload || {};

      const result = sessionStore.attachHost(sessionId, hostToken, socket.id, deviceLabel);
      if (!result.ok) {
        return sendAck(ack, { ok: false, error: result.reason });
      }

      if (socket.data.sessionId && socket.data.sessionId !== sessionId) {
        leaveCurrentRoom({ closeSession: false });
      }

      // Disconnect stale socket if host reconnected cleanly
      if (result.previousSocketId && result.previousSocketId !== socket.id) {
        const oldSock = io.sockets.sockets.get(result.previousSocketId);
        if (oldSock) oldSock.disconnect(true);
      }

      socket.data.sessionId = sessionId;
      socket.data.role = 'host';
      socket.join(roomFor(sessionId));

      const snapshot = sessionStore.getPublicSnapshot(result.session);
      const iceConfig = config.buildIceConfig(`host-${sessionId.slice(0, 8)}`);

      // If peer was already waiting/paired, notify both sides immediately
      if (result.session.peer.connected) {
        socket.to(roomFor(sessionId)).emit('peer:reconnected', { role: 'host', snapshot });
      }

      return sendAck(ack, { ok: true, role: 'host', snapshot, iceConfig });
    });

    // ------------------------------------------------------------------
    // Peer (mobile / 2nd PC) joins via single-use QR token, manual code,
    // or reconnects via its issued peerToken
    // ------------------------------------------------------------------
    socket.on('peer:join', (payload, ack) => {
      if (!allowEvent()) return sendAck(ack, { ok: false, error: 'rate_limited' });
      const { sessionId, joinToken, reconnectToken, pairingCode, peerToken, deviceLabel } = payload || {};

      const result = sessionStore.joinPeer({
        sessionId,
        joinToken,
        reconnectToken,
        pairingCode,
        peerToken,
        socketId: socket.id,
        deviceLabel,
        peerIp: clientIp,
      });

      if (!result.ok) {
        return sendAck(ack, { ok: false, error: result.reason });
      }

      if (socket.data.sessionId && socket.data.sessionId !== result.session.id) {
        leaveCurrentRoom({ closeSession: false });
      }

      if (result.previousSocketId && result.previousSocketId !== socket.id) {
        const oldSock = io.sockets.sockets.get(result.previousSocketId);
        if (oldSock) oldSock.disconnect(true);
      }

      socket.data.sessionId = result.session.id;
      socket.data.role = 'peer';
      socket.join(roomFor(result.session.id));

      const snapshot = sessionStore.getPublicSnapshot(result.session);
      const iceConfig = config.buildIceConfig(`peer-${result.session.id.slice(0, 8)}`);

      if (result.reconnected) {
        socket.to(roomFor(result.session.id)).emit('peer:reconnected', { role: 'peer', snapshot });
      } else {
        socket.to(roomFor(result.session.id)).emit('session:paired', { snapshot });
      }

      return sendAck(ack, {
        ok: true,
        role: 'peer',
        reconnected: result.reconnected,
        peerToken: result.peerToken,
        snapshot,
        iceConfig,
      });
    });

    // ------------------------------------------------------------------
    // Host requests a single-use reconnect QR for the EXISTING session
    // (no duplicate session created; allows disconnected mobile to re-scan)
    // ------------------------------------------------------------------
    socket.on('session:get-reconnect-qr', async (_payload, ack) => {
      if (!allowEvent()) return sendAck(ack, { ok: false, error: 'rate_limited' });
      const { sessionId, role } = socket.data;
      if (!sessionId || role !== 'host') {
        return sendAck(ack, { ok: false, error: 'unauthorized' });
      }
      const issued = sessionStore.issueReconnectToken(sessionId, 5 * 60_000);
      if (!issued.ok) {
        return sendAck(ack, { ok: false, error: issued.reason });
      }

      const headers = socket.handshake.headers || {};
      const reqShim = {
        secure: Boolean(socket.request?.socket?.encrypted),
        get(name) {
          return headers[String(name).toLowerCase()];
        },
      };
      const baseOrigin = config.resolvePublicOrigin(reqShim);
      const joinUrl = `${baseOrigin}/join?s=${sessionId}#r=${issued.reconnectToken}`;
      try {
        const qrSvg = await generateQrSvg(joinUrl);
        return sendAck(ack, {
          ok: true,
          sessionId,
          joinUrl,
          qrSvg,
          expiresAt: issued.expiresAt,
        });
      } catch {
        return sendAck(ack, { ok: false, error: 'qr_generation_failed' });
      }
    });

    // ------------------------------------------------------------------
    // Transfer direction selection (Mobile -> PC or PC -> Mobile)
    // ------------------------------------------------------------------
    socket.on('direction:select', (payload, ack) => {
      if (!allowEvent()) return sendAck(ack, { ok: false, error: 'rate_limited' });
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return sendAck(ack, { ok: false, error: 'not_in_session' });

      const direction = payload && payload.direction;
      if (direction !== 'peer-to-host' && direction !== 'host-to-peer') {
        return sendAck(ack, { ok: false, error: 'invalid_direction' });
      }

      const session = sessionStore.setDirection(sessionId, direction);
      if (!session) return sendAck(ack, { ok: false, error: 'session_expired' });

      const snapshot = sessionStore.getPublicSnapshot(session);
      io.to(roomFor(sessionId)).emit('direction:updated', {
        direction,
        selectedBy: role,
        snapshot,
      });

      return sendAck(ack, { ok: true, direction, snapshot });
    });

    socket.on('direction:reset', (_payload, ack) => {
      if (!allowEvent()) return sendAck(ack, { ok: false, error: 'rate_limited' });
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return sendAck(ack, { ok: false, error: 'not_in_session' });

      const session = sessionStore.setDirection(sessionId, null);
      if (!session) return sendAck(ack, { ok: false, error: 'session_expired' });

      const snapshot = sessionStore.getPublicSnapshot(session);
      io.to(roomFor(sessionId)).emit('direction:updated', {
        direction: null,
        selectedBy: role,
        snapshot,
      });
      return sendAck(ack, { ok: true, snapshot });
    });

    // ------------------------------------------------------------------
    // WebRTC Signaling Relay (SDP offer/answer & ICE candidates)
    // ------------------------------------------------------------------
    socket.on('rtc:offer', (payload) => {
      if (!allowEvent()) return;
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return;
      const session = sessionStore.getSession(sessionId);
      if (!session) return socket.emit('session:expired', { sessionId });

      const sdp = payload && payload.sdp;
      if (!isValidSdp(sdp)) return;

      const targetId = getCounterpartSocketId(session, role);
      if (targetId) {
        io.to(targetId).emit('rtc:offer', {
          from: role,
          sdp,
          iceRestart: Boolean(payload && payload.iceRestart),
        });
      }
    });

    socket.on('rtc:answer', (payload) => {
      if (!allowEvent()) return;
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return;
      const session = sessionStore.getSession(sessionId);
      if (!session) return socket.emit('session:expired', { sessionId });

      const sdp = payload && payload.sdp;
      if (!isValidSdp(sdp)) return;

      const targetId = getCounterpartSocketId(session, role);
      if (targetId) {
        io.to(targetId).emit('rtc:answer', { from: role, sdp });
      }
    });

    socket.on('rtc:ice-candidate', (payload) => {
      if (!allowEvent()) return;
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return;
      const session = sessionStore.getSession(sessionId);
      if (!session) return;

      const candidate = payload && payload.candidate;
      if (!isValidIceCandidate(candidate)) return;

      const targetId = getCounterpartSocketId(session, role);
      if (targetId) {
        io.to(targetId).emit('rtc:ice-candidate', { from: role, candidate });
      }
    });

    // Lightweight signal to ask host/peer to initiate a fresh WebRTC offer
    socket.on('rtc:request-offer', () => {
      if (!allowEvent()) return;
      const { sessionId, role } = socket.data;
      if (!sessionId || !role) return;
      const session = sessionStore.getSession(sessionId);
      if (!session) return;
      const targetId = getCounterpartSocketId(session, role);
      if (targetId) {
        io.to(targetId).emit('rtc:request-offer', { from: role });
      }
    });

    // ------------------------------------------------------------------
    // Explicit session close or network disconnect
    // ------------------------------------------------------------------
    socket.on('session:leave', (ack) => {
      leaveCurrentRoom({ closeSession: true });
      sendAck(ack, { ok: true });
    });

    socket.on('disconnect', () => {
      leaveCurrentRoom({ closeSession: false });
    });
  });

  // Notify active rooms if a session hits its TTL
  return {
    notifyExpired(session) {
      io.to(roomFor(session.id)).emit('session:expired', {
        sessionId: session.id,
        message: 'This session has expired for security. Please start a new session.',
      });
    },
    destroy() {
      eventLimiter.destroy();
    },
  };
}

module.exports = {
  attachSignaling,
};
