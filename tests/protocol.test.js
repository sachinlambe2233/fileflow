'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { StreamingSHA256, sha256Hex } = require('../frontend/public/js/sha256');
const { createZipBlob, crc32 } = require('../frontend/public/js/zip');
const { parseFileFlowQrPayload } = require('../frontend/public/js/qr-scanner');
const protocol = require('../frontend/public/js/protocol');
const security = require('../backend/server/security');
const { SessionStore } = require('../backend/server/sessionStore');

function nodeSha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('StreamingSHA256 matches Node crypto across empty, small, chunked, and multi-block inputs', () => {
  const cases = [
    Buffer.alloc(0),
    Buffer.from('FileFlow', 'utf8'),
    Buffer.from('The quick brown fox jumps over the lazy dog', 'utf8'),
    crypto.randomBytes(64),
    crypto.randomBytes(127),
    crypto.randomBytes(200 * 1024 + 37), // >200 KB random binary
  ];

  for (const data of cases) {
    assert.equal(sha256Hex(data), nodeSha256(data));

    // Stream in irregular chunk sizes (e.g. 17, 1024, 65536)
    const hasher = new StreamingSHA256();
    let offset = 0;
    let step = 17;
    while (offset < data.length) {
      const end = Math.min(offset + step, data.length);
      hasher.update(data.subarray(offset, end));
      offset = end;
      step = step === 17 ? 1024 : step === 1024 ? 65536 : 17;
    }
    assert.equal(hasher.digestHex(), nodeSha256(data));
  }
});

test('Binary chunk frame encode/decode round-trip preserves header and payload bytes', () => {
  const payload = crypto.randomBytes(65_536);
  const frame = protocol.encodeChunkFrame(7, 42, payload);
  assert.equal(frame.byteLength, protocol.HEADER_BYTES + payload.byteLength);

  const decoded = protocol.decodeChunkFrame(frame);
  assert.equal(decoded.fileIndex, 7);
  assert.equal(decoded.chunkSeq, 42);
  assert.deepEqual(Buffer.from(decoded.payload), payload);

  // Reusable-buffer writeChunkFrame fast path produces identical wire bytes
  const reusable = new Uint8Array(protocol.HEADER_BYTES + payload.byteLength);
  const reusableView = new DataView(reusable.buffer);
  const written = protocol.writeChunkFrame(reusable, reusableView, 7, 42, payload);
  assert.equal(written, frame.byteLength);
  assert.deepEqual(Buffer.from(reusable), Buffer.from(frame));
});

test('Adaptive buffer thresholds optimize LAN/STUN vs TURN relay and high-RTT mobile links', () => {
  const lan = protocol.getBufferThresholds('lan');
  const lanSlow = protocol.getBufferThresholds('lan', 35 * 1024, 900);
  const lanHighRtt = protocol.getBufferThresholds('lan', 0, 900);
  const stunInitial = protocol.getBufferThresholds('stun');
  const stunSlow = protocol.getBufferThresholds('stun', 500 * 1024);
  const stunFast = protocol.getBufferThresholds('stun', 20 * 1024 * 1024, 20);
  const relayInitial = protocol.getBufferThresholds('relay');
  const relaySlow = protocol.getBufferThresholds('relay', 500 * 1024);
  const unknown = protocol.getBufferThresholds('unknown');

  assert.equal(lan.highWater, 8 * 1024 * 1024);
  assert.equal(lan.lowWater, 4 * 1024 * 1024);
  assert.equal(lanSlow.highWater, 512 * 1024);
  assert.equal(lanSlow.lowWater, 192 * 1024);
  assert.equal(lanHighRtt.highWater, 1.5 * 1024 * 1024);
  assert.equal(stunInitial.highWater, 2 * 1024 * 1024);
  assert.equal(stunSlow.highWater, 512 * 1024);
  assert.equal(stunFast.highWater, 8 * 1024 * 1024);
  assert.equal(relayInitial.highWater, 1.5 * 1024 * 1024);
  assert.equal(relaySlow.highWater, 512 * 1024);
  assert.equal(unknown.highWater, 1.5 * 1024 * 1024);

  // Adaptive wire chunk size keeps 256 KB on fast low-RTT links, drops to 64 KB on lossy high-RTT mobile
  assert.equal(protocol.getAdaptiveChunkSize(262_144, 10 * 1024 * 1024, 15, 262_144), 262_144 - 72);
  assert.equal(protocol.getAdaptiveChunkSize(262_144, 35 * 1024, 900, 262_144), 64 * 1024);
  assert.equal(protocol.getAdaptiveChunkSize(262_144, 0, 500, 262_144), 64 * 1024);

  assert.equal(protocol.MSG.PROGRESS_ACK, 'progress-ack');
  assert.equal(protocol.DEFAULT_CHUNK_SIZE, 256 * 1024);
  assert.equal(protocol.MAX_CHUNK_SIZE, 1024 * 1024);
  assert.equal(protocol.READ_SLAB_BYTES, 8 * 1024 * 1024);
});

test('clampChunkSize respects bounds and peer sctp maxMessageSize', () => {
  assert.equal(protocol.clampChunkSize(100, null), protocol.MIN_CHUNK_SIZE);
  assert.equal(protocol.clampChunkSize(2_000_000, null), protocol.MAX_CHUNK_SIZE);
  assert.equal(protocol.clampChunkSize(262_144, 65_536), 65_536 - protocol.HEADER_BYTES - 64);
  assert.equal(protocol.clampChunkSize(1_048_576, 262_144), 262_144 - protocol.HEADER_BYTES - 64);
});

test('sanitizeFilename blocks path traversal, bidi overrides, control chars, and Windows reserved names', () => {
  assert.equal(security.sanitizeFilename('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(security.sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(security.sanitizeFilename('invoice\u202Efdp.exe'), 'invoicefdp.exe');
  assert.equal(security.sanitizeFilename('   ...hidden.pdf'), 'hidden.pdf');
  assert.equal(security.sanitizeFilename(''), 'file');
  assert.equal(security.sanitizeFilename('report.pdf.  '), 'report.pdf');
  assert.equal(security.sanitizeFilename('normal_photo-2026.jpg'), 'normal_photo-2026.jpg');
  const longName = `${'a'.repeat(250)}.zip`;
  const cleanLong = security.sanitizeFilename(longName);
  assert.ok(cleanLong.length <= 180);
  assert.ok(cleanLong.endsWith('.zip'));
});

test('SessionStore enforces single-use join token, anti-replay, peerToken reconnect, and expiry', async () => {
  const expiredEvents = [];
  const store = new SessionStore({
    unusedTtlMs: 80,
    activeTtlMs: 500,
    cleanupIntervalMs: 5000,
    onExpire: (s) => expiredEvents.push(s.id),
  });

  try {
    const created = store.createSession({ hostLabel: 'Windows PC · Chrome', hostIp: '127.0.0.1' });
    assert.ok(security.isValidSessionId(created.session.id));
    assert.ok(security.isValidToken(created.hostToken));
    assert.ok(security.isValidToken(created.joinToken));
    assert.ok(security.isValidPairingCode(created.pairingCode));

    // Host attaches
    const hostBad = store.attachHost(created.session.id, 'wrong-token-aaaaaaaaaaaaaaaaaaaa', 's1', 'PC');
    assert.equal(hostBad.ok, false);
    const hostOk = store.attachHost(created.session.id, created.hostToken, 's1', 'PC');
    assert.equal(hostOk.ok, true);

    // Unauthorized peer join fails
    const peerBad = store.joinPeer({
      sessionId: created.session.id,
      joinToken: 'invalid-token-xxxxxxxxxxxxxxxxxx',
      socketId: 'p0',
      deviceLabel: 'Attacker',
    });
    assert.equal(peerBad.ok, false);

    // Valid first-time peer join burns joinToken and pairingCode
    const peerOk = store.joinPeer({
      sessionId: created.session.id,
      joinToken: created.joinToken,
      socketId: 'p1',
      deviceLabel: 'Android · Chrome',
    });
    assert.equal(peerOk.ok, true);
    assert.equal(peerOk.reconnected, false);
    assert.ok(security.isValidToken(peerOk.peerToken));

    // Replay of QR joinToken MUST fail
    const replayQr = store.joinPeer({
      sessionId: created.session.id,
      joinToken: created.joinToken,
      socketId: 'p2',
      deviceLabel: 'Attacker',
    });
    assert.equal(replayQr.ok, false);
    assert.equal(replayQr.reason, 'session_already_paired');

    // Replay of manual pairingCode MUST fail
    const replayCode = store.joinPeer({
      pairingCode: created.pairingCode,
      socketId: 'p3',
      deviceLabel: 'Attacker',
    });
    assert.equal(replayCode.ok, false);

    // Authorized peer reconnect via peerToken succeeds
    const reconnect = store.joinPeer({
      sessionId: created.session.id,
      peerToken: peerOk.peerToken,
      socketId: 'p4',
      deviceLabel: 'Android · Chrome',
    });
    assert.equal(reconnect.ok, true);
    assert.equal(reconnect.reconnected, true);

    // Unused session expiration check
    const short = store.createSession({ hostLabel: 'Temp PC' });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(store.getSession(short.session.id), null);
    assert.equal(store.isRecentlyExpired(short.session.id), true);
    assert.ok(expiredEvents.includes(short.session.id));
  } finally {
    store.destroy();
  }
});

test('FileFlowZip creates valid STORE ZIP archive with accurate CRC32 and deduplicated filenames', async () => {
  const hello = Buffer.from('Hello FileFlow!', 'utf8');
  // Standard IEEE 802.3 CRC-32 test vector: "123456789" -> 0xCBF43926
  assert.equal(crc32(Buffer.from('123456789', 'utf8')), 0xcbf43926);

  const zipBlob = await createZipBlob([
    { name: 'notes.txt', blob: new Uint8Array(hello) },
    { name: 'notes.txt', blob: new Uint8Array(Buffer.from('Second copy', 'utf8')) },
  ]);
  const bytes = Buffer.from(await zipBlob.arrayBuffer());
  // Local file header signature PK\x03\x04
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  // End of central directory signature PK\x05\x06 near tail
  const eocdOffset = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(eocdOffset), 0x06054b50);
  // Entry count = 2
  assert.equal(bytes.readUInt16LE(eocdOffset + 10), 2);
  // Contains original and deduplicated filenames
  const asText = bytes.toString('utf8');
  assert.ok(asText.includes('notes.txt'));
  assert.ok(asText.includes('notes (1).txt'));
  assert.ok(asText.includes('Hello FileFlow!'));
  assert.ok(asText.includes('Second copy'));
});

test('parseFileFlowQrPayload accepts only valid FileFlow session/reconnect/code QR URLs', () => {
  const sid = 'a'.repeat(32);
  const tok = 'AbCdEfGhIjKlMnOpQrStUvWx1234';

  const joinRes = parseFileFlowQrPayload(`https://fileflow.example.com/join?s=${sid}#t=${tok}`);
  assert.equal(joinRes.valid, true);
  assert.equal(joinRes.mode, 'join');
  assert.equal(joinRes.sessionId, sid);
  assert.equal(joinRes.joinToken, tok);

  const reconRes = parseFileFlowQrPayload(`http://192.168.1.4:3000/join?s=${sid}#r=${tok}`);
  assert.equal(reconRes.valid, true);
  assert.equal(reconRes.mode, 'reconnect');
  assert.equal(reconRes.reconnectToken, tok);

  const codeRes = parseFileFlowQrPayload('http://192.168.1.4:3000/join/AB3-K9X');
  assert.equal(codeRes.valid, true);
  assert.equal(codeRes.mode, 'code');
  assert.equal(codeRes.pairingCode, 'AB3K9X');

  // Reject arbitrary/malicious QR codes
  assert.equal(parseFileFlowQrPayload('https://evil.example.com/login').valid, false);
  assert.equal(parseFileFlowQrPayload('WIFI:S:MyWifi;T:WPA;P:secret;;').valid, false);
  assert.equal(parseFileFlowQrPayload(`javascript:alert(1)//join?s=${sid}#t=${tok}`).valid, false);
  assert.equal(parseFileFlowQrPayload(`https://fileflow.example.com/join?s=bad#t=${tok}`).valid, false);
  assert.equal(parseFileFlowQrPayload('').valid, false);
});
