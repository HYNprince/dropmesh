> **Branding:** This v0.4 branch uses **dropmess** as the public-facing name. The GitHub repository and internal package still say `dropmesh` to preserve build and protocol compatibility until a separate rename is approved.

# dropmess v0.4 — Multi-file prototype (feature branch)

A playful but functional browser-to-browser file-transfer MVP. **v0.3 redesigns the interface only**: room pairing, QR joins, direct WebRTC file transfer, receiver approval, and SHA-256 integrity verification are inherited from the working v0.2 code. The v0.4 feature branch adds multi-file selection and a sequential per-file approval and verification queue. It does **not** add resume, TURN relays, authenticated identity, or a public deployment.

## What's new in the interface

- Comic-pop visual system: cream paper, cobalt/purple typography, pink/lime/cyan panels, bold borders, offset shadows, halftone details and a CSS device illustration.
- Responsive landing page with clear transfer-flow hierarchy and playful (but functional) controls.
- QR enlargement modal (Escape key closes it); pairing-link and room-code copy feedback.
- Drag-over feedback; clearer receiving-consent UI; checksum and file-download success presentation.
- More explicit connection states, a small explanation of security limitations, and keyboard-focus styles.
- All decorative visuals are CSS/React; no external illustration assets required. Web fonts load from Google Fonts with system-font fallbacks.

## Public deployment

See [DEPLOY.md](DEPLOY.md) for the Mac security checks, GitHub push, Render WebSocket server setup, Vercel frontend setup, and cross-network phone test. This package has **not** been deployed yet.

## Requirements

Node.js 22.16+ and npm, a modern browser, and a secure context for Web Crypto (localhost or HTTPS). For testing on one Mac, use two browser tabs on the **same Mac**. The v0.3 frontend points to `ws://localhost:8787/signal` by default.

## Run on your Mac

**Stop the old v0.2 servers** with `Control + C` in both running Terminal windows, then extract this archive to `~/Downloads/dropmesh-v0.3`.

Terminal 1:

```bash
cd ~/Downloads/dropmesh-v0.3
npm install
cp .env.example .env
npm run signal
```

Terminal 2:

```bash
cd ~/Downloads/dropmesh-v0.3
npm run dev
```

Visit `http://localhost:5173` in Brave or Chrome. Open a second tab, create a room in the first, join via the code in the second, send a small non-sensitive file, accept it, verify the download. The page will not work by double-clicking `index.html`.

**Alternatively, if you wish to retain the v0.2 installation and its `node_modules`:** extract the separate `dropmesh-v0.3-ui-patch.zip` into your existing `dropmesh-v0.2` folder, replacing `src/main.tsx`, `src/style.css`, `index.html`, and `package.json`, then restart `npm run signal` and `npm run dev` as before. You do not need new dependencies for this UI update.

## Verification

- `npm run test:native`: protocol tests, works without installed dependencies.
- `npm run test:unit`, `npm run test:server`, `npm run build`: require dependencies.
- `npm audit`: dependency audit. The previous v0.2 Mac installation reported 6 vulnerabilities; this UI-only release does **not** resolve those automatically. Review transitive dependency advisories before public deployment. Avoid running `npm audit fix --force` blindly.

## Security and limitations

Room codes are **bearer secrets**, not peer identity verification. SHA-256 detects corruption relative to the digest advertised by the sender but **does not** guarantee that the sender is trustworthy or that the file is malware-free. The WebRTC data channel uses encrypted transport; QR links use a URL fragment to avoid placing the pairing code in URL query parameters. The signaling server never intentionally receives file payloads. Transfer size is capped at 100 MiB; the receiver buffers a full file in memory. TURN relay, cross-network reliability, browser E2E tests, and a security audit are still missing. **Do not use with sensitive files.**

Testing a real phone requires the app at a publicly trusted **HTTPS** address and signaling at **WSS** (and may need a TURN relay); scanning a `localhost` QR from a phone will not reach the Mac's localhost. A Vite LAN link is not usually a secure context for Web Crypto on a phone.

See `SECURITY.md` for release gating.

## Changes in v0.3.1 deployment candidate

- Explicit WSS signaling URL required by public build (no silent localhost fallback).
- Fail-fast production server origin allowlist checks and basic Vercel security headers.
- GitHub Actions switches to reproducible `npm ci` once the lockfile has been generated and committed on your Mac.
- Added production configuration example and preflight validation command.


## dropmess v0.4 multi-file queue

- Select or drag/drop up to **20 files**; maximum **100 MiB per file** and **200 MiB total per batch**.
- Files are offered one by one over the existing peer-to-peer WebRTC channel, following signaling and QR pairing.
- Each incoming file requires **individual receiver approval or rejection**.
- Each accepted file gets independent SHA-256 and size verification. The sender advances only after the receiver reports verification; a rejection skips that item, a checksum failure stops the batch.
- Each verified receiver-side file remains available as a separate download link until the pairing session is reset.
- No ZIP bundle, resume, multi-peer relay, encrypted identity verification, or streaming beyond the existing limits.
- **Manual smoke test:** run `npm run signal` and `npm run dev`, pair two tabs, select three harmless files including a zero-byte file, approve the first, reject the second, approve the third, verify the two downloadable files, then disconnect mid-transfer and confirm unfinished queue rows fail.
- Do not deploy this branch or claim production security until a live browser demonstration, updated dependency audit and independent validation have passed.

## v0.5 STRiDE engineering pilot (unreleased)

- Transfers up to 1 GiB per file and 2 GiB per selected batch, with a 20-file limit. The receiver still limits small in-memory files to 200 MiB per session. Larger files require a browser supporting origin-private writable file storage; they are written in bounded 4 MiB blocks, with an acknowledgement before the next block. Large-file integrity uses the SHA-256 digest of ordered SHA-256 block digests, NOT whole-file SHA-256. Small-file behavior is unchanged. Both peers must use this branch for the large-file protocol. Temporary disk files are cleaned up when a session is left normally; abrupt termination may leave orphan data in browser storage. Browser quotas, storage availability, mobile support and actual 1 GiB transfers remain to be validated. Do not use sensitive files or claim public release readiness.

- Professional dark workspace, native share-sheet invite with clipboard fallback, and browser-local encrypted media vault. Vault uses PBKDF2-SHA-256 (600,000 iterations), random salt, AES-GCM with random IVs and authenticated record IDs; filenames and MIME are encrypted along with media. 25 MiB/item, 150 MiB total. Not an online shared album; not audited; no key recovery. Lock removes decrypted previews from the UI. Browser/OS compromise, same-origin scripts and unlocked sessions are outside its security guarantee.

## AirDrop-inspired STRiDE prototype

- Adaptive light/dark UI and tappable **actually connected** peer card; no fake nearby devices. Tap to open the file picker. Room and QR pairing remain available.
- **DropTap experiment:** both users opt in to a 30-second motion-sensor window, then gently touch their phones. The server matches pulses within 1.8 seconds from the same transport IP (which may represent a proxy or shared network). Both must compare the six-digit challenge and confirm. This is a heuristic, not NFC, physical proximity proof or authenticated identity; use QR if it fails. No files are sent automatically. Test on actual iOS and Android hardware before claiming functionality.
- Text clipboard sharing is explicit, with receiver-controlled copying. Device names are user-chosen, not identity proof.
- Persistent cross-device gallery, trusted-device cryptographic keys, free cloud storage, TURN fallback and checkpoint resume are not implemented yet. No paid infrastructure provisioned.

## Fusion UI preview
Restores the original DropMesh hero, illustrations, typography and pastel neo-brutalist identity; integrates the real connected-device radar, experimental DropTap, multi-file queue, clipboard, local encrypted vault and adaptive dark styling. The gallery remains browser-local. No paid services added. Main is unchanged.

## v0.6 media workflow preview
- Append files across repeated picker openings and drag/drop; remove individual selections. Up to 100 files, 5 GiB per file, 10 GiB selected batch are protocol targets, not tested mobile capacity. Browser disk quotas apply. Small-file memory budget remains 200 MiB; download and remove temporary copies to reclaim it. Never delete originals based on receiver-reported receipts alone.
- Short room codes: new signaling server creates 8-character codes, five-minute waiting-room TTL, 15 join attempts/min/IP. Frontend also accepts legacy 12-character codes while the server is upgraded. Server upgrade is REQUIRED for new codes and DropTap. No change to long-term cryptographic key design.
- File requests, opt-in session-only auto-accept, within-batch content duplicate skipping, receiver-reported verification receipt, web app manifest. Browser install eligibility varies; no offline transfer support. Permanent cloud gallery, persisted trusted devices, cross-network TURN and checkpoint resume are still pending.

Compatible peers advertise disk-block receiving in their hello message; small files can use disk storage with ordinary SHA-256 verification and bounded block acknowledgements. Legacy receivers retain their memory cap. Photo/video-only picker and non-destructive image thumbnails added. This is an unvalidated browser capability pilot; if disk access fails, retry with a supported browser. No photo encoding or resizing occurs.

## Personal Device Space (prototype)
Generate a 256-bit permanent key and copy it before hosting. The rendezvous server receives a domain-separated SHA-256 identifier, never the raw key. Both peers authenticate using role-specific HMAC proofs bound to their WebRTC DTLS fingerprints before processing controls. Host explicitly selects up to 50 files for an in-memory catalog; guest can request one file through the existing verified transfer engine. Host must remain online and the updated signaling server is required. This is NOT cloud storage, a remotely exposed filesystem, a persistent trusted-device enrollment system or a security-audited protocol. Catalog is cleared when the host leaves. No paid services provisioned.

## DropCam
Separate peer-to-peer video connection negotiated over the already connected data channel. Sender requests camera sharing, receiver accepts, sender's browser prompts for camera permission. Video only; no audio/recording. Camera tracks stop on session end/unmount. ICE gathering is bounded; STUN-only connectivity, mobile permissions and actual video streaming require real-device validation.

## Transfer controls
Sender can pause and resume on the same connected channel. Sampled throughput and ETA are estimates. Retry unfinished files after reconnecting to the same recipient; completed/duplicate batch entries are excluded. An interrupted individual file restarts, not byte-level checkpoint resume. Retry list is held in memory only. No persistent network resume is claimed.

## v0.8 workflow tools
Download verified received files as a store-only ZIP (2 GiB with supported save picker; 150 MiB memory fallback), add folder contents as individual files, opt-in local history, ICE path and round-trip diagnostics, JPEG APP1/APP13 inspection/removal without pixel re-encoding (orientation may change; not a comprehensive sanitizer), and consent-based screen sharing with an explicit capture click. Permissions-Policy now permits same-origin camera and display capture only. Original media bytes remain untouched unless users opt into JPEG cleaning. Browser testing is required. Always-online cloud storage, persistent trust enrollment, true checkpoint resume, multi-peer rooms and deployed signaling remain pending.

Encrypted portable gallery backup: export the existing encrypted IndexedDB records as a bounded binary .dmva file and restore on an empty browser after authenticating every record with the original passphrase. Restore is atomic and does not overwrite existing vaults. This provides manual cross-device portability, not hosted online sync. History now persists only after explicit opt-in.

Personal device enrollment uses a non-extractable ECDSA P-256 private key stored per origin in IndexedDB, with signatures binding the space scope and ordered DTLS fingerprints. Explicit trust saves a fingerprint per space and enables future auto-accept after proof. This experimental protocol requires security and browser testing. Remote still-image previews are on demand, reduced JPEG previews of explicitly shared files; original downloads stay unchanged. Service worker caches only static app shell assets, not gallery contents or transferred files. Offline transfers are not supported.

## Existing signaling service compatibility
Keep the existing VITE_SIGNAL_URL in Vercel, scoped to production and preview; no new WebSocket URL is required. Frontend retries initial failed connections for up to 95 seconds (at most five attempts) to accommodate an unavailable or waking server, with cancellation. It accepts the legacy 12-character codes and new 8-character codes. Legacy server does not support DropTap or Personal Device Space; upgrade the same Render service in place to enable these features. Automatic retries do not replace or provision the backend, and do not guarantee connectivity.

## Unified production source
The v0.8 frontend, WebSocket protocol 2 server, security headers and tests are consolidated on `main`. Existing Vercel and Render settings are retained; frontend and server still have separate hosting responsibilities. Current limitations include no always-online cloud gallery, no multi-peer rooms, no byte-level checkpoint recovery and no TURN. Real-device testing and dependency security remediation remain required.
