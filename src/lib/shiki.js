// Syntax highlighting for code blocks and fenced code in :md / spoiler bodies.
// Shiki's browser build (self-contained, no native bindings) fetches its WASM
// regex engine, the theme and each language's grammar from /shiki/ —
// public/shiki/, filled from node_modules/shiki by scripts/copy-shiki-assets.mjs.
// Every language Shiki ships works; each one loads the first time a block uses
// it. Colors come from the app's theme (the css-variables theme, styled in
// styles.css), so code reads right in every theme.
import * as shiki from 'shiki/dist/index.browser.mjs';
import { guessLanguage, languageMenuEntries, parseCodeBlock, resolveLanguage } from './codeLanguage.js';

const LANGUAGES = shiki.BUNDLED_LANGUAGES;

// The code editor's language menu: Plain Text, then every language by name.
export const LANGUAGE_MENU = languageMenuEntries(LANGUAGES);

let highlighter = null;
let highlighterReady = false;
// Languages being loaded (id -> promise), and ones that failed to (not retried).
const loadingLanguages = new Map();
const failedLanguages = new Set();

// Something new can be highlighted — the highlighter, or a language, has
// loaded: the editor draws its code blocks again (Editor.jsx).
function emitHighlighterReady() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('quicknote:highlighter-ready'));
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Code as it shows without highlighting: the same <pre class="shiki"> Shiki
// makes, in the text color.
function plainHtml(code) {
  return `<pre class="shiki"><code>${escapeHtml(code)}</code></pre>`;
}

// What to highlight and as what: the language asked for (a Markdown fence's
// info string), else the one the block names, else a guess from the code.
// A name nothing matches shows as plain text. { code, lang } — lang an id Shiki
// knows, or 'text'.
function resolveCodePayload(code, explicitLang) {
  if (String(explicitLang || '').trim()) {
    return { code: String(code || ''), lang: resolveLanguage(explicitLang, LANGUAGES) || 'text' };
  }
  const block = parseCodeBlock(code);
  if (block.lang) return { code: block.code, lang: resolveLanguage(block.lang, LANGUAGES) || 'text' };
  return { code: block.code, lang: guessLanguage(block.code) };
}

// The language code is shown in ('text' for none) — what the code editor's
// language label says when no language was picked.
export function codeLanguageOf(content) {
  return resolveCodePayload(content).lang;
}

// The language a name means (`py` → python, `txt` → text), or null when the
// highlighter knows no such language.
export function knownLanguage(name) {
  return resolveLanguage(name, LANGUAGES);
}

export async function initHighlighter() {
  shiki.setCDN('/shiki/');
  // One language up front (an empty list would load all of them); the rest
  // load as code in them shows up.
  highlighter = await shiki.getHighlighter({ theme: 'css-variables', langs: ['javascript'] });
  highlighterReady = true;
  emitHighlighterReady();
}

// Load `lang` in the background, then have the editor redraw its code.
function requestLanguage(lang) {
  if (!highlighter || loadingLanguages.has(lang) || failedLanguages.has(lang)) return;
  const loading = highlighter.loadLanguage(lang)
    .then(() => emitHighlighterReady())
    .catch((error) => {
      failedLanguages.add(lang);
      console.error(`Failed to load the ${lang} grammar:`, error);
    })
    .finally(() => loadingLanguages.delete(lang));
  loadingLanguages.set(lang, loading);
}

// Highlighted HTML for `code` (a code block's content, or fenced code with its
// `lang`). Plain until the highlighter and that language have loaded — then
// `quicknote:highlighter-ready` asks for it again.
export function highlight(code, lang = '') {
  const payload = resolveCodePayload(code, lang);
  if (!highlighter || payload.lang === 'text') return plainHtml(payload.code);
  if (!highlighter.getLoadedLanguages().includes(payload.lang)) {
    requestLanguage(payload.lang);
    return plainHtml(payload.code);
  }
  try {
    return highlighter.codeToHtml(payload.code, { lang: payload.lang });
  } catch (error) {
    console.error(`Failed to highlight ${payload.lang}:`, error);
    return plainHtml(payload.code);
  }
}

export function isHighlighterReady() {
  return highlighterReady;
}
