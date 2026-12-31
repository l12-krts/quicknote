// Talking to a sync server (server/src/api.rs) over fetch. Errors come back
// as SyncError with a `kind` the app can act on: network (offline, server
// down), auth (wrong key), rate_limited, conflict (409, with the server's
// current record), not_found, too_large, bad_request, server, protocol,
// aborted (stopped by this side).
import { sha256Hex } from './hash.js';

const REQUEST_MS = 30000;
// A download that goes silent for this long has lost its connection.
const IDLE_MS = 30000;
// An upload may take as long as its size needs on a slow line (bytes/ms).
const SLOWEST_UPLOAD = 16;
export const LONG_POLL_SECS = 25;

// A web view opens at most six connections to one server. Requests take
// turns in four of them, and a request's time only counts from its turn, so
// large files never make a small note time out; the other two are left to
// long-polls (manager.js).
const LANES = 4;
const lanes = new Map(); // base URL -> { free, waiting: [resolve] }

async function takeTurn(base) {
  let lane = lanes.get(base);
  if (!lane) lanes.set(base, (lane = { free: LANES, waiting: [] }));
  if (lane.free > 0) lane.free -= 1;
  else await new Promise((resolve) => lane.waiting.push(resolve));
  return () => {
    const next = lane.waiting.shift();
    if (next) next();
    else lane.free += 1;
  };
}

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
  // An answer the sync server didn't write comes from what's in front of it
  // (a tunnel whose server is down, a login page): nothing is said about the
  // vault or the key, so it's worth trying again.
  const ours = typeof body?.error === 'string' && typeof body?.message === 'string';
  const message = ours ? body.message : `The server answered ${response.status}`;
  const extra = { status: response.status, code: body?.error };
  if (!ours && [404, 408, 409, 429].includes(response.status)) return new SyncError('server', message, extra);
  switch (response.status) {
    case 408: return new SyncError('network', message, extra);
    case 401: return new SyncError('auth', 'Wrong access key', extra);
    case 409: return new SyncError('conflict', message, { ...extra, current: body?.current ?? null });
    case 404: return new SyncError('not_found', message, extra);
    case 413: return new SyncError('too_large', message, extra);
    case 429: return new SyncError('rate_limited', 'Too many wrong keys; the server is waiting a few minutes', { ...extra, retryAfter: Number(response.headers.get('retry-after')) || 60 });
    case 400: return new SyncError('bad_request', message, extra);
    default: return new SyncError(response.status >= 500 ? 'server' : 'protocol', message, extra);
  }
}

// A response's bytes, telling `alive` whenever some arrive.
async function readBytes(response, alive) {
  if (!response.body?.getReader) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    alive();
    chunks.push(value);
    size += value.length;
  }
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

export function createClient({ url, key, fetch: fetchImpl = globalThis.fetch.bind(globalThis) }) {
  const base = normalizeServerUrl(url);

  async function request(path, options = {}) {
    const release = options.poll ? null : await takeTurn(base);
    try {
      if (options.signal?.aborted) throw new SyncError('aborted', 'Stopped');
      return await send(path, options);
    } finally {
      release?.();
    }
  }

  // The timeout covers the whole answer, not only its first bytes: a
  // connection that dies in the middle would otherwise hang the sync. A raw
  // one (a file) may take long, as long as something keeps coming.
  async function send(path, { method = 'GET', body, timeout = REQUEST_MS, signal, auth = true, raw = false }) {
    const controller = new AbortController();
    const expire = () => controller.abort(new SyncError('network', 'The server took too long to answer'));
    let timer = setTimeout(expire, timeout);
    const onAbort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const failure = (error) => {
      if (signal?.aborted) return new SyncError('aborted', 'Stopped');
      if (error instanceof SyncError) return error;
      if (controller.signal.reason instanceof SyncError) return controller.signal.reason;
      return new SyncError('network', 'Can’t reach the server');
    };
    try {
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
        throw failure(error);
      }
      if (!response.ok) throw await readError(response);
      if (raw) {
        try {
          return await readBytes(response, () => {
            clearTimeout(timer);
            timer = setTimeout(expire, IDLE_MS);
          });
        } catch (error) {
          throw failure(error);
        }
      }
      let text;
      try {
        text = await response.text();
      } catch (error) {
        throw failure(error);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new SyncError('protocol', 'That doesn’t look like a Quicknote sync server');
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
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

    // The API of one vault on the server. `signal` stops all its requests.
    vault(id, device, { signal: stop } = {}) {
      const vault = `/v1/vaults/${enc(id)}`;
      const who = `&device=${enc(device.id)}&name=${enc(device.name || '')}`;
      return {
        // What changed after `since` (in the history `epoch` names).
        changes: (since, { epoch = null, wait = 0, signal = stop } = {}) => request(
          `${vault}/changes?since=${since}&wait=${wait}${epoch ? `&epoch=${enc(epoch)}` : ''}`,
          { signal, timeout: REQUEST_MS + wait * 1000, poll: wait > 0 }
        ),
        // A blob's bytes, checked against their hash.
        async blob(hash, { signal = stop } = {}) {
          const bytes = await request(`/v1/blobs/${enc(hash)}`, { raw: true, signal });
          if ((await sha256Hex(bytes)) !== hash) throw new SyncError('protocol', 'Downloaded content doesn’t match its hash');
          return bytes;
        },
        // Write a file over the server's rev `base`. With `reuse`, no bytes
        // are sent: the server already has this content. With `from`
        // ({ path, rev }) that file is renamed: gone in the same step.
        put: (path, base, { bytes, hash, mtime = 0, reuse = false, from = null }) => request(
          `${vault}/files?path=${enc(path)}&base=${base}&hash=${hash}&mtime=${Math.max(0, Math.round(mtime))}${reuse ? '&reuse=1' : ''}${from ? `&from=${enc(from.path)}&fromBase=${from.rev}` : ''}${who}`,
          { method: 'PUT', body: reuse ? new Uint8Array(0) : bytes, timeout: REQUEST_MS + (reuse ? 0 : bytes.length / SLOWEST_UPLOAD), signal: stop }
        ),
        del: (path, base) => request(`${vault}/files?path=${enc(path)}&base=${base}${who}`, { method: 'DELETE', signal: stop }),
        // What a path held after `since`: [{ rev, hash, … }], oldest first.
        versions: async (path, since = 0) => (await request(`${vault}/versions?path=${enc(path)}&since=${since}`, { signal: stop })).versions || []
      };
    }
  };
}
