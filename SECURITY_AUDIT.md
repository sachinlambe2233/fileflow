# FileFlow — Security, Privacy, Bug & Quality Audit Report

- **Audit Date:** 2026-12-30
- **Repository:** `C:\Users\HP\Documents\fileflow` (`https://github.com/sachinlambe2233/fileflow`)
- **Commit Baseline Audited:** `8c652e8f464eb68afc307ff548fe64ef42bf3974` (plus built-in QR scanner / reconnect updates)
- **Overall Status:** **PASS WITH EXTERNAL DEPLOYMENT REQUIREMENTS** — All verified Critical/High/Medium/Low code issues identified during this audit are **fixed and re-tested** (`10/10` automated tests passing, `0` npm vulnerabilities). Production deployment still requires HTTPS/WSS termination, `PUBLIC_ORIGIN`, and TURN relay credentials.

---

## 1. Scope & Components Inspected

- **Backend:** `server/index.js`, `server/config.js`, `server/sessionStore.js`, `server/security.js`, `server/signaling.js`, `server/qr.js`
- **Frontend:** `public/index.html`, `public/js/app.js`, `public/js/ui.js`, `public/js/webrtc.js`, `public/js/protocol.js`, `public/js/sha256.js`, `public/js/zip.js`, `public/js/qr-scanner.js`, `public/js/utils.js`, `public/js/theme.js`, `public/js/background.js`, `public/css/*.css`
- **Configuration & Repository:** `.env.example`, `.gitignore`, `package.json`, `package-lock.json`, Git tracked files & full commit history (3 commits), `npm audit`
- **Automated Tests:** `tests/protocol.test.js`, `tests/server.test.js`

---

## 2. Executive Summary

| Severity | Found | Fixed | Unresolved |
| --- | :---: | :---: | :---: |
| **Critical** | 0 | 0 | 0 |
| **High** | 3 | 3 | 0 |
| **Medium** | 3 | 3 | 0 |
| **Low** | 3 | 3 | 0 |
| **Total** | **9** | **9** | **0** |

*Note: External deployment configurations (HTTPS/WSS, `PUBLIC_ORIGIN`, `TURN_SHARED_SECRET`) and physical-device testing remain documented under Remaining Risks / Required External Configuration.*

---

## 3. Detailed Findings & Fixes Applied

| ID | Severity | Area | Finding | Fix Applied |
| --- | --- | --- | --- | --- |
| **FF-01** | **High** | WebRTC / DoS / Integrity | `public/js/webrtc.js` did not verify binary `chunkSeq` order, did not stop receiving if `bytesReceived` exceeded declared `file.size` (OOM/crash risk from malicious/buggy peer), and lacked file-count / finite-size validation on `TRANSFER_OFFER`. | Added strict `chunkSeq === expectedSeq` check, hard cap aborting when `bytesReceived + chunk > item.size`, `MAX_FILES_PER_OFFER = 200`, `Number.isFinite` / `isSafeInteger` size validation, and rejection of nested offers during active receipt. |
| **FF-02** | **High** | Backend / Rate Limit Bypass | `server/security.js` `getClientIp()` trusted the `X-Forwarded-For` header even when `TRUST_PROXY=0`, enabling rate-limit bypass via header spoofing. | Updated `getClientIp(reqOrSocket, trustProxy)` to honor `X-Forwarded-For` **only** when `TRUST_PROXY=1`/`true`. Passed `effectiveConfig.trustProxy` to REST limiters and Socket.IO signaling. Verified by automated regression test (`429` returned despite spoofed `X-Forwarded-For`). |
| **FF-03** | **High** | Backend / Host Header Injection | `server/config.js` `resolvePublicOrigin(req)` built QR URLs using an unvalidated `Host` header when `PUBLIC_ORIGIN` was unset; `x-forwarded-proto` was also honored without checking `trustProxy`. | Added strict `Host` header syntax validation (`/^[a-zA-Z0-9.\-:\[\]]{1,253}$/`), gated `x-forwarded-proto` behind `this.trustProxy`, and enabled CSP `upgradeInsecureRequests` when TLS is active. |
| **FF-04** | **Medium** | Reconnection Security | `server/sessionStore.js` `issueReconnectToken()` could issue a reconnect token even while `session.peer.connected === true`. | Blocked `issueReconnectToken()` when the peer slot is already connected (`peer_still_connected`). Verified by automated test. |
| **FF-05** | **Medium** | WebRTC Integrity | `TRANSFER_COMPLETE` in `public/js/webrtc.js` emitted `onTransferComplete` without confirming every queued file achieved `status === 'done' && verified === true`. | Added strict verification check across all items before accepting completion; otherwise fails cleanly with integrity error. |
| **FF-06** | **Medium** | Frontend XSS Defense-in-Depth | Server-generated `qrSvg` markup was placed via `innerHTML` without a client-side structural guard; `sanitizeFilename()` did not strip trailing dots/spaces (Windows extension quirk). | Added `U.sanitizeSvgMarkup()` verifying `<svg>…</svg>` and rejecting `<script`, `<foreignObject`, `<iframe`, `on*=`, and `javascript:`. Added `.replace(/[. ]+$/, '')` to `sanitizeFilename()` on both server and client. |
| **FF-07** | **Medium** | Secret / Storage Hygiene (Reviewed) | Audited `localStorage`/`sessionStorage` usage and `Math.random()`. `localStorage` stores only UI theme (`dark`/`light`). `sessionStorage` stores temporary `peerToken` for active-tab reconnect only and is cleared on session end/expiry. `Math.random()` is used only for non-security visual particles and fallback DOM IDs. | No change needed beyond documenting storage scope clearly; CSPRNG `crypto.randomBytes` / `crypto.getRandomValues` used for all session/auth tokens. |
| **FF-08** | **Low** | Backend Memory / Churn DoS | `SessionStore.expiredIds` retained expired IDs for 30 minutes without a hard count cap. | Added `_recordExpiredId()` capping `expiredIds` at `10,000` entries (FIFO eviction of oldest IDs). |
| **FF-09** | **Low** | HTTP Headers & Error Leakage | Missing `Permissions-Policy` header; malformed JSON bodies fell through to Express's default HTML error handler. | Added `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()` and a safe JSON error handler returning clean `400` / `413` / `500` responses with zero stack traces or server paths. |

---

## 4. Secrets, Privacy & Repository Inspection

- **Dependency vulnerability scan (`npm audit`):** **`0` vulnerabilities** (`critical: 0`, `high: 0`, `moderate: 0`, `low: 0`, `info: 0`) across 131 dependencies (`125` prod, `7` dev).
- **Active `.env` / certificate files:** None present in workspace or tracked in Git.
- **Git history secret scan (3 commits):** No API keys, passwords, private keys, TURN secrets, or `.env` files found in any commit (`46f6ed9`, `a72bccc`, `8c652e8`).
  - *Note:* Git commit author metadata contains `lambesachin2233@gmail.com` (standard commit author field; not exposed inside frontend code).
- **`.gitignore`:** Properly excludes `node_modules/`, `.env`, `.env.local`, `.env.*.local`, `*.pem`, `*.key`, `*.crt`, `certs/`, `logs/`, `*.log`, IDE/OS metadata.
- **Privacy verification:**
  - Zero mandatory login/registration.
  - Zero server-side file storage or upload endpoints (`fs.writeFile` / `createWriteStream` absent from `server/`).
  - Zero third-party analytics/tracking scripts.
  - QR joining & reconnect tokens use URL hash fragments (`#t=` / `#r=`) scrubbed immediately via `history.replaceState` so tokens do not appear in HTTP access logs or `Referer` headers.
  - Offline-capable local serving of `socket.io.js` and `jsqr.js` (only optional Google Fonts stylesheet referenced externally, with local system fallbacks).

---

## 5. Tests Performed & Results

### Automated Checks (Executed & Passed)
- **JS syntax check (`node --check`):** Passed **18/18** JS files (`server/`, `public/js/`, `tests/`).
- **Test suite (`npm test`):** Passed **10/10** tests (`1.15s`):
  1. `StreamingSHA256` matches `node:crypto` across empty, small, irregular chunked, and >200 KB binary inputs.
  2. Binary chunk frame encode/decode round-trip.
  3. `clampChunkSize` respects min/max and peer `sctp.maxMessageSize`.
  4. `sanitizeFilename` blocks traversal, bidi overrides, control chars, reserved Windows names, trailing dots/spaces, and long names.
  5. `SessionStore` single-use `joinToken`, anti-replay, `peerToken` reconnect, and TTL expiry.
  6. `FileFlowZip` IEEE CRC-32 (`0xcbf43926` vector), valid STORE ZIP signatures, entry count, deduplicated filenames.
  7. `parseFileFlowQrPayload` accepts only valid FileFlow `/join` QR URLs and rejects arbitrary/Wi-Fi/`javascript:` QR codes.
  8. End-to-end REST API, CSP/security headers, SVG QR with `#t=`, Socket.IO pairing, direction broadcast, SDP relay isolation, host-only `session:get-reconnect-qr` (blocked while peer connected, succeeds after disconnect, restores direction, burns after use), `/vendor/jsqr.js` serving, and authenticated `DELETE`.
  9. Production Origin policy blocks cross-origin API calls (`403` vs `200`), `Permissions-Policy` header check, and malformed JSON clean `400` response (no stack trace).
  10. Rate limiter ignores spoofed `X-Forwarded-For` when `trustProxy: false` (`429` enforced).

### Live Browser QA (Previously Verified on `http://localhost:3000`)
- Dark/light theme rendering, SVG QR generation, manual code rotation (**Refresh QR**), `0` console errors, `0` failed requests.
- Two-tab pairing establishing real WebRTC `Direct P2P (LAN)` DataChannel, bidirectional role switching, **Auto-Receive Active** mode (no manual Accept/Approve click).
- Built-in QR scanner modal (`390×844` mobile layout, live camera stream/reticle/controls) and disconnect → **Reconnect QR** modal.
- Responsive layouts verified across `360×740`, `390×844`, `768×1024`, `1366×768`, and `1920×1080` (`0` horizontal overflow).
- Dynamic layered animated background (`#bgCanvas`, SVG ribbons, 3D shapes, `#sceneCursorGlow`) verified with `0` errors and `30 FPS` throttling during active transfers.

---

## 6. Remaining Risks & Untested Scenarios

1. **Physical mobile-device testing pending:** Optical QR scanning with real Android/iOS rear & front cameras, OS file-picker multi-file/large-file (`50–500 MB`) transfers, and automatic-download multi-file prompts must be tested on physical devices.
2. **Camera API requires HTTPS on non-localhost origins:** Plain `http://<lan-ip>:3000` blocks `getUserMedia` on mobile browsers; Google Lens / native camera or manual pairing code serves as fallback until TLS is enabled.
3. **STUN-only cross-network limitation:** Without a TURN relay server, connections across symmetric cellular NATs or strict corporate firewalls may fail.
4. **In-memory sessions:** Single-process RAM session storage is ideal for privacy (zero DB, instant wipe) but does not share session state across multiple horizontally scaled Node.js instances without sticky sessions or a shared ephemeral adapter.
5. **External font link:** `public/index.html` references `https://fonts.googleapis.com` for typography; if strict air-gapped zero-external-requests policy is required, self-host font files or remove the Google Fonts `<link>`.

---

## 7. Required External Configuration for Production

Set these in your production environment (never commit `.env`):

```env
NODE_ENV=production
PUBLIC_ORIGIN=https://fileflow.yourdomain.com
ALLOWED_ORIGINS=https://fileflow.yourdomain.com
TRUST_PROXY=1

# Strongly recommended: ephemeral coturn HMAC-SHA1 TURN credentials
TURN_URLS=turn:turn.yourdomain.com:3478?transport=udp,turns:turn.yourdomain.com:5349?transport=tcp
TURN_SHARED_SECRET=<generate-with-openssl-rand-base64-32>
TURN_CREDENTIAL_TTL_SECONDS=3600
```

Terminate **HTTPS/WSS** at a reverse proxy (Nginx/Caddy/managed platform) forwarding WebSocket upgrade headers and `X-Forwarded-Proto: https` to `http://127.0.0.1:3000`, and restrict firewall access so port `3000` is not directly exposed past the proxy.

---

## 8. Deployment Security Recommendations

- Run automated `npm audit --omit=dev` and `npm test` in CI before every release.
- Rotate `TURN_SHARED_SECRET` periodically and monitor TURN relay bandwidth quotas against abuse.
- Keep Node.js (LTS) and npm packages updated.
- Enforce HSTS at the TLS-terminating reverse proxy (`Strict-Transport-Security: max-age=31536000; includeSubDomains`).
- Set reverse-proxy request rate limits alongside FileFlow's built-in sliding-window limiter.
- Do not add file logging of request bodies, query strings, or headers containing cookies/tokens.
