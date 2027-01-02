/**
 * FileFlow Background SHA-256 Worker
 *
 * Runs incremental pure-JS SHA-256 on a dedicated CPU core so the main thread
 * stays 100% free to pump WebRTC DataChannel frames and update the UI — works
 * identically over HTTPS, localhost, AND plain HTTP LAN Wi-Fi.
 */
'use strict';

importScripts('/js/sha256.js');

const { StreamingSHA256 } = self.FileFlowSHA256;

let activeJobId = null;
let hasher = null;

self.onmessage = function onHashMessage(event) {
  const msg = event.data;
  if (!msg || typeof msg.cmd !== 'string') return;

  try {
    if (msg.cmd === 'reset') {
      activeJobId = msg.jobId;
      hasher = new StreamingSHA256();
      return;
    }

    if (msg.cmd === 'update') {
      if (msg.jobId !== activeJobId || !hasher) return;
      if (
        msg.buf instanceof ArrayBuffer ||
        (msg.buf && Object.prototype.toString.call(msg.buf) === '[object ArrayBuffer]')
      ) {
        hasher.update(new Uint8Array(msg.buf));
      }
      return;
    }

    if (msg.cmd === 'digest') {
      if (msg.jobId !== activeJobId || !hasher) {
        self.postMessage({ jobId: msg.jobId, error: 'Hash job not active.' });
        return;
      }
      const hex = hasher.digestHex();
      hasher = null;
      activeJobId = null;
      self.postMessage({ jobId: msg.jobId, hex });
    }
  } catch (err) {
    self.postMessage({ jobId: msg.jobId, error: err?.message || 'Hash worker error.' });
  }
};
