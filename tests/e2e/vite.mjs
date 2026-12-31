// The interface on a server of its own, for the tests in a browser.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function freePort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const bin = join(root, 'node_modules', 'vite', 'bin', 'vite.js');

export const startVite = () => serve([]);

// The interface as it's released. React mounts everything twice in
// development, which can hide a mistake that people then meet.
export async function startBuilt() {
  const out = mkdtempSync(join(tmpdir(), 'qn-built-'));
  const built = spawnSync(process.execPath, [bin, 'build', '--outDir', out, '--emptyOutDir'], { cwd: root, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(built.stderr);
  const server = await serve(['preview', '--outDir', out]);
  return {
    ...server,
    stop() {
      server.stop();
      rmSync(out, { recursive: true, force: true });
    }
  };
}

async function serve(args) {
  const port = await freePort();
  const child = spawn(process.execPath, [bin, ...args, '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Vite didn't start:\n${output}`)), 30000);
    const onData = (chunk) => {
      output += chunk;
      if (output.includes(`localhost:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });
  return { url: `http://localhost:${port}/`, stop: () => child.kill() };
}
