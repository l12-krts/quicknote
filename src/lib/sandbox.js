// The page a component's own code runs in. The code may read notes (through
// `quicknote`, below) and nothing else: it can't change anything, reach the
// app's page, or send what it reads anywhere. Components can come from other
// people, so that has to hold for code that tries.
//
// How: the code runs in a sandboxed frame of its own origin whose policy (CSP)
// allows no requests. A frame could still navigate itself, with the data in
// the address, so it sits inside a second frame whose policy forbids its
// frames to load anything. WebRTC, which no policy covers, is taken away
// before the code starts, and new frames (which would bring it back) can't
// be made. Pure, so Node can test the text; tests/e2e checks it in a browser.

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'"
].join('; ');

// For a <script> in a page's text: JSON that can't end the script early.
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// Tags that would start another page, or load something, as plain text.
const TAGS = 'iframe|frame|frameset|object|embed|portal|fencedframe|link|base|meta';
const inert = (source) => String(source ?? '').replace(new RegExp(`<(/?(?:[^\\s<>/]*:)?(?:${TAGS})(?=[\\s/>]|$)|!entity)`, 'gi'), '&lt;$1');

// Runs before the component's code: no WebRTC, no new frames, and the
// `quicknote` object.
function prelude(blocked) {
  const names = ['XSLTProcessor', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport', 'RTCRtpSender', 'WebTransport', 'WebSocketStream'];
  for (const name of names) {
    try {
      delete window[name];
      Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
    } catch {
      // Not there.
    }
  }
  const tags = new RegExp(`<(/?(?:[^\\s<>/]*:)?(?:${blocked})(?=[\\s/>]|$)|!entity)`, 'gi');
  const clean = (html) => String(html).replace(tags, '&lt;$1');
  const refuse = () => {
    throw new TypeError('Frames and links to other files aren’t allowed in a component');
  };
  try {
    window.trustedTypes?.createPolicy('default', {
      createHTML: (html, type, sink) => (/srcdoc/i.test(sink || '') ? refuse() : clean(html)),
      createScript: (script) => script,
      createScriptURL: refuse
    });
  } catch {
    // No Trusted Types here.
  }
  // Written in pieces, a tag would get past `clean`.
  for (const method of ['write', 'writeln', 'open']) Object.defineProperty(Document.prototype, method, { value: refuse, configurable: false, writable: false });
  const forbidden = new RegExp(`^(?:.*:)?(?:${blocked})$`, 'i');
  for (const method of ['createElement', 'createElementNS']) {
    const original = Document.prototype[method];
    const at = method === 'createElement' ? 0 : 1;
    Object.defineProperty(Document.prototype, method, {
      configurable: false,
      writable: false,
      value(...args) {
        const name = String(args[at]);
        args[at] = name;
        return forbidden.test(name) ? refuse() : original.apply(this, args);
      }
    });
  }

  const port = { next: 1, waiting: new Map(), listeners: new Set() };
  const send = window.parent.postMessage.bind(window.parent);
  const ask = (name, arg) => new Promise((resolve, reject) => {
    const id = port.next;
    port.next += 1;
    port.waiting.set(id, { resolve, reject });
    send({ quicknote: 'ask', id, name, arg }, '*');
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !event.data?.quicknote) return;
    const { quicknote: kind, id, value, error, theme } = event.data;
    if (kind === 'answer') {
      const waiting = port.waiting.get(id);
      port.waiting.delete(id);
      if (error) waiting?.reject(new Error(error));
      else waiting?.resolve(value);
    } else if (kind === 'theme') {
      for (const [name, color] of Object.entries(theme)) document.documentElement.style.setProperty(name, color);
    } else if (kind === 'change') {
      for (const listener of port.listeners) listener();
    }
  });
  window.quicknote = Object.freeze({
    notes: () => ask('notes'),
    note: (idOrTitle) => ask('note', String(idOrTitle)),
    current: () => ask('current'),
    tasks: () => ask('tasks'),
    onChange(listener) {
      port.listeners.add(listener);
      return () => port.listeners.delete(listener);
    }
  });
  window.addEventListener('error', (event) => send({ quicknote: 'error', message: String(event.message) }, '*'));
  window.addEventListener('unhandledrejection', (event) => send({ quicknote: 'error', message: String(event.reason?.message || event.reason) }, '*'));
}

const BASE_CSS = `
html, body { margin: 0; height: 100%; }
body { background: transparent; color: var(--text); font: 13px/1.45 system-ui, sans-serif; overflow: auto; }
*, *::before, *::after { box-sizing: border-box; }
`;

// Code may wait for its notes right away: `const notes = await quicknote.notes()`.
const waiting = (js) => (/\bawait\b/.test(js) ? `(async () => {\n${js}\n})();` : js);

// The page for a component's { html, css, js }.
export function sandboxPage({ html = '', css = '', js = '' } = {}) {
  const inner = '<!doctype html><html><head>'
    + `<meta http-equiv="Content-Security-Policy" content="${CSP}; require-trusted-types-for 'script'; trusted-types default">`
    + '<meta http-equiv="x-dns-prefetch-control" content="off">'
    + `<script>(${prelude})(${scriptJson(TAGS)})</script>`
    + `<style>${BASE_CSS}</style><style>${inert(css).replace(/<\/style/gi, '<\\/style')}</style></head>`
    + `<body>${inert(html)}<script>${inert(waiting(js)).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')}</script></body></html>`;
  // The outer page passes messages along, only between the app and its frame.
  const relay = `(() => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.srcdoc = ${scriptJson(inner)};
    addEventListener('message', (event) => {
      if (event.source === parent) frame.contentWindow.postMessage(event.data, '*');
      else if (event.source === frame.contentWindow) parent.postMessage(event.data, '*');
    });
    document.body.append(frame);
  })()`;
  return '<!doctype html><html><head>'
    + `<meta http-equiv="Content-Security-Policy" content="${CSP}">`
    + '<style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;overflow:hidden;background:transparent}</style></head>'
    + `<body><script>${relay}</script></body></html>`;
}
