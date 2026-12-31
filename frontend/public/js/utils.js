/**
 * FileFlow Frontend Utilities
 * Safe formatting, filename sanitization, device detection, file-type metadata,
 * browser capability checks, and mobile Wake Lock helper.
 */
(function (root) {
  'use strict';

  const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

  function formatBytes(bytes, decimals = 2) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes === 0) return '0 B';
    const k = 1024;
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
    const val = bytes / Math.pow(k, i);
    const d = i === 0 ? 0 : val >= 100 ? 1 : decimals;
    return `${val.toFixed(d)} ${units[i]}`;
  }

  function formatSpeed(bytesPerSec) {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
    return `${formatBytes(bytesPerSec, 1)}/s`;
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return 'Calculating…';
    const s = Math.ceil(seconds);
    if (s < 1) return '< 1s';
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const remS = s % 60;
    if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return `${h}h ${remM}m`;
  }

  function formatCountdown(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '00:00';
    const totalSec = Math.ceil(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function sanitizeFilename(input) {
    if (typeof input !== 'string') return 'file';
    let name = input.replace(/[/\\]/g, '_');
    name = name.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '');
    name = name.replace(/[<>:"|?*]/g, '_');
    name = name.trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
    if (!name || name === '.' || name === '..') name = 'file';
    if (RESERVED_WINDOWS.test(name)) name = `_${name}`;
    if (name.length > 180) {
      const dot = name.lastIndexOf('.');
      if (dot > 120 && name.length - dot <= 16) {
        name = `${name.slice(0, 180 - (name.length - dot))}${name.slice(dot)}`;
      } else {
        name = name.slice(0, 180);
      }
    }
    return name;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getFileCategory(name = '', mime = '') {
    const ext = (name.includes('.') ? name.split('.').pop() : '').toLowerCase();
    const m = String(mime || '').toLowerCase();

    if (m.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'bmp', 'avif'].includes(ext)) {
      return { key: 'image', label: 'Image', color: '#38bdf8' };
    }
    if (m.startsWith('video/') || ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) {
      return { key: 'video', label: 'Video', color: '#a78bfa' };
    }
    if (m.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) {
      return { key: 'audio', label: 'Audio', color: '#f472b6' };
    }
    if (m === 'application/pdf' || ext === 'pdf') {
      return { key: 'pdf', label: 'PDF', color: '#f87171' };
    }
    if (['doc', 'docx', 'odt', 'rtf'].includes(ext) || m.includes('word')) {
      return { key: 'doc', label: 'Document', color: '#60a5fa' };
    }
    if (['xls', 'xlsx', 'csv', 'ods'].includes(ext) || m.includes('spreadsheet') || m.includes('excel')) {
      return { key: 'sheet', label: 'Spreadsheet', color: '#34d399' };
    }
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext) || m.includes('zip') || m.includes('archive')) {
      return { key: 'archive', label: 'Archive', color: '#fbbf24' };
    }
    if (
      ['js', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'html', 'css', 'json', 'xml', 'yaml', 'yml', 'sql', 'sh', 'ps1', 'md'].includes(ext)
    ) {
      return { key: 'code', label: 'Code', color: '#22d3ee' };
    }
    if (m.startsWith('text/') || ext === 'txt' || ext === 'log') {
      return { key: 'text', label: 'Text', color: '#94a3b8' };
    }
    return { key: 'file', label: ext ? ext.toUpperCase() : 'File', color: '#818cf8' };
  }

  function detectDeviceInfo() {
    const ua = navigator.userAgent || '';
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

    let os = 'Device';
    if (/Android/i.test(ua)) os = 'Android';
    else if (/iPhone/i.test(ua)) os = 'iPhone';
    else if (/iPad/i.test(ua)) os = 'iPad';
    else if (/Windows/i.test(ua)) os = 'Windows PC';
    else if (/Mac OS X|Macintosh/i.test(ua)) os = 'Mac';
    else if (/Linux/i.test(ua)) os = 'Linux PC';

    let browser = 'Browser';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/OPR\//i.test(ua)) browser = 'Opera';
    else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
    else if (/Firefox\//i.test(ua)) browser = 'Firefox';
    else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

    return {
      isMobile,
      os,
      browser,
      label: `${os} · ${browser}`,
    };
  }

  function checkCapabilities() {
    const webrtc = typeof RTCPeerConnection === 'function';
    const dataChannel = webrtc && typeof RTCPeerConnection.prototype.createDataChannel === 'function';
    const opfs = Boolean(navigator.storage && typeof navigator.storage.getDirectory === 'function');
    const wakeLock = Boolean(navigator.wakeLock && typeof navigator.wakeLock.request === 'function');
    const secureContext = Boolean(window.isSecureContext);
    const clipboard = Boolean(navigator.clipboard && typeof navigator.clipboard.writeText === 'function');
    return {
      webrtc,
      dataChannel,
      opfs,
      wakeLock,
      secureContext,
      clipboard,
      supported: webrtc && dataChannel,
    };
  }

  async function estimateFreeStorageBytes() {
    try {
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number' && typeof est.usage === 'number') {
          return Math.max(0, est.quota - est.usage);
        }
      }
    } catch {
      // ignore unsupported/blocked storage estimate
    }
    return null;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall through
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  let activeWakeLock = null;
  async function requestWakeLock() {
    try {
      if (navigator.wakeLock && !activeWakeLock) {
        activeWakeLock = await navigator.wakeLock.request('screen');
        activeWakeLock.addEventListener('release', () => {
          activeWakeLock = null;
        });
      }
    } catch {
      // best effort only
    }
  }

  async function releaseWakeLock() {
    try {
      if (activeWakeLock) {
        await activeWakeLock.release();
        activeWakeLock = null;
      }
    } catch {
      activeWakeLock = null;
    }
  }

  function randomId(prefix = 'id') {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const buf = new Uint8Array(8);
      window.crypto.getRandomValues(buf);
      const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${prefix}_${hex}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
  }

  /**
   * Defense-in-depth sanitizer for server-generated SVG QR code markup.
   * Ensures only a plain <svg> graphic with no script/foreignObject/event handlers is injected.
   */
  function sanitizeSvgMarkup(svg) {
    if (typeof svg !== 'string') return '';
    const trimmed = svg.trim();
    if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) return '';
    if (/<script|<foreignObject|<iframe|on[a-z]+\s*=|javascript:/i.test(trimmed)) return '';
    return trimmed;
  }

  root.FileFlowUtils = {
    formatBytes,
    formatSpeed,
    formatDuration,
    formatCountdown,
    sanitizeFilename,
    sanitizeSvgMarkup,
    escapeHtml,
    getFileCategory,
    detectDeviceInfo,
    checkCapabilities,
    estimateFreeStorageBytes,
    copyText,
    requestWakeLock,
    releaseWakeLock,
    randomId,
  };
})(window);
