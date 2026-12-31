// Requests from the web app to the server it came from (server/src/web.rs).
// The page usually sits behind a login (a reverse proxy, umbrelOS): once that
// has run out the login answers instead, with a redirect or a page of its own.

export class WebError extends Error {
  constructor(message, code, { status = 0, body = null } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.body = body;
  }
}

const GATEWAY = new Set([502, 503, 504]);

// `onState` hears 'ok', 'offline' or 'signedOut' whenever that changes.
export function createApi({ base = '', fetch: send = (...args) => globalThis.fetch(...args), onState = () => {} } = {}) {
  let state = 'ok';
  const setState = (next) => {
    if (next === state) return;
    state = next;
    onState(next);
  };
  const offline = () => {
    setState('offline');
    return new WebError('Can’t reach the server', 'offline');
  };
  const signedOut = () => {
    setState('signedOut');
    return new WebError('Signed out', 'signed_out');
  };

  return {
    get state() {
      return state;
    },
    async request(method, path, { query = {}, body, type, signal, keepalive } = {}) {
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== null) params.set(name, value);
      const search = params.toString();
      let response;
      try {
        response = await send(`${base}${path}${search ? `?${search}` : ''}`, {
          method,
          // No other site can send this header: the server asks for it.
          headers: { 'X-Quicknote-Web': '1', ...(type ? { 'Content-Type': type } : {}) },
          body,
          signal,
          keepalive,
          redirect: 'manual',
          cache: 'no-store'
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw offline();
      }
      if (response.type === 'opaqueredirect' || response.status === 401) throw signedOut();
      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (response.ok) throw signedOut();
        if (GATEWAY.has(response.status)) throw offline();
      }
      setState('ok');
      if (response.ok) return data;
      throw new WebError(data?.message || `The server answered ${response.status}`, data?.error || 'error', { status: response.status, body: data });
    },
    json(method, path, value) {
      return this.request(method, path, { body: JSON.stringify(value), type: 'application/json' });
    }
  };
}
