/**
 * FileFlow Main Application Controller
 * Coordinates all 10 screens, Socket.IO signaling, single-use QR pairing,
 * manual code joining, WebRTC P2P engine, file queue, downloads, and error recovery.
 */
(function () {
  'use strict';

  const U = window.FileFlowUtils;
  const UI = window.FileFlowUI;
  const P = window.FileFlowProtocol;
  const Theme = window.FileFlowTheme;
  const TransferEngine = window.FileFlowTransferEngine;
  const API_BASE = String(window.FILEFLOW_CONFIG?.apiBase || '').replace(/\/+$/, '');
  const apiUrl = (path) => `${API_BASE}${path}`;

  const caps = U.checkCapabilities();
  const myDevice = U.detectDeviceInfo();

  const state = {
    screen: 'home', // home | join | connected | direction | send-select | receive-approve | transferring | completed | failed
    role: null, // 'host' | 'peer'
    myDevice,
    publicConfig: { defaultChunkSize: P.DEFAULT_CHUNK_SIZE, turnConfigured: false },
    chunkSize: P.DEFAULT_CHUNK_SIZE, // User-requested chunk size (stays 262144 = 256 KB by default)
    effectiveChunkSize: null, // Negotiated wire chunk size (clamped to peer sctp.maxMessageSize)
    maxMessageSize: null,
    connectionSlowNotice: null,
    hostSession: null, // { sessionId, hostToken, pairingCode, formattedCode, joinUrl, qrSvg, expiresAt, iceConfig, networkInfo }
    sessionError: null,
    peerToken: null,
    snapshot: null,
    iceConfig: null,
    channelReady: false,
    routeStats: { label: 'Connecting…', type: 'unknown', rttMs: null },
    direction: null, // null | 'peer-to-host' | 'host-to-peer'
    directionLabel: '',
    selectedFiles: [],
    awaitingApproval: false,
    incomingOffer: null,
    autoDownload: true,
    peerDisconnectedBanner: null,
    activeTransfer: null,
    lastCompleted: null,
    history: [], // current session history
    failure: null,
    pendingJoinParams: null, // { sessionId, joinToken, pairingCode }
    joinStatus: 'idle',
  };

  const autoDownloadedTransfers = new Set(); // duplicate-download guard

  let socket = null;
  let engine = null;
  let countdownTimer = null;
  let autoDirectionTimer = null;

  function computeDirectionLabel(direction) {
    const hostLabel = state.snapshot?.host?.label || 'PC';
    const peerLabel = state.snapshot?.peer?.label || 'Mobile';
    const hostIsMobile = /Android|iPhone|iPad|Mobile/i.test(hostLabel);
    const peerIsMobile = /Android|iPhone|iPad|Mobile/i.test(peerLabel);
    const hShort = hostIsMobile ? hostLabel : 'PC';
    const pShort = peerIsMobile && !hostIsMobile ? 'Mobile' : peerLabel;

    if (direction === 'peer-to-host') return `${pShort} → ${hShort}`;
    if (direction === 'host-to-peer') return `${hShort} → ${pShort}`;
    return '';
  }

  function amISender() {
    if (!state.direction) return false;
    return (state.direction === 'peer-to-host' && state.role === 'peer') ||
      (state.direction === 'host-to-peer' && state.role === 'host');
  }

  function humanError(code) {
    const map = {
      session_expired: {
        title: 'QR Code Expired',
        message: 'This session expired for your security. Unused pairing sessions automatically close to prevent unauthorized access.',
        tips: ['Start a fresh session on the host PC to get a new QR code.', 'Never reuse expired pairing links.'],
      },
      invalid_or_expired_code: {
        title: 'Code Invalid or Expired',
        message: 'That 6-character pairing code was not found, has already been used, or has expired.',
        tips: ['Double-check the code displayed on the host screen.', 'Press "Refresh QR" on the host to generate a fresh code.'],
      },
      session_already_paired: {
        title: 'Session Already Paired',
        message: 'For security, each QR code and pairing code can only be used once. Another device is already connected to this session.',
        tips: ['Refresh the QR code on the host device to start a private new session.'],
      },
      invalid_join_token: {
        title: 'Invalid Pairing Token',
        message: 'The QR security token is invalid or incomplete.',
        tips: ['Re-scan the QR code directly from the host screen using your camera or Google Lens.'],
      },
      session_not_found: {
        title: 'Session Not Found',
        message: 'This FileFlow session no longer exists on the server.',
        tips: ['The host may have refreshed or closed the tab. Start a new session to connect.'],
      },
      rate_limited: {
        title: 'Too Many Attempts',
        message: 'Please pause for a few seconds before trying to connect again.',
        tips: ['Wait a moment and retry connecting.'],
      },
    };
    return map[code] || {
      title: 'Unable to Connect',
      message: `Connection could not be established (${code || 'unknown error'}).`,
      tips: ['Ensure both devices have an active internet or Wi-Fi connection.', 'Try starting a fresh session.'],
    };
  }

  function goToScreen(next) {
    state.screen = next;
    if (window.FileFlowBackground) {
      window.FileFlowBackground.setScreen(next);
    } else {
      document.body.setAttribute('data-screen', next);
    }
    UI.renderApp(state);
    wireCurrentScreenEvents();
  }

  function showFailure(opts) {
    state.failure = opts;
    UI.updateHeaderStatus(opts.headerText || 'Disconnected', opts.tone === 'warning' ? 'warning' : 'danger');
    goToScreen('failed');
  }

  function triggerBlobDownload(blob, filename) {
    const safeName = U.sanitizeFilename(filename);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

    const peerTokenKey = 'fileflow-peer-reconnect';

    function savePeerReconnect(sessionId, peerToken) {
      try {
        if (sessionId && peerToken) {
          sessionStorage.setItem(peerTokenKey, JSON.stringify({ sessionId, peerToken }));
        }
      } catch {
        // ignore storage restrictions
      }
    }

    function loadPeerReconnect(sessionId) {
      try {
        const raw = sessionStorage.getItem(peerTokenKey);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (sessionId && data.sessionId !== sessionId) return null;
        return data;
      } catch {
        return null;
      }
    }

    function clearPeerReconnect() {
      try {
        sessionStorage.removeItem(peerTokenKey);
      } catch {
        // ignore
      }
    }

    function handleScannedQr(parsed) {
      if (!parsed || !parsed.valid) {
        UI.showToast('Invalid FileFlow QR code.', 'warning');
        return;
      }
      if (parsed.mode === 'reconnect') {
        attemptPeerJoin({
          sessionId: parsed.sessionId,
          reconnectToken: parsed.reconnectToken,
          deviceLabel: state.myDevice.label,
        });
        return;
      }
      if (parsed.mode === 'join') {
        // If this same tab already has a matching peerToken for this session, reuse it safely
        const saved = loadPeerReconnect(parsed.sessionId);
        attemptPeerJoin({
          sessionId: parsed.sessionId,
          joinToken: saved?.peerToken ? undefined : parsed.joinToken,
          peerToken: saved?.peerToken || undefined,
          deviceLabel: state.myDevice.label,
        });
        return;
      }
      if (parsed.mode === 'code') {
        attemptPeerJoin({
          pairingCode: parsed.pairingCode,
          deviceLabel: state.myDevice.label,
        });
      }
    }

    function openQrScanner() {
      if (!window.FileFlowQrScanner) {
        UI.showToast('QR scanner module failed to load.', 'danger');
        return;
      }
      window.FileFlowQrScanner.openScanner({
        onScan: (parsed) => handleScannedQr(parsed),
      });
    }

    function openHostReconnectQrModal() {
      if (!socket || state.role !== 'host') return;
      socket.emit('session:get-reconnect-qr', {}, (ack) => {
        if (!ack?.ok) {
          UI.showToast(
            ack?.error === 'session_expired_or_unpaired'
              ? 'Session expired. Start a new session to generate a fresh QR code.'
              : 'Could not generate reconnect QR code.',
            'warning'
          );
          return;
        }
        const modal = document.getElementById('reconnectQrModal');
        const slot = document.getElementById('reconnectQrSvgSlot');
        if (slot) slot.innerHTML = U.sanitizeSvgMarkup(ack.qrSvg);
        if (modal) modal.hidden = false;
      });
    }

    function parseIncomingUrl() {
    const url = new URL(window.location.href);
    const pathMatch = url.pathname.match(/^\/join\/([A-Za-z0-9-]{6,7})$/);
    const sessionId = url.searchParams.get('s');
    const codeParam = url.searchParams.get('code') || (pathMatch ? pathMatch[1] : null);

    // Prefer join/reconnect token in URL hash fragment (#t= / #r=) so it never leaks to server logs
    const hashParams = new URLSearchParams((url.hash || '').replace(/^#/, ''));
    const joinToken = hashParams.get('t') || url.searchParams.get('t');
    const reconnectToken = hashParams.get('r') || url.searchParams.get('r');

    if (sessionId && reconnectToken) {
      window.history.replaceState({}, '', '/join');
      return { sessionId, joinToken: null, reconnectToken, pairingCode: null };
    }
    if (sessionId && joinToken) {
      // Scrub sensitive token from address bar immediately
      window.history.replaceState({}, '', '/join');
      return { sessionId, joinToken, reconnectToken: null, pairingCode: null };
    }
    if (codeParam) {
      return { sessionId: null, joinToken: null, reconnectToken: null, pairingCode: codeParam.toUpperCase() };
    }
    if (url.pathname.startsWith('/join')) {
      return { sessionId: null, joinToken: null, reconnectToken: null, pairingCode: '' };
    }
    return null;
  }

  // =========================================================================
  // Socket.IO & Signaling Initialization
  // =========================================================================
  function ensureSocket() {
    if (socket) return socket;

    socket = window.io(API_BASE || undefined, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 8,
      reconnectionDelay: 1200,
    });

    socket.on('connect', () => {
      if (state.screen === 'home' && state.hostSession) {
        UI.updateHeaderStatus('Waiting for device', 'warning');
        attachHostToSocket();
      } else if (state.role === 'peer' && state.snapshot?.sessionId && state.peerToken) {
        socket.emit(
          'peer:join',
          {
            sessionId: state.snapshot.sessionId,
            peerToken: state.peerToken,
            deviceLabel: state.myDevice.label,
          },
          (ack) => {
            if (ack?.ok) {
              state.snapshot = ack.snapshot;
              state.iceConfig = ack.iceConfig;
              UI.showToast('Reconnected to session.', 'success');
              if (!engine || !engine.channelReady) startWebRTC();
            }
          }
        );
      }
    });

    socket.on('connect_error', () => {
      UI.updateHeaderStatus('Server unreachable', 'danger');
      if (state.screen === 'home' && !state.hostSession) {
        state.sessionError = 'Unable to reach the FileFlow signaling server. Check that the server is running.';
        goToScreen('home');
      }
    });

    socket.on('session:paired', ({ snapshot }) => {
      state.snapshot = snapshot;
      state.routeStats = { label: 'Connecting P2P…', type: 'unknown', rttMs: null };
      UI.updateHeaderStatus('Paired', 'success');
      UI.showToast(`${snapshot.peer?.label || 'Device'} connected!`, 'success');
      stopCountdown();
      goToScreen('connected');
      startWebRTC();

      clearTimeout(autoDirectionTimer);
      autoDirectionTimer = setTimeout(() => {
        if (state.screen === 'connected') {
          goToScreen('direction');
        }
      }, 1500);
    });

    socket.on('peer:reconnected', ({ snapshot }) => {
      state.snapshot = snapshot;
      state.peerDisconnectedBanner = null;
      const rqModal = document.getElementById('reconnectQrModal');
      if (rqModal) rqModal.hidden = true;
      UI.updateHeaderStatus('Reconnected', 'success');
      UI.showToast('Paired device reconnected.', 'success');
      if (state.role === 'host') {
        startWebRTC();
      }
      if (state.screen !== 'transferring') goToScreen(state.screen);
    });

    socket.on('peer:disconnected', ({ message, snapshot }) => {
      state.snapshot = snapshot;
      state.channelReady = false;
      state.peerDisconnectedBanner = message || 'Paired device disconnected. Waiting to reconnect…';
      UI.updateHeaderStatus('Peer disconnected', 'warning');
      UI.showToast(state.peerDisconnectedBanner, 'warning');
      if (state.screen !== 'transferring') goToScreen(state.screen);
    });

    socket.on('direction:updated', ({ direction, snapshot }) => {
      state.snapshot = snapshot;
      state.direction = direction;
      state.directionLabel = computeDirectionLabel(direction);
      state.selectedFiles = [];
      state.awaitingApproval = false;
      state.incomingOffer = null;
      clearTimeout(autoDirectionTimer);

      if (!direction) {
        goToScreen('direction');
        return;
      }

      if (amISender()) {
        goToScreen('send-select');
      } else {
        goToScreen('receive-approve');
      }
    });

    socket.on('session:expired', ({ message }) => {
      cleanupEngine();
      stopCountdown();
      clearPeerReconnect();
      state.peerDisconnectedBanner = null;
      showFailure({
        title: 'Session Expired',
        message: message || 'Your previous session has expired. Ask the PC to generate a new QR code.',
        tone: 'warning',
        canRetry: false,
        canReconnect: false,
        canScanReconnect: state.role === 'peer',
        tips: ['Ask the PC to generate a fresh QR code, then scan it to connect again.'],
      });
    });

    socket.on('session:closed', ({ message }) => {
      cleanupEngine();
      stopCountdown();
      clearPeerReconnect();
      state.peerDisconnectedBanner = null;
      showFailure({
        title: 'Session Ended',
        message: message || 'The other device ended this session.',
        tone: 'warning',
        canRetry: false,
        canReconnect: false,
        canScanReconnect: true,
        tips: ['Start a new session or scan the active QR code on the other device.'],
      });
    });

    socket.on('session:error', ({ message }) => {
      UI.showToast(message || 'Signaling error.', 'danger');
    });

    return socket;
  }

  function startWebRTC() {
    if (!caps.supported) {
      showFailure({
        title: 'Browser Not Supported',
        message: 'Your browser does not support WebRTC DataChannels required for direct file transfer.',
        canRetry: false,
        tips: ['Use a modern version of Chrome, Microsoft Edge, Firefox, or Safari.'],
      });
      return;
    }

    cleanupEngine();
    engine = new TransferEngine({
      socket,
      role: state.role,
      iceConfig: state.iceConfig,
      chunkSize: state.chunkSize,
      callbacks: {
        onConnectionState: (connState) => {
          if (connState === 'connected') {
            state.connectionSlowNotice = null;
            UI.updateHeaderStatus('P2P Encrypted', 'success');
          } else if (connState === 'reconnecting' || connState === 'disconnected') {
            UI.updateHeaderStatus('Reconnecting…', 'warning');
          } else if (connState === 'slow') {
            const turnReady = Boolean(state.iceConfig?.turnConfigured);
            state.connectionSlowNotice = turnReady
              ? 'Cross-network handshake is taking longer than usual. Retrying WebRTC connection…'
              : 'Different-network connection blocked or slow: no TURN relay is configured on this server. Mobile 4G/5G ↔ Wi-Fi usually needs TURN_URLS, TURN_USERNAME, and TURN_CREDENTIAL set on Render.';
            UI.updateHeaderStatus('NAT blocked / retrying…', 'warning');
            if (state.screen === 'send-select' || state.screen === 'receive-approve' || state.screen === 'direction' || state.screen === 'connected') {
              goToScreen(state.screen);
            }
          }
        },
        onChannelOpen: ({ chunkSize, maxMessageSize }) => {
          state.channelReady = true;
          state.connectionSlowNotice = null;
          // Store negotiated wire size separately so state.chunkSize stays at the selected option (262144 = 256 KB)
          state.effectiveChunkSize = chunkSize;
          state.maxMessageSize = maxMessageSize || null;
          UI.updateHeaderStatus('P2P Ready', 'success');
          if (state.screen === 'send-select' || state.screen === 'receive-approve' || state.screen === 'direction' || state.screen === 'connected') {
            goToScreen(state.screen);
          }
        },
        onChannelClose: () => {
          state.channelReady = false;
          if (state.screen === 'send-select') {
            goToScreen('send-select');
          }
        },
        onRouteStats: (route) => {
          state.routeStats = route;
          const slot = document.getElementById('txRouteSlot');
          if (slot) slot.innerHTML = UI.routeBadgeHtml(route);
        },
        onSendOfferSent: () => {
          state.awaitingApproval = true;
          goToScreen('send-select');
        },
        onIncomingOffer: (offer) => {
          // Enforce active transfer direction security: only the designated sender may send files
          if (!state.direction || amISender()) {
            engine.rejectIncomingOffer('Incoming transfer blocked: sender does not match the active transfer direction.');
            UI.showToast('Blocked unexpected incoming transfer from wrong direction.', 'warning');
            return;
          }
          // Automatically accept and begin receiving immediately (no manual Accept button)
          state.incomingOffer = offer;
          UI.showToast(`Auto-receiving ${offer.files.length} file${offer.files.length === 1 ? '' : 's'} (${U.formatBytes(offer.totalBytes)})…`, 'info');
          engine.acceptIncomingOffer();
        },
        onTransferStarted: (info) => {
          state.awaitingApproval = false;
          state.incomingOffer = null;
          state.activeTransfer = {
            ...info,
            transferredBytes: 0,
            overallPct: 0,
            speedBps: 0,
            etaSec: null,
            paused: false,
            files: info.files.map((f) => ({ ...f, doneBytes: 0, status: 'pending', verified: false })),
          };
          goToScreen('transferring');
        },
        onTransferProgress: (progress) => {
          state.activeTransfer = progress;
          if (state.screen === 'transferring') {
            UI.patchTransferProgress(progress);
          }
        },
        onTransferPaused: ({ paused, by }) => {
          if (state.activeTransfer) {
            state.activeTransfer.paused = paused;
            goToScreen('transferring');
            UI.showToast(
              paused
                ? by === 'remote'
                  ? 'Transfer paused by the other device.'
                  : 'Transfer paused.'
                : 'Transfer resumed.',
              'info'
            );
          }
        },
        onTransferRejected: ({ reason, by }) => {
          state.awaitingApproval = false;
          state.incomingOffer = null;
          UI.showToast(reason || 'Transfer declined.', 'warning');
          if (by === 'remote' && state.role) {
            showFailure({
              title: 'Transfer Declined',
              message: reason || 'The receiver declined the incoming files.',
              tone: 'warning',
              canRetry: true,
              retryTarget: 'send-select',
              tips: ['Confirm with the receiver and send again when they are ready.'],
            });
          } else {
            goToScreen('receive-approve');
          }
        },
        onTransferCancelled: ({ reason, by }) => {
          state.activeTransfer = null;
          state.awaitingApproval = false;
          state.incomingOffer = null;
          UI.showToast(reason || 'Transfer cancelled.', 'warning');
          showFailure({
            title: 'Transfer Cancelled',
            message: by === 'remote' ? 'The other device cancelled the transfer.' : 'You cancelled the transfer.',
            tone: 'warning',
            canRetry: true,
            retryTarget: amISender() ? 'send-select' : 'receive-approve',
            tips: ['Partial temporary data has been discarded safely.', 'You can start another transfer at any time.'],
          });
        },
        onTransferComplete: (summary) => {
          state.activeTransfer = null;
          state.selectedFiles = [];
          summary.autoDownloadInitiated = false;
          summary.autoDownloadMode = null;

          // Automatic download with duplicate-transfer guard
          if (
            summary.role === 'receiver' &&
            state.autoDownload &&
            !autoDownloadedTransfers.has(summary.transferId)
          ) {
            const downloadable = summary.files.filter((f) => f.blob);
            if (downloadable.length > 0) {
              autoDownloadedTransfers.add(summary.transferId);
              summary.autoDownloadInitiated = true;

              const totalZipBytes = downloadable.reduce((s, f) => s + (f.size || 0), 0);
              if (downloadable.length > 5 && totalZipBytes <= 250 * 1024 * 1024 && window.FileFlowZip) {
                summary.autoDownloadMode = 'zip';
                window.FileFlowZip.createZipBlob(downloadable)
                  .then((zipBlob) => triggerBlobDownload(zipBlob, `FileFlow-${downloadable.length}-files.zip`))
                  .catch(() => {
                    downloadable.forEach((f, idx) => {
                      setTimeout(() => triggerBlobDownload(f.blob, f.name), idx * 450);
                    });
                  });
              } else {
                summary.autoDownloadMode = 'individual';
                downloadable.forEach((f, idx) => {
                  setTimeout(() => triggerBlobDownload(f.blob, f.name), idx * 450);
                });
              }
            }
          }

          state.lastCompleted = summary;
          for (const f of summary.files) {
            state.history.unshift({
              ...f,
              directionLabel: state.directionLabel || (summary.role === 'receiver' ? 'Received' : 'Sent'),
              at: Date.now(),
            });
          }
          UI.showToast(
            summary.role === 'receiver' && summary.autoDownloadInitiated
              ? 'Files verified & download started!'
              : 'Transfer complete & SHA-256 verified!',
            'success'
          );
          goToScreen('completed');
        },
        onTransferFailed: ({ message }) => {
          state.activeTransfer = null;
          state.awaitingApproval = false;
          showFailure({
            title: 'Transfer Failed',
            message: message || 'The file transfer was interrupted before completion.',
            tone: 'danger',
            canRetry: Boolean(state.channelReady),
            canReconnect: !state.channelReady && Boolean(state.snapshot),
            retryTarget: amISender() ? 'send-select' : 'receive-approve',
            tips: [
              'Check that both devices remain online and the browser tab stays open.',
              'Across different networks or mobile data, a TURN relay server may be required.',
              'For very large files, ensure enough free browser storage is available.',
            ],
          });
        },
        onError: ({ message }) => {
          UI.showToast(message || 'WebRTC error occurred.', 'danger');
        },
      },
    });

    engine.initialize().catch((err) => {
      UI.showToast(`Connection error: ${err.message}`, 'danger');
    });
  }

  function cleanupEngine() {
    clearTimeout(autoDirectionTimer);
    if (engine) {
      engine.destroy();
      engine = null;
    }
    state.channelReady = false;
  }

  function stopCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startCountdown() {
    stopCountdown();
    countdownTimer = setInterval(() => {
      if (state.screen !== 'home' || !state.hostSession) {
        stopCountdown();
        return;
      }
      const rem = state.hostSession.expiresAt - Date.now();
      const el = document.getElementById('sessionCountdown');
      if (el) el.textContent = U.formatCountdown(rem);
      if (rem <= 0) {
        stopCountdown();
        UI.showToast('QR session expired. Generating a fresh QR code…', 'warning');
        createHostSession();
      }
    }, 1000);
  }

  // =========================================================================
  // Host Session Creation & Attachment
  // =========================================================================
  async function createHostSession() {
    cleanupEngine();
    stopCountdown();

    // Terminate previous unused session immediately
    if (state.hostSession?.sessionId && state.hostSession?.hostToken) {
      fetch(apiUrl(`/api/sessions/${state.hostSession.sessionId}`), {
        method: 'DELETE',
        headers: { 'X-Session-Token': state.hostSession.hostToken },
      }).catch(() => {});
    }

    state.role = 'host';
    state.hostSession = null;
    state.sessionError = null;
    state.snapshot = null;
    state.direction = null;
    state.selectedFiles = [];
    state.awaitingApproval = false;
    state.incomingOffer = null;
    state.activeTransfer = null;
    state.lastCompleted = null;
    state.history = [];
    state.peerDisconnectedBanner = null;
    autoDownloadedTransfers.clear();
    clearPeerReconnect();
    window.history.replaceState({}, '', '/');

    UI.updateHeaderStatus('Creating session…', 'neutral');
    goToScreen('home');

    try {
      const resp = await fetch(apiUrl('/api/sessions'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceLabel: state.myDevice.label }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Could not create session.');

      state.hostSession = data;
      state.iceConfig = data.iceConfig;
      ensureSocket();
      attachHostToSocket();
      UI.updateHeaderStatus('Waiting for device', 'warning');
      goToScreen('home');
      startCountdown();
    } catch (err) {
      state.sessionError = err.message || 'Server unavailable.';
      UI.updateHeaderStatus('Offline', 'danger');
      goToScreen('home');
    }
  }

  function attachHostToSocket() {
    if (!socket || !state.hostSession) return;
    socket.emit(
      'host:join',
      {
        sessionId: state.hostSession.sessionId,
        hostToken: state.hostSession.hostToken,
        deviceLabel: state.myDevice.label,
      },
      (ack) => {
        if (!ack?.ok) {
          if (ack?.error === 'session_expired' || ack?.error === 'session_not_found') {
            createHostSession();
          }
          return;
        }
        state.snapshot = ack.snapshot;
        state.iceConfig = ack.iceConfig;
      }
    );
  }

  // =========================================================================
  // Peer Join (QR Token, Reconnect Token, Saved Peer Token, or Manual Code)
  // =========================================================================
  function attemptPeerJoin({ sessionId, joinToken, reconnectToken, peerToken, pairingCode, deviceLabel }) {
    ensureSocket();
    state.joinStatus = 'connecting';
    state.role = 'peer';
    if (deviceLabel) {
      state.myDevice.label = deviceLabel.trim().slice(0, 48) || state.myDevice.label;
    }
    UI.updateHeaderStatus('Connecting…', 'warning');
    if (state.screen === 'join') goToScreen('join');

    socket.emit(
      'peer:join',
      {
        sessionId: sessionId || undefined,
        joinToken: joinToken || undefined,
        reconnectToken: reconnectToken || undefined,
        peerToken: peerToken || undefined,
        pairingCode: pairingCode || undefined,
        deviceLabel: state.myDevice.label,
      },
      (ack) => {
        state.joinStatus = 'idle';
        if (!ack?.ok) {
          const code = ack?.error;
          const info =
            code === 'invalid_or_expired_reconnect'
              ? {
                  title: 'Reconnect QR Expired',
                  message: 'That reconnect QR code has expired or was already used. Ask the PC to open a fresh Reconnect QR or start a new session.',
                  tips: ['Ask the PC to click "Reconnect QR" or "Refresh QR", then scan it again.'],
                }
              : humanError(code);
          UI.showToast(info.message, 'danger');
          showFailure({ ...info, tone: 'danger', canRetry: false, canScanReconnect: true });
          return;
        }

        state.peerToken = ack.peerToken;
        state.snapshot = ack.snapshot;
        state.iceConfig = ack.iceConfig;
        state.pendingJoinParams = null;
        state.peerDisconnectedBanner = null;
        savePeerReconnect(ack.snapshot.sessionId, ack.peerToken);

        UI.updateHeaderStatus(ack.reconnected ? 'Reconnected' : 'Paired', 'success');
        UI.showToast(ack.reconnected ? 'Reconnected to your active session!' : 'Connected securely to host!', 'success');

        // On reconnect, restore active direction/transfer screen directly without duplicate session
        if (ack.reconnected && ack.snapshot?.direction) {
          state.direction = ack.snapshot.direction;
          state.directionLabel = computeDirectionLabel(ack.snapshot.direction);
          startWebRTC();
          goToScreen(amISender() ? 'send-select' : 'receive-approve');
          return;
        }

        goToScreen('connected');
        startWebRTC();

        clearTimeout(autoDirectionTimer);
        autoDirectionTimer = setTimeout(() => {
          if (state.screen === 'connected') {
            goToScreen('direction');
          }
        }, 1400);
      }
    );
  }

  // =========================================================================
  // Event Wiring per Screen
  // =========================================================================
  function wireCurrentScreenEvents() {
    // History clear & download buttons (may appear on multiple screens)
    const btnClearHist = document.getElementById('btnClearHistory');
    if (btnClearHist) {
      btnClearHist.addEventListener('click', () => {
        state.history = [];
        if (engine) engine.clearTempFiles();
        UI.showToast('Session transfer history cleared.', 'info');
        goToScreen(state.screen);
      });
    }

    document.querySelectorAll('[data-download-history]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-download-history');
        const item = state.history.find((h) => h.id === id);
        if (item?.blob) triggerBlobDownload(item.blob, item.name);
      });
    });

    // Reconnect banner & QR scanner buttons
    document.getElementById('btnBannerShowReconnectQr')?.addEventListener('click', openHostReconnectQrModal);
    document.getElementById('btnBannerScanQr')?.addEventListener('click', openQrScanner);
    document.getElementById('btnBannerReconnect')?.addEventListener('click', () => {
      const saved = loadPeerReconnect(state.snapshot?.sessionId);
      if (saved?.sessionId && saved?.peerToken) {
        attemptPeerJoin({ sessionId: saved.sessionId, peerToken: saved.peerToken, deviceLabel: state.myDevice.label });
      } else {
        openQrScanner();
      }
    });
    document.getElementById('btnHomeScanQr')?.addEventListener('click', openQrScanner);
    document.getElementById('btnJoinScanQr')?.addEventListener('click', openQrScanner);
    document.getElementById('btnFailedScanQr')?.addEventListener('click', openQrScanner);

    // Common disconnect / switch direction
    const btnDisc = document.getElementById('btnDisconnectSession');
    if (btnDisc) {
      btnDisc.addEventListener('click', () => {
        if (socket) socket.emit('session:leave');
        createHostSession();
      });
    }

    const btnSwitchDir = document.getElementById('btnSwitchDirection');
    if (btnSwitchDir) {
      btnSwitchDir.addEventListener('click', () => {
        if (socket) socket.emit('direction:reset');
      });
    }

    // Screen 1: Home
    const btnRefresh = document.getElementById('btnRefreshQr');
    if (btnRefresh) btnRefresh.addEventListener('click', () => createHostSession());

    const btnCopyCode = document.getElementById('btnCopyCode');
    if (btnCopyCode) {
      btnCopyCode.addEventListener('click', async () => {
        if (!state.hostSession) return;
        const ok = await U.copyText(state.hostSession.formattedCode);
        UI.showToast(ok ? 'Pairing code copied!' : 'Could not copy code.', ok ? 'success' : 'warning');
      });
    }

    const btnCopyLink = document.getElementById('btnCopyJoinLink');
    if (btnCopyLink) {
      btnCopyLink.addEventListener('click', async () => {
        if (!state.hostSession) return;
        const ok = await U.copyText(state.hostSession.joinUrl);
        UI.showToast(ok ? 'Joining link copied!' : 'Could not copy link.', ok ? 'success' : 'warning');
      });
    }

    const homeJoinForm = document.getElementById('homeManualJoinForm');
    if (homeJoinForm) {
      homeJoinForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = document.getElementById('homeManualCodeInput').value.trim();
        if (raw.replace(/[^A-Za-z0-9]/g, '').length !== 6) {
          UI.showToast('Please enter a valid 6-character pairing code.', 'warning');
          return;
        }
        attemptPeerJoin({ pairingCode: raw });
      });
    }

    // Screen 3: Join
    const joinForm = document.getElementById('joinScreenForm');
    if (joinForm) {
      joinForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const label = document.getElementById('joinDeviceLabelInput')?.value || state.myDevice.label;
        const params = state.pendingJoinParams || {};
        const codeInput = document.getElementById('joinCodeInput');
        const pairingCode = params.joinToken ? null : codeInput ? codeInput.value.trim() : params.pairingCode;

        if (!params.joinToken && (!pairingCode || pairingCode.replace(/[^A-Za-z0-9]/g, '').length !== 6)) {
          UI.showToast('Enter a valid 6-character pairing code.', 'warning');
          return;
        }
        attemptPeerJoin({
          sessionId: params.sessionId,
          joinToken: params.joinToken,
          pairingCode,
          deviceLabel: label,
        });
      });
    }

    const btnCancelJoin = document.getElementById('btnCancelJoinToHome');
    if (btnCancelJoin) btnCancelJoin.addEventListener('click', () => createHostSession());

    // Screen 4: Connected
    const btnProceedDir = document.getElementById('btnProceedToDirection');
    if (btnProceedDir) {
      btnProceedDir.addEventListener('click', () => {
        clearTimeout(autoDirectionTimer);
        goToScreen('direction');
      });
    }

    // Screen 5: Direction cards
    document.querySelectorAll('[data-select-direction]').forEach((card) => {
      card.addEventListener('click', () => {
        const direction = card.getAttribute('data-select-direction');
        if (!socket) return;
        socket.emit('direction:select', { direction }, (ack) => {
          if (!ack?.ok) UI.showToast('Could not update transfer direction.', 'danger');
        });
      });
    });

    // Screen 6: Sender file select
    const dropzone = document.getElementById('fileDropzone');
    const fileInput = document.getElementById('hiddenFileInput');
    const btnBrowse = document.getElementById('btnBrowseFiles');

    if (dropzone && fileInput) {
      const openPicker = () => fileInput.click();
      if (btnBrowse) {
        btnBrowse.addEventListener('click', (e) => {
          e.stopPropagation();
          openPicker();
        });
      }
      dropzone.addEventListener('click', openPicker);
      dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openPicker();
        }
      });
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        if (e.dataTransfer?.files?.length) {
          addFilesToQueue(e.dataTransfer.files);
        }
      });
      fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) {
          addFilesToQueue(fileInput.files);
          fileInput.value = '';
        }
      });
    }

    document.querySelectorAll('[data-remove-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number.parseInt(btn.getAttribute('data-remove-file'), 10);
        if (!Number.isNaN(idx)) {
          state.selectedFiles.splice(idx, 1);
          goToScreen('send-select');
        }
      });
    });

    const btnClearQueue = document.getElementById('btnClearQueue');
    if (btnClearQueue) {
      btnClearQueue.addEventListener('click', () => {
        state.selectedFiles = [];
        goToScreen('send-select');
      });
    }

    const chunkSelect = document.getElementById('chunkSizeSelect');
    if (chunkSelect) {
      chunkSelect.addEventListener('change', () => {
        state.chunkSize = Number.parseInt(chunkSelect.value, 10) || P.DEFAULT_CHUNK_SIZE;
        if (engine) engine.setChunkSize(state.chunkSize);
      });
    }

    const btnSend = document.getElementById('btnSendFiles');
    if (btnSend) {
      btnSend.addEventListener('click', () => {
        if (!engine) return UI.showToast('Peer connection not ready.', 'warning');
        try {
          engine.setChunkSize(state.chunkSize);
          engine.sendOffer(state.selectedFiles);
        } catch (err) {
          UI.showToast(err.message, 'danger');
        }
      });
    }

    const btnCancelOffer = document.getElementById('btnCancelOffer');
    if (btnCancelOffer) {
      btnCancelOffer.addEventListener('click', () => {
        if (engine) engine.cancelTransfer('Offer cancelled by sender.');
      });
    }

    // Screen 7: Auto-Receive toggle
    const toggleAuto = document.getElementById('toggleAutoDownload');
    if (toggleAuto) {
      toggleAuto.addEventListener('change', () => {
        state.autoDownload = Boolean(toggleAuto.checked);
        UI.showToast(
          state.autoDownload ? 'Automatic download enabled.' : 'Automatic download turned off (manual Download button available).',
          'info'
        );
      });
    }

    // Screen 8: Active transfer
    const btnPause = document.getElementById('btnTogglePause');
    if (btnPause) {
      btnPause.addEventListener('click', () => {
        if (!engine || !state.activeTransfer) return;
        if (state.activeTransfer.paused) engine.resumeTransfer();
        else engine.pauseTransfer();
      });
    }

    const btnCancelTx = document.getElementById('btnCancelTransfer');
    if (btnCancelTx) {
      btnCancelTx.addEventListener('click', () => {
        if (engine) engine.cancelTransfer('Transfer cancelled by user.');
      });
    }

    // Screen 9: Completed
    document.querySelectorAll('[data-download-completed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-download-completed');
        const file = state.lastCompleted?.files?.find((f) => f.id === id);
        if (file?.blob) triggerBlobDownload(file.blob, file.name);
      });
    });

    document.querySelectorAll('[data-copy-hash]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const hash = btn.getAttribute('data-copy-hash');
        const ok = await U.copyText(hash);
        UI.showToast(ok ? 'Full SHA-256 hash copied.' : 'Copy failed.', ok ? 'success' : 'warning');
      });
    });

    const btnDownloadZip = document.getElementById('btnDownloadZip');
    if (btnDownloadZip) {
      btnDownloadZip.addEventListener('click', async () => {
        const files = (state.lastCompleted?.files || []).filter((f) => f.blob);
        if (!files.length || !window.FileFlowZip) return;
        btnDownloadZip.disabled = true;
        try {
          const zipBlob = await window.FileFlowZip.createZipBlob(files);
          triggerBlobDownload(zipBlob, `FileFlow-${files.length}-files.zip`);
          UI.showToast(`Bundled ${files.length} files into ZIP!`, 'success');
        } catch (err) {
          UI.showToast(`Could not create ZIP: ${err.message}`, 'danger');
        } finally {
          btnDownloadZip.disabled = false;
        }
      });
    }

    const btnDownloadAll = document.getElementById('btnDownloadAll');
    if (btnDownloadAll) {
      btnDownloadAll.addEventListener('click', () => {
        const files = state.lastCompleted?.files || [];
        files.forEach((f, idx) => {
          if (f.blob) {
            setTimeout(() => triggerBlobDownload(f.blob, f.name), idx * 450);
          }
        });
      });
    }

    const btnSendMore = document.getElementById('btnSendMore');
    if (btnSendMore) {
      btnSendMore.addEventListener('click', () => {
        state.selectedFiles = [];
        goToScreen(amISender() ? 'send-select' : 'receive-approve');
      });
    }

    // Screen 10: Failed / Disconnected
    const btnRetry = document.getElementById('btnRetryCurrent');
    if (btnRetry) {
      btnRetry.addEventListener('click', () => {
        const target = state.failure?.retryTarget || (amISender() ? 'send-select' : 'receive-approve');
        goToScreen(target);
      });
    }
    const btnReconnect = document.getElementById('btnReconnectPeer');
    if (btnReconnect) {
      btnReconnect.addEventListener('click', () => {
        startWebRTC();
        goToScreen(amISender() ? 'send-select' : 'receive-approve');
      });
    }
    const btnNewSession = document.getElementById('btnStartNewSession');
    if (btnNewSession) {
      btnNewSession.addEventListener('click', () => createHostSession());
    }
  }

  function addFilesToQueue(fileList) {
    const incoming = Array.from(fileList);
    for (const file of incoming) {
      state.selectedFiles.push(file);
    }
    goToScreen('send-select');
  }

  // =========================================================================
  // Global Header & Modal Controls
  // =========================================================================
  function wireGlobalControls() {
    UI.updateThemeIcon();

    document.getElementById('btnThemeToggle').addEventListener('click', () => {
      Theme.toggleTheme();
      UI.updateThemeIcon();
      if (window.FileFlowBackground) window.FileFlowBackground.refresh();
    });

    document.getElementById('btnHomeBrand').addEventListener('click', () => {
      if (state.activeTransfer) {
        UI.showToast('Cancel or finish the active transfer before starting a new session.', 'warning');
        return;
      }
      if (socket && state.snapshot) socket.emit('session:leave');
      createHostSession();
    });

    const modal = document.getElementById('manualJoinModal');
    const openModal = () => {
      modal.hidden = false;
      document.getElementById('manualDeviceNameInput').value = state.myDevice.label;
      setTimeout(() => document.getElementById('manualCodeModalInput').focus(), 40);
    };
    const closeModal = () => {
      modal.hidden = true;
    };

    document.getElementById('btnHeaderManualJoin').addEventListener('click', openModal);
    document.getElementById('btnCloseManualModal').addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.getElementById('btnModalOpenScanner')?.addEventListener('click', () => {
      closeModal();
      openQrScanner();
    });

    const rqModal = document.getElementById('reconnectQrModal');
    document.getElementById('btnCloseReconnectQrModal')?.addEventListener('click', () => {
      if (rqModal) rqModal.hidden = true;
    });
    rqModal?.addEventListener('click', (e) => {
      if (e.target === rqModal) rqModal.hidden = true;
    });

    document.getElementById('manualJoinModalForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('manualCodeModalInput').value.trim();
      const label = document.getElementById('manualDeviceNameInput').value.trim();
      if (code.replace(/[^A-Za-z0-9]/g, '').length !== 6) {
        UI.showToast('Please enter a valid 6-character pairing code.', 'warning');
        return;
      }
      closeModal();
      attemptPeerJoin({ pairingCode: code, deviceLabel: label });
    });

    // Warn before closing tab during an active transfer
    window.addEventListener('beforeunload', (e) => {
      if (state.activeTransfer) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  // =========================================================================
  // Boot
  // =========================================================================
  async function boot() {
    wireGlobalControls();

    if (!caps.supported) {
      showFailure({
        title: 'Browser Not Supported',
        message: 'FileFlow requires WebRTC DataChannel support to transfer files directly between devices.',
        canRetry: false,
        tips: ['Open FileFlow in the latest version of Chrome, Microsoft Edge, Firefox, or Safari.'],
      });
      return;
    }

    try {
      const cfgResp = await fetch(apiUrl('/api/config'));
      if (cfgResp.ok) {
        state.publicConfig = await cfgResp.json();
        const serverDefault = Number.parseInt(state.publicConfig.defaultChunkSize, 10) || 0;
        // Always start every visit at 256 KB (262144) or higher if explicitly configured
        state.chunkSize = Math.max(P.DEFAULT_CHUNK_SIZE, serverDefault);
      }
    } catch {
      state.chunkSize = P.DEFAULT_CHUNK_SIZE;
    }

    const incoming = parseIncomingUrl();
    if (incoming) {
      state.pendingJoinParams = incoming;
      UI.updateHeaderStatus('Ready to connect', 'brand');
      goToScreen('join');
      // If opened via QR scan with a valid single-use join or reconnect token, connect automatically
      if (incoming.sessionId && incoming.reconnectToken) {
        attemptPeerJoin({
          sessionId: incoming.sessionId,
          reconnectToken: incoming.reconnectToken,
          deviceLabel: state.myDevice.label,
        });
      } else if (incoming.sessionId && incoming.joinToken) {
        const saved = loadPeerReconnect(incoming.sessionId);
        attemptPeerJoin({
          sessionId: incoming.sessionId,
          joinToken: saved?.peerToken ? undefined : incoming.joinToken,
          peerToken: saved?.peerToken || undefined,
          deviceLabel: state.myDevice.label,
        });
      }
    } else {
      await createHostSession();
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
