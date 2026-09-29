// Shiki's browser build fetches, at run time, its WASM regex engine, each
// language's grammar (the first time a code block uses it) and the theme from
// /shiki/ (src/lib/shiki.js calls setCDN('/shiki/')). This copies them from the
// installed shiki package into public/shiki/, which Vite serves in dev and
// copies into the build. Runs before `npm run dev` / `npm run build` (the
// predev / prebuild scripts), so the files always match the installed shiki.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, 'node_modules', 'shiki');
const to = join(root, 'public', 'shiki');

if (!existsSync(join(from, 'languages'))) {
  console.error('copy-shiki-assets: node_modules/shiki is missing — run `npm install` first.');
  process.exit(1);
}

// The WASM engine, at the path the browser build asks for.
mkdirSync(join(to, 'dist'), { recursive: true });
copyFileSync(join(from, 'dist', 'onig.wasm'), join(to, 'dist', 'onig.wasm'));

// Every grammar (fetched one language at a time, on first use).
rmSync(join(to, 'languages'), { recursive: true, force: true });
cpSync(join(from, 'languages'), join(to, 'languages'), { recursive: true });

// The one theme used: css-variables (colors come from styles.css).
rmSync(join(to, 'themes'), { recursive: true, force: true });
mkdirSync(join(to, 'themes'), { recursive: true });
copyFileSync(join(from, 'themes', 'css-variables.json'), join(to, 'themes', 'css-variables.json'));

console.log(`copy-shiki-assets: ${readdirSync(join(to, 'languages')).length} grammars, onig.wasm and the css-variables theme in public/shiki`);
