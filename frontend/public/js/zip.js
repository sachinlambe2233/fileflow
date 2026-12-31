/**
 * FileFlow Zero-Dependency ZIP Builder (STORE method + CRC32)
 * Bundles multiple received files into a single valid .zip archive locally in the
 * browser without external CDNs, npm packages, or server uploads.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FileFlowZip = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear()) - 1980;
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const dosDate = (year << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff };
  }

  function deduplicateName(rawName, used) {
    const clean = String(rawName || 'file').replace(/[/\\]/g, '_');
    if (!used.has(clean.toLowerCase())) {
      used.add(clean.toLowerCase());
      return clean;
    }
    const dot = clean.lastIndexOf('.');
    const base = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    let n = 1;
    while (used.has(`${base} (${n})${ext}`.toLowerCase())) n += 1;
    const unique = `${base} (${n})${ext}`;
    used.add(unique.toLowerCase());
    return unique;
  }

  /**
   * Build a standard ZIP Blob from an array of `{ name: string, blob: Blob | Uint8Array }`.
   */
  async function createZipBlob(entries) {
    const encoder = new TextEncoder();
    const parts = [];
    const centralDir = [];
    const usedNames = new Set();
    let offset = 0;
    const { dosTime, dosDate } = toDosDateTime(new Date());

    for (const entry of entries) {
      const safeName = deduplicateName(entry.name, usedNames);
      const nameBytes = encoder.encode(safeName);
      let dataBytes;
      if (entry.blob instanceof Uint8Array) {
        dataBytes = entry.blob;
      } else if (entry.blob && typeof entry.blob.arrayBuffer === 'function') {
        dataBytes = new Uint8Array(await entry.blob.arrayBuffer());
      } else {
        continue;
      }

      const crc = crc32(dataBytes);
      const size = dataBytes.length >>> 0;

      // Local file header (30 bytes + name)
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); // signature
      local.setUint16(4, 20, true); // version needed
      local.setUint16(6, 0x0800, true); // UTF-8 filename flag
      local.setUint16(8, 0, true); // compression: STORE
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, size, true);
      local.setUint32(22, size, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);

      parts.push(local.buffer, nameBytes, dataBytes);

      // Central directory entry (46 bytes + name)
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true);
      central.setUint16(4, 20, true);
      central.setUint16(6, 20, true);
      central.setUint16(8, 0x0800, true); // UTF-8
      central.setUint16(10, 0, true); // STORE
      central.setUint16(12, dosTime, true);
      central.setUint16(14, dosDate, true);
      central.setUint32(16, crc, true);
      central.setUint32(20, size, true);
      central.setUint32(24, size, true);
      central.setUint16(28, nameBytes.length, true);
      central.setUint16(30, 0, true);
      central.setUint16(32, 0, true);
      central.setUint16(34, 0, true);
      central.setUint16(36, 0, true);
      central.setUint32(38, 0, true);
      central.setUint32(42, offset >>> 0, true);

      centralDir.push(central.buffer, nameBytes);
      offset += 30 + nameBytes.length + size;
    }

    let cdSize = 0;
    for (const chunk of centralDir) cdSize += chunk.byteLength;

    const eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(4, 0, true);
    eocd.setUint16(6, 0, true);
    eocd.setUint16(8, usedNames.size, true);
    eocd.setUint16(10, usedNames.size, true);
    eocd.setUint32(12, cdSize >>> 0, true);
    eocd.setUint32(16, offset >>> 0, true);
    eocd.setUint16(20, 0, true);

    const allParts = [...parts, ...centralDir, eocd.buffer];
    if (typeof Blob === 'function') {
      return new Blob(allParts, { type: 'application/zip' });
    }
    return allParts;
  }

  return { createZipBlob, crc32 };
});
