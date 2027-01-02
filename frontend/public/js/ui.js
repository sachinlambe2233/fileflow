/**
 * FileFlow UI Renderer — All 10 Connected Screens
 * Clean inline SVG icons, strict HTML escaping, 3D tilt card interaction,
 * and smooth targeted DOM updates for high-speed transfer progress.
 */
(function (root) {
  'use strict';

  const U = root.FileFlowUtils;
  const esc = U.escapeHtml;

  const ICONS = {
    sun: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    moon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    shield: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
    bolt: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    qr: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v3M14 20h7"/></svg>',
    globe: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    pc: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    phone: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M12 18h.01"/></svg>',
    arrowRight: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    upload: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
    download: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    refresh: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15.3-6.36L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.3 6.36L3 16"/><path d="M8 16H3v5"/></svg>',
    copy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    checkSm: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    alert: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    pause: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
    play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
    swap: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3l4 4-4 4"/><path d="M20 7H4"/><path d="M8 21l-4-4 4-4"/><path d="M4 17h16"/></svg>',
    history: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>',
    inbox: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    link: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  };

  function deviceIcon(label = '') {
    return /Android|iPhone|iPad|Mobile/i.test(label) ? ICONS.phone : ICONS.pc;
  }

  function categoryBadgeHtml(file) {
    const cat = U.getFileCategory(file.name, file.type);
    const short = cat.label.slice(0, 4).toUpperCase();
    return `<div class="file-badge-icon" style="color:${cat.color}">${esc(short)}</div>`;
  }

  function routeBadgeHtml(route) {
    if (!route || route.type === 'unknown') {
      return `<span class="pill"><span class="status-dot status-dot--pulse"></span>Establishing P2P…</span>`;
    }
    const cls = route.type === 'lan' || route.type === 'stun' ? 'pill--success' : 'pill--brand';
    const rtt = typeof route.rttMs === 'number' ? ` · ${route.rttMs} ms` : '';
    return `<span class="pill ${cls}">${ICONS.shield}<span>${esc(route.label)}${esc(rtt)}</span></span>`;
  }

  function updateThemeIcon() {
    const slot = document.getElementById('themeIconSlot');
    if (!slot) return;
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';
    slot.innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;
  }

  function updateHeaderStatus(text, tone = 'neutral') {
    const pill = document.getElementById('headerConnPill');
    const label = document.getElementById('headerConnLabel');
    if (!pill || !label) return;
    pill.className = 'pill' + (tone !== 'neutral' ? ` pill--${tone}` : '');
    label.textContent = text;
  }

  function showToast(message, tone = 'info', durationMs = 4200) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast toast--${tone}`;
    el.innerHTML = `<span style="flex-shrink:0;margin-top:1px;">${
      tone === 'success' ? ICONS.checkSm : ICONS.info
    }</span><span>${esc(message)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'opacity 180ms ease, transform 180ms ease';
      setTimeout(() => el.remove(), 200);
    }, durationMs);
  }

  function bindTiltCards(rootEl) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;

    rootEl.querySelectorAll('.tilt-card').forEach((card) => {
      card.addEventListener('pointermove', (e) => {
        const rect = card.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width;
        const y = (e.clientY - rect.top) / rect.height;
        const rotY = (x - 0.5) * 9;
        const rotX = (0.5 - y) * 9;
        card.style.transform = `perspective(1000px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
        card.style.setProperty('--gx', `${(x * 100).toFixed(1)}%`);
        card.style.setProperty('--gy', `${(y * 100).toFixed(1)}%`);
      });
      card.addEventListener('pointerleave', () => {
        card.style.transform = 'perspective(1000px) rotateX(0deg) rotateY(0deg)';
      });
    });
  }

  function renderBridgeHtml(state) {
    const hostLabel = state.snapshot?.host?.label || state.myDevice.label;
    const peerLabel = state.snapshot?.peer?.label || 'Paired Device';
    const isHost = state.role === 'host';
    const route = state.routeStats;

    return `
      <div class="device-bridge">
        <div class="device-node">
          <div class="device-node-avatar ${isHost ? 'device-node-avatar--me' : ''}">
            ${deviceIcon(hostLabel)}
          </div>
          <div class="device-node-name">${esc(hostLabel)} ${isHost ? '<span class="text-muted">(You)</span>' : ''}</div>
          <div class="device-node-role">Host</div>
        </div>
        <div class="bridge-link">
          <div class="bridge-line"></div>
          <div class="bridge-label">${esc(route?.label || 'Connected')}</div>
        </div>
        <div class="device-node">
          <div class="device-node-avatar ${!isHost ? 'device-node-avatar--me' : ''}">
            ${deviceIcon(peerLabel)}
          </div>
          <div class="device-node-name">${esc(peerLabel)} ${!isHost ? '<span class="text-muted">(You)</span>' : ''}</div>
          <div class="device-node-role">Peer</div>
        </div>
      </div>
    `;
  }

  function renderHistoryHtml(history) {
    if (!history || history.length === 0) return '';
    const rows = history
      .slice(0, 20)
      .map(
        (entry) => `
      <div class="file-row">
        ${categoryBadgeHtml(entry)}
        <div class="file-info">
          <div class="file-name">${esc(entry.name)}</div>
          <div class="file-meta">
            <span>${esc(U.formatBytes(entry.size))}</span>
            <span>·</span>
            <span>${esc(entry.directionLabel)}</span>
            ${entry.verified ? `<span class="pill pill--success" style="padding:2px 8px;font-size:0.7rem;">${ICONS.checkSm} SHA-256</span>` : ''}
            ${entry.sha256 ? `<span class="hash-chip">${esc(entry.sha256.slice(0, 12))}…</span>` : ''}
          </div>
        </div>
        ${
          entry.blob
            ? `<button type="button" class="btn btn-secondary btn-sm" data-download-history="${esc(entry.id)}">${ICONS.download} Save</button>`
            : `<span class="pill" style="font-size:0.72rem;">Sent</span>`
        }
      </div>`
      )
      .join('');

    return `
      <div class="glass-card history-card">
        <div class="history-header">
          <h3>${ICONS.history} Session Transfer History (${history.length})</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="btnClearHistory">${ICONS.trash} Clear History</button>
        </div>
        <div class="file-list" style="margin:0;">${rows}</div>
      </div>
    `;
  }

  // =========================================================================
  // Screen 1 & 2: Home Page with Unique QR Code + Waiting Status
  // =========================================================================
  function renderHome(state) {
    const s = state.hostSession;
    const isLoading = !s && !state.sessionError;
    const notices = [];

    if (s && s.networkInfo && !s.networkInfo.turnConfigured) {
      notices.push(`
        <div class="notice notice--info">
          <span style="flex-shrink:0;margin-top:1px;">${ICONS.info}</span>
          <span><strong>STUN-only mode:</strong> Direct P2P transfers work best on the same Wi-Fi and open networks. For strict firewalls or symmetric mobile NATs, configure a TURN relay in <code class="mono">.env</code> (see README).</span>
        </div>`);
    }
    if (s && s.networkInfo && !s.networkInfo.tlsEnabled) {
      notices.push(`
        <div class="notice notice--warning">
          <span style="flex-shrink:0;margin-top:1px;">${ICONS.info}</span>
          <span><strong>Local HTTP mode:</strong> Running without TLS certificates for local Wi-Fi testing. Streaming SHA-256 verification stays active; enable HTTPS/WSS in production.</span>
        </div>`);
    }

    const qrContent = isLoading
      ? `<div style="display:flex;flex-direction:column;align-items:center;gap:12px;color:#334155;">
           <div class="spinner spinner--lg"></div>
           <span style="font-size:0.82rem;font-weight:600;">Generating secure session…</span>
         </div>`
      : s
        ? U.sanitizeSvgMarkup(s.qrSvg) || `<div style="padding:14px;color:#b91c1c;font-size:0.85rem;font-weight:600;">Invalid QR output</div>`
        : `<div style="padding:14px;color:#b91c1c;font-size:0.85rem;font-weight:600;">${esc(state.sessionError)}</div>`;

    return `
      <section class="screen">
        <div class="hero-grid">
          <div>
            <div class="hero-eyebrow">
              <span class="pill pill--brand">${ICONS.bolt} Instant Encrypted WebRTC Transfer</span>
            </div>
            <h1 class="hero-title">
              Move files between devices at <span class="gradient-text">full peer speed</span>.
            </h1>
            <p class="hero-subtitle">
              FileFlow pairs your phone and computer in seconds with a single-use QR code.
              Files stream directly peer-to-peer with zero login, zero cloud storage, and real-time SHA-256 verification.
            </p>

            <div class="hero-features">
              <div class="feature-chip">
                <div class="feature-chip-icon">${ICONS.qr}</div>
                <div>
                  <h3>Single-Use QR Pairing</h3>
                  <p>Fresh random tokens expire automatically and burn once paired.</p>
                </div>
              </div>
              <div class="feature-chip">
                <div class="feature-chip-icon">${ICONS.bolt}</div>
                <div>
                  <h3>Chunked P2P Streaming</h3>
                  <p>Backpressure-controlled binary frames for fast, large-file transfers.</p>
                </div>
              </div>
              <div class="feature-chip">
                <div class="feature-chip-icon">${ICONS.shield}</div>
                <div>
                  <h3>Verified Integrity</h3>
                  <p>WebRTC encryption plus streaming SHA-256 checksum on every file.</p>
                </div>
              </div>
              <div class="feature-chip">
                <div class="feature-chip-icon">${ICONS.globe}</div>
                <div>
                  <h3>LAN & Cross-Network</h3>
                  <p>Same Wi-Fi direct transfers plus STUN/TURN relay support.</p>
                </div>
              </div>
            </div>

            <div class="hero-notices">${notices.join('')}</div>
          </div>

          <div class="glass-card tilt-card qr-card">
            <div class="card-glare"></div>
            <div class="qr-card-header">
              <span class="pill pill--success" id="homeWaitingBadge">
                <span class="status-dot status-dot--pulse"></span>
                <span>${isLoading ? 'Creating session' : 'Waiting for device'}</span>
              </span>
              <span class="pill mono" id="sessionCountdown" title="Unused session expiry timer">
                ${s ? U.formatCountdown(s.expiresAt - Date.now()) : '--:--'}
              </span>
            </div>

            <div class="qr-frame-wrap">
              <div class="radar-ring"></div>
              <div class="radar-ring radar-ring--2"></div>
              <div class="qr-box" id="qrSvgSlot">${qrContent}</div>
            </div>

            <p class="qr-instruction">Scan this QR code with your mobile phone to connect.</p>

            <div class="qr-meta-row">
              <div>
                <span class="pairing-code-label">Manual Pairing Code</span>
                <span class="pairing-code-val" id="pairingCodeDisplay">${s ? esc(s.formattedCode) : '--- ---'}</span>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btnCopyCode" ${!s ? 'disabled' : ''}>
                ${ICONS.copy} Copy
              </button>
            </div>

            <div class="qr-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="btnCopyJoinLink" ${!s ? 'disabled' : ''}>
                ${ICONS.copy} Copy Link
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="btnRefreshQr">
                ${ICONS.refresh} Refresh QR
              </button>
            </div>

            <div class="manual-divider">or join another device</div>
            <form class="manual-join-inline" id="homeManualJoinForm">
              <input
                type="text"
                class="input mono"
                id="homeManualCodeInput"
                placeholder="Enter code (e.g. AB3-K9X)"
                maxlength="7"
                autocomplete="off"
                autocapitalize="characters"
                style="text-transform:uppercase;text-align:center;letter-spacing:0.1em;font-weight:700;"
              />
              <button type="submit" class="btn btn-primary btn-sm">Join</button>
            </form>
            <button type="button" class="btn btn-secondary btn-sm" id="btnHomeScanQr" style="width:100%;">
              ${ICONS.qr} Scan QR Code to Connect
            </button>
          </div>
        </div>

        <div class="how-strip">
          <div class="glass-card--subtle step-card">
            <div class="step-num">1</div>
            <div>
              <h4>Scan or Enter Code</h4>
              <p>Open your phone camera or Google Lens to scan the QR code — no app install or login needed.</p>
            </div>
          </div>
          <div class="glass-card--subtle step-card">
            <div class="step-num">2</div>
            <div>
              <h4>Pick Transfer Direction</h4>
              <p>Choose Mobile → PC or PC → Mobile. Both screens update automatically with clear roles.</p>
            </div>
          </div>
          <div class="glass-card--subtle step-card">
            <div class="step-num">3</div>
            <div>
              <h4>Send & Auto-Receive</h4>
              <p>Once paired and direction is chosen, files stream immediately on Send and auto-download over encrypted WebRTC.</p>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  // =========================================================================
  // Screen 3: Mobile QR Joining Page
  // =========================================================================
  function renderJoin(state) {
    const busy = state.joinStatus === 'connecting';
    const hasToken = Boolean(state.pendingJoinParams?.sessionId && state.pendingJoinParams?.joinToken);
    const hasCode = Boolean(state.pendingJoinParams?.pairingCode);

    return `
      <section class="screen">
        <div class="glass-card center-panel center-panel--narrow">
          <div class="panel-header">
            <div class="panel-icon-badge">${ICONS.link}</div>
            <h2 class="panel-title">Connect to FileFlow Session</h2>
            <p class="panel-subtitle">
              ${
                hasToken
                  ? 'Secure QR pairing token detected. Tap below to establish a private encrypted connection.'
                  : hasCode
                    ? `Joining session code <strong class="mono">${esc(state.pendingJoinParams.pairingCode)}</strong>.`
                    : 'Enter the 6-character pairing code shown on the other device.'
              }
            </p>
          </div>

          <form id="joinScreenForm" style="display:flex;flex-direction:column;gap:14px;">
            ${
              !hasToken
                ? `<div>
                     <label class="pairing-code-label" style="margin-bottom:6px;">Pairing Code</label>
                     <input type="text" class="input input-code" id="joinCodeInput" value="${esc(state.pendingJoinParams?.pairingCode || '')}" placeholder="ABC-234" maxlength="7" autocomplete="off" autocapitalize="characters" required />
                   </div>`
                : ''
            }
            <div>
              <label class="pairing-code-label" style="margin-bottom:6px;">Device Name</label>
              <input type="text" class="input" id="joinDeviceLabelInput" value="${esc(state.myDevice.label)}" maxlength="48" placeholder="My Phone" />
            </div>

            <div class="notice notice--info">
              <span style="flex-shrink:0;margin-top:1px;">${ICONS.shield}</span>
              <span>Single-use token verification ensures no third device can hijack this session once connected.</span>
            </div>

            <button type="submit" class="btn btn-primary btn-lg" ${busy ? 'disabled' : ''}>
              ${busy ? '<span class="spinner" style="width:18px;height:18px;border-width:2px;"></span> Connecting…' : `${ICONS.checkSm} Connect Securely`}
            </button>
            <button type="button" class="btn btn-secondary" id="btnJoinScanQr">
              ${ICONS.qr} Scan QR Code to Connect
            </button>
            <button type="button" class="btn btn-ghost" id="btnCancelJoinToHome">Back to QR Home</button>
          </form>
        </div>
      </section>
    `;
  }

  // =========================================================================
  // Screen 4: Connected Device Screen
  // =========================================================================
  function renderConnected(state) {
    return `
      <section class="screen">
        <div class="glass-card center-panel">
          <div class="panel-header">
            <div class="panel-icon-badge panel-icon-badge--success">${ICONS.check}</div>
            <h2 class="panel-title">Devices Connected!</h2>
            <p class="panel-subtitle">
              Your encrypted pairing is active. Finalizing direct peer-to-peer channel…
            </p>
          </div>
          ${renderBridgeHtml(state)}
          <div style="display:flex;justify-content:center;gap:12px;align-items:center;flex-wrap:wrap;">
            ${routeBadgeHtml(state.routeStats)}
          </div>
          <div class="panel-actions">
            <button type="button" class="btn btn-primary btn-lg" id="btnProceedToDirection">
              Choose Transfer Direction ${ICONS.arrowRight}
            </button>
            <button type="button" class="btn btn-secondary" id="btnDisconnectSession">Disconnect</button>
          </div>
        </div>
      </section>
    `;
  }

  // =========================================================================
  // Screen 5: Transfer Direction Selection
  // =========================================================================
  function renderDirection(state) {
    const isHost = state.role === 'host';
    const hostLabel = state.snapshot?.host?.label || 'PC';
    const peerLabel = state.snapshot?.peer?.label || 'Mobile';
    const hostIsMobile = /Android|iPhone|iPad|Mobile/i.test(hostLabel);
    const peerIsMobile = /Android|iPhone|iPad|Mobile/i.test(peerLabel);

    const optATitle = peerIsMobile && !hostIsMobile ? 'Mobile → PC' : `${peerLabel} → ${hostLabel}`;
    const optBTitle = !hostIsMobile && peerIsMobile ? 'PC → Mobile' : `${hostLabel} → ${peerLabel}`;

    return `
      <section class="screen">
        <div class="glass-card center-panel">
          <div class="panel-toolbar">
            <span class="pill pill--success"><span class="status-dot"></span> Paired & Ready</span>
            ${routeBadgeHtml(state.routeStats)}
          </div>

          <div class="panel-header">
            <h2 class="panel-title">Select Transfer Direction</h2>
            <p class="panel-subtitle">
              Choose which device is sending files. Both screens will switch automatically.
            </p>
          </div>

          ${renderBridgeHtml(state)}

          <div class="direction-grid">
            <button type="button" class="direction-card tilt-card" data-select-direction="peer-to-host">
              <div class="card-glare"></div>
              <div class="direction-flow-icons">
                ${deviceIcon(peerLabel)}
                ${ICONS.arrowRight}
                ${deviceIcon(hostLabel)}
              </div>
              <h3>${esc(optATitle)}</h3>
              <div class="direction-roles">
                <span class="pill pill--brand">Sender: ${esc(peerIsMobile && !hostIsMobile ? 'Mobile' : peerLabel)} ${!isHost ? '(You)' : ''}</span>
                <span class="pill">Receiver: ${esc(hostIsMobile ? hostLabel : 'PC')} ${isHost ? '(You)' : ''}</span>
              </div>
              <p>Select photos, videos, or documents on ${esc(peerLabel)} and stream them directly to ${esc(hostLabel)}.</p>
            </button>

            <button type="button" class="direction-card tilt-card" data-select-direction="host-to-peer">
              <div class="card-glare"></div>
              <div class="direction-flow-icons">
                ${deviceIcon(hostLabel)}
                ${ICONS.arrowRight}
                ${deviceIcon(peerLabel)}
              </div>
              <h3>${esc(optBTitle)}</h3>
              <div class="direction-roles">
                <span class="pill pill--brand">Sender: ${esc(hostIsMobile ? hostLabel : 'PC')} ${isHost ? '(You)' : ''}</span>
                <span class="pill">Receiver: ${esc(peerIsMobile && !hostIsMobile ? 'Mobile' : peerLabel)} ${!isHost ? '(You)' : ''}</span>
              </div>
              <p>Select files on ${esc(hostLabel)} and auto-download them directly on ${esc(peerLabel)}.</p>
            </button>
          </div>

          <div class="panel-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="btnDisconnectSession">End Session</button>
          </div>
        </div>
        ${renderHistoryHtml(state.history)}
      </section>
    `;
  }

  // =========================================================================
  // Screen 6: Sender File Selection Screen
  // =========================================================================
  function renderSendSelect(state) {
    const queue = state.selectedFiles;
    const totalBytes = queue.reduce((s, f) => s + f.size, 0);
    const awaiting = state.awaitingApproval;
    const dirLabel = state.directionLabel;

    const rowsHtml = queue
      .map(
        (file, idx) => `
      <div class="file-row">
        ${categoryBadgeHtml(file)}
        <div class="file-info">
          <div class="file-name">${esc(U.sanitizeFilename(file.name))}</div>
          <div class="file-meta">
            <span>${esc(U.formatBytes(file.size))}</span>
            <span>·</span>
            <span>${esc(U.getFileCategory(file.name, file.type).label)}</span>
          </div>
        </div>
        ${
          !awaiting
            ? `<button type="button" class="btn btn-ghost btn-icon" data-remove-file="${idx}" aria-label="Remove file">${ICONS.trash}</button>`
            : ''
        }
      </div>`
      )
      .join('');

    return `
      <section class="screen">
        <div class="glass-card center-panel">
          <div class="panel-toolbar">
            <span class="pill pill--brand">${ICONS.upload} Sender · ${esc(dirLabel)}</span>
            ${routeBadgeHtml(state.routeStats)}
          </div>

          ${
            awaiting
              ? `
                <div class="panel-header">
                  <div class="panel-icon-badge"><div class="spinner"></div></div>
                  <h2 class="panel-title">Starting Transfer…</h2>
                  <p class="panel-subtitle">
                    Sending <strong>${queue.length} file${queue.length === 1 ? '' : 's'}</strong> (${esc(U.formatBytes(totalBytes))}). Receiver auto-receive is active — transfer starts immediately.
                  </p>
                </div>
                <div class="file-list">${rowsHtml}</div>
                <div class="panel-actions">
                  <button type="button" class="btn btn-danger" id="btnCancelOffer">Cancel Transfer</button>
                </div>
              `
              : `
                <div class="panel-header">
                  <h2 class="panel-title">Choose Files to Send</h2>
                  <p class="panel-subtitle">
                    Send images, videos, PDFs, archives, code, or any file type. Large files stream in chunks without loading into memory.
                  </p>
                </div>

                ${
                  !state.channelReady
                    ? `<div class="notice ${state.connectionSlowNotice ? 'notice--danger' : 'notice--warning'}" style="margin-bottom:16px;">
                         <span class="spinner" style="width:16px;height:16px;border-width:2px;flex-shrink:0;"></span>
                         <span>${esc(state.connectionSlowNotice || 'Establishing secure peer-to-peer WebRTC DataChannel… you can pick files now and send once ready.')}</span>
                       </div>`
                    : ''
                }

                <div class="dropzone" id="fileDropzone" role="button" tabindex="0" aria-label="Drop files here or click to browse">
                  <div class="dropzone-icon">${ICONS.upload}</div>
                  <h3>Drop files here or tap to browse</h3>
                  <p>Single or multiple files supported · No arbitrary server size limit</p>
                  <button type="button" class="btn btn-primary" id="btnBrowseFiles">Select Files</button>
                  <input type="file" id="hiddenFileInput" multiple hidden />
                </div>

                ${
                  queue.length > 0
                    ? `
                      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:18px;">
                        <span style="font-weight:700;font-size:0.92rem;">
                          ${queue.length} file${queue.length === 1 ? '' : 's'} queued · ${esc(U.formatBytes(totalBytes))}
                        </span>
                        <div style="display:flex;align-items:center;gap:8px;">
                          <label for="chunkSizeSelect" class="text-muted" style="font-size:0.8rem;">Chunk size:</label>
                          <select id="chunkSizeSelect" class="select mono">
                            <option value="16384" ${state.chunkSize === 16384 ? 'selected' : ''}>16 KB</option>
                            <option value="65536" ${state.chunkSize === 65536 ? 'selected' : ''}>64 KB</option>
                            <option value="131072" ${state.chunkSize === 131072 ? 'selected' : ''}>128 KB</option>
                            <option value="262144" ${state.chunkSize === 262144 || ![16384, 65536, 131072, 262144, 524288, 1048576].includes(state.chunkSize) ? 'selected' : ''}>256 KB (Default · Auto)</option>
                            <option value="524288" ${state.chunkSize === 524288 ? 'selected' : ''}>512 KB (Auto-Clamped)</option>
                            <option value="1048576" ${state.chunkSize === 1048576 ? 'selected' : ''}>1 MB (Auto-Clamped)</option>
                          </select>
                          <button type="button" class="btn btn-ghost btn-sm" id="btnClearQueue">Clear</button>
                        </div>
                      </div>
                      <div class="file-list">${rowsHtml}</div>
                    `
                    : ''
                }

                <div class="panel-actions panel-actions--spread">
                  <button type="button" class="btn btn-secondary" id="btnSwitchDirection">
                    ${ICONS.swap} Change Direction
                  </button>
                  <button type="button" class="btn btn-primary btn-lg" id="btnSendFiles" ${
                    queue.length === 0 || !state.channelReady ? 'disabled' : ''
                  }>
                    Send ${queue.length > 0 ? `${queue.length} File${queue.length === 1 ? '' : 's'}` : 'Files'} ${ICONS.arrowRight}
                  </button>
                </div>
              `
          }
        </div>
        ${renderHistoryHtml(state.history)}
      </section>
    `;
  }

  // =========================================================================
  // Screen 7: Receiver Auto-Receive Ready Screen
  // =========================================================================
  function renderReceiveApprove(state) {
    const dirLabel = state.directionLabel;

    return `
      <section class="screen">
        <div class="glass-card center-panel">
          <div class="panel-toolbar">
            <span class="pill pill--success"><span class="status-dot status-dot--pulse"></span> Auto-Receive Active</span>
            ${routeBadgeHtml(state.routeStats)}
          </div>
          <div class="panel-header">
            <div class="panel-icon-badge panel-icon-badge--success">${ICONS.inbox}</div>
            <h2 class="panel-title">Ready to Auto-Receive Files</h2>
            <p class="panel-subtitle">
              Direction: <strong>${esc(dirLabel)}</strong>. As soon as the sender taps <strong>Send</strong>, files will transfer immediately and download automatically — no approval click needed.
            </p>
          </div>

          ${
            !state.channelReady
              ? `<div class="notice ${state.connectionSlowNotice ? 'notice--danger' : 'notice--warning'}" style="margin-bottom:16px;">
                   <span class="spinner" style="width:16px;height:16px;border-width:2px;flex-shrink:0;"></span>
                   <span>${esc(state.connectionSlowNotice || 'Establishing secure peer-to-peer WebRTC DataChannel…')}</span>
                 </div>`
              : ''
          }

          <div style="display:flex;justify-content:center;padding:8px 0 18px;">
            <label class="pill pill--brand" style="cursor:pointer;padding:10px 16px;gap:10px;font-size:0.86rem;">
              <input type="checkbox" id="toggleAutoDownload" ${state.autoDownload ? 'checked' : ''} style="width:16px;height:16px;accent-color:#10b981;cursor:pointer;" />
              <span>Automatically download received files</span>
            </label>
          </div>

          <div class="notice notice--info">
            <span style="flex-shrink:0;margin-top:1px;">${ICONS.shield}</span>
            <span>Security remains active: only the paired sender for <strong>${esc(dirLabel)}</strong> can send files, and every file is verified with SHA-256. Browsers may ask permission for multiple automatic downloads; fallback Download buttons are always provided.</span>
          </div>

          <div class="panel-actions">
            <button type="button" class="btn btn-secondary" id="btnSwitchDirection">
              ${ICONS.swap} Change Direction
            </button>
            <button type="button" class="btn btn-ghost" id="btnDisconnectSession">End Session</button>
          </div>
        </div>
        ${renderHistoryHtml(state.history)}
      </section>
    `;
  }

  // =========================================================================
  // Screen 8: Active Transfer Screen
  // =========================================================================
  function renderTransferring(state) {
    const t = state.activeTransfer;
    if (!t) return '';
    const pct = Math.round(t.overallPct || 0);
    const circ = 2 * Math.PI * 62;
    const dashOffset = circ * (1 - Math.min(100, Math.max(0, t.overallPct || 0)) / 100);
    const isPaused = Boolean(t.paused);
    const roleVerb = t.role === 'sender' ? 'Sending' : 'Receiving';

    const fileRows = t.files
      .map((f) => {
        const fpct = f.size > 0 ? Math.min(100, (f.doneBytes / f.size) * 100) : f.status === 'done' ? 100 : 0;
        return `
      <div class="file-row file-row--col" data-file-row="${esc(f.id)}">
        <div class="file-row-top">
          ${categoryBadgeHtml(f)}
          <div class="file-info">
            <div class="file-name">${esc(f.name)}</div>
            <div class="file-meta">
              <span data-file-bytes="${esc(f.id)}">${esc(U.formatBytes(f.doneBytes))} / ${esc(U.formatBytes(f.size))}</span>
              <span data-file-status="${esc(f.id)}" class="pill" style="padding:2px 8px;font-size:0.7rem;">
                ${esc(f.status === 'done' ? 'Verified' : f.status)}
              </span>
            </div>
          </div>
          <span class="mono" style="font-weight:700;font-size:0.86rem;" data-file-pct="${esc(f.id)}">${fpct.toFixed(0)}%</span>
        </div>
        <div class="progress-track progress-track--sm">
          <div class="progress-fill ${f.status === 'done' ? 'progress-fill--done' : isPaused ? 'progress-fill--paused' : ''}" data-file-bar="${esc(f.id)}" style="width:${fpct.toFixed(1)}%"></div>
        </div>
      </div>`;
      })
      .join('');

    return `
      <section class="screen">
        <div class="glass-card center-panel">
          <div class="panel-toolbar">
            <span class="pill ${isPaused ? 'pill--warning' : 'pill--brand'}" id="txStatusBadge">
              <span class="status-dot ${isPaused ? '' : 'status-dot--pulse'}"></span>
              <span id="txStatusText">${isPaused ? 'Paused' : `${roleVerb} · ${esc(state.directionLabel)}`}</span>
            </span>
            <span id="txRouteSlot">${routeBadgeHtml(state.routeStats)}</span>
          </div>

          <div class="transfer-hero">
            <div class="progress-ring-wrap">
              <svg class="progress-ring-svg" viewBox="0 0 148 148" aria-hidden="true">
                <circle class="progress-ring-track" cx="74" cy="74" r="62"></circle>
                <circle class="progress-ring-value" id="txRingValue" cx="74" cy="74" r="62" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"></circle>
              </svg>
              <div class="progress-ring-label">
                <div class="progress-ring-pct" id="txRingPct">${pct}%</div>
                <div class="progress-ring-sub" id="txRingSub">${isPaused ? 'Paused' : roleVerb}</div>
              </div>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${isPaused ? 'progress-fill--paused' : ''}" id="txOverallBar" style="width:${(t.overallPct || 0).toFixed(1)}%"></div>
            </div>
          </div>

          <div class="stats-grid">
            <div class="stat-box">
              <div class="stat-label">Transferred</div>
              <div class="stat-value" id="txStatBytes">${esc(U.formatBytes(t.transferredBytes || 0))}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Total Size</div>
              <div class="stat-value">${esc(U.formatBytes(t.totalBytes || 0))}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Live Speed</div>
              <div class="stat-value gradient-text" id="txStatSpeed">${isPaused ? 'Paused' : esc(U.formatSpeed(t.speedBps || 0))}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Est. Time Left</div>
              <div class="stat-value" id="txStatEta">${isPaused ? '—' : esc(U.formatDuration(t.etaSec))}</div>
            </div>
          </div>

          <div class="file-list">${fileRows}</div>

          <div class="panel-actions">
            <button type="button" class="btn btn-secondary btn-lg" id="btnTogglePause">
              ${isPaused ? `${ICONS.play} Resume` : `${ICONS.pause} Pause`}
            </button>
            <button type="button" class="btn btn-danger btn-lg" id="btnCancelTransfer">Cancel Transfer</button>
          </div>
        </div>
      </section>
    `;
  }

  /**
   * Targeted DOM update during active transfers (avoids full re-renders at 10 Hz).
   */
  function patchTransferProgress(t) {
    const circ = 2 * Math.PI * 62;
    const pct = Math.min(100, Math.max(0, t.overallPct || 0));
    const dashOffset = circ * (1 - pct / 100);
    const roleVerb = t.role === 'sender' ? 'Sending' : 'Receiving';

    const ring = document.getElementById('txRingValue');
    if (ring) ring.setAttribute('stroke-dashoffset', dashOffset.toFixed(2));
    const ringPct = document.getElementById('txRingPct');
    if (ringPct) ringPct.textContent = `${Math.round(pct)}%`;
    const ringSub = document.getElementById('txRingSub');
    if (ringSub) ringSub.textContent = t.paused ? 'Paused' : roleVerb;

    const bar = document.getElementById('txOverallBar');
    if (bar) {
      bar.style.width = `${pct.toFixed(1)}%`;
      bar.classList.toggle('progress-fill--paused', Boolean(t.paused));
    }

    const bytesEl = document.getElementById('txStatBytes');
    if (bytesEl) bytesEl.textContent = U.formatBytes(t.transferredBytes || 0);
    const speedEl = document.getElementById('txStatSpeed');
    if (speedEl) speedEl.textContent = t.paused ? 'Paused' : U.formatSpeed(t.speedBps || 0);
    const etaEl = document.getElementById('txStatEta');
    if (etaEl) etaEl.textContent = t.paused ? '—' : U.formatDuration(t.etaSec);

    if (Array.isArray(t.files)) {
      for (const f of t.files) {
        const fpct = f.size > 0 ? Math.min(100, (f.doneBytes / f.size) * 100) : f.status === 'done' ? 100 : 0;
        const bEl = document.querySelector(`[data-file-bytes="${CSS.escape(f.id)}"]`);
        if (bEl) bEl.textContent = `${U.formatBytes(f.doneBytes)} / ${U.formatBytes(f.size)}`;
        const pEl = document.querySelector(`[data-file-pct="${CSS.escape(f.id)}"]`);
        if (pEl) pEl.textContent = `${fpct.toFixed(0)}%`;
        const sEl = document.querySelector(`[data-file-status="${CSS.escape(f.id)}"]`);
        if (sEl) {
          sEl.textContent = f.status === 'done' ? (f.verified ? 'Verified' : 'Done') : f.status;
          sEl.className = 'pill' + (f.status === 'done' ? ' pill--success' : '');
        }
        const fBar = document.querySelector(`[data-file-bar="${CSS.escape(f.id)}"]`);
        if (fBar) {
          fBar.style.width = `${fpct.toFixed(1)}%`;
          fBar.classList.toggle('progress-fill--done', f.status === 'done');
          fBar.classList.toggle('progress-fill--paused', Boolean(t.paused) && f.status !== 'done');
        }
      }
    }
  }

  // =========================================================================
  // Screen 9: Transfer Completed Screen
  // =========================================================================
  function renderCompleted(state) {
    const sum = state.lastCompleted;
    if (!sum) return '';
    const isReceiver = sum.role === 'receiver';

    const filesHtml = sum.files
      .map(
        (f) => `
      <div class="file-row">
        ${categoryBadgeHtml(f)}
        <div class="file-info">
          <div class="file-name">${esc(f.name)}</div>
          <div class="file-meta">
            <span>${esc(U.formatBytes(f.size))}</span>
            ${f.verified ? `<span class="pill pill--success" style="padding:2px 8px;font-size:0.7rem;">${ICONS.checkSm} SHA-256 Verified</span>` : ''}
            ${f.storageMode === 'opfs' ? `<span class="pill" style="padding:2px 7px;font-size:0.68rem;">Disk Streamed</span>` : ''}
            ${
              f.sha256
                ? `<button type="button" class="hash-chip" data-copy-hash="${esc(f.sha256)}" title="Click to copy full SHA-256">${esc(f.sha256.slice(0, 14))}…</button>`
                : ''
            }
          </div>
        </div>
        ${
          isReceiver && f.blob
            ? `<button type="button" class="btn btn-primary btn-sm" data-download-completed="${esc(f.id)}">${ICONS.download} Download</button>`
            : `<span class="pill pill--success">${ICONS.checkSm} Sent</span>`
        }
      </div>`
      )
      .join('');

    return `
      <section class="screen">
        <div class="glass-card center-panel">
          <div class="panel-header">
            <div class="panel-icon-badge panel-icon-badge--success">${ICONS.check}</div>
            <h2 class="panel-title">Transfer Complete!</h2>
            <p class="panel-subtitle">
              ${sum.files.length} file${sum.files.length === 1 ? '' : 's'} ${isReceiver ? 'received' : 'sent'} securely with SHA-256 integrity verification.
            </p>
          </div>

          <div class="stats-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));">
            <div class="stat-box">
              <div class="stat-label">Total Size</div>
              <div class="stat-value">${esc(U.formatBytes(sum.totalBytes))}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Duration</div>
              <div class="stat-value">${esc(U.formatDuration(sum.durationSec))}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Average Speed</div>
              <div class="stat-value gradient-text">${esc(U.formatSpeed(sum.avgSpeed))}</div>
            </div>
          </div>

          <div class="file-list">${filesHtml}</div>

          ${
            isReceiver
              ? `<div class="notice ${sum.autoDownloadInitiated ? 'notice--success' : 'notice--info'}" style="margin-top:14px;">
                   <span style="flex-shrink:0;margin-top:1px;">${ICONS.info}</span>
                   <span>${
                     sum.autoDownloadInitiated
                       ? sum.autoDownloadMode === 'zip'
                         ? 'Automatic download initiated as a single ZIP bundle. If your browser blocked it, click <strong>Download All (.zip)</strong> or save files individually below.'
                         : 'Automatic download initiated in your browser. If your browser prompted for multiple downloads or blocked a popup, click <strong>Download</strong> below.'
                       : 'Auto-download is turned off. Click <strong>Download</strong> below to save your files.'
                   }</span>
                 </div>`
              : ''
          }

          <div class="panel-actions">
            ${
              isReceiver && sum.files.length > 1
                ? `<button type="button" class="btn btn-success btn-lg" id="btnDownloadZip">${ICONS.download} Download All (.zip)</button>
                   <button type="button" class="btn btn-secondary btn-lg" id="btnDownloadAll">${ICONS.download} Download Separately</button>`
                : ''
            }
            <button type="button" class="btn btn-primary btn-lg" id="btnSendMore">
              ${isReceiver ? `${ICONS.swap} Send / Receive More` : `${ICONS.upload} Send More Files`}
            </button>
            <button type="button" class="btn btn-secondary" id="btnSwitchDirection">Switch Direction</button>
          </div>
        </div>
        ${renderHistoryHtml(state.history)}
      </section>
    `;
  }

  // =========================================================================
  // Screen 10: Transfer Failed / Disconnected Screen
  // =========================================================================
  function renderFailed(state) {
    const err = state.failure || {
      title: 'Connection Interrupted',
      message: 'The transfer could not be completed.',
      canRetry: false,
      tips: [],
    };
    const isWarn = err.tone === 'warning';

    return `
      <section class="screen">
        <div class="glass-card center-panel center-panel--narrow">
          <div class="panel-header">
            <div class="panel-icon-badge ${isWarn ? 'panel-icon-badge--warning' : 'panel-icon-badge--danger'}">
              ${ICONS.alert}
            </div>
            <h2 class="panel-title">${esc(err.title)}</h2>
            <p class="panel-subtitle">${esc(err.message)}</p>
          </div>

          ${
            err.tips && err.tips.length > 0
              ? `<ul class="trouble-list">${err.tips.map((tip) => `<li>${esc(tip)}</li>`).join('')}</ul>`
              : ''
          }

          <div class="panel-actions">
            ${
              err.canRetry
                ? `<button type="button" class="btn btn-primary btn-lg" id="btnRetryCurrent">${ICONS.refresh} Try Again</button>`
                : ''
            }
            ${
              err.canReconnect
                ? `<button type="button" class="btn btn-primary btn-lg" id="btnReconnectPeer">${ICONS.refresh} Reconnect</button>`
                : ''
            }
            ${
              err.canScanReconnect
                ? `<button type="button" class="btn btn-secondary btn-lg" id="btnFailedScanQr">${ICONS.qr} Scan Active QR</button>`
                : ''
            }
            <button type="button" class="btn btn-secondary btn-lg" id="btnStartNewSession">Start New Session</button>
          </div>
        </div>
      </section>
    `;
  }

  function renderApp(state) {
    const rootEl = document.getElementById('appRoot');
    if (!rootEl) return;

    let html = '';
    switch (state.screen) {
      case 'home':
        html = renderHome(state);
        break;
      case 'join':
        html = renderJoin(state);
        break;
      case 'connected':
        html = renderConnected(state);
        break;
      case 'direction':
        html = renderDirection(state);
        break;
      case 'send-select':
        html = renderSendSelect(state);
        break;
      case 'receive-approve':
        html = renderReceiveApprove(state);
        break;
      case 'transferring':
        html = renderTransferring(state);
        break;
      case 'completed':
        html = renderCompleted(state);
        break;
      case 'failed':
        html = renderFailed(state);
        break;
      default:
        html = renderHome(state);
    }

    const bannerHtml = state.peerDisconnectedBanner
      ? `<div class="reconnect-banner" role="alert">
           <div style="display:flex;align-items:center;gap:9px;">
             <span class="status-dot status-dot--pulse" style="color:var(--warning);"></span>
             <span><strong>Connection interrupted:</strong> ${esc(state.peerDisconnectedBanner)}</span>
           </div>
           <div class="reconnect-banner-actions">
             ${
               state.role === 'host'
                 ? `<button type="button" class="btn btn-secondary btn-sm" id="btnBannerShowReconnectQr">${ICONS.qr} Reconnect QR</button>`
                 : `<button type="button" class="btn btn-primary btn-sm" id="btnBannerReconnect">${ICONS.refresh} Reconnect</button>
                    <button type="button" class="btn btn-secondary btn-sm" id="btnBannerScanQr">${ICONS.qr} Scan QR</button>`
             }
           </div>
         </div>`
      : '';

    rootEl.innerHTML = bannerHtml + html;
    bindTiltCards(rootEl);
  }

  root.FileFlowUI = {
    ICONS,
    renderApp,
    patchTransferProgress,
    updateThemeIcon,
    updateHeaderStatus,
    showToast,
    routeBadgeHtml,
  };
})(window);
