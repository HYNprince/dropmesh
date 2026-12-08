// Public STUN endpoints; TURN credentials must be short-lived and fetched from a broker.
export const DEFAULT_ICE: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export function parseRelayConfig(value: unknown): RTCIceServer[] {
  if (!value || typeof value !== 'object') return [];
  const list = (value as {iceServers?: unknown}).iceServers;
  if (!Array.isArray(list)) return [];
  const result: RTCIceServer[] = [];
  for (const item of list.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const urls = (Array.isArray(item.urls) ? item.urls : [item.urls]).filter(
      (url: unknown): url is string => typeof url === 'string' && /^turns?:[^\s]{1,500}$/i.test(url)
    ).slice(0, 8);
    if (!urls.length || typeof item.username !== 'string' || !item.username ||
        typeof item.credential !== 'string' || !item.credential ||
        item.username.length > 1024 || item.credential.length > 4096) continue;
    result.push({ urls, username: item.username, credential: item.credential });
  }
  return result;
}

export async function loadIceServers(endpoint: string | undefined): Promise<RTCIceServer[]> {
  if (!endpoint) return [...DEFAULT_ICE];
  try {
    const url = new URL(endpoint, location.origin);
    if (url.protocol !== 'https:' || url.username || url.password) return [...DEFAULT_ICE];
    const response = await fetch(url, {
      credentials: url.origin === location.origin ? 'same-origin' : 'omit',
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return [...DEFAULT_ICE];
    return [...DEFAULT_ICE, ...parseRelayConfig(await response.json())];
  } catch { return [...DEFAULT_ICE]; }
}

/** Ensure local SDP is transmitted before trickle ICE, even if the browser fires ICE early. */
export function orderedLocalSignals<T>(send: (value: T) => void) {
  let published = false;
  const pending: T[] = [];
  return {
    candidate(value: T) { if (published) send(value); else pending.push(value); },
    description(value: T) {
      send(value);
      published = true;
      for (const item of pending.splice(0)) send(item);
    },
  };
}
