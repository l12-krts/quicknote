// Talking to a sync server (server/src/api.rs) over fetch. Errors come back
// as SyncError with a `kind` the app can act on: network (offline, server
// down), auth (wrong key), rate_limited, conflict (409, with the server's
// current record), not_found, too_large, bad_request, server, protocol.
import { sha256Hex } from './hash.js';

const REQUEST_MS = 30000;
const TRANSFER_MS = 10 * 60 * 1000;
export const LONG_POLL_SECS = 25;

export class SyncError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'SyncError';
    this.kind = kind;
    Object.assign(this, extra);
  }
}

const isLocalHost = (host) => /^(localhost|127(\.\d+){3}|\[::1\]|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d+){2}|[^.]+\.local)$/i.test(host);

// The server address as the user typed it → a clean base URL, or throws.
// Without a scheme: http for this machine and private networks, else https.
export function normalizeServerUrl(input) {
  let text = String(input ?? '').trim();
  if (!text) throw new SyncError('bad_request', 'Enter the server’s address');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const host = text.split(/[/:]/)[0];
    text = `${isLocalHost(host) ? 'http' : 'https'}://${text}`;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new SyncError('bad_request', 'That isn’t a valid address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SyncError('bad_request', 'The address must start with http:// or https://');
  if (url.username || url.password) throw new SyncError('bad_request', 'Put the access key in its own field, not in the address');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

// Plain http to anywhere but this machine or a private network.
export function isUnencrypted(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' && !isLocalHost(parsed.hostname);
  } catch {
    return false;
  }
}

async function readError(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    // Not one of ours.
  }
  const message = typeof body?.message === 'string' ? body.message : `The server answered ${response.status}`;
  const extra = { status: response.status, code: body?.error };
  switch (response.status) {
    case 401: return new SyncError('auth', 'Wrong access key', extra);
    case 409: return new SyncError('conflict', message, { ...extra, current: body?.current ?? null });
    case 404: return new SyncError('not_found', message, extra);
    case 413: return new SyncError('too_large', message, extra);
    case 429: return new SyncError('rate_limited', 'Too many wrong keys; the server is waiting a few minutes', { ...extra, retryAfter: Number(response.headers.get('retry-after')) || 60 });
    case 400: return new SyncError('bad_request', message, extra);
    default: return new SyncError(response.status >= 500 ? 'server' : 'protocol', message, extra);
  }
}

export function createClient({ url, key, fetch: fetchImpl = globalThis.fetch.bind(globalThis) }) {
  const base = normalizeServerUrl(url);

  async function request(path, { method = 'GET', body, timeout = REQUEST_MS, signal, auth = true, raw = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new SyncError('network', 'The server took too long to answer')), timeout);
    const onAbort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    let response;
    try {
      const headers = {};
      if (auth) headers.authorization = `Bearer ${key}`;
      if (body !== undefined && !(body instanceof Uint8Array)) headers['content-type'] = 'application/json';
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error'
      });
    } catch (error) {
      if (signal?.aborted) throw new SyncError('aborted', 'Stopped');
      if (error instanceof SyncError) throw error;
      if (controller.signal.reason instanceof SyncError) throw controller.signal.reason;
      throw new SyncError('network', 'Can’t reach the server');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    if (!response.ok) throw await readError(response);
    if (raw) return new Uint8Array(await response.arrayBuffer());
    try {
      return await response.json();
    } catch {
      throw new SyncError('protocol', 'That doesn’t look like a Quicknote sync server');
    }
  }

  const enc = encodeURIComponent;

  return {
    url: base,

    // Is there a Quicknote sync server there (no key needed)?
    async health() {
      const body = await request('/v1/health', { auth: false });
      if (body?.service !== 'quicknote-sync') throw new SyncError('protocol', 'That doesn’t look like a Quicknote sync server');
      return body;
    },
    info: () => request('/v1/info'),
    async vaults() {
      return (await request('/v1/vaults')).vaults || [];
    },
    createVault: (name) => request('/v1/vaults', { method: 'POST', body: { name } }),

    // The API of one vault on the server.
    vault(id, device) {
      const who = `&device=${enc(device.id)}&name=${enc(device.name || '')}`;
      return {
        changes: (since, { wait = 0, signal } = {}) => request(
          `/v1/vaults/${enc(id)}/changes?since=${since}&wait=${wait}`,
          { signal, timeout: REQUEST_MS + wait * 1000 }
        ),
        // A blob's bytes, checked against their hash.
        async blob(hash, { signal } = {}) {
          const bytes = await request(`/v1/blobs/${enc(hash)}`, { raw: true, timeout: TRANSFER_MS, signal });
          if ((await sha256Hex(bytes)) !== hash) throw new SyncError('protocol', 'Downloaded content doesn’t match its hash');
          return bytes;
        },
        // Write a file over the server's rev `base`. With `reuse`, no bytes
        // are sent: the server already has this content (a rename).
        put: (path, base, { bytes, hash, mtime = 0, reuse = false }) => request(
          `/v1/vaults/${enc(id)}/files?path=${enc(path)}&base=${base}&hash=${hash}&mtime=${Math.max(0, Math.round(mtime))}${reuse ? '&reuse=1' : ''}${who}`,
          { method: 'PUT', body: reuse ? new Uint8Array(0) : bytes, timeout: TRANSFER_MS }
        ),
        del: (path, base) => request(`/v1/vaults/${enc(id)}/files?path=${enc(path)}&base=${base}${who}`, { method: 'DELETE' })
      };
    }
  };
}
