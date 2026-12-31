/**
 * FileFlow Built-in Camera QR Scanner
 * - Uses MediaDevices getUserMedia() defaulting to rear camera on mobile
 * - Prefers native BarcodeDetector('qr_code') when supported; falls back to local jsQR
 * - Validates ONLY genuine FileFlow session/reconnect QR URLs before connecting
 * - Provides Start, Stop, Switch Camera, Close controls and clean error messages
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FileFlowQrScanner = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SESSION_ID_RE = /^[a-f0-9]{32}$/;
  const TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
  const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

  /**
   * Strictly parse and validate a scanned QR payload.
   * Rejects arbitrary URLs, Wi-Fi codes, payment QRs, javascript: URIs, or malformed tokens.
   */
  function parseFileFlowQrPayload(rawText) {
    if (typeof rawText !== 'string') return { valid: false, reason: 'empty_qr' };
    const text = rawText.trim();
    if (!text || text.length > 512) return { valid: false, reason: 'invalid_qr' };

    let parsed;
    try {
      parsed = new URL(text);
    } catch {
      return { valid: false, reason: 'not_fileflow_qr' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, reason: 'not_fileflow_qr' };
    }

    const path = parsed.pathname.replace(/\/+$/, '');
    const codePathMatch = path.match(/^\/join\/([A-Za-z0-9-]{6,7})$/);
    if (path !== '/join' && !codePathMatch) {
      return { valid: false, reason: 'not_fileflow_qr' };
    }

    const sessionId = parsed.searchParams.get('s');
    const hashParams = new URLSearchParams((parsed.hash || '').replace(/^#/, ''));
    const joinToken = hashParams.get('t') || parsed.searchParams.get('t');
    const reconnectToken = hashParams.get('r') || parsed.searchParams.get('r');
    const rawCode = parsed.searchParams.get('code') || (codePathMatch ? codePathMatch[1] : null);

    if (sessionId && SESSION_ID_RE.test(sessionId)) {
      if (reconnectToken && TOKEN_RE.test(reconnectToken)) {
        return {
          valid: true,
          mode: 'reconnect',
          sessionId,
          reconnectToken,
          joinToken: null,
          pairingCode: null,
          origin: parsed.origin,
        };
      }
      if (joinToken && TOKEN_RE.test(joinToken)) {
        return {
          valid: true,
          mode: 'join',
          sessionId,
          joinToken,
          reconnectToken: null,
          pairingCode: null,
          origin: parsed.origin,
        };
      }
      return { valid: false, reason: 'invalid_qr_token' };
    }

    if (rawCode) {
      const normalized = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (CODE_RE.test(normalized)) {
        return {
          valid: true,
          mode: 'code',
          sessionId: null,
          joinToken: null,
          reconnectToken: null,
          pairingCode: normalized,
          origin: parsed.origin,
        };
      }
    }

    return { valid: false, reason: 'not_fileflow_qr' };
  }

  // Node export path for automated unit tests (DOM scanner only runs in browser)
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { parseFileFlowQrPayload };
  }

  let modalEl = null;
  let videoEl = null;
  let viewportEl = null;
  let placeholderEl = null;
  let placeholderTextEl = null;
  let statusEl = null;
  let btnStart = null;
  let btnStop = null;
  let btnSwitch = null;
  let btnClose = null;

  let stream = null;
  let scanTimer = null;
  let offscreenCanvas = null;
  let offscreenCtx = null;
  let detector = null;
  let currentFacing = 'environment'; // default to rear camera on mobile
  let availableCameras = [];
  let currentDeviceIndex = 0;
  let activeCallback = null;
  let isScanning = false;
  let lastInvalidAt = 0;
  let isOpen = false;
  let bound = false;

  function initDom() {
    if (bound) return;
    modalEl = document.getElementById('qrScannerModal');
    videoEl = document.getElementById('qrScannerVideo');
    viewportEl = document.getElementById('qrScannerViewport');
    placeholderEl = document.getElementById('qrScannerPlaceholder');
    placeholderTextEl = document.getElementById('qrScannerPlaceholderText');
    statusEl = document.getElementById('qrScannerStatus');
    btnStart = document.getElementById('btnScannerStart');
    btnStop = document.getElementById('btnScannerStop');
    btnSwitch = document.getElementById('btnScannerSwitch');
    btnClose = document.getElementById('btnScannerClose');

    if (!modalEl || !videoEl) return;

    offscreenCanvas = document.createElement('canvas');
    offscreenCtx = offscreenCanvas.getContext('2d', { willReadFrequently: true });

    if (typeof window.BarcodeDetector === 'function') {
      try {
        detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        detector = null;
      }
    }

    btnStart?.addEventListener('click', () => startCamera());
    btnStop?.addEventListener('click', () => stopCamera('Camera stopped. Tap Start Camera to resume scanning.'));
    btnSwitch?.addEventListener('click', () => switchCamera());
    btnClose?.addEventListener('click', () => closeScanner());
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) closeScanner();
    });
    window.addEventListener('pagehide', () => stopCamera());
    bound = true;
  }

  function setStatus(message, tone = 'info') {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.className = 'scanner-status' + (tone !== 'info' ? ` scanner-status--${tone}` : '');
  }

  function showPlaceholder(message) {
    if (placeholderTextEl) placeholderTextEl.textContent = message;
    if (placeholderEl) placeholderEl.hidden = false;
  }

  function hidePlaceholder() {
    if (placeholderEl) placeholderEl.hidden = true;
  }

  function syncControls(running) {
    if (btnStart) btnStart.disabled = running;
    if (btnStop) btnStop.disabled = !running;
    if (btnSwitch) btnSwitch.disabled = !running && availableCameras.length < 2;
  }

  function stopTracksOnly() {
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    isScanning = false;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
  }

  function stopCamera(statusMessage) {
    stopTracksOnly();
    viewportEl?.classList.remove('is-success');
    syncControls(false);
    if (statusMessage) {
      showPlaceholder('Camera is off');
      setStatus(statusMessage, 'info');
    }
  }

  async function refreshCameraList() {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      availableCameras = devices.filter((d) => d.kind === 'videoinput');
    } catch {
      availableCameras = [];
    }
  }

  async function startCamera(deviceIdOverride = null) {
    initDom();
    if (!isOpen) return;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showPlaceholder('Camera API unavailable');
      setStatus(
        window.isSecureContext
          ? 'Your browser does not support camera scanning. Use Google Lens or your phone camera app, or enter the 6-character code manually.'
          : 'Mobile browsers require HTTPS (or localhost) for camera access. Open this page via HTTPS, use your phone camera / Google Lens, or enter the 6-character pairing code manually.',
        'warning'
      );
      syncControls(false);
      return;
    }

    stopTracksOnly();
    viewportEl?.classList.remove('is-success');
    showPlaceholder('Requesting camera permission…');
    setStatus('Allow camera access to scan the FileFlow QR code shown on your PC.', 'info');

    const videoConstraints = deviceIdOverride
      ? { deviceId: { exact: deviceIdOverride }, width: { ideal: 1280 }, height: { ideal: 720 } }
      : { facingMode: { ideal: currentFacing }, width: { ideal: 1280 }, height: { ideal: 720 } };

    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      videoEl.srcObject = stream;
      videoEl.classList.toggle('is-mirrored', currentFacing === 'user' && !deviceIdOverride);
      await videoEl.play();
      hidePlaceholder();
      await refreshCameraList();

      const activeTrack = stream.getVideoTracks()[0];
      const settings = activeTrack?.getSettings?.() || {};
      if (settings.facingMode) {
        currentFacing = settings.facingMode;
        videoEl.classList.toggle('is-mirrored', settings.facingMode === 'user');
      }
      if (settings.deviceId && availableCameras.length > 0) {
        const idx = availableCameras.findIndex((c) => c.deviceId === settings.deviceId);
        if (idx >= 0) currentDeviceIndex = idx;
      }

      isScanning = true;
      syncControls(true);
      setStatus('Point your camera at the FileFlow QR code on the other device.', 'info');
      scheduleNextScan();
    } catch (err) {
      stopTracksOnly();
      syncControls(false);
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        showPlaceholder('Camera permission denied');
        setStatus(
          'Camera permission was denied. Enable camera access in your browser settings, use Google Lens / your native camera app, or enter the 6-character pairing code manually.',
          'danger'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        showPlaceholder('No camera detected');
        setStatus(
          'No camera was found on this device. You can still connect by entering the 6-character pairing code manually.',
          'warning'
        );
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        showPlaceholder('Camera currently in use');
        setStatus(
          'The camera appears to be in use by another app or tab. Close the other app and tap Start Camera.',
          'warning'
        );
      } else {
        showPlaceholder('Could not open camera');
        setStatus(
          `Camera error (${err?.message || name || 'unknown'}). You can use Google Lens or enter the pairing code manually.`,
          'danger'
        );
      }
    }
  }

  async function switchCamera() {
    if (availableCameras.length >= 2) {
      currentDeviceIndex = (currentDeviceIndex + 1) % availableCameras.length;
      const nextDevice = availableCameras[currentDeviceIndex];
      await startCamera(nextDevice.deviceId);
    } else {
      currentFacing = currentFacing === 'environment' ? 'user' : 'environment';
      await startCamera(null);
    }
  }

  function scheduleNextScan() {
    if (!isScanning || !isOpen) return;
    scanTimer = setTimeout(scanFrame, 140);
  }

  async function scanFrame() {
    if (!isScanning || !isOpen || !videoEl || videoEl.readyState < 2) {
      scheduleNextScan();
      return;
    }

    let rawCode = null;
    try {
      if (detector) {
        const codes = await detector.detect(videoEl);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          rawCode = codes[0].rawValue;
        }
      }
    } catch {
      detector = null; // fall back cleanly to jsQR
    }

    if (!rawCode && typeof window.jsQR === 'function' && offscreenCtx) {
      const vw = videoEl.videoWidth || 0;
      const vh = videoEl.videoHeight || 0;
      if (vw > 0 && vh > 0) {
        const scale = Math.min(1, 640 / vw);
        const w = Math.max(1, Math.floor(vw * scale));
        const h = Math.max(1, Math.floor(vh * scale));
        offscreenCanvas.width = w;
        offscreenCanvas.height = h;
        offscreenCtx.drawImage(videoEl, 0, 0, w, h);
        const imageData = offscreenCtx.getImageData(0, 0, w, h);
        const result = window.jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
        if (result && result.data) {
          rawCode = result.data;
        }
      }
    }

    if (rawCode) {
      const parsed = parseFileFlowQrPayload(rawCode);
      if (parsed.valid) {
        isScanning = false;
        viewportEl?.classList.add('is-success');
        setStatus('Valid FileFlow QR detected! Connecting securely…', 'success');
        const cb = activeCallback;
        setTimeout(() => {
          closeScanner();
          if (typeof cb === 'function') cb(parsed);
        }, 380);
        return;
      }

      const now = Date.now();
      if (now - lastInvalidAt > 2000) {
        lastInvalidAt = now;
        setStatus(
          'Invalid QR code: please scan a valid FileFlow session QR code (other QR codes are rejected for security).',
          'warning'
        );
      }
    }

    scheduleNextScan();
  }

  function openScanner({ onScan } = {}) {
    initDom();
    if (!modalEl) return;
    activeCallback = typeof onScan === 'function' ? onScan : null;
    currentFacing = 'environment';
    isOpen = true;
    modalEl.hidden = false;
    startCamera(null);
  }

  function closeScanner() {
    isOpen = false;
    activeCallback = null;
    stopTracksOnly();
    if (modalEl) modalEl.hidden = true;
  }

  return {
    parseFileFlowQrPayload,
    openScanner,
    closeScanner,
    startCamera,
    stopCamera,
    switchCamera,
  };
});
