/**
 * FileFlow Streaming SHA-256
 * Pure JavaScript FIPS 180-4 incremental SHA-256 implementation.
 * Works identically in HTTPS, localhost, AND plain HTTP LAN environments
 * where window.crypto.subtle is unavailable — without buffering whole files in RAM.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FileFlowSHA256 = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const INIT = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  class StreamingSHA256 {
    constructor() {
      this.h = new Uint32Array(INIT);
      this.w = new Uint32Array(64);
      this.buf = new Uint8Array(64);
      this.bufLen = 0;
      this.totalLen = 0;
    }

    update(input) {
      const data = input instanceof Uint8Array ? input : new Uint8Array(input);
      let offset = 0;
      const len = data.length;
      this.totalLen += len;

      if (this.bufLen > 0) {
        const needed = 64 - this.bufLen;
        if (len < needed) {
          this.buf.set(data, this.bufLen);
          this.bufLen += len;
          return this;
        }
        this.buf.set(data.subarray(0, needed), this.bufLen);
        this._compress(this.buf, 0);
        this.bufLen = 0;
        offset = needed;
      }

      while (offset + 64 <= len) {
        this._compress(data, offset);
        offset += 64;
      }

      if (offset < len) {
        this.buf.set(data.subarray(offset), 0);
        this.bufLen = len - offset;
      }
      return this;
    }

    _compress(block, offset) {
      const w = this.w;
      const h = this.h;
      let a = h[0] | 0;
      let b = h[1] | 0;
      let c = h[2] | 0;
      let d = h[3] | 0;
      let e = h[4] | 0;
      let f = h[5] | 0;
      let g = h[6] | 0;
      let hh = h[7] | 0;

      // Rounds 0..15: load big-endian words and compress in a single pass using int32 ops
      // (avoids uint32 HeapNumber boxing in V8 / JavaScriptCore).
      for (let i = 0; i < 16; i += 1) {
        const j = offset + (i << 2);
        const wi = (block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3];
        w[i] = wi;

        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (hh + S1 + ch + (K[i] | 0) + wi) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);

        hh = g;
        g = f;
        f = e;
        e = (d + temp1) | 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + ((S0 + maj) | 0)) | 0;
      }

      // Rounds 16..63: fused message schedule expansion + compression (int32 fast path).
      for (let i = 16; i < 64; i += 1) {
        const x = w[i - 15];
        const y = w[i - 2];
        const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        const wi = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
        w[i] = wi;

        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (hh + S1 + ch + (K[i] | 0) + wi) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);

        hh = g;
        g = f;
        f = e;
        e = (d + temp1) | 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + ((S0 + maj) | 0)) | 0;
      }

      h[0] = (h[0] + a) >>> 0;
      h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0;
      h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0;
      h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0;
      h[7] = (h[7] + hh) >>> 0;
    }

    digestHex() {
      // Pad copy so digestHex doesn't corrupt internal state if accidentally called twice
      const savedH = new Uint32Array(this.h);
      const savedBuf = new Uint8Array(this.buf);
      const savedLen = this.bufLen;

      const bitLenHi = Math.floor((this.totalLen * 8) / 0x100000000) >>> 0;
      const bitLenLo = (this.totalLen * 8) >>> 0;

      const pad = new Uint8Array(this.bufLen < 56 ? 64 - this.bufLen : 128 - this.bufLen);
      pad[0] = 0x80;
      const end = pad.length;
      pad[end - 8] = (bitLenHi >>> 24) & 0xff;
      pad[end - 7] = (bitLenHi >>> 16) & 0xff;
      pad[end - 6] = (bitLenHi >>> 8) & 0xff;
      pad[end - 5] = bitLenHi & 0xff;
      pad[end - 4] = (bitLenLo >>> 24) & 0xff;
      pad[end - 3] = (bitLenLo >>> 16) & 0xff;
      pad[end - 2] = (bitLenLo >>> 8) & 0xff;
      pad[end - 1] = bitLenLo & 0xff;

      this.update(pad);

      let hex = '';
      for (let i = 0; i < 8; i += 1) {
        hex += this.h[i].toString(16).padStart(8, '0');
      }

      // Restore state
      this.h.set(savedH);
      this.buf.set(savedBuf);
      this.bufLen = savedLen;
      this.totalLen -= pad.length;

      return hex;
    }
  }

  function sha256Hex(input) {
    const hasher = new StreamingSHA256();
    hasher.update(input);
    return hasher.digestHex();
  }

  return { StreamingSHA256, sha256Hex };
});
