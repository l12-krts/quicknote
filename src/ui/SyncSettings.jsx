// Settings → Sync: off until set up. The server and its key, this device's
// name, which vault syncs with which server vault (and its status), and
// hosting a server on this device. Row, CommitInput and useCopy come from
// Settings.jsx so every section looks the same.
import React, { useEffect, useRef, useState } from 'react';
import { backend } from '../lib/backend.js';
import { isUnencrypted, normalizeServerUrl, SyncError } from '../lib/sync/client.js';
import { describeStatus } from '../lib/sync/statusText.js';
import { toast } from '../lib/toast.js';
import { useSync } from './useSync.js';
import { Segmented, Switch } from './controls.jsx';
import { confirmDialog } from './Dialog.jsx';
import { showMenu } from './Menu.jsx';
import { askHeldDeletes } from './heldDeletes.js';
import VaultIcon from './VaultIcon.jsx';
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconExternal,
  IconEye,
  IconHide,
  IconLink,
  IconMerge,
  IconPaste,
  IconPlus,
  IconRefresh,
  IconUnlink,
  IconWarning
} from './icons.js';

const DOCS = 'https://github.com/l12-krts/quicknote/blob/HEAD/docs/sync.md';
const REACH = [{ value: false, label: 'This device' }, { value: true, label: 'Local network' }];
const errorText = (error) => String(error?.message || error);
const masked = (key) => (key ? '•'.repeat(Math.min(24, key.length)) : '');

function connectionMessage(error) {
  if (!(error instanceof SyncError)) return errorText(error);
  if (error.kind === 'network') return 'Can’t reach the server';
  return error.message;
}

function StatusLine({ status }) {
  const { tone, label, detail } = describeStatus(status);
  return (
    <span className={`sync-status is-${tone}`}>
      <span className="sync-status-dot" aria-hidden="true" />
      <span className="sync-status-label">{label}</span>
      {detail && <span className="sync-status-detail">{detail}</span>}
    </span>
  );
}

function Connection({ config, parts, manager }) {
  const { Row } = parts;
  const [url, setUrl] = useState(config.url);
  const [key, setKey] = useState(config.key);
  const [revealed, setRevealed] = useState(false);
  const [test, setTest] = useState(null); // { state: 'testing' | 'ok' | 'error', message }
  const keyRef = useRef(null);
  useEffect(() => setUrl(config.url), [config.url]);
  useEffect(() => setKey(config.key), [config.key]);

  const commitUrl = async () => {
    const text = url.trim();
    if (text === config.url) return;
    try {
      await manager.update({ url: text ? normalizeServerUrl(text) : '' });
      setTest(null);
    } catch (error) {
      toast(errorText(error), { tone: 'error' });
      setUrl(config.url);
    }
  };
  const commitKey = async (value = key) => {
    if (value.trim() === config.key) return;
    await manager.update({ key: value.trim() });
    setTest(null);
  };
  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) throw new Error('empty');
      setKey(text);
      await commitKey(text);
    } catch {
      keyRef.current?.focus();
      toast('Paste the key into the field with Ctrl+V');
    }
  };
  const runTest = async () => {
    setTest({ state: 'testing' });
    try {
      const vaults = await manager.test(url.trim(), key.trim());
      await commitUrl();
      await commitKey();
      setTest({ state: 'ok', message: `Connected · ${vaults.length} ${vaults.length === 1 ? 'vault' : 'vaults'}` });
    } catch (error) {
      setTest({ state: 'error', message: connectionMessage(error) });
    }
  };

  let insecure = false;
  try {
    insecure = Boolean(config.url) && isUnencrypted(normalizeServerUrl(config.url));
  } catch {
    insecure = false;
  }

  return (
    <>
      <h3 className="settings-heading">Server</h3>
      <Row label="Server address" info="Your sync server’s URL">
        <input
          className="input sync-url"
          type="url"
          aria-label="Server address"
          placeholder="https://name.tailnet.ts.net"
          value={url}
          spellCheck={false}
          onChange={(event) => setUrl(event.target.value)}
          onBlur={commitUrl}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        />
      </Row>
      <Row label="Access key" info="Printed by the server once">
        <div className="sync-key">
          <input
            ref={keyRef}
            className="input sync-key-input"
            type={revealed ? 'text' : 'password'}
            aria-label="Access key"
            placeholder="Paste the key"
            autoComplete="off"
            value={key}
            spellCheck={false}
            onChange={(event) => setKey(event.target.value)}
            onBlur={() => commitKey()}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          />
          <button type="button" className="icon-button" aria-label={revealed ? 'Hide key' : 'Show key'} data-tip={revealed ? 'Hide' : 'Show'} onClick={() => setRevealed(!revealed)}>
            {revealed ? <IconHide /> : <IconEye />}
          </button>
          <button type="button" className="icon-button" aria-label="Paste key" data-tip="Paste" onClick={paste}>
            <IconPaste />
          </button>
        </div>
      </Row>
      <Row label="Connection" info="Checks the address and key">
        <div className="sync-test">
          {test?.state === 'ok' && <span className="badge is-ok"><span className="status-dot" aria-hidden="true" />{test.message}</span>}
          {test?.state === 'error' && <span className="badge is-danger">{test.message}</span>}
          <button type="button" className="button" disabled={!url.trim() || !key.trim() || test?.state === 'testing'} onClick={runTest}>
            {test?.state === 'testing' ? 'Testing…' : 'Test connection'}
          </button>
        </div>
      </Row>
      {insecure && (
        <div className="mcp-error sync-warning" role="note">
          <IconWarning aria-hidden="true" />
          <span>Not encrypted. Use an HTTPS address (a tunnel) for servers outside your network.</span>
        </div>
      )}
      <Row label="Device name" info="Shown on your other devices">
        <parts.CommitInput
          className="sync-device"
          aria-label="Device name"
          value={config.deviceName}
          maxLength={40}
          onCommit={(text, undo) => {
            if (!text.trim()) {
              undo();
              return;
            }
            manager.update({ deviceName: text.trim() });
          }}
        />
      </Row>
    </>
  );
}

function VaultRow({ vault, manager, current, onResolve, linkMenu }) {
  const link = manager.linkOf(vault.id);
  const status = manager.status(vault.id);
  const missing = vault.exists === false;
  const unlink = async () => {
    const ok = await confirmDialog({
      title: `Stop syncing “${vault.name}”?`,
      message: 'Its notes stay on this device and on the server.',
      confirm: 'Stop syncing'
    });
    if (ok) manager.unlink(vault.id).catch((error) => toast(errorText(error), { tone: 'error' }));
  };
  return (
    <li className={`vault-item${current ? ' is-current' : ''}`}>
      <VaultIcon vault={vault} size={32} className="vault-mark" />
      <div className="vault-item-text">
        <div className="vault-item-name">
          {vault.name}
          {link && link.remoteName && link.remoteName !== vault.name && <span className="badge">{link.remoteName}</span>}
        </div>
        <div className="vault-item-path">
          {link ? <StatusLine status={status} /> : <span className="sync-status is-muted"><span className="sync-status-label">Not synced</span></span>}
        </div>
      </div>
      <div className="vault-item-actions">
        {link ? (
          <>
            {status?.held && (
              <button type="button" className="button button-ghost" onClick={() => askHeldDeletes(vault.id, status.held)}>
                <IconWarning /> Review
              </button>
            )}
            {status?.conflicts > 0 && (
              <button type="button" className="button button-ghost" onClick={() => onResolve(vault.id)}>
                <IconMerge /> Resolve
              </button>
            )}
            <button type="button" className="icon-button" aria-label="Sync now" data-tip="Sync now" disabled={status?.state === 'syncing'} onClick={() => manager.syncNow(vault.id)}>
              <IconRefresh />
            </button>
            <button type="button" className="icon-button" aria-label="Stop syncing" data-tip="Stop syncing" onClick={unlink}>
              <IconUnlink />
            </button>
          </>
        ) : (
          <button type="button" className="button button-ghost" disabled={missing} onClick={(event) => linkMenu(event.currentTarget, vault)}>
            <IconLink /> Sync…
          </button>
        )}
      </div>
    </li>
  );
}

function Vaults({ vaults, currentId, manager, onResolve, vaultActions }) {
  const remoteList = async () => {
    try {
      return await manager.remoteVaults();
    } catch (error) {
      toast(`Couldn’t list the server’s vaults: ${connectionMessage(error)}`, { tone: 'error' });
      return null;
    }
  };
  const linkedRemotes = () => new Set(Object.values(manager.config.vaults).map((link) => link.remoteId));

  const link = async (vault, remote) => {
    try {
      await manager.link(vault.id, remote);
      toast(`“${vault.name}” syncs with “${remote.name}”`);
    } catch (error) {
      toast(errorText(error), { tone: 'error' });
    }
  };

  const linkMenu = async (anchor, vault) => {
    const rect = anchor.getBoundingClientRect();
    const remotes = await remoteList();
    if (!remotes) return;
    const taken = linkedRemotes();
    const free = remotes.filter((remote) => !taken.has(remote.id));
    showMenu(rect, [
      {
        label: `New vault on the server`,
        icon: IconPlus,
        run: async () => {
          try {
            await link(vault, await manager.createRemoteVault(vault.name));
          } catch (error) {
            toast(connectionMessage(error), { tone: 'error' });
          }
        }
      },
      ...(free.length ? ['separator', { heading: 'Server vaults' }] : []),
      ...free.map((remote) => ({ label: remote.name, run: () => link(vault, remote) }))
    ], { align: 'end' });
  };

  // A server vault into a new folder on this device (a new device).
  const download = async (anchor) => {
    const rect = anchor.getBoundingClientRect();
    const remotes = await remoteList();
    if (!remotes) return;
    const taken = linkedRemotes();
    const free = remotes.filter((remote) => !taken.has(remote.id));
    if (!free.length) {
      toast(remotes.length ? 'Every server vault already syncs here' : 'The server has no vaults yet');
      return;
    }
    showMenu(rect, [{ heading: 'Download into a new folder' }, ...free.map((remote) => ({
      label: remote.name,
      icon: IconDownload,
      run: async () => {
        try {
          const folder = await backend.pickFolder();
          if (!folder) return;
          const vault = await backend.addVault(remote.name, false);
          await manager.link(vault.id, remote);
          await vaultActions.refreshVaults?.();
          vaultActions.switchVault?.(vault.id);
          toast(`Downloading “${remote.name}”…`);
        } catch (error) {
          toast(errorText(error), { tone: 'error' });
        }
      }
    }))], { align: 'end' });
  };

  return (
    <>
      <div className="settings-heading-row">
        <h3 className="settings-heading">Vaults</h3>
        <button type="button" className="button" onClick={(event) => download(event.currentTarget)}>
          <IconDownload /> Download…
        </button>
      </div>
      <ul className="vault-list sync-vaults">
        {vaults.map((vault) => (
          <VaultRow key={vault.id} vault={vault} manager={manager} current={vault.id === currentId} onResolve={onResolve} linkMenu={linkMenu} />
        ))}
      </ul>
    </>
  );
}

function Host({ manager, parts }) {
  const { Row, CommitInput, useCopy } = parts;
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [copied, copy] = useCopy();

  useEffect(() => {
    let alive = true;
    backend.syncHostGet().then((next) => alive && setInfo(next)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const save = async (patch) => {
    setInfo((current) => ({ ...current, config: { ...current.config, ...patch } }));
    setBusy(true);
    try {
      setInfo(await backend.syncHostUpdate(patch));
    } catch (error) {
      toast(errorText(error), { tone: 'error' });
      setInfo(await backend.syncHostGet().catch(() => null));
    } finally {
      setBusy(false);
    }
  };

  if (!info) return null;
  const { config, status, key } = info;
  const running = status.state === 'running';
  const address = `http://127.0.0.1:${config.port}`;
  const usesIt = manager.config.url === address && manager.config.key === key;
  const useHere = async () => {
    await manager.update({ url: address, key, enabled: true });
    toast('This device now syncs with its own server');
  };

  return (
    <>
      <h3 className="settings-heading">Host a server</h3>
      <Row label="Host a sync server on this device" info="Your other devices sync through it">
        <div className="mcp-server-control">
          {busy && config.enabled && !running ? <span className="badge">Starting…</span>
            : running ? <span className="badge is-ok"><span className="status-dot" aria-hidden="true" />Running</span>
              : status.state === 'error' ? <span className="badge is-danger">Error</span> : null}
          <Switch label="Host a sync server" checked={config.enabled} onChange={(value) => save({ enabled: value })} />
        </div>
      </Row>
      {status.state === 'error' && (
        <div className="mcp-error" role="alert">
          <IconWarning aria-hidden="true" />
          <span>{status.message}</span>
        </div>
      )}
      {config.enabled && (
        <>
          <Row label="Port" info="Point your tunnel at it">
            <CommitInput
              className="mcp-port"
              inputMode="numeric"
              aria-label="Server port"
              value={String(config.port)}
              onCommit={(text, undo) => {
                const port = Number(text);
                if (!Number.isInteger(port) || port < 1024 || port > 65535) {
                  toast('Choose a port from 1024 to 65535', { tone: 'error' });
                  undo();
                  return;
                }
                save({ port });
              }}
            />
          </Row>
          <Row label="Reachable from" info="Tunnels need only this device">
            <Segmented label="Reachable from" value={config.lan} options={REACH} onChange={(value) => save({ lan: value })} />
          </Row>
          {running && key && (
            <>
              <Row label="Access key" info="Enter it on your other devices">
                <div className="mcp-key">
                  <code className={`mcp-key-value${revealed ? ' is-revealed' : ''}`} aria-label="Server access key">{revealed ? key : masked(key)}</code>
                  <button type="button" className="icon-button" aria-label={revealed ? 'Hide key' : 'Show key'} data-tip={revealed ? 'Hide' : 'Show'} onClick={() => setRevealed(!revealed)}>
                    {revealed ? <IconHide /> : <IconEye />}
                  </button>
                  <button type="button" className={`icon-button${copied === 'host-key' ? ' is-copied' : ''}`} aria-label="Copy key" data-tip={copied === 'host-key' ? 'Copied' : 'Copy'} onClick={() => copy('host-key', key)}>
                    {copied === 'host-key' ? <IconCheck /> : <IconCopy />}
                  </button>
                </div>
              </Row>
              <Row label="Sync this device" info="Through it, like the others">
                {usesIt ? <span className="badge is-ok"><IconCheck aria-hidden="true" />Connected</span> : (
                  <button type="button" className="button" onClick={useHere}>Use this server</button>
                )}
              </Row>
            </>
          )}
          <p className="settings-note mcp-note">
            Reach it from anywhere with <code>tailscale funnel {config.port}</code> or another HTTPS tunnel.{' '}
            <a href={DOCS} onClick={(event) => { event.preventDefault(); backend.openUrl(DOCS); }}>
              Setup guide <IconExternal aria-hidden="true" />
            </a>
          </p>
        </>
      )}
    </>
  );
}

export default function SyncSettings({ vaults, currentId, parts, onResolve, vaultActions }) {
  const manager = useSync();
  const [ready, setReady] = useState(Boolean(manager.config));
  useEffect(() => {
    manager.init().then(() => setReady(true));
  }, []);
  if (!ready) return null;
  const { config } = manager;
  const { Row } = parts;
  const connected = Boolean(config.url && config.key);
  return (
    <>
      <Row label="Sync notes" info="Same notes on every device">
        <Switch label="Sync" checked={config.enabled} onChange={(value) => manager.update({ enabled: value })} />
      </Row>
      {!config.enabled && (
        <p className="settings-note">
          Your notes sync through a server you run yourself, here or on another machine.{' '}
          <a className="sync-docs" href={DOCS} onClick={(event) => { event.preventDefault(); backend.openUrl(DOCS); }}>
            How it works <IconExternal aria-hidden="true" />
          </a>
        </p>
      )}
      {config.enabled && <Connection config={config} parts={parts} manager={manager} />}
      {config.enabled && connected && <Vaults vaults={vaults} currentId={currentId} manager={manager} onResolve={onResolve} vaultActions={vaultActions} />}
      <Host manager={manager} parts={parts} />
    </>
  );
}
