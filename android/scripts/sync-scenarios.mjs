// The desktop app's own sync scenarios (tests/sync/), with the Android core as
// some of the devices:
//
//   node android/scripts/sync-scenarios.mjs       between Android phones
//   node android/scripts/sync-scenarios.mjs A     device A is Android, the others desktops
//
// Needs QN_SYNC_SERVER_BIN and `gradlew :probe:installDist`. Each device is a
// Java process that lives as long as its test run, so the scenarios run a few
// at a time.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = {
  ...process.env,
  QN_SWIFT_PROBE: join(root, 'android/probe/build/install/sync-probe/bin/sync-probe'),
  QN_SWIFT_DEVICES: process.argv[2] ?? ''
};

const jobs = [];
for (const file of ['sync', 'faults']) {
  const path = `tests/sync/${file}.integration.test.mjs`;
  const names = [...readFileSync(join(root, path), 'utf8').matchAll(/^\s*test\([`']([^`'$]*)/gm)]
    .map((match) => match[1].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  for (let i = 0; i < names.length; i += 5) jobs.push({ path, names: names.slice(i, i + 5) });
}

let passed = 0;
const failed = [];
function run({ path, names }) {
  return new Promise((done) => {
    const tests = spawn('node', ['--test', '--test-timeout=120000', `--test-name-pattern=^(${names.join('|')})`, path], { cwd: root, env });
    let out = '';
    tests.stdout.on('data', (data) => (out += data));
    tests.stderr.on('data', (data) => (out += data));
    tests.on('exit', (code) => {
      const count = Number(/ℹ pass (\d+)/.exec(out)?.[1] ?? 0);
      passed += count;
      // More when one of them runs in a loop.
      if (code !== 0 || count < names.length) failed.push(`${path}: ${count} of ${names.length}\n${out}`);
      done();
    });
  });
}

await Promise.all([0, 1].map(async () => {
  while (jobs.length) await run(jobs.shift());
}));
console.log(`${passed} scenarios passed`);
for (const text of failed) console.error(text);
process.exit(failed.length || !passed ? 1 : 0);
