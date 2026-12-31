'use strict';

const QRCode = require('qrcode');

/**
 * Generate a crisp, self-contained SVG QR code locally (no external CDN/API).
 * Uses error correction level M for fast, reliable scanning on mobile cameras & Google Lens.
 */
async function generateQrSvg(url) {
  return QRCode.toString(url, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

module.exports = {
  generateQrSvg,
};
