# FileFlow

FileFlow is a fast, secure, and user-friendly web-based file-sharing platform that enables instant file transfers between computers, laptops, and mobile devices across the same or different networks — without requiring user registration or login. Built for seamless, hassle-free sharing using WebRTC peer-to-peer technology.

---

## Key Features

- **Instant QR-Code Pairing** — Opens directly to a fresh, cryptographically random, single-use QR code generated locally (no external QR CDN).
- **Built-in Camera QR Scanner & Safe Reconnection** — Tap **Scan QR Code to Connect** on mobile/desktop to scan FileFlow QR codes directly in the browser (prefers native `BarcodeDetector`, falls back to bundled `jsQR`). Includes Start/Stop/Switch Camera (rear by default), strict FileFlow QR validation, and single-use **Reconnect QR** restoration after disconnects without creating duplicate sessions.
  *(Note: Mobile browsers require **HTTPS** or `localhost` for `getUserMedia` camera access. Over plain `http://<lan-ip>:3000`, use Google Lens / your phone's native camera app or the 6-character pairing code.)*
- **Manual Pairing Code Fallback** — 6-character unambiguous pairing code (`XXX-XXX`) and copyable joining URL when camera scanning is unavailable.
- **Bidirectional Transfers** — Choose **Mobile → PC** or **PC → Mobile** (or PC ↔ PC / Mobile ↔ Mobile); both devices transition automatically with clear Sender/Receiver labels.
- **Automatic Receiving & Downloading** — Once paired and a transfer direction is chosen, the receiver automatically enters **Auto-Receive Active** mode. Clicking **Send** starts streaming immediately without manual per-file approval, verifies SHA-256, and automatically initiates browser download (single file directly, 2–5 files staggered, >5 files auto-bundled as `.zip`), with duplicate-download protection and fallback **Download** / **Download All (.zip)** buttons. Direction authorization ensures only the active Sender can push files.
- **Real WebRTC DataChannel Streaming** — Direct peer-to-peer encrypted binary frames (no file data passes through the Node.js server).
- **High-Speed Chunking & Backpressure** — Configurable chunk sizes (`16 KB` / `64 KB` / `128 KB` / `256 KB`), `bufferedAmount` flow control, `File.slice()` streaming (never loads whole large files into RAM), and **OPFS disk-backed receiving** for files `≥ 20 MB` when supported by the browser.
- **Integrity Verification** — Streaming pure-JS **SHA-256** verification on both sender and receiver (works identically over HTTPS, `localhost`, and plain HTTP LAN Wi-Fi).
- **Pause, Resume & Cancel** — True protocol-level pause/resume and cancel with partial-file cleanup.
- **Modern 3D Glassmorphic UI** — Original visual identity with dark/light themes, subtle 3D tilt interactions, smooth throttled progress indicators, live speed & ETA, and full responsive layout for desktop, tablet, and mobile.
- **Security Hardening** — Single-use QR join tokens placed in the URL `#t=` hash fragment (never logged by HTTP servers or `Referer` headers), timing-safe token verification, automatic TTL expiry, sliding-window rate limiting, Helmet CSP headers, strict HTTP/WebSocket Origin validation, and filename sanitization against traversal/bidi/reserved names.

---

## Project Architecture

The repository is split into standalone deployable **`frontend/`** (Vercel) and **`backend/`** (Render) directories, while still supporting single-command local development from the root.

```text
fileflow/
├── frontend/                     # Deploy on Vercel (Root Directory: frontend)
│   ├── vercel.json               # Build config, SPA rewrites & security headers
│   ├── package.json              # Zero-dependency frontend build script
│   ├── build.js                  # Copies public/ -> dist/ & injects BACKEND_URL
│   └── public/
│       ├── index.html            # Responsive SPA entry (/ and /join)
│       ├── css/                  # Design tokens, base, background, scanner & screens CSS
│       ├── js/
│       │   ├── config.js         # Runtime API base URL (empty for same-origin local mode)
│       │   ├── sha256.js         # Streaming pure-JS SHA-256
│       │   ├── zip.js            # Zero-dependency STORE ZIP archiver
│       │   ├── protocol.js       # Binary frame & control message protocol
│       │   ├── utils.js          # Formatters, sanitizer, capabilities, Wake Lock
│       │   ├── theme.js          # Light/dark theme manager
│       │   ├── webrtc.js         # WebRTC DataChannel transfer engine
│       │   ├── qr-scanner.js     # Built-in camera QR scanner & payload validator
│       │   ├── ui.js             # Renderer for all screens
│       │   ├── background.js     # Ambient interactive 3D background
│       │   └── app.js            # Main state machine & Socket.IO client
│       └── vendor/
│           ├── jsqr.js           # Bundled jsQR fallback decoder
│           └── socket.io.min.js  # Bundled Socket.IO client
├── backend/                      # Deploy on Render (Root Directory: backend)
│   ├── .env.example              # Safe environment variable template (no real secrets)
│   ├── package.json              # Standalone server dependencies
│   └── server/
│       ├── index.js              # Express + Socket.IO server, REST API, optional HTTPS
│       ├── config.js             # Env config, LAN IP detection, STUN/TURN ICE builder
│       ├── sessionStore.js       # Ephemeral CSPRNG sessions, single-use tokens, TTL cleanup
│       ├── security.js           # Rate limiter, Origin check, CSP, sanitizers, validators
│       ├── signaling.js          # Authenticated room-isolated WebRTC signaling relay
│       └── qr.js                 # Local SVG QR code generator
├── tests/
│   ├── protocol.test.js          # SHA-256, framing, ZIP, QR, sanitizer & sessionStore tests
│   └── server.test.js            # End-to-end REST, Socket.IO, anti-replay & CORS tests
├── render.yaml                   # Render Blueprint (rootDir: backend)
├── package.json                  # Root scripts (start, dev, build:frontend, test)
└── .gitignore                    # Ignores node_modules, dist, .env, certs, logs
```

---

## Quick Start (Local Development)

### Prerequisites
- **Node.js** `>= 20` (tested on Node `v24.13.1`)
- **npm** `>= 10`

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment (Optional for Local Testing)
```bash
cp backend/.env.example backend/.env
```
*(On Windows PowerShell: `Copy-Item backend\.env.example backend\.env`)*

Leave `PUBLIC_ORIGIN` empty in development — FileFlow automatically detects your Wi-Fi/LAN IPv4 address so a phone on the same Wi-Fi scanning the QR code on `http://localhost:3000` is directed to `http://<your-lan-ip>:3000/join?...` instead of `localhost`.

### 3. Run the Server
From the repo root (serves both `frontend/public` and the backend API on port `3000`):
```bash
npm start
```
For auto-reload during development:
```bash
npm run dev
```
Open `http://localhost:3000` on your PC and scan the QR code with your phone (on the same Wi-Fi network).

### 4. Run Automated Tests & Frontend Build
```bash
npm test
npm run build:frontend
```

---

## Deployment (Vercel Frontend + Render Backend)

Production deployments **must** use HTTPS/WSS so browsers expose secure-context APIs (camera QR scanning, Clipboard, Wake Lock, OPFS, and WSS signaling).

### 1. Deploy Frontend on Vercel
1. Import this GitHub repository into **Vercel**.
2. Set **Root Directory** to `frontend` (Vercel automatically reads `frontend/vercel.json`).
3. Deploy to get your frontend URL, e.g. `https://your-app.vercel.app`.

### 2. Deploy Backend on Render
1. In **Render**, create a new **Web Service** (or Blueprint using `render.yaml`) connected to this GitHub repository.
2. Set **Root Directory** to `backend`, **Build Command** to `npm install`, **Start Command** to `npm start`, and **Health Check Path** to `/api/health`.
3. Add environment variables in Render:
   ```env
   NODE_ENV=production
   TRUST_PROXY=1
   PUBLIC_ORIGIN=https://your-app.vercel.app
   ALLOWED_ORIGINS=https://your-app.vercel.app
   ```
   *(Optional, recommended for 4G/5G & strict NATs: add `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` or `TURN_SHARED_SECRET` — see below.)*
4. Copy your Render backend URL, e.g. `https://your-api.onrender.com`.

### 3. Connect Frontend to Backend
1. In **Vercel → Project Settings → Environment Variables**, add:
   ```env
   BACKEND_URL=https://your-api.onrender.com
   ```
2. Click **Redeploy** in Vercel so `frontend/build.js` generates `dist/js/config.js` with your Render backend URL.
3. Verify `https://your-api.onrender.com/api/health` returns `{"status":"ok",...}` and open `https://your-app.vercel.app`.

> **Note:** On Render's free tier, the backend sleeps after 15 minutes of inactivity, so the first visit after sleep takes ~50 seconds to wake up.

---

## Cross-Network Transfers (STUN & TURN Relay Configuration)

WebRTC always attempts a **direct peer-to-peer** connection first:
1. **Same Wi-Fi / LAN** — Direct local host-to-host transfer (fastest, lowest latency).
2. **Different networks (open NAT)** — Direct internet P2P assisted by public STUN servers.
3. **Restrictive firewalls / symmetric mobile NATs (4G/5G/corporate Wi-Fi)** — **A TURN relay server is required.** Without TURN, cross-network connections cannot be guaranteed across all carrier NATs.

### Option A: Ephemeral HMAC-SHA1 Credentials with `coturn` (Recommended)
Configure `coturn` with `use-auth-secret`, then set in `backend/.env` (or Render Environment Variables):
```env
TURN_URLS=turn:turn.yourdomain.com:3478?transport=udp,turns:turn.yourdomain.com:5349?transport=tcp
TURN_SHARED_SECRET=<strong-random-secret>
TURN_CREDENTIAL_TTL_SECONDS=3600
```
FileFlow automatically generates short-lived per-session credentials and never sends `TURN_SHARED_SECRET` to clients.

### Option B: Static TURN Credentials (e.g., managed provider)
```env
TURN_URLS=turn:global.relay.example.com:3478?transport=udp
TURN_USERNAME=<username>
TURN_CREDENTIAL=<credential>
```

The active connection type (`Direct P2P (LAN)`, `Direct P2P (Internet)`, or `Relayed (TURN)`) and round-trip latency are displayed live once connected.

---

## Self-Hosted HTTPS / WSS (Optional)

### Behind a Reverse Proxy (Nginx / Caddy)
Set in `backend/.env`:
```env
NODE_ENV=production
PUBLIC_ORIGIN=https://fileflow.yourdomain.com
ALLOWED_ORIGINS=https://fileflow.yourdomain.com
TRUST_PROXY=1
```
Terminate TLS at your reverse proxy and forward WebSocket upgrade headers (`Upgrade`, `Connection: upgrade`, `X-Forwarded-Proto: https`) to `http://127.0.0.1:3000`.

### Direct Local TLS Certificates (Optional)
```env
TLS_CERT_PATH=./certs/localhost.pem
TLS_KEY_PATH=./certs/localhost-key.pem
```

---

## Browser Limitations & Performance Notes

- **Actual transfer speed** depends on Wi-Fi/network quality, device CPU/storage speed, and whether traffic flows directly (LAN/STUN) or via a TURN relay. No fixed speed is guaranteed.
- **Large files:** Sender uses `File.slice()` streaming so large files are never loaded into RAM. Receiver streams files `≥ 20 MB` into browser-managed **OPFS** when available (requires a secure context — HTTPS or `localhost`); otherwise falls back to in-memory `Blob` chunks, which are constrained by available device RAM.
- **Mobile backgrounding:** Keep the FileFlow browser tab visible during large transfers. FileFlow requests the Screen Wake Lock API (best-effort) where supported.
- **No permanent server storage:** Zero user files are stored or buffered on the server. Session metadata lives only in RAM and is wiped immediately on expiry or disconnect.

---

## Security Summary

| Control | Implementation |
| --- | --- |
| **Transport encryption** | WebRTC DTLS/SRTP encryption + HTTPS/WSS in production |
| **QR token protection** | 192-bit CSPRNG token passed in URL `#t=` hash fragment (scrubbed on load) |
| **Single-use pairing** | QR `joinToken` & manual `pairingCode` are burned upon first successful join |
| **Replay & hijack defense** | Issued `peerToken` exclusively for reconnect; timing-safe comparisons |
| **Abuse protection** | Per-IP sliding-window rate limits on REST & WebSocket signaling |
| **Origin security** | Strict HTTP/WebSocket Origin checks + Helmet / Vercel CSP headers |
| **Filename safety** | Strips path traversal, control chars, Unicode bidi overrides, Windows reserved names |
| **File integrity** | Streaming SHA-256 checksum compared end-to-end before marking files verified |

*Note: No networked application is "100% unhackable." Always deploy behind HTTPS/WSS, keep Node.js and dependencies updated, rotate TURN secrets regularly, and only accept transfers you expect.*

---

## Manual Testing Checklist

1. **QR Generation & Expiry:** Open `http://localhost:3000` on PC; confirm SVG QR code, 6-char code, and live countdown render. Click **Refresh QR** and verify a new code appears.
2. **Mobile Pairing (Same Wi-Fi):** Scan the QR code with an Android/iOS camera or Google Lens (ensure Windows Firewall allows inbound port `3000`). Confirm both screens move to **Connected** → **Select Transfer Direction**.
3. **Mobile → PC & PC → Mobile:** Test both directions with single images and multiple mixed files (PDF, ZIP, video, code), and confirm **Auto-Receive Active** streams and downloads files automatically after clicking **Send**.
4. **Pause / Resume / Cancel:** Pause mid-transfer, verify speed drops to `Paused`, resume to completion, then test cancelling a transfer.
5. **SHA-256 Verification:** Confirm completed files show **SHA-256 Verified** and match local checksums (`Get-FileHash <file> -Algorithm SHA256` on PowerShell).
6. **Large File:** Test a `50–200 MB` file on HTTPS/`localhost` (OPFS disk streaming) and verify memory stays stable.
7. **Responsive & Theme Check:** Resize to mobile/tablet/desktop widths and toggle dark/light themes.
