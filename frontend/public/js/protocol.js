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
  const DEFAULT_CHUNK_SIZE = 64 * 1024;
  const MAX_CHUNK_SIZE = 256 * 1024;
  const BUFFER_HIGH_WATER = 4 * 1024 * 1024; // 4 MB backpressure pause threshold
  const BUFFER_LOW_WATER = 1 * 1024 * 1024; // 1 MB resume threshold

  const MSG = Object.freeze({
    TRANSFER_OFFER: 'transfer-offer',
    TRANSFER_ACCEPT: 'transfer-accept',
    TRANSFER_REJECT: 'transfer-reject',
    FILE_START: 'file-start',
    FILE_END: 'file-end',
    FILE_ACK: 'file-ack',
    TRANSFER_PAUSE: 'transfer-pause',
    TRANSFER_RESUME: 'transfer-resume',
    TRANSFER_CANCEL: 'transfer-cancel',
    TRANSFER_COMPLETE: 'transfer-complete',
    PING: 'ping',
    PONG: 'pong',
  });

  function encodeChunkFrame(fileIndex, chunkSeq, chunkBytes) {
    const payload = chunkBytes instanceof Uint8Array ? chunkBytes : new Uint8Array(chunkBytes);
    const frame = new Uint8Array(HEADER_BYTES + payload.byteLength);
    const view = new DataView(frame.buffer);
    view.setUint32(0, fileIndex >>> 0, false);
    view.setUint32(4, chunkSeq >>> 0, false);
    frame.set(payload, HEADER_BYTES);
    return frame.buffer;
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
    MSG,
    encodeChunkFrame,
    decodeChunkFrame,
    clampChunkSize,
  };
});
