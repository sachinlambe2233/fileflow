/**
 * FileFlow Binary & Control Wire Protocol
 * Binary chunk frame layout (8-byte header + raw file payload):
 *   Bytes 0..3: uint32 big-endian fileIndex
 *   Bytes 4..7: uint32 big-endian chunkSeq
 *   Bytes 8..N: raw binary chunk bytes
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FileFlowProtocol = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HEADER_BYTES = 8;
  const MIN_CHUNK_SIZE = 16 * 1024;
  const DEFAULT_CHUNK_SIZE = 256 * 1024; // 256 KB default (max supported by Chromium SCTP)
  const MAX_CHUNK_SIZE = 1024 * 1024; // Up to 1 MB when peer sctp.maxMessageSize allows (auto-clamped)
  const BUFFER_HIGH_WATER = 8 * 1024 * 1024; // 8 MB high-water for fast LAN / >=15 MB/s direct links
  const BUFFER_LOW_WATER = 4 * 1024 * 1024; // 4 MB resume threshold for fast LAN
  const WAN_BUFFER_HIGH_WATER = 2 * 1024 * 1024; // 2 MB initial high-water for direct cross-network (STUN)
  const WAN_BUFFER_LOW_WATER = 768 * 1024; // 768 KB resume threshold for direct cross-network
  const RELAY_BUFFER_HIGH_WATER = 1.5 * 1024 * 1024; // 1.5 MB initial high-water for TURN relays
  const RELAY_BUFFER_LOW_WATER = 512 * 1024; // 512 KB resume threshold for TURN relays
  const SLOW_BUFFER_HIGH_WATER = 1024 * 1024; // 1 MB tight cap avoids bufferbloat on slow mobile links
  const SLOW_BUFFER_LOW_WATER = 384 * 1024; // 384 KB resume threshold on slow links
  const READ_SLAB_BYTES = 8 * 1024 * 1024; // 8 MB read-ahead slab (128 disk reads per GB)
  const OPFS_WRITE_BATCH_BYTES = 2 * 1024 * 1024; // 2 MB batched OPFS writes (32x fewer disk IPCs)

  const MSG = Object.freeze({
    TRANSFER_OFFER: 'transfer-offer',
    TRANSFER_ACCEPT: 'transfer-accept',
    TRANSFER_REJECT: 'transfer-reject',
    FILE_START: 'file-start',
    FILE_END: 'file-end',
    FILE_ACK: 'file-ack',
    PROGRESS_ACK: 'progress-ack',
    TRANSFER_PAUSE: 'transfer-pause',
    TRANSFER_RESUME: 'transfer-resume',
    TRANSFER_CANCEL: 'transfer-cancel',
    TRANSFER_COMPLETE: 'transfer-complete',
    PING: 'ping',
    PONG: 'pong',
  });

  function writeChunkFrame(targetBytes, targetView, fileIndex, chunkSeq, chunkBytes) {
    targetView.setUint32(0, fileIndex >>> 0, false);
    targetView.setUint32(4, chunkSeq >>> 0, false);
    targetBytes.set(chunkBytes, HEADER_BYTES);
    return HEADER_BYTES + chunkBytes.byteLength;
  }

  function encodeChunkFrame(fileIndex, chunkSeq, chunkBytes) {
    const payload = chunkBytes instanceof Uint8Array ? chunkBytes : new Uint8Array(chunkBytes);
    const frame = new Uint8Array(HEADER_BYTES + payload.byteLength);
    writeChunkFrame(frame, new DataView(frame.buffer), fileIndex, chunkSeq, payload);
    return frame.buffer;
  }

  function getBufferThresholds(routeType, speedBps = 0, rttMs = null) {
    const MB = 1024 * 1024;
    const KB = 1024;
    const highRtt = typeof rttMs === 'number' && rttMs >= 200;
    const mediumRtt = typeof rttMs === 'number' && rttMs >= 80;

    // Speed- and RTT-aware backpressure prevents bufferbloat even on host-to-host IPv6 cellular links
    if (speedBps > 0) {
      if (speedBps >= 15 * MB && !highRtt) return { highWater: BUFFER_HIGH_WATER, lowWater: BUFFER_LOW_WATER };
      if (speedBps >= 5 * MB && !highRtt) return { highWater: 4 * MB, lowWater: 2 * MB };
      if (speedBps >= 1.5 * MB) return { highWater: WAN_BUFFER_HIGH_WATER, lowWater: WAN_BUFFER_LOW_WATER };
      if (speedBps >= 512 * KB) return { highWater: SLOW_BUFFER_HIGH_WATER, lowWater: SLOW_BUFFER_LOW_WATER };
      return { highWater: 512 * KB, lowWater: 192 * KB };
    }

    if (routeType === 'lan' && !mediumRtt) {
      return { highWater: BUFFER_HIGH_WATER, lowWater: BUFFER_LOW_WATER };
    }
    if (routeType === 'relay' || highRtt) {
      return { highWater: RELAY_BUFFER_HIGH_WATER, lowWater: RELAY_BUFFER_LOW_WATER };
    }
    if (routeType === 'stun') {
      return { highWater: WAN_BUFFER_HIGH_WATER, lowWater: WAN_BUFFER_LOW_WATER };
    }
    // Conservative start before ICE route stats arrive — prevents dumping MBs into slow mobile links
    return { highWater: RELAY_BUFFER_HIGH_WATER, lowWater: RELAY_BUFFER_LOW_WATER };
  }

  function getAdaptiveChunkSize(requestedChunkSize, speedBps = 0, rttMs = null, peerMaxMessageSize = null) {
    const base = clampChunkSize(requestedChunkSize, peerMaxMessageSize);
    const highRtt = typeof rttMs === 'number' && rttMs >= 200;
    const slowSpeed = speedBps > 0 && speedBps < 512 * 1024;
    // Drop wire message size to 64 KB on congested/high-RTT cellular links so SCTP recovers 4x faster
    // from packet loss, while keeping the user's requested 256 KB setting intact for fast links.
    if ((highRtt || slowSpeed) && base > 64 * 1024) {
      return clampChunkSize(64 * 1024, peerMaxMessageSize);
    }
    return base;
  }

  function decodeChunkFrame(arrayBuffer) {
    if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < HEADER_BYTES) {
      throw new Error('Malformed binary chunk frame.');
    }
    const view = new DataView(arrayBuffer);
    const fileIndex = view.getUint32(0, false);
    const chunkSeq = view.getUint32(4, false);
    const payload = new Uint8Array(arrayBuffer, HEADER_BYTES);
    return { fileIndex, chunkSeq, payload };
  }

  function clampChunkSize(requested, peerMaxMessageSize) {
    let size = Number.parseInt(requested, 10) || DEFAULT_CHUNK_SIZE;
    size = Math.min(Math.max(size, MIN_CHUNK_SIZE), MAX_CHUNK_SIZE);
    if (typeof peerMaxMessageSize === 'number' && peerMaxMessageSize > HEADER_BYTES + 1024) {
      size = Math.min(size, peerMaxMessageSize - HEADER_BYTES - 64);
    }
    return Math.max(1024, Math.floor(size));
  }

  return {
    HEADER_BYTES,
    MIN_CHUNK_SIZE,
    DEFAULT_CHUNK_SIZE,
    MAX_CHUNK_SIZE,
    BUFFER_HIGH_WATER,
    BUFFER_LOW_WATER,
    RELAY_BUFFER_HIGH_WATER,
    RELAY_BUFFER_LOW_WATER,
    READ_SLAB_BYTES,
    OPFS_WRITE_BATCH_BYTES,
    MSG,
    writeChunkFrame,
    encodeChunkFrame,
    decodeChunkFrame,
    clampChunkSize,
    getAdaptiveChunkSize,
    getBufferThresholds,
  };
});
