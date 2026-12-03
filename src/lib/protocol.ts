export const MEMORY_FILE_LIMIT = 100 * 1024 * 1024;
export const MEMORY_SESSION_LIMIT = 200 * 1024 * 1024;
export const MAX_FILE = 5 * 1024 * 1024 * 1024;
export const BLOCK_SIZE = 4 * 1024 * 1024;
export const MAX_BATCH_FILES = 100;
export const MAX_BATCH_BYTES = 10 * 1024 * 1024 * 1024;
export const CHUNK_SIZE = 16 * 1024;
export const MAX_BUFFERED = 256 * 1024;
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_LENGTH = 8;
export const LEGACY_ROOM_LENGTH = 12;
export type FileMeta = { type: 'meta'; id: string; name: string; size: number; mime: string; sha256: string; hashMode?: 'sha256-blocks-v1'; storageMode?: 'disk-blocks-v1' };

export function isValidCode(value: string): boolean {
  return (value.length === ROOM_LENGTH || value.length === LEGACY_ROOM_LENGTH) && [...value].every(char => ROOM_ALPHABET.includes(char));
}
export function parseMeta(value: unknown): FileMeta | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  if (obj.type !== 'meta' || typeof obj.id !== 'string' || !/^[a-f0-9]{32}$/.test(obj.id)) return null;
  if (typeof obj.name !== 'string' || !obj.name.trim() || obj.name.length > 160 || /[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(obj.name)) return null;
  if (typeof obj.size !== 'number' || !Number.isSafeInteger(obj.size) || obj.size < 0 || obj.size > MAX_FILE) return null;
  if (typeof obj.mime !== 'string' || obj.mime.length > 120) return null;
  if (typeof obj.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(obj.sha256)) return null;
  if (obj.size > MEMORY_FILE_LIMIT ? obj.hashMode !== 'sha256-blocks-v1' : obj.hashMode !== undefined) return null;
  if (obj.storageMode !== undefined && obj.storageMode !== 'disk-blocks-v1') return null;
  if (obj.storageMode && obj.size === 0) return null;
  return obj as FileMeta;
}
export function pairingUrl(pageUrl: string, room: string): string {
  if (!isValidCode(room)) throw new Error('Invalid room code');
  const url = new URL(pageUrl);
  url.search = '';
  url.hash = new URLSearchParams({ pair: room }).toString();
  return url.toString();
}
export function codeFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const code = params.get('pair');
  return code && isValidCode(code) ? code : null;
}
export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 160).replace(/^_+$/, '') || 'unnamed-file';
}
export function humanSize(bytes: number): string {
  return bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(2)} GiB` : bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}
export async function sha256Hex(data: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('SHA-256 requires a secure browser context (HTTPS or localhost).');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await data.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Verify sender-advertised size and SHA-256 against received bytes before exposing a download. */
export async function verifyReceivedParts(parts: BlobPart[], meta: FileMeta): Promise<Blob> {
  const blob = new Blob(parts, { type: meta.mime || 'application/octet-stream' });
  if (blob.size !== meta.size) throw new Error('File size mismatch; rejected incomplete or extra data.');
  const actual = await sha256Hex(blob);
  if (actual !== meta.sha256) throw new Error('SHA-256 mismatch; corrupted file rejected.');
  return blob;
}

/** The single-file cap still applies; a batch is also bounded in count and aggregate bytes. */
export function validateFileSelection(files: ReadonlyArray<{ size: number }>): string | null {
  if (files.length === 0) return 'Choose at least one file.';
  if (files.length > MAX_BATCH_FILES) return `Select at most ${MAX_BATCH_FILES} files per batch.`;
  let total = 0;
  for (const file of files) {
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE) {
      return 'Each file must be no larger than 5 GiB.';
    }
    total += file.size;
    if (total > MAX_BATCH_BYTES) return 'Total batch size must be 10 GiB or less.';
  }
  return null;
}

/** SHA-256 of the ordered, fixed-size SHA-256 block digests. Not a conventional whole-file SHA-256. */
export async function blockDigest(data: Blob): Promise<string> {
  const hashes = new Uint8Array(Math.ceil(data.size / BLOCK_SIZE) * 32);
  for (let i = 0; i < data.size; i += BLOCK_SIZE) {
    const digest = await crypto.subtle.digest('SHA-256', await data.slice(i, i + BLOCK_SIZE).arrayBuffer());
    hashes.set(new Uint8Array(digest), (i / BLOCK_SIZE) * 32);
  }
  const result = await crypto.subtle.digest('SHA-256', hashes);
  return [...new Uint8Array(result)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function fileDigest(data: Blob): Promise<string> {
  return data.size > MEMORY_FILE_LIMIT ? blockDigest(data) : sha256Hex(data);
}

/** Append without dropping earlier selections; name/size/time are not proof of duplicate content. */
export function appendSelection<T extends {size:number}>(previous:readonly T[],added:readonly T[]):{files:T[];error:string|null}{const files=[...previous,...added];const error=validateFileSelection(files);return {files:error?[...previous]:files,error};}

/** Only accept DropMesh room codes or trusted DropMesh invite URLs, never navigate to QR contents. */
export function codeFromScannedQr(raw:string,currentOrigin:string):string|null {
 const text=raw.trim();if(text.length>2048)return null;
 if(isValidCode(text.toUpperCase()))return text.toUpperCase();
 try{const url=new URL(text);const origins=new Set([currentOrigin,'https://dropmesh-hyn9.vercel.app','https://dropmesh-eight.vercel.app']);if(!origins.has(url.origin)||url.username||url.password||url.pathname!=='/'||url.search)return null;const params=new URLSearchParams(url.hash.slice(1));if([...params.keys()].length!==1)return null;return codeFromHash(url.hash);}catch{return null;}
}
