// A device whose sync is the iOS app's (ios/QuicknoteKit), with the same
// surface as harness.mjs's Device, so every scenario here runs against either
// engine, or a mix. `sync-probe` does the syncing and the disk work; its
// requests go through a proxy that treats them as Device's fetch would.
//
//   QN_SWIFT_PROBE    the built sync-probe
//   QN_SWIFT_DEVICES  which devices are Swift, by the first letter of their
//                     name (default: all)
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { SyncError } from '../../src/lib/sync/client.js';
import { fsVault } from './fsVault.mjs';

export const swiftProbe = process.env.QN_SWIFT_PROBE || null;
export const isSwift = (name) => Boolean(swiftProbe) && (process.env.QN_SWIFT_DEVICES || name).includes(name[0]);

const HOP_BY_HOP = new Set(['connection', 'host', 'transfer-encoding', 'content-length', 'keep-alive', 'accept-encoding']);

export class SwiftDevice {
  constructor(name, server, vaultId, defaultKey) {
    this.name = name;
    this.server = server;
    this.vaultId = vaultId;
    this.defaultKey = defaultKey;
    this.online = true;
    this.intercept = null;
    this.id = `dev-${randomBytes(6).toString('hex')}`;
    this.conflictEvents = [];
    this.conflicts = [];
  }

  async init() {
    this.vault = fsVault(await mkdtemp(join(tmpdir(), `qn-swift-${this.name}-`)));
    this.listOnDisk = this.vault.list;
    this.stateDir = await mkdtemp(join(tmpdir(), 'qn-swift-state-'));
    this.stateFile = join(this.stateDir, 'state.json');
    this.proxy = createServer((request, response) => this.pass(request, response));
    await new Promise((resolve) => this.proxy.listen(0, '127.0.0.1', resolve));
    this.connect();
    return this;
  }

  // One request of the probe, sent on as the device's network allows.
  async pass(request, response) {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (!this.online) throw new TypeError('Failed to fetch');
      const url = `${this.server.url}${request.url}`;
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !HOP_BY_HOP.has(name)));
      const init = { method: request.method, headers, body: request.method === 'GET' ? undefined : Buffer.concat(chunks) };
      const send = () => fetch(url, init);
      const answer = await (this.intercept ? this.intercept(send, url, init) : send());
      const body = Buffer.from(await answer.arrayBuffer());
      const sent = Object.fromEntries([...answer.headers].filter(([name]) => !HOP_BY_HOP.has(name) && name !== 'content-encoding'));
      response.writeHead(answer.status, { ...sent, 'content-length': body.length, connection: 'close' });
      response.end(body);
    } catch {
      request.socket.destroy();
    }
  }

  connect(key = this.defaultKey) {
    this.probe?.kill();
    const url = `http://127.0.0.1:${this.proxy.address().port}`;
    this.probe = spawn(swiftProbe, [url, key, this.vaultId, this.id, this.name, this.vault.root, this.stateFile], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.waiting = [];
    createInterface({ input: this.probe.stdout }).on('line', (line) => this.waiting.shift()?.resolve(JSON.parse(line)));
    const { waiting } = this;
    this.probe.on('exit', (code, signal) => waiting.splice(0).forEach(({ reject }) => reject(new Error(`sync-probe ended (${code ?? signal})`))));
    const device = this;
    this.engine = {
      resolve: (conflict, choice, text) => this.ask({ do: 'resolve', key: conflict, choice, text }),
      settleDeletes: (choice) => this.ask({ do: 'settle', choice }),
      waitForChanges: async (_signal, seconds) => (await this.ask({ do: 'wait', seconds })).news,
      cycle: () => this.sync(),
      get state() {
        return JSON.parse(device.saved);
      }
    };
  }

  get saved() {
    return existsSync(this.stateFile) ? readFileSync(this.stateFile, 'utf8') : null;
  }

  set saved(text) {
    if (text === null) rmSync(this.stateFile, { force: true });
    else writeFileSync(this.stateFile, text);
  }

  async ask(command) {
    const answer = await new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      this.probe.stdin.write(`${JSON.stringify(command)}\n`);
    });
    const known = new Set(this.conflicts.map((conflict) => conflict.key));
    this.conflictEvents.push(...answer.conflicts.map((conflict) => conflict.key).filter((key) => !known.has(key)));
    this.conflicts = answer.conflicts;
    if (!answer.ok) throw answer.kind ? new SyncError(answer.kind, answer.error) : new Error(answer.error);
    return { ...answer, held: answer.held ?? null };
  }

  async sync() {
    const entries = this.vault.list === this.listOnDisk ? undefined : await this.vault.list();
    return this.ask({ do: 'sync', entries });
  }

  files() {
    return this.vault.files();
  }

  async cleanup() {
    this.probe.kill();
    this.proxy.closeAllConnections();
    this.proxy.close();
    await rm(this.stateDir, { recursive: true, force: true });
    await this.vault.cleanup();
  }
}
