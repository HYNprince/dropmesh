# DropMesh v0.9 — unified beta

Live frontend: https://dropmesh-hyn9.vercel.app. Existing signaling service: wss://dropmesh-signal.onrender.com/signal. Both hosts use main.

## Available in this code
- Room codes and QR pairing; 8-character expiring codes on protocol 2, legacy 12-character input supported.
- Direct manual pairing (exchange invitation and response through a trusted channel, five-minute expiry, STUN only), independent of Render signaling.
- Multiple file selection, folder contents, original bytes, integrity verification, bounded temporary storage, ZIP export, pause and retry unfinished files, local transfer history.
- Personal device space for selected files on an online host, reusable secret key, optional remembered device proof, remote photo previews.
- Local encrypted gallery, manual encrypted backup and restore, bulk saving supported received media.
- DropClean scans selected content and removes duplicate selections only; DropShield optional JPEG segment cleaning; DropPulse ICE statistics; consent-based camera and screen sharing; experimental DropTap.
- PWA shell caching. No offline transfers.

## Limits
No always-online hosted gallery, background phone backup, simultaneous multi-peer broadcast, guaranteed cross-network relay or persistent byte-level resume. These are not offered as functioning features. Host access requires its tab online, browser permissions and connectivity. Large-file and mobile compatibility are experimental; transfer target limits remain 100 files, 5 GiB/file, 10 GiB/batch and depend on browser storage. ZIP maximum is 2 GiB or 150 MiB in memory-only browsers. Gallery supports 25 MiB/item and 150 MiB total. Repeated bulk gallery saves can create duplicate records. No malware scanning, complete metadata sanitization or professional security audit. Do not use sensitive files. Deployment and real-device checks remain necessary.

## Development
Node 22.16+, npm ci, npm run signal, npm run dev, npm test. See DEPLOY.md for existing service configuration. Production builds require existing VITE_SIGNAL_URL, no credentials in VITE_ variables.

### In-app QR reader
Scan an existing DropMesh pairing QR with your camera or choose an image/screenshot. jsQR is bundled locally, so camera images are not sent to a third-party service. Supports both production origins and the current page origin, accepts 8/12-character room codes, never opens arbitrary URLs, and requires explicit Join. Camera stops on scan, dismiss or backgrounding. Device permission and camera testing are still required.

The decorative device radar has been removed; device naming and experimental DropTap controls are located in the connection panel. DropMesh does not automatically discover nearby devices. Use QR, room codes or direct manual pairing instead.

## Optional cloud gallery (setup required)
Username + generated secret, client-encrypted original files, cloud view/download/delete and exit. A separate local vault remains available. Cloud feature is disabled until the dedicated Supabase project and Vercel configuration are set up. See CLOUD_GALLERY_SETUP.md. No hosted storage is provisioned yet.

Cloud project provisioned; production uses Supabase Edge Function registration. Live upload/delete and cross-device isolation still need end-to-end verification.

Gallery UI v1.0: Create ID is the primary action, Open existing ID is the second option. All cloud uploads use the configured private Supabase storage. The old local vault remains under Advanced to preserve previously saved data. Use non-sensitive test media until end-to-end verification is complete.

Dedicated photo-only and video-only multi-select pickers in Cloud Gallery and Transfers. The main transfer drop zone opens the photo picker; Any files still supports documents. Native chooser appearance depends on the OS/browser. Cloud storage encryption and limits are unchanged.
