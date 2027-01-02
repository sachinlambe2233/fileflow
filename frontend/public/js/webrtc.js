/**
 * FileFlow WebRTC DataChannel Transfer Engine
 *
 * Features:
 * - Real peer-to-peer RTCPeerConnection + ordered binary DataChannel
 * - Chunk-based streaming via File.slice() (never loads whole large files into RAM)
 * - Backpressure control via bufferedAmount & bufferedAmountLowThreshold
 * - OPFS disk-backed receiving for large files when available (Blob chunk fallback)
 * - Incremental streaming SHA-256 verification on BOTH sender and receiver
 * - Multi-file queue with reliable per-file ACK
 * - True Pause / Resume & Cancel (both directions)
 * - EMA speed & ETA with throttled UI progress emissions (~10 Hz)
 * - Connection path detection (Direct LAN / Direct P2P STUN / Relayed TURN) & RTT
 * - Automatic ICE restart attempt on transient disconnect
 */
(function (root) {
  'use strict';

  const P = root.FileFlowProtocol;
  const U = root.FileFlowUtils;
  const { StreamingSHA256 } = root.FileFlowSHA256;

  const OPFS_THRESHOLD_BYTES = 20 * 1024 * 1024; // stream to OPFS for files >= 20 MB when supported
  const NATIVE_HASH_MAX_BYTES = 32 * 1024 * 1024; // use hardware-accelerated SubtleCrypto SHA-256 up to 32 MB (HTTPS/localhost)
  const PROGRESS_THROTTLE_MS = 100;

  function hasSubtleSha256() {
    return typeof root.crypto !== 'undefined' && root.crypto.subtle && typeof root.crypto.subtle.digest === 'function';
  }

  function bytesToHex(buf) {
    const view = new Uint8Array(buf);
    let hex = '';
    for (let i = 0; i < view.length; i += 1) {
      hex += view[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  class HashWorkerClient {
    constructor() {
      this.worker = null;
      this.failed = false;
      this.waiters = new Map();
    }

    isAvailable() {
      if (this.failed) return false;
      if (this.worker) return true;
      if (typeof root.Worker !== 'function') {
        this.failed = true;
        return false;
      }
      try {
        this.worker = new root.Worker('/js/hash-worker.js');
        this.worker.onmessage = (event) => {
          const { jobId, hex, error } = event.data || {};
          const waiter = this.waiters.get(jobId);
          if (!waiter) return;
          this.waiters.delete(jobId);
          if (error) waiter.reject(new Error(error));
          else waiter.resolve(hex);
        };
        this.worker.onerror = () => {
          this.failed = true;
          for (const [, waiter] of this.waiters.entries()) {
            waiter.reject(new Error('Background hash worker failed.'));
          }
          this.waiters.clear();
          if (this.worker) {
            try {
              this.worker.terminate();
            } catch {
              // ignore
            }
            this.worker = null;
          }
        };
        return true;
      } catch {
        this.failed = true;
        return false;
      }
    }

    startJob(jobId) {
      this.worker.postMessage({ cmd: 'reset', jobId });
    }

    updateTransfer(jobId, arrayBuffer) {
      this.worker.postMessage({ cmd: 'update', jobId, buf: arrayBuffer }, [arrayBuffer]);
    }

    digest(jobId) {
      return new Promise((resolve, reject) => {
        this.waiters.set(jobId, { resolve, reject });
        this.worker.postMessage({ cmd: 'digest', jobId });
      });
    }

    destroy() {
      for (const [, waiter] of this.waiters.entries()) {
        waiter.reject(new Error('Hash worker terminated.'));
      }
      this.waiters.clear();
      if (this.worker) {
        try {
          this.worker.terminate();
        } catch {
          // ignore
        }
        this.worker = null;
      }
    }
  }

  class FileFlowTransferEngine {
    constructor({ socket, role, iceConfig, chunkSize, callbacks = {} }) {
      this.socket = socket;
      this.role = role; // 'host' or 'peer'
      this.iceConfig = iceConfig || { iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] };
      this.chunkSize = chunkSize || P.DEFAULT_CHUNK_SIZE;
      this.cb = callbacks;

      /** @type {RTCPeerConnection|null} */
      this.pc = null;
      /** @type {RTCDataChannel|null} */
      this.dc = null;

      this.pendingIceCandidates = [];
      this.localIceCandidates = [];
      this.remoteDescriptionSet = false;
      this.iceRestartAttempted = false;
      this.channelReady = false;
      this.destroyed = false;

      // Active outgoing transfer state
      this.sendState = null;
      // Active incoming transfer state
      this.recvState = null;
      // Pending offer waiting on receiver approval
      this.pendingIncomingOffer = null;
      // Temp OPFS files created this session so we can clean them up
      this.opfsTempFiles = [];

      // Keepalive / RTT
      this.pingTimer = null;
      this.statsTimer = null;
      this.lastRttMs = null;
      this.lastRoute = { label: 'Connecting…', type: 'unknown', rttMs: null };

      this._boundOnOffer = (msg) => this.handleRemoteOffer(msg);
      this._boundOnAnswer = (msg) => this.handleRemoteAnswer(msg);
      this._boundOnIce = (msg) => this.handleRemoteIce(msg);
      this._boundOnRequestOffer = () => {
        if (this.role !== 'host' || !this.pc || this.destroyed) return;
        // Replay existing local offer + gathered ICE candidates if available so slow 4G/5G peers
        // never lose candidates gathered before their RTCPeerConnection initialized.
        if (this.pc.localDescription && this.pc.signalingState === 'have-local-offer') {
          this.socket.emit('rtc:offer', {
            sdp: { type: this.pc.localDescription.type, sdp: this.pc.localDescription.sdp },
            iceRestart: false,
          });
          for (const cand of this.localIceCandidates) {
            this.socket.emit('rtc:ice-candidate', { candidate: cand });
          }
          if (this.pc.iceGatheringState === 'complete') {
            this.socket.emit('rtc:ice-candidate', { candidate: { candidate: '' } });
          }
        } else {
          this.createOffer({ iceRestart: true });
        }
      };

      this.socket.on('rtc:offer', this._boundOnOffer);
      this.socket.on('rtc:answer', this._boundOnAnswer);
      this.socket.on('rtc:ice-candidate', this._boundOnIce);
      this.socket.on('rtc:request-offer', this._boundOnRequestOffer);

      const initialThresholds = P.getBufferThresholds('unknown');
      this.bufferHighWater = initialThresholds.highWater;
      this.bufferLowWater = initialThresholds.lowWater;
      this.hashWorker = null;
    }

    _getHashWorker() {
      if (!this.hashWorker) {
        this.hashWorker = new HashWorkerClient();
      }
      return this.hashWorker.isAvailable() ? this.hashWorker : null;
    }

    _emit(name, payload) {
      const fn = this.cb[name];
      if (typeof fn === 'function') fn(payload);
    }

    setChunkSize(size) {
      this.chunkSize = P.clampChunkSize(size, this.pc?.sctp?.maxMessageSize);
    }

    async initialize() {
      if (this.destroyed) return;
      this._teardownPeerOnly();

      this.pc = new RTCPeerConnection({
        iceServers: this.iceConfig.iceServers || [],
        iceCandidatePoolSize: this.iceConfig.iceCandidatePoolSize || 10,
        bundlePolicy: 'max-bundle',
      });
      this.remoteDescriptionSet = false;
      this.pendingIceCandidates = [];
      this.localIceCandidates = [];
      this.iceRestartAttempted = false;

      this.pc.onicecandidate = (event) => {
        if (event.candidate) {
          const json = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
          this.localIceCandidates.push(json);
          this.socket.emit('rtc:ice-candidate', { candidate: json });
        } else {
          this.socket.emit('rtc:ice-candidate', { candidate: { candidate: '' } });
        }
      };

      this.pc.onconnectionstatechange = () => {
        const state = this.pc?.connectionState;
        this._emit('onConnectionState', state);
        if (state === 'connected') {
          this.iceRestartAttempted = false;
          this._clearConnectTimers();
          this.updateConnectionStats();
        } else if (state === 'disconnected') {
          if (this.role === 'host' && !this.iceRestartAttempted && !this.destroyed) {
            this.iceRestartAttempted = true;
            this._iceRestartTimer = setTimeout(() => {
              if (this.pc && this.pc.connectionState === 'disconnected' && !this.destroyed) {
                this.localIceCandidates = [];
                this.createOffer({ iceRestart: true });
              }
            }, 1500);
          }
        } else if (state === 'failed') {
          this._handleIceFailure();
        }
      };

      this.pc.oniceconnectionstatechange = () => {
        const state = this.pc?.iceConnectionState;
        if (state === 'connected' || state === 'completed') {
          this._clearConnectTimers();
          this.updateConnectionStats();
        } else if (state === 'failed') {
          this._handleIceFailure();
        }
      };

      // Surface slow cross-network handshakes (typically missing TURN on 4G/5G ↔ Wi-Fi)
      this._connectTimeoutTimer = setTimeout(() => {
        if (this.channelReady || this.destroyed) return;
        this._emit('onConnectionState', 'slow');
        if (this.role === 'host' && !this.iceRestartAttempted) {
          this.iceRestartAttempted = true;
          this.localIceCandidates = [];
          this.createOffer({ iceRestart: true });
        }
      }, 9000);

      if (this.role === 'host') {
        const channel = this.pc.createDataChannel('fileflow-data', { ordered: true });
        this._attachDataChannel(channel);
        await this.createOffer({ iceRestart: false });
      } else {
        this.pc.ondatachannel = (event) => {
          this._attachDataChannel(event.channel);
        };
        // Only ask host to re-send an offer if none arrives shortly (avoids duplicate offer race)
        this._offerFallbackTimer = setTimeout(() => {
          if (!this.remoteDescriptionSet && !this.channelReady && !this.destroyed) {
            this.socket.emit('rtc:request-offer');
          }
        }, 1200);
      }
    }

    _clearConnectTimers() {
      if (this._connectTimeoutTimer) {
        clearTimeout(this._connectTimeoutTimer);
        this._connectTimeoutTimer = null;
      }
      if (this._iceRestartTimer) {
        clearTimeout(this._iceRestartTimer);
        this._iceRestartTimer = null;
      }
    }

    _handleIceFailure() {
      if (this.destroyed) return;
      if (this.role === 'host' && !this.iceRestartAttempted && this.pc) {
        this.iceRestartAttempted = true;
        this.localIceCandidates = [];
        this.createOffer({ iceRestart: true });
        this._emit('onConnectionState', 'reconnecting');
        return;
      }
      const turnNote = this.iceConfig?.turnConfigured
        ? 'The TURN relay connection also failed. Check TURN credentials and firewall rules.'
        : 'Both devices appear to be on different networks (e.g. mobile data 4G/5G and Wi-Fi) without a TURN relay server configured. Add TURN_URLS, TURN_USERNAME, and TURN_CREDENTIAL on Render (see README).';
      this._handleTransportFailure(`WebRTC peer connection failed. ${turnNote}`);
    }

    async createOffer({ iceRestart = false } = {}) {
      if (!this.pc || this.destroyed) return;
      try {
        const offer = await this.pc.createOffer({ iceRestart });
        await this.pc.setLocalDescription(offer);
        this.socket.emit('rtc:offer', {
          sdp: { type: this.pc.localDescription.type, sdp: this.pc.localDescription.sdp },
          iceRestart,
        });
      } catch (err) {
        this._emit('onError', {
          code: 'offer_failed',
          message: `Failed to initialize WebRTC offer: ${err.message}`,
        });
      }
    }

    async handleRemoteOffer({ sdp, iceRestart } = {}) {
      if (!this.pc || this.destroyed || !sdp) return;
      if (this._offerFallbackTimer) {
        clearTimeout(this._offerFallbackTimer);
        this._offerFallbackTimer = null;
      }
      // Ignore duplicate initial offers when channel is already open unless ICE restart is requested
      if (this.channelReady && !iceRestart) return;
      // Serialize concurrent SDP negotiations
      if (this._negotiatingOffer && !iceRestart) return;
      this._negotiatingOffer = true;

      try {
        // Handle glare gracefully if host receives unexpected offer
        if (this.pc.signalingState !== 'stable') {
          await this.pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        }
        await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        this.remoteDescriptionSet = true;
        await this._flushPendingIce();

        const answer = await this.pc.createAnswer();
        if (this.pc && this.pc.signalingState === 'have-remote-offer') {
          await this.pc.setLocalDescription(answer);
          this.socket.emit('rtc:answer', {
            sdp: { type: this.pc.localDescription.type, sdp: this.pc.localDescription.sdp },
          });
        }
        if (iceRestart) {
          this._emit('onConnectionState', 'reconnecting');
        }
      } catch (err) {
        if (!this.channelReady) {
          this._emit('onError', {
            code: 'answer_failed',
            message: `Failed to negotiate WebRTC connection: ${err.message}`,
          });
        }
      } finally {
        this._negotiatingOffer = false;
      }
    }

    async handleRemoteAnswer({ sdp } = {}) {
      if (!this.pc || this.destroyed || !sdp) return;
      try {
        if (this.pc.signalingState === 'have-local-offer') {
          await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
          this.remoteDescriptionSet = true;
          await this._flushPendingIce();
        }
      } catch (err) {
        this._emit('onError', {
          code: 'remote_answer_failed',
          message: `WebRTC handshake error: ${err.message}`,
        });
      }
    }

    async handleRemoteIce({ candidate } = {}) {
      if (!this.pc || this.destroyed || !candidate) return;
      try {
        if (!candidate.candidate) {
          // End of candidates
          return;
        }
        if (this.remoteDescriptionSet && this.pc.remoteDescription) {
          await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else {
          this.pendingIceCandidates.push(candidate);
        }
      } catch {
        // Non-fatal candidate errors happen frequently when peers use dual-stack IPv4/IPv6
      }
    }

    async _flushPendingIce() {
      const queue = this.pendingIceCandidates.splice(0);
      for (const candidate of queue) {
        try {
          await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // ignore stale candidate
        }
      }
    }

    _attachDataChannel(channel) {
      this.dc = channel;
      this.dc.binaryType = 'arraybuffer';
      this.dc.bufferedAmountLowThreshold = this.bufferLowWater;

      this.dc.onopen = () => {
        this.channelReady = true;
        this._clearConnectTimers();
        this.chunkSize = P.clampChunkSize(this.chunkSize, this.pc?.sctp?.maxMessageSize);
        this._startKeepalive();
        this.updateConnectionStats();
        this._emit('onChannelOpen', {
          maxMessageSize: this.pc?.sctp?.maxMessageSize || null,
          chunkSize: this.chunkSize,
        });
      };

      this.dc.onclose = () => {
        this.channelReady = false;
        this._stopKeepalive();
        if (!this.destroyed && (this.sendState?.active || this.recvState?.active)) {
          this._handleTransportFailure('Data channel closed before the transfer finished.');
        }
        this._emit('onChannelClose');
      };

      this.dc.onerror = () => {
        if (!this.destroyed) {
          this._emit('onError', {
            code: 'datachannel_error',
            message: 'A WebRTC data channel error occurred during transfer.',
          });
        }
      };

      this.dc.onmessage = (event) => {
        if (typeof event.data === 'string') {
          this._handleControlMessage(event.data);
        } else if (event.data instanceof ArrayBuffer) {
          this._handleBinaryChunk(event.data);
        } else if (event.data instanceof Blob) {
          event.data.arrayBuffer().then((buf) => this._handleBinaryChunk(buf)).catch(() => {});
        }
      };
    }

    _startKeepalive() {
      this._stopKeepalive();
      this.pingTimer = setInterval(() => {
        if (this.channelReady && this.dc?.readyState === 'open') {
          this._sendControl({ t: P.MSG.PING, ts: Date.now() });
        }
      }, 5000);
      this.statsTimer = setInterval(() => {
        if (this.channelReady) this.updateConnectionStats();
      }, 4000);
    }

    _stopKeepalive() {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.statsTimer) {
        clearInterval(this.statsTimer);
        this.statsTimer = null;
      }
    }

    async updateConnectionStats() {
      if (!this.pc || this.destroyed) return;
      try {
        const stats = await this.pc.getStats();
        let activePair = null;
        // Prefer the browser's explicitly selected candidate pair from the transport report
        stats.forEach((report) => {
          if (report.type === 'transport' && report.selectedCandidatePairId) {
            const selected = stats.get(report.selectedCandidatePairId);
            if (selected) activePair = selected;
          }
        });
        if (!activePair) {
          stats.forEach((report) => {
            if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') {
              activePair = report;
            }
            if (!activePair && report.type === 'candidate-pair' && report.state === 'succeeded') {
              activePair = report;
            }
          });
        }
        if (!activePair) return;

        const local = stats.get(activePair.localCandidateId);
        const remote = stats.get(activePair.remoteCandidateId);
        const rttMs =
          typeof activePair.currentRoundTripTime === 'number'
            ? Math.round(activePair.currentRoundTripTime * 1000)
            : this.lastRttMs;

        const localType = local?.candidateType || '';
        const remoteType = remote?.candidateType || '';
        const normalizeAddr = (raw) => String(raw || '').toLowerCase().replace(/^::ffff:/, '');
        const localAddr = normalizeAddr(local?.address || local?.ip);
        const remoteAddr = normalizeAddr(remote?.address || remote?.ip);
        const isPrivateAddr = (addr) => {
          if (!addr) return false;
          if (addr.endsWith('.local') || addr.startsWith('10.') || addr.startsWith('192.168.') || addr.startsWith('127.') || addr === '::1') return true;
          if (addr.includes(':') && (addr.startsWith('fe80:') || addr.startsWith('fc') || addr.startsWith('fd'))) return true;
          const parts = addr.split('.').map(Number);
          return parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
        };
        const bothPrivate = (!localAddr && !remoteAddr) || (isPrivateAddr(localAddr) && isPrivateAddr(remoteAddr));
        const looksLikeLan = localType === 'host' && remoteType === 'host' && bothPrivate && (typeof rttMs !== 'number' || rttMs < 80);

        let type = 'direct';
        let label = 'Direct P2P';

        if (localType === 'relay' || remoteType === 'relay') {
          type = 'relay';
          label = 'Relayed (TURN)';
        } else if (looksLikeLan) {
          type = 'lan';
          label = 'Direct P2P (LAN)';
        } else {
          type = 'stun';
          label = 'Direct P2P (Internet)';
        }

        this.lastRoute = { label, type, rttMs, localType, remoteType };
        // Adapt SCTP buffer thresholds for LAN/direct WAN/TURN relay, RTT, and live throughput
        const activeSpeed = this.sendState?.emaSpeed || this.recvState?.emaSpeed || 0;
        this._applyBufferThresholds(type, activeSpeed, rttMs);
        this._emit('onRouteStats', this.lastRoute);
      } catch {
        // ignore stats failures
      }
    }

    _applyBufferThresholds(routeType, speedBps = 0, rttMs = this.lastRoute?.rttMs ?? null) {
      const next = P.getBufferThresholds(routeType, speedBps, rttMs);
      if (this.bufferHighWater === next.highWater && this.bufferLowWater === next.lowWater) return;
      this.bufferHighWater = next.highWater;
      this.bufferLowWater = next.lowWater;
      if (this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.bufferedAmountLowThreshold = this.bufferLowWater;
        } catch {
          // ignore unsupported runtime updates
        }
      }
    }

    async _waitForInFlightWindow(state) {
      const maxInFlight = Math.max(512 * 1024, this.bufferHighWater);
      if (!state.remoteAckActive || state.sentBytes - state.remoteAckBytes < maxInFlight) return;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (state.inFlightResolver === finish) state.inFlightResolver = null;
          resolve();
        };
        state.inFlightResolver = finish;
        const timer = setTimeout(finish, 60);
      });
    }

    _sendControl(obj) {
      if (!this.dc || this.dc.readyState !== 'open') {
        throw new Error('Peer connection is not open.');
      }
      this.dc.send(JSON.stringify(obj));
    }

    async _waitForBufferDrain() {
      const dc = this.dc;
      if (!dc || dc.readyState !== 'open') {
        throw new Error('Data channel closed while waiting for buffer drain.');
      }
      if (dc.bufferedAmount < this.bufferHighWater) return;

      await new Promise((resolve, reject) => {
        let done = false;
        let pollTimer = null;
        const finish = (err) => {
          if (done) return;
          done = true;
          dc.removeEventListener('bufferedamountlow', onLow);
          dc.removeEventListener('close', onClose);
          if (pollTimer) clearInterval(pollTimer);
          if (err) reject(err);
          else resolve();
        };
        const onLow = () => finish();
        const onClose = () => finish(new Error('Connection closed during transfer.'));
        // Short fallback poll avoids 400ms stalls if a mobile browser drops a bufferedamountlow edge
        pollTimer = setInterval(() => {
          if (dc.readyState !== 'open') finish(new Error('Connection closed during transfer.'));
          else if (dc.bufferedAmount <= this.bufferLowWater) finish();
        }, 25);

        dc.addEventListener('bufferedamountlow', onLow);
        dc.addEventListener('close', onClose);
      });
    }

    // =========================================================================
    // SENDER API
    // =========================================================================
    sendOffer(fileList) {
      if (!this.channelReady || this.dc?.readyState !== 'open') {
        throw new Error('Devices are still establishing a secure P2P connection. Please wait a moment.');
      }
      if (!fileList || fileList.length === 0) {
        throw new Error('Please select at least one file to send.');
      }
      if (this.sendState?.active) {
        throw new Error('A transfer is already in progress.');
      }

      const transferId = U.randomId('tx');
      const items = fileList.map((file, index) => ({
        id: U.randomId(`f${index}`),
        index,
        file,
        name: U.sanitizeFilename(file.name),
        size: file.size,
        type: file.type || 'application/octet-stream',
        lastModified: file.lastModified || Date.now(),
        sentBytes: 0,
        status: 'pending', // pending | sending | paused | done | failed | cancelled
        sha256: null,
        verified: false,
      }));

      const totalBytes = items.reduce((sum, f) => sum + f.size, 0);

      this.sendState = {
        transferId,
        items,
        totalBytes,
        sentBytes: 0,
        remoteAckActive: false,
        remoteAckBytes: 0,
        remoteAckFileBytes: {},
        inFlightResolver: null,
        active: true,
        accepted: false,
        paused: false,
        cancelled: false,
        pauseResolver: null,
        ackWaiter: null,
        startedAt: null,
        lastUiUpdate: 0,
        lastSampleTime: 0,
        lastSampleBytes: 0,
        emaSpeed: 0,
      };

      this._sendControl({
        t: P.MSG.TRANSFER_OFFER,
        transferId,
        totalBytes,
        files: items.map((f) => ({
          id: f.id,
          index: f.index,
          name: f.name,
          size: f.size,
          type: f.type,
          lastModified: f.lastModified,
        })),
      });

      this._emit('onSendOfferSent', {
        transferId,
        totalBytes,
        files: items.map((f) => ({ id: f.id, index: f.index, name: f.name, size: f.size, type: f.type })),
      });

      return transferId;
    }

    async _beginSendingFiles() {
      const state = this.sendState;
      if (!state || !state.active || state.cancelled) return;

      state.accepted = true;
      state.startedAt = performance.now();
      state.lastSampleTime = state.startedAt;
      state.lastSampleBytes = 0;

      await U.requestWakeLock();
      this._emit('onTransferStarted', {
        role: 'sender',
        transferId: state.transferId,
        totalBytes: state.totalBytes,
        files: state.items.map((f) => ({ id: f.id, index: f.index, name: f.name, size: f.size, type: f.type })),
      });

      try {
        for (const item of state.items) {
          if (state.cancelled || !this.channelReady) {
            throw new Error(state.cancelled ? 'Transfer cancelled.' : 'Connection lost.');
          }

          item.status = 'sending';
          const chunkSize = P.clampChunkSize(this.chunkSize, this.pc?.sctp?.maxMessageSize);
          const slabSize = Math.max(chunkSize, P.READ_SLAB_BYTES || 8 * 1024 * 1024);
          const canSingleSlabNativeHash =
            hasSubtleSha256() && item.size > 0 && item.size <= slabSize;
          const workerClient =
            !canSingleSlabNativeHash && item.size > 0 ? this._getHashWorker() : null;
          const hashJobId = workerClient ? `${state.transferId}:s:${item.index}` : null;
          if (workerClient) workerClient.startJob(hashJobId);
          const hasher =
            canSingleSlabNativeHash || workerClient ? null : new StreamingSHA256();
          let nativeHashPromise = null;

          // Reusable binary frame buffer eliminates per-chunk GC allocations
          const reusableFrame = new Uint8Array(P.HEADER_BYTES + chunkSize);
          const reusableView = new DataView(reusableFrame.buffer);

          this._sendControl({
            t: P.MSG.FILE_START,
            transferId: state.transferId,
            fileId: item.id,
            index: item.index,
            name: item.name,
            size: item.size,
            type: item.type,
            chunkSize,
          });

          const readSlab = (start, length) =>
            item.file.slice(start, Math.min(start + length, item.size)).arrayBuffer();

          let offset = 0;
          let seq = 0;
          let nextSlabPromise = item.size > 0 ? readSlab(0, slabSize) : null;
          if (nextSlabPromise) nextSlabPromise.catch(() => {});

          while (offset < item.size) {
            if (state.cancelled) throw new Error('Transfer cancelled.');

            let slabBuf;
            try {
              slabBuf = await nextSlabPromise;
            } catch {
              throw new Error(`Could not read "${item.name}". File access may have been denied or the file changed.`);
            }

            const slabEnd = offset + slabBuf.byteLength;
            // Prefetch next slab in parallel while streaming current slab over WebRTC
            if (slabEnd < item.size) {
              nextSlabPromise = readSlab(slabEnd, slabSize);
              nextSlabPromise.catch(() => {});
            } else {
              nextSlabPromise = null;
            }

            if (canSingleSlabNativeHash && !nativeHashPromise) {
              // Hardware-accelerated SHA-256 runs off the JS loop with zero extra disk read
              nativeHashPromise = root.crypto.subtle.digest('SHA-256', slabBuf).then(bytesToHex);
            }

            const slabBytes = new Uint8Array(slabBuf);
            let slabOffset = 0;

            while (slabOffset < slabBytes.byteLength) {
              if (state.cancelled) throw new Error('Transfer cancelled.');

              if (state.paused) {
                item.status = 'paused';
                this._emitProgress('sender', state, item, true);
                await new Promise((resolve) => {
                  state.pauseResolver = resolve;
                });
                state.pauseResolver = null;
                if (state.cancelled) throw new Error('Transfer cancelled.');
                item.status = 'sending';
                state.lastSampleTime = performance.now();
                state.lastSampleBytes = state.sentBytes;
              }

              if (this.dc.bufferedAmount >= this.bufferHighWater) {
                await this._waitForBufferDrain();
              }
              if (state.remoteAckActive) {
                await this._waitForInFlightWindow(state);
              }

              const activeChunkSize = P.getAdaptiveChunkSize(
                chunkSize,
                state.emaSpeed,
                this.lastRoute?.rttMs ?? null,
                this.pc?.sctp?.maxMessageSize
              );
              const end = Math.min(slabOffset + activeChunkSize, slabBytes.byteLength);
              const chunkBytes = slabBytes.subarray(slabOffset, end);
              if (hasher) hasher.update(chunkBytes);

              const frameLen = P.writeChunkFrame(reusableFrame, reusableView, item.index, seq, chunkBytes);
              const toSend =
                frameLen === reusableFrame.byteLength ? reusableFrame : reusableFrame.slice(0, frameLen);
              // Per W3C WebRTC spec, send() synchronously copies bytes into SCTP queue before returning
              this.dc.send(toSend);

              const sentLen = chunkBytes.byteLength;
              slabOffset = end;
              offset += sentLen;
              seq += 1;
              item.sentBytes = offset;
              state.sentBytes += sentLen;

              this._emitProgress('sender', state, item, false);
            }

            // Transfer finished slab zero-copy to background hash worker (0 ms main-thread SHA-256)
            if (workerClient) {
              workerClient.updateTransfer(hashJobId, slabBuf);
            }
          }

          const sha256 = nativeHashPromise
            ? await nativeHashPromise
            : workerClient
              ? await workerClient.digest(hashJobId)
              : hasher
                ? hasher.digestHex()
                : new StreamingSHA256().digestHex();
          item.sha256 = sha256;

          // Wait for receiver ACK & SHA-256 verification before marking file done
          const ackPromise = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              state.ackWaiter = null;
              reject(new Error(`Timed out waiting for receiver acknowledgement on "${item.name}".`));
            }, 60_000);
            state.ackWaiter = {
              fileId: item.id,
              resolve: (ackMsg) => {
                clearTimeout(timeout);
                state.ackWaiter = null;
                resolve(ackMsg);
              },
              reject: (err) => {
                clearTimeout(timeout);
                state.ackWaiter = null;
                reject(err);
              },
            };
          });

          this._sendControl({
            t: P.MSG.FILE_END,
            transferId: state.transferId,
            fileId: item.id,
            index: item.index,
            sha256,
            bytesSent: offset,
          });

          const ack = await ackPromise;
          if (!ack.ok) {
            throw new Error(ack.error || `Receiver failed integrity check on "${item.name}".`);
          }
          item.verified = Boolean(ack.verified);
          item.status = 'done';
          this._emitProgress('sender', state, item, true);
        }

        this._sendControl({
          t: P.MSG.TRANSFER_COMPLETE,
          transferId: state.transferId,
        });

        const durationSec = Math.max(0.05, (performance.now() - state.startedAt) / 1000);
        const completedSummary = {
          role: 'sender',
          transferId: state.transferId,
          totalBytes: state.totalBytes,
          durationSec,
          avgSpeed: state.totalBytes / durationSec,
          files: state.items.map((f) => ({
            id: f.id,
            name: f.name,
            size: f.size,
            type: f.type,
            sha256: f.sha256,
            verified: f.verified,
          })),
        };

        this.sendState = null;
        await U.releaseWakeLock();
        this._emit('onTransferComplete', completedSummary);
      } catch (err) {
        const wasCancelled = state.cancelled;
        this.sendState = null;
        await U.releaseWakeLock();
        if (wasCancelled) {
          this._emit('onTransferCancelled', { role: 'sender', by: 'local', reason: err.message });
        } else {
          this._emit('onTransferFailed', { role: 'sender', message: err.message });
        }
      }
    }

    // =========================================================================
    // RECEIVER API
    // =========================================================================
    async acceptIncomingOffer() {
      const offer = this.pendingIncomingOffer;
      if (!offer) return;
      this.pendingIncomingOffer = null;

      // Best-effort storage check for large transfers
      const freeBytes = await U.estimateFreeStorageBytes();
      if (freeBytes !== null && offer.totalBytes > 0 && offer.totalBytes > freeBytes * 0.92) {
        this._sendControl({
          t: P.MSG.TRANSFER_REJECT,
          transferId: offer.transferId,
          reason: `Insufficient browser storage (${U.formatBytes(freeBytes)} available, ${U.formatBytes(offer.totalBytes)} required).`,
        });
        this._emit('onTransferFailed', {
          role: 'receiver',
          message: `Insufficient device storage available (${U.formatBytes(freeBytes)} free, need ${U.formatBytes(offer.totalBytes)}).`,
        });
        return;
      }

      const items = offer.files.map((f) => ({
        id: f.id,
        index: f.index,
        name: U.sanitizeFilename(f.name),
        size: f.size,
        type: f.type || 'application/octet-stream',
        receivedBytes: 0,
        status: 'pending',
        sha256: null,
        verified: false,
        blob: null,
        opfsName: null,
      }));

      this.recvState = {
        transferId: offer.transferId,
        items,
        totalBytes: offer.totalBytes,
        receivedBytes: 0,
        active: true,
        paused: false,
        cancelled: false,
        currentFile: null,
        writerChain: Promise.resolve(),
        startedAt: performance.now(),
        lastUiUpdate: 0,
        lastProgressAckSent: 0,
        lastSampleTime: performance.now(),
        lastSampleBytes: 0,
        emaSpeed: 0,
      };

      await U.requestWakeLock();
      this._sendControl({ t: P.MSG.TRANSFER_ACCEPT, transferId: offer.transferId });
      this._emit('onTransferStarted', {
        role: 'receiver',
        transferId: offer.transferId,
        totalBytes: offer.totalBytes,
        files: items.map((f) => ({ id: f.id, index: f.index, name: f.name, size: f.size, type: f.type })),
      });
    }

    rejectIncomingOffer(reason = 'Receiver declined the transfer.') {
      const offer = this.pendingIncomingOffer;
      if (!offer) return;
      this.pendingIncomingOffer = null;
      if (this.channelReady) {
        try {
          this._sendControl({
            t: P.MSG.TRANSFER_REJECT,
            transferId: offer.transferId,
            reason,
          });
        } catch {
          // ignore
        }
      }
      this._emit('onTransferRejected', { role: 'receiver', by: 'local', reason });
    }

    // =========================================================================
    // PAUSE / RESUME / CANCEL (both roles)
    // =========================================================================
    pauseTransfer() {
      const state = this.sendState || this.recvState;
      if (!state || !state.active || state.paused) return;
      state.paused = true;
      if (this.channelReady) {
        try {
          this._sendControl({ t: P.MSG.TRANSFER_PAUSE, transferId: state.transferId });
        } catch {
          // ignore
        }
      }
      this._emit('onTransferPaused', { paused: true, by: 'local' });
    }

    resumeTransfer() {
      const state = this.sendState || this.recvState;
      if (!state || !state.active || !state.paused) return;
      state.paused = false;
      state.lastSampleTime = performance.now();
      state.lastSampleBytes = this.sendState ? state.sentBytes : state.receivedBytes;
      if (state.pauseResolver) state.pauseResolver();
      if (this.channelReady) {
        try {
          this._sendControl({ t: P.MSG.TRANSFER_RESUME, transferId: state.transferId });
        } catch {
          // ignore
        }
      }
      this._emit('onTransferPaused', { paused: false, by: 'local' });
    }

    cancelTransfer(reason = 'Transfer cancelled by user.') {
      const transferId =
        this.sendState?.transferId ||
        this.recvState?.transferId ||
        this.pendingIncomingOffer?.transferId;

      if (this.sendState) {
        this.sendState.cancelled = true;
        this.sendState.active = false;
        if (this.sendState.pauseResolver) this.sendState.pauseResolver();
        if (this.sendState.inFlightResolver) this.sendState.inFlightResolver();
        if (this.sendState.ackWaiter) this.sendState.ackWaiter.reject(new Error(reason));
        this.sendState = null;
      }

      if (this.recvState) {
        this.recvState.cancelled = true;
        this.recvState.active = false;
        this._cleanupCurrentRecvWriter();
        this.recvState = null;
      }

      this.pendingIncomingOffer = null;

      if (transferId && this.channelReady) {
        try {
          this._sendControl({ t: P.MSG.TRANSFER_CANCEL, transferId, by: this.role, reason });
        } catch {
          // ignore
        }
      }

      U.releaseWakeLock();
      this._emit('onTransferCancelled', { by: 'local', reason });
    }

    // =========================================================================
    // INCOMING CONTROL & BINARY HANDLERS
    // =========================================================================
    async _handleControlMessage(raw) {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;

      switch (msg.t) {
        case P.MSG.PING:
          if (this.channelReady) {
            try {
              this._sendControl({ t: P.MSG.PONG, ts: msg.ts });
            } catch {
              // ignore
            }
          }
          break;

        case P.MSG.PONG:
          if (typeof msg.ts === 'number') {
            this.lastRttMs = Math.max(0, Math.round(Date.now() - msg.ts));
            this.lastRoute = { ...this.lastRoute, rttMs: this.lastRttMs };
            this._emit('onRouteStats', this.lastRoute);
          }
          break;

        case P.MSG.TRANSFER_OFFER: {
          // Reject unexpected/nested offers while already receiving or with invalid metadata
          if (this.recvState?.active) return;
          if (!Array.isArray(msg.files) || msg.files.length === 0 || msg.files.length > 200) {
            this._sendControl({
              t: P.MSG.TRANSFER_REJECT,
              transferId: String(msg.transferId || ''),
              reason: 'Invalid transfer offer metadata (maximum 200 files per batch).',
            });
            return;
          }
          const sanitizedFiles = [];
          for (let i = 0; i < msg.files.length; i += 1) {
            const f = msg.files[i];
            if (!f || typeof f !== 'object') continue;
            const size = Number(f.size);
            if (!Number.isFinite(size) || size < 0 || !Number.isSafeInteger(Math.floor(size))) {
              this._sendControl({
                t: P.MSG.TRANSFER_REJECT,
                transferId: String(msg.transferId || ''),
                reason: 'Invalid file size declared in transfer offer.',
              });
              return;
            }
            sanitizedFiles.push({
              id: String(f.id || `f${i}`).slice(0, 64),
              index: i,
              name: U.sanitizeFilename(String(f.name || 'file')),
              size: Math.floor(size),
              type: String(f.type || 'application/octet-stream').slice(0, 128),
            });
          }
          if (sanitizedFiles.length === 0) return;
          const totalBytes = sanitizedFiles.reduce((s, f) => s + f.size, 0);
          this.pendingIncomingOffer = {
            transferId: String(msg.transferId || U.randomId('rx')).slice(0, 64),
            files: sanitizedFiles,
            totalBytes,
          };
          this._emit('onIncomingOffer', this.pendingIncomingOffer);
          break;
        }

        case P.MSG.TRANSFER_ACCEPT:
          if (this.sendState && this.sendState.transferId === msg.transferId) {
            this._beginSendingFiles();
          }
          break;

        case P.MSG.TRANSFER_REJECT:
          if (this.sendState && this.sendState.transferId === msg.transferId) {
            this.sendState = null;
            this._emit('onTransferRejected', {
              role: 'sender',
              by: 'remote',
              reason: msg.reason || 'The receiver declined the transfer.',
            });
          }
          break;

        case P.MSG.FILE_START:
          if (!this.recvState || this.recvState.transferId !== msg.transferId) return;
          await this._openIncomingFile(msg);
          break;

        case P.MSG.FILE_END:
          if (!this.recvState || this.recvState.transferId !== msg.transferId) return;
          await this._finalizeIncomingFile(msg);
          break;

        case P.MSG.FILE_ACK:
          if (this.sendState?.ackWaiter && this.sendState.ackWaiter.fileId === msg.fileId) {
            this.sendState.ackWaiter.resolve(msg);
          }
          break;

        case P.MSG.PROGRESS_ACK: {
          const state = this.sendState;
          if (!state || state.transferId !== msg.transferId) break;
          const totalRecv = Number(msg.totalReceived);
          if (Number.isFinite(totalRecv) && totalRecv >= 0) {
            state.remoteAckActive = true;
            state.remoteAckBytes = Math.min(state.totalBytes, Math.max(state.remoteAckBytes, totalRecv));
            if (typeof msg.fileIndex === 'number' && Number.isFinite(Number(msg.fileReceived))) {
              const prev = state.remoteAckFileBytes[msg.fileIndex] || 0;
              state.remoteAckFileBytes[msg.fileIndex] = Math.max(prev, Number(msg.fileReceived));
            }
            if (state.inFlightResolver) state.inFlightResolver();
            const currentItem = state.items.find((f) => f.status === 'sending') || state.items[0];
            this._emitProgress('sender', state, currentItem, false);
          }
          break;
        }

        case P.MSG.TRANSFER_PAUSE: {
          const state = this.sendState || this.recvState;
          if (state && state.transferId === msg.transferId) {
            state.paused = true;
            this._emit('onTransferPaused', { paused: true, by: 'remote' });
          }
          break;
        }

        case P.MSG.TRANSFER_RESUME: {
          const state = this.sendState || this.recvState;
          if (state && state.transferId === msg.transferId) {
            state.paused = false;
            state.lastSampleTime = performance.now();
            state.lastSampleBytes = this.sendState ? state.sentBytes : state.receivedBytes;
            if (state.pauseResolver) state.pauseResolver();
            this._emit('onTransferPaused', { paused: false, by: 'remote' });
          }
          break;
        }

        case P.MSG.TRANSFER_CANCEL: {
          if (this.sendState && this.sendState.transferId === msg.transferId) {
            this.sendState.cancelled = true;
            this.sendState.active = false;
            if (this.sendState.pauseResolver) this.sendState.pauseResolver();
            if (this.sendState.inFlightResolver) this.sendState.inFlightResolver();
            if (this.sendState.ackWaiter) this.sendState.ackWaiter.reject(new Error('Cancelled by receiver.'));
            this.sendState = null;
          }
          if (this.recvState && this.recvState.transferId === msg.transferId) {
            this.recvState.cancelled = true;
            this.recvState.active = false;
            await this._cleanupCurrentRecvWriter();
            this.recvState = null;
          }
          this.pendingIncomingOffer = null;
          await U.releaseWakeLock();
          this._emit('onTransferCancelled', {
            by: 'remote',
            reason: msg.reason || 'The other device cancelled the transfer.',
          });
          break;
        }

        case P.MSG.TRANSFER_COMPLETE:
          if (this.recvState && this.recvState.transferId === msg.transferId) {
            const state = this.recvState;
            const allVerified = state.items.every((f) => f.status === 'done' && f.verified);
            if (!allVerified) {
              await this._failReceive(state, 'Transfer ended prematurely before all files passed SHA-256 verification.');
              return;
            }
            const durationSec = Math.max(0.05, (performance.now() - state.startedAt) / 1000);
            const summary = {
              role: 'receiver',
              transferId: state.transferId,
              totalBytes: state.totalBytes,
              durationSec,
              avgSpeed: state.totalBytes / durationSec,
              files: state.items.map((f) => ({
                id: f.id,
                name: f.name,
                size: f.size,
                type: f.type,
                sha256: f.sha256,
                verified: f.verified,
                blob: f.blob,
                storageMode: f.storageMode || 'memory',
              })),
            };
            this.recvState = null;
            await U.releaseWakeLock();
            this._emit('onTransferComplete', summary);
          }
          break;

        default:
          break;
      }
    }

    async _openIncomingFile(msg) {
      const state = this.recvState;
      const item = state.items.find((f) => f.index === msg.index || f.id === msg.fileId);
      if (!item) return;

      item.status = 'receiving';
      let writable = null;
      let opfsHandle = null;
      let opfsName = null;
      let storageMode = 'memory';

      // Prefer Origin Private File System for large files when browser supports it
      if (item.size >= OPFS_THRESHOLD_BYTES && navigator.storage && typeof navigator.storage.getDirectory === 'function') {
        try {
          const rootDir = await navigator.storage.getDirectory();
          opfsName = `fileflow_${state.transferId}_${item.index}_${Date.now()}.tmp`;
          opfsHandle = await rootDir.getFileHandle(opfsName, { create: true });
          writable = await opfsHandle.createWritable();
          this.opfsTempFiles.push(opfsName);
          storageMode = 'opfs';
        } catch {
          writable = null;
          opfsHandle = null;
          opfsName = null;
          storageMode = 'memory';
        }
      }

      const useNativeHash =
        storageMode === 'memory' && hasSubtleSha256() && item.size > 0 && item.size <= NATIVE_HASH_MAX_BYTES;
      const workerClient = !useNativeHash && item.size > 0 ? this._getHashWorker() : null;
      const hashJobId = workerClient ? `${state.transferId}:r:${item.index}` : null;
      if (workerClient) workerClient.startJob(hashJobId);
      const batchCap = P.OPFS_WRITE_BATCH_BYTES || 2 * 1024 * 1024;

      state.currentFile = {
        item,
        expectedSeq: 0,
        hasher: useNativeHash || workerClient ? null : new StreamingSHA256(),
        hashWorker: workerClient,
        hashJobId,
        hashBatch: workerClient && storageMode !== 'opfs' ? new Uint8Array(batchCap) : null,
        hashBatchLen: 0,
        useNativeHash,
        chunks: storageMode === 'memory' ? [] : null,
        writable,
        opfsHandle,
        opfsName,
        storageMode,
        writeBatch: storageMode === 'opfs' ? new Uint8Array(batchCap) : null,
        writeBatchLen: 0,
        bytesReceived: 0,
      };
      this._emitProgress('receiver', state, item, true);
    }

    _flushHashBatch(current, force) {
      if (!current.hashWorker || !current.hashBatch || current.hashBatchLen === 0) return;
      if (force) {
        const sliced = current.hashBatch.slice(0, current.hashBatchLen).buffer;
        current.hashBatchLen = 0;
        current.hashWorker.updateTransfer(current.hashJobId, sliced);
      } else {
        const buf = current.hashBatch.buffer;
        current.hashBatch = new Uint8Array(current.hashBatch.byteLength);
        current.hashBatchLen = 0;
        current.hashWorker.updateTransfer(current.hashJobId, buf);
      }
    }

    _flushOpfsBatch(state, current) {
      if (!current.writable || current.writeBatchLen === 0) return;
      const batch = current.writeBatch.subarray(0, current.writeBatchLen);
      if (current.hashWorker) {
        // Send a copy to background hash worker while OPFS writes the original buffer asynchronously
        current.hashWorker.updateTransfer(current.hashJobId, batch.slice().buffer);
      }
      current.writeBatch = new Uint8Array(current.writeBatch.byteLength);
      current.writeBatchLen = 0;
      state.writerChain = state.writerChain
        .then(() => {
          if (!state.cancelled && current.writable) {
            return current.writable.write(batch);
          }
        })
        .catch((err) => {
          this._failReceive(state, `Storage write failed: ${err.message}`);
        });
    }

    _handleBinaryChunk(arrayBuffer) {
      const state = this.recvState;
      if (!state || !state.active || state.cancelled || !state.currentFile) return;

      let decoded;
      try {
        decoded = P.decodeChunkFrame(arrayBuffer);
      } catch {
        return;
      }

      const current = state.currentFile;
      if (decoded.fileIndex !== current.item.index) return;

      // Strict chunk sequence & declared-size boundary check (prevents OOM / injection attacks)
      if (decoded.chunkSeq !== current.expectedSeq) {
        this._failReceive(state, `Chunk sequence error on "${current.item.name}" (expected #${current.expectedSeq}, got #${decoded.chunkSeq}).`);
        return;
      }
      const chunkBytes = decoded.payload;
      if (current.bytesReceived + chunkBytes.byteLength > current.item.size) {
        this._failReceive(state, `Received more data than declared for "${current.item.name}". Transfer aborted for safety.`);
        return;
      }

      // Zero-copy view over event.data (freshly owned ArrayBuffer per message)
      if (current.hasher) {
        current.hasher.update(chunkBytes);
      }
      current.bytesReceived += chunkBytes.byteLength;
      current.item.receivedBytes = current.bytesReceived;
      state.receivedBytes += chunkBytes.byteLength;
      current.expectedSeq += 1;

      if (current.storageMode === 'opfs' && current.writable) {
        // Coalesce incoming chunks into 2 MB write batches to cut async OPFS IPC calls by ~8x-32x
        const batch = current.writeBatch;
        if (chunkBytes.byteLength >= batch.byteLength) {
          this._flushOpfsBatch(state, current);
          if (current.hashWorker) {
            current.hashWorker.updateTransfer(current.hashJobId, chunkBytes.slice().buffer);
          }
          const direct = chunkBytes;
          state.writerChain = state.writerChain
            .then(() => {
              if (!state.cancelled && current.writable) {
                return current.writable.write(direct);
              }
            })
            .catch((err) => {
              this._failReceive(state, `Storage write failed: ${err.message}`);
            });
        } else {
          if (current.writeBatchLen + chunkBytes.byteLength > batch.byteLength) {
            this._flushOpfsBatch(state, current);
          }
          current.writeBatch.set(chunkBytes, current.writeBatchLen);
          current.writeBatchLen += chunkBytes.byteLength;
        }
      } else {
        if (current.hashWorker && current.hashBatch) {
          if (chunkBytes.byteLength >= current.hashBatch.byteLength) {
            this._flushHashBatch(current, true);
            current.hashWorker.updateTransfer(current.hashJobId, chunkBytes.slice().buffer);
          } else {
            if (current.hashBatchLen + chunkBytes.byteLength > current.hashBatch.byteLength) {
              this._flushHashBatch(current, false);
            }
            current.hashBatch.set(chunkBytes, current.hashBatchLen);
            current.hashBatchLen += chunkBytes.byteLength;
          }
        }
        current.chunks.push(chunkBytes);
      }

      this._emitProgress('receiver', state, current.item, false);

      // Send lightweight progress ACK back to sender every ~150 ms so both devices stay in sync
      // and sender enforces true in-flight backpressure across slow/mobile cross-network links.
      const ackNow = performance.now();
      if (this.channelReady && (ackNow - state.lastProgressAckSent >= 150 || current.bytesReceived === current.item.size)) {
        state.lastProgressAckSent = ackNow;
        try {
          this._sendControl({
            t: P.MSG.PROGRESS_ACK,
            transferId: state.transferId,
            totalReceived: state.receivedBytes,
            fileIndex: current.item.index,
            fileReceived: current.bytesReceived,
          });
        } catch {
          // non-fatal
        }
      }
    }

    async _finalizeIncomingFile(msg) {
      const state = this.recvState;
      if (!state || !state.currentFile) return;
      const current = state.currentFile;

      try {
        // Flush any buffered OPFS/hash bytes and wait for all queued disk writes
        if (current.storageMode === 'opfs' && current.writable) {
          this._flushOpfsBatch(state, current);
          current.writeBatch = null;
        } else if (current.hashWorker && current.hashBatch) {
          this._flushHashBatch(current, true);
          current.hashBatch = null;
        }
        await state.writerChain;

        let fileBlob = null;
        if (current.storageMode === 'opfs' && current.writable && current.opfsHandle) {
          await current.writable.close();
          current.writable = null;
          fileBlob = await current.opfsHandle.getFile();
        } else {
          fileBlob = new Blob(current.chunks || [], { type: current.item.type });
          current.writeBatch = null;
          current.writeBatchLen = 0;
          current.chunks = null;
        }

        let computedSha;
        if (current.useNativeHash && hasSubtleSha256()) {
          const fullBuf = await fileBlob.arrayBuffer();
          computedSha = bytesToHex(await root.crypto.subtle.digest('SHA-256', fullBuf));
        } else if (current.hashWorker) {
          computedSha = await current.hashWorker.digest(current.hashJobId);
        } else if (current.hasher) {
          computedSha = current.hasher.digestHex();
        } else {
          computedSha = new StreamingSHA256().digestHex();
        }

        const shaMatches = Boolean(msg.sha256 && computedSha === msg.sha256);
        const sizeMatches = current.bytesReceived === current.item.size;
        const ok = shaMatches && sizeMatches;

        current.item.sha256 = computedSha;
        current.item.verified = ok;
        current.item.blob = fileBlob;
        current.item.storageMode = current.storageMode;
        current.item.opfsName = current.opfsName;
        current.item.status = ok ? 'done' : 'failed';
        state.currentFile = null;

        this._sendControl({
          t: P.MSG.FILE_ACK,
          transferId: state.transferId,
          fileId: current.item.id,
          ok,
          sha256: computedSha,
          verified: shaMatches,
          error: ok
            ? undefined
            : !sizeMatches
              ? `Size mismatch (received ${current.bytesReceived} of ${current.item.size} bytes).`
              : 'SHA-256 integrity verification failed.',
        });

        this._emitProgress('receiver', state, current.item, true);

        if (!ok) {
          this._failReceive(state, `File integrity check failed for "${current.item.name}".`);
        }
      } catch (err) {
        this._failReceive(state, `Failed to finalize "${current.item.name}": ${err.message}`);
      }
    }

    async _cleanupCurrentRecvWriter() {
      const current = this.recvState?.currentFile;
      if (!current) return;
      try {
        if (current.writable) {
          await current.writable.abort();
          current.writable = null;
        }
        if (current.opfsName && navigator.storage?.getDirectory) {
          const rootDir = await navigator.storage.getDirectory();
          await rootDir.removeEntry(current.opfsName).catch(() => {});
        }
      } catch {
        // ignore cleanup error
      }
      current.writeBatch = null;
      current.writeBatchLen = 0;
      current.chunks = null;
    }

    async _failReceive(state, message) {
      if (!state || state.cancelled) return;
      state.cancelled = true;
      state.active = false;
      await this._cleanupCurrentRecvWriter();
      this.recvState = null;
      await U.releaseWakeLock();
      this._emit('onTransferFailed', { role: 'receiver', message });
    }

    _handleTransportFailure(message) {
      const hadActive = Boolean(this.sendState?.active || this.recvState?.active);
      if (this.sendState) {
        this.sendState.cancelled = true;
        this.sendState.active = false;
        if (this.sendState.pauseResolver) this.sendState.pauseResolver();
        if (this.sendState.inFlightResolver) this.sendState.inFlightResolver();
        if (this.sendState.ackWaiter) this.sendState.ackWaiter.reject(new Error(message));
        this.sendState = null;
      }
      if (this.recvState) {
        this.recvState.cancelled = true;
        this.recvState.active = false;
        this._cleanupCurrentRecvWriter();
        this.recvState = null;
      }
      U.releaseWakeLock();
      if (hadActive) {
        this._emit('onTransferFailed', { role: this.role, message });
      } else {
        this._emit('onError', { code: 'connection_failed', message });
      }
    }

    _emitProgress(role, state, currentItem, force) {
      const now = performance.now();
      if (!force && now - state.lastUiUpdate < PROGRESS_THROTTLE_MS) return;
      state.lastUiUpdate = now;

      const buffered = role === 'sender' ? Math.max(0, this.dc?.bufferedAmount || 0) : 0;
      const rawTransferred = role === 'sender' ? state.sentBytes : state.receivedBytes;
      // On sender, reflect bytes actually delivered (receiver PROGRESS_ACK when available,
      // otherwise bytes drained out of the local SCTP send buffer) — never fake buffered jumps.
      const wireSent = role === 'sender' ? Math.max(0, rawTransferred - Math.min(rawTransferred, buffered)) : rawTransferred;
      const transferred =
        role === 'sender' && state.remoteAckActive
          ? Math.min(state.totalBytes, Math.max(0, state.remoteAckBytes))
          : wireSent;

      const dt = (now - state.lastSampleTime) / 1000;
      if (dt >= 0.25) {
        const instantSpeed = Math.max(0, (transferred - state.lastSampleBytes) / dt);
        state.emaSpeed = state.emaSpeed === 0 ? instantSpeed : state.emaSpeed * 0.65 + instantSpeed * 0.35;
        state.lastSampleTime = now;
        state.lastSampleBytes = transferred;
        // Dynamically adapt SCTP buffer size to real link speed and RTT (prevents mobile bufferbloat)
        this._applyBufferThresholds(this.lastRoute.type, state.emaSpeed, this.lastRoute?.rttMs ?? null);
      }

      const speed = state.paused ? 0 : state.emaSpeed;
      const remainingBytes = Math.max(0, state.totalBytes - transferred);
      const etaSec = speed > 1024 ? remainingBytes / speed : null;
      const overallPct = state.totalBytes > 0 ? Math.min(100, (transferred / state.totalBytes) * 100) : 100;

      const senderFileDone = (f) => {
        if (f.status === 'done') return f.size;
        if (state.remoteAckActive) {
          return Math.min(f.size, state.remoteAckFileBytes[f.index] || 0);
        }
        if (currentItem && f.index === currentItem.index) {
          return Math.max(0, f.sentBytes - Math.min(f.sentBytes, buffered));
        }
        return f.sentBytes;
      };

      this._emit('onTransferProgress', {
        role,
        transferId: state.transferId,
        transferredBytes: transferred,
        totalBytes: state.totalBytes,
        overallPct,
        speedBps: speed,
        etaSec,
        paused: Boolean(state.paused),
        bufferedBytes: buffered,
        currentFile: currentItem
          ? {
              id: currentItem.id,
              index: currentItem.index,
              name: currentItem.name,
              size: currentItem.size,
              doneBytes: role === 'sender' ? senderFileDone(currentItem) : currentItem.receivedBytes,
              status: currentItem.status,
              verified: currentItem.verified,
            }
          : null,
        files: state.items.map((f) => ({
          id: f.id,
          index: f.index,
          name: f.name,
          size: f.size,
          doneBytes: role === 'sender' ? senderFileDone(f) : f.receivedBytes,
          status: f.status,
          verified: f.verified,
        })),
      });
    }

    async clearTempFiles() {
      if (!this.opfsTempFiles.length || !navigator.storage?.getDirectory) return;
      try {
        const rootDir = await navigator.storage.getDirectory();
        for (const name of this.opfsTempFiles.splice(0)) {
          await rootDir.removeEntry(name).catch(() => {});
        }
      } catch {
        // ignore
      }
    }

    _teardownPeerOnly() {
      this._clearConnectTimers();
      if (this._offerFallbackTimer) {
        clearTimeout(this._offerFallbackTimer);
        this._offerFallbackTimer = null;
      }
      this.localIceCandidates = [];
      this._negotiatingOffer = false;
      this._stopKeepalive();
      this.channelReady = false;
      if (this.dc) {
        try {
          this.dc.onopen = null;
          this.dc.onclose = null;
          this.dc.onmessage = null;
          this.dc.onerror = null;
          this.dc.close();
        } catch {
          // ignore
        }
        this.dc = null;
      }
      if (this.pc) {
        try {
          this.pc.onicecandidate = null;
          this.pc.onconnectionstatechange = null;
          this.pc.oniceconnectionstatechange = null;
          this.pc.ondatachannel = null;
          this.pc.close();
        } catch {
          // ignore
        }
        this.pc = null;
      }
    }

    destroy() {
      this.destroyed = true;
      this.socket.off('rtc:offer', this._boundOnOffer);
      this.socket.off('rtc:answer', this._boundOnAnswer);
      this.socket.off('rtc:ice-candidate', this._boundOnIce);
      this.socket.off('rtc:request-offer', this._boundOnRequestOffer);
      if (this.sendState) {
        this.sendState.cancelled = true;
        if (this.sendState.pauseResolver) this.sendState.pauseResolver();
        if (this.sendState.inFlightResolver) this.sendState.inFlightResolver();
        if (this.sendState.ackWaiter) this.sendState.ackWaiter.reject(new Error('Session closed.'));
        this.sendState = null;
      }
      if (this.recvState) {
        this.recvState.cancelled = true;
        this._cleanupCurrentRecvWriter();
        this.recvState = null;
      }
      this.pendingIncomingOffer = null;
      if (this.hashWorker) {
        this.hashWorker.destroy();
        this.hashWorker = null;
      }
      this._teardownPeerOnly();
      U.releaseWakeLock();
    }
  }

  root.FileFlowTransferEngine = FileFlowTransferEngine;
})(window);
