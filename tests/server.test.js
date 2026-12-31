'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioClient } = require('socket.io-client');
const { createFileFlowServer } = require('../backend/server/index');

function connectClient(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const client = ioClient(url, {
      transports: ['websocket'],
      reconnection: false,
      ...opts,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Socket connection timed out'));
    }, 5000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res) => resolve(res));
  });
}

test('End-to-end HTTP API, QR generation, security headers, pairing, direction & WebRTC signaling', async () => {
  const srv = createFileFlowServer({
    isProd: false,
    publicOrigin: '',
    rateLimitApiMax: 200,
    rateLimitSessionCreateMax: 50,
    sessionUnusedTtlMs: 60_000,
  });

  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let hostSock = null;
  let peerSock = null;
  let attackerSock = null;

  try {
    // 1. Health check & security headers
    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    assert.ok(healthResp.headers.get('content-security-policy'));
    assert.equal(healthResp.headers.get('x-powered-by'), null);
    const health = await healthResp.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.service, 'FileFlow');

    // 2. HTML routes serve SPA cleanly
    for (const route of ['/', '/join', '/join/ABC234']) {
      const htmlResp = await fetch(`${baseUrl}${route}`);
      assert.equal(htmlResp.status, 200);
      const html = await htmlResp.text();
      assert.ok(html.includes('FileFlow'));
    }

    // 3. Create session & verify QR SVG + hash-fragment token (not leaked in query string)
    const createResp = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'Windows PC · Chrome' }),
    });
    assert.equal(createResp.status, 201);
    const created = await createResp.json();
    assert.ok(created.qrSvg.startsWith('<svg'));
    assert.ok(created.joinUrl.includes('#t='));
    assert.ok(!created.joinUrl.includes('?t='));
    assert.ok(created.formattedCode.includes('-'));

    // 4. Lookup pairing code returns validity WITHOUT leaking sessionId or joinToken
    const lookupResp = await fetch(`${baseUrl}/api/sessions/lookup/${created.pairingCode}`);
    assert.equal(lookupResp.status, 200);
    const lookup = await lookupResp.json();
    assert.equal(lookup.valid, true);
    assert.equal(lookup.sessionId, undefined);
    assert.equal(lookup.joinToken, undefined);

    // 5. Unauthorized status lookup returns 401
    const unauthStatus = await fetch(`${baseUrl}/api/sessions/${created.sessionId}/status`);
    assert.equal(unauthStatus.status, 401);

    // 6. Connect Host & Peer via Socket.IO
    hostSock = await connectClient(baseUrl);
    peerSock = await connectClient(baseUrl);

    const pairedPromise = new Promise((resolve) => hostSock.once('session:paired', resolve));
    const hostAck = await emitAck(hostSock, 'host:join', {
      sessionId: created.sessionId,
      hostToken: created.hostToken,
      deviceLabel: 'Windows PC · Chrome',
    });
    assert.equal(hostAck.ok, true);

    const joinToken = new URL(created.joinUrl).hash.replace('#t=', '');
    const peerAck = await emitAck(peerSock, 'peer:join', {
      sessionId: created.sessionId,
      joinToken,
      deviceLabel: 'Android · Chrome',
    });
    assert.equal(peerAck.ok, true);
    assert.equal(peerAck.role, 'peer');
    assert.ok(peerAck.peerToken);

    const pairedEvent = await pairedPromise;
    assert.equal(pairedEvent.snapshot.peer.label, 'Android · Chrome');

    // 7. Third-party replay attack with burned QR token MUST be rejected
    attackerSock = await connectClient(baseUrl);
    const attackAck = await emitAck(attackerSock, 'peer:join', {
      sessionId: created.sessionId,
      joinToken,
      deviceLabel: 'Attacker',
    });
    assert.equal(attackAck.ok, false);
    assert.equal(attackAck.error, 'session_already_paired');

    // 8. Direction selection broadcasts to both devices
    const hostDirPromise = new Promise((resolve) => hostSock.once('direction:updated', resolve));
    const peerDirPromise = new Promise((resolve) => peerSock.once('direction:updated', resolve));
    const dirAck = await emitAck(hostSock, 'direction:select', { direction: 'peer-to-host' });
    assert.equal(dirAck.ok, true);
    assert.equal((await hostDirPromise).direction, 'peer-to-host');
    assert.equal((await peerDirPromise).direction, 'peer-to-host');

    // 9. WebRTC SDP offer/answer & ICE candidate relay ONLY between paired host & peer
    const offerReceived = new Promise((resolve) => peerSock.once('rtc:offer', resolve));
    let attackerGotOffer = false;
    attackerSock.once('rtc:offer', () => {
      attackerGotOffer = true;
    });

    hostSock.emit('rtc:offer', {
      sdp: { type: 'offer', sdp: 'v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\n' },
    });
    const offerMsg = await offerReceived;
    assert.equal(offerMsg.from, 'host');
    assert.equal(offerMsg.sdp.type, 'offer');

    const answerReceived = new Promise((resolve) => hostSock.once('rtc:answer', resolve));
    peerSock.emit('rtc:answer', {
      sdp: { type: 'answer', sdp: 'v=0\r\no=- 67890 2 IN IP4 127.0.0.1\r\n' },
    });
    const answerMsg = await answerReceived;
    assert.equal(answerMsg.from, 'peer');
    assert.equal(answerMsg.sdp.type, 'answer');

    // Invalid SDP is ignored safely
    hostSock.emit('rtc:offer', { sdp: { type: 'bogus', sdp: '' } });

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(attackerGotOffer, false);

    // 9b. Reconnect QR flow: host-only issuance, blocked while peer is connected, restored on disconnect, burned after use
    const attackerQrReq = await emitAck(attackerSock, 'session:get-reconnect-qr', {});
    assert.equal(attackerQrReq.ok, false);

    const activePeerQrReq = await emitAck(hostSock, 'session:get-reconnect-qr', {});
    assert.equal(activePeerQrReq.ok, false);
    assert.equal(activePeerQrReq.error, 'peer_still_connected');

    const peerDiscPromise = new Promise((resolve) => hostSock.once('peer:disconnected', resolve));
    peerSock.close();
    await peerDiscPromise;

    const reconQrAck = await emitAck(hostSock, 'session:get-reconnect-qr', {});
    assert.equal(reconQrAck.ok, true);
    assert.ok(reconQrAck.qrSvg.startsWith('<svg'));
    assert.ok(reconQrAck.joinUrl.includes('#r='));
    const reconnectToken = new URL(reconQrAck.joinUrl).hash.replace('#r=', '');

    peerSock = await connectClient(baseUrl);
    const peerReconnPromise = new Promise((resolve) => hostSock.once('peer:reconnected', resolve));
    const reconAck = await emitAck(peerSock, 'peer:join', {
      sessionId: created.sessionId,
      reconnectToken,
      deviceLabel: 'Android · Chrome',
    });
    assert.equal(reconAck.ok, true);
    assert.equal(reconAck.reconnected, true);
    assert.equal(reconAck.snapshot.direction, 'peer-to-host');
    await peerReconnPromise;

    // Replay of burned reconnectToken MUST fail
    const replayRecon = await emitAck(attackerSock, 'peer:join', {
      sessionId: created.sessionId,
      reconnectToken,
      deviceLabel: 'Attacker',
    });
    assert.equal(replayRecon.ok, false);

    // 9c. Vendor jsQR route serves decoder locally
    const jsqrResp = await fetch(`${baseUrl}/vendor/jsqr.js`);
    assert.equal(jsqrResp.status, 200);
    assert.ok((jsqrResp.headers.get('content-type') || '').includes('javascript'));

    // 10. Authenticated DELETE wipes session immediately
    const delResp = await fetch(`${baseUrl}/api/sessions/${created.sessionId}`, {
      method: 'DELETE',
      headers: { 'X-Session-Token': created.hostToken },
    });
    assert.equal(delResp.status, 200);

    const afterDel = await fetch(`${baseUrl}/api/sessions/${created.sessionId}/status`, {
      headers: { 'X-Session-Token': created.hostToken },
    });
    assert.equal(afterDel.status, 401);
  } finally {
    if (hostSock) hostSock.close();
    if (peerSock) peerSock.close();
    if (attackerSock) attackerSock.close();
    await srv.close();
  }
});

test('Origin policy rejects unauthorized cross-origin API requests in production mode', async () => {
  const srv = createFileFlowServer({
    isProd: true,
    publicOrigin: 'https://fileflow.example.com',
    allowedOrigins: new Set(['https://fileflow.example.com']),
  });

  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const blocked = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example.org' },
    });
    assert.equal(blocked.status, 403);

    const allowed = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://fileflow.example.com' },
    });
    assert.equal(allowed.status, 200);
    assert.ok((allowed.headers.get('permissions-policy') || '').includes('camera=(self)'));

    // Malformed JSON must return clean JSON 400 (no stack trace / HTML)
    const badJson = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(typeof badJsonBody.error, 'string');
    assert.ok(!badJsonBody.stack);
  } finally {
    await srv.close();
  }
});

test('Rate limiter ignores spoofed X-Forwarded-For when trustProxy is false', async () => {
  const srv = createFileFlowServer({
    isProd: false,
    trustProxy: false,
    rateLimitApiMax: 3,
    rateLimitWindowMs: 60_000,
  });

  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    for (let i = 0; i < 3; i += 1) {
      const r = await fetch(`${baseUrl}/api/health`, {
        headers: { 'X-Forwarded-For': `10.0.0.${i + 1}` },
      });
      assert.equal(r.status, 200);
    }
    const blocked = await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-Forwarded-For': '10.0.0.99' },
    });
    assert.equal(blocked.status, 429);
  } finally {
    await srv.close();
  }
});
