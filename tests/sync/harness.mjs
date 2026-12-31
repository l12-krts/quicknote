// The pieces sync integration tests are made of: the real server binary on
// a free port with a temporary data folder, and "devices" (a vault folder,
// a sync engine and a switch to take it offline).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '../../src/lib/sync/client.js';
import { SyncEngine } from '../../src/lib/sync/engine.js';
import { fsVault } from './fsVault.mjs';
import { isSwift, SwiftDevice } from './swiftDevice.mjs';

export const KEY = 'integration-test-key-0123456789';

export function serverBinary() {
  const bin = process.env.QN_SYNC_SERVER_BIN;
  if (!bin) throw new Error('Run through `npm run test:sync` (it builds the server and sets QN_SYNC_SERVER_BIN)');
  return bin;
}

// Start the server; resolves once it listens. `port` 0 picks a free one.
export async function startServer({ dataDir, port = 0, key = KEY, args = [] } = {}) {
  const data = dataDir || (await mkdtemp(join(tmpdir(), 'qn-sync-server-')));
  const child = spawn(serverBinary(), ['--data', data, '--port', String(port), ...args], {
    env: { ...process.env, QUICKNOTE_SYNC_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The server didn't start:\n${output}`)), 15000);
    const onData = (chunk) => {
      output += chunk;
      const match = output.match(/Listening on (http:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`The server exited (${code}):\n${output}`)));
  });
  return {
    url,
    port: Number(new URL(url).port),
    dataDir: data,
    output: () => output,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.on('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    },
    async cleanup() {
      await this.stop();
      await rm(data, { recursive: true, force: true });
    }
  };
}

// A fetch that fails like a network does while `device.online` is false.
// `device.intercept(send, url, init)` can do worse.
function switchableFetch(device) {
  return (url, init) => {
    if (!device.online) return Promise.reject(new TypeError('Failed to fetch'));
    const send = () => fetch(url, init);
    return device.intercept ? device.intercept(send, url, init) : send();
  };
}

export class Device {
  constructor(name, server, vaultId) {
    // The iOS app's engine instead, when the tests are run for it.
    if (isSwift(name)) return new SwiftDevice(name, server, vaultId, KEY);
    this.name = name;
    this.server = server;
    this.vaultId = vaultId;
    this.online = true;
    this.intercept = null;
    this.id = `dev-${randomBytes(6).toString('hex')}`;
    this.saved = null;
    this.conflictEvents = [];
  }

  async init() {
    this.vault = fsVault(await mkdtemp(join(tmpdir(), `qn-device-${this.name}-`)));
    this.connect();
    return this;
  }

  connect(key = KEY) {
    const client = createClient({ url: this.server.url, key, fetch: switchableFetch(this) });
    this.engine = new SyncEngine({
      api: client.vault(this.vaultId, { id: this.id, name: this.name }),
      io: this.vault,
      device: { id: this.id, name: this.name },
      vault: this.vaultId,
      store: {
        load: async () => (this.saved ? JSON.parse(this.saved) : null),
        save: async (state) => {
          this.saved = JSON.stringify(state);
        }
      },
      onConflict: (key) => this.conflictEvents.push(key)
    });
  }

  sync() {
    return this.engine.sync();
  }

  get conflicts() {
    return this.engine.conflicts;
  }

  files() {
    return this.vault.files();
  }

  cleanup() {
    return this.vault.cleanup();
  }
}

export async function createVault(server, name = 'Notes') {
  const client = createClient({ url: server.url, key: KEY });
  return (await client.createVault(name)).id;
}

// A note file as the app writes it.
export function note(id, body, updatedAt = '2026-12-01T10:00:00.000Z') {
  return `<!-- quicknote: ${JSON.stringify({ id, createdAt: '2026-12-01T09:00:00.000Z', updatedAt })} -->\n${body}`;
}

export const lines = (...items) => items.map((item) => `${item}\n`).join('');
