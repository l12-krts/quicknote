// npm run test:sync — builds the sync server and runs the sync integration
// tests (tests/sync/) against the real binary.
// npm run test:e2e — the same server, and the interface in two browsers
// (tests/e2e/, needs Playwright).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = join(root, 'server', 'Cargo.toml');
const e2e = process.argv.includes('--e2e');

const build = spawnSync('cargo', ['build', '--manifest-path', manifest, '--bin', 'quicknote-sync-server'], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const exe = process.platform === 'win32' ? 'quicknote-sync-server.exe' : 'quicknote-sync-server';
const bin = join(root, 'server', 'target', 'debug', exe);
if (!existsSync(bin)) {
  console.error(`Built, but ${bin} is missing`);
  process.exit(1);
}

const pattern = e2e ? join(root, 'tests', 'e2e', '*.e2e.mjs') : join(root, 'tests', 'sync', '*.test.mjs');
// Each file starts a server of its own, so two can run side by side.
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--test-timeout=600000', pattern.replace(/\\/g, '/')], {
  stdio: 'inherit',
  env: { ...process.env, QN_SYNC_SERVER_BIN: bin }
});
process.exit(run.status ?? 1);
