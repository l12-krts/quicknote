// Quicknote: loads settings and the vault list, then shows onboarding (first
// run, or when no vault can be opened) or the workspace of the open vault.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backend, hosted } from './lib/backend.js';
import { legacyColumn, loadSettings, saveSettings } from './lib/settings.js';
import { interfaceStore } from './state/interfaceStore.js';
import { dismissToast, toast } from './lib/toast.js';
import { syncManager } from './lib/sync/manager.js';
import Workspace from './ui/Workspace.jsx';
import Onboarding from './ui/Onboarding.jsx';
import Toaster from './ui/Toaster.jsx';
import Tooltip from './ui/Tooltip.jsx';
import { MenuHost } from './ui/Menu.jsx';
import { DialogHost } from './ui/Dialog.jsx';
import { detectPlatform, ResizeEdges, setShellPlatform } from './ui/TitleBar.jsx';
import { useLook } from './ui/look.js';
import PhoneWorkspace from './phone/PhoneWorkspace.jsx';
import { usePhone } from './phone/usePhone.js';

const errorText = (error) => String(error?.message || error);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// How long closing the window waits for pending saves.
const CLOSE_FLUSH_MS = 1500;
// The incoming vault's fade over the outgoing one.
const VAULT_FADE_MS = 180;

// `quicknote --scratchpad`: the launch itself opens one scratch note; later
// launches (forwarded by the single-instance plugin) each open another.
function createScratchChannel() {
  let initial = false;
  const listeners = new Set();
  return {
    setInitial(value) {
      initial = value;
    },
    takeInitial() {
      const value = initial;
      initial = false;
      return value;
    },
    request() {
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

export default function App() {
  const [settings, setSettings] = useState(null);
  const [vaultInfo, setVaultInfo] = useState(null); // { vaults, last, default_path }
  const [current, setCurrent] = useState(null); // open vault id
  const [mode, setMode] = useState(null); // null | 'first' | 'new' | 'pick'
  const [platform, setPlatform] = useState('');
  // `quicknote --scratchpad` on a fresh start: one scratch note, no shell.
  const [scratchMode, setScratchMode] = useState(false);
  // The vault on screen while the next one loads underneath (no blank frame).
  const [shown, setShown] = useState(null);
  // A settings section to open once the vault is up (onboarding's "Set up sync").
  const [pendingSettings, setPendingSettings] = useState(null);
  const flushRef = useRef(null);
  const storeRef = useRef(null); // the open vault's, for what flushRef saves
  const phone = usePhone();
  const scratch = useMemo(createScratchChannel, []);
  useLook(settings);

  const update = useCallback((patch) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const refreshVaults = useCallback(async () => {
    const info = await backend.listVaults();
    setVaultInfo(info);
    return info;
  }, []);

  // Boot.
  useEffect(() => {
    (async () => {
      const [loaded, info, launch] = await Promise.all([
        // The first layout takes over the files column's width from the settings.
        loadSettings().then(async (stored) => {
          await interfaceStore.load(legacyColumn);
          return stored;
        }),
        backend.listVaults().catch((error) => {
          toast(`Couldn’t read the vault list: ${errorText(error)}`, { tone: 'error' });
          return { vaults: [], last: null, default_path: '' };
        }),
        backend.launchOptions().catch(() => ({}))
      ]);
      const os = detectPlatform(launch?.platform || '');
      setShellPlatform(os);
      setPlatform(os);
      if (launch?.software) document.documentElement.dataset.render = 'software';
      const scratchLaunch = Boolean(launch?.scratchpad) || new URLSearchParams(location.search).has('scratchpad');
      setScratchMode(scratchLaunch);
      setVaultInfo(info);
      // Sync starts with the app (it stays off until set up). The web app
      // has its notes from the server itself.
      if (!hosted) syncManager.init().catch((error) => console.error('[Sync] Couldn’t start:', error));
      const usable = info.vaults.filter((vault) => vault.exists !== false);
      const last = usable.find((vault) => vault.id === info.last) || usable[0];
      if (!info.vaults.length) {
        setSettings({ ...loaded, onboarded: false });
        setMode('first');
      } else if (!last) {
        setSettings({ ...loaded, onboarded: true });
        setMode('pick');
      } else {
        setSettings({ ...loaded, onboarded: true });
        setCurrent(last.id);
        setShown(last.id);
      }
    })();
  }, []);

  // Two frames on, the first one has been drawn.
  const booted = Boolean(settings);
  useEffect(() => {
    if (booted) requestAnimationFrame(() => requestAnimationFrame(() => backend.pageDrawn?.().catch(() => {})));
  }, [booted]);

  // More scratch notes, from later launches.
  useEffect(() => {
    let unlisten = null;
    let alive = true;
    backend.onScratchpad?.(() => scratch.request())?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // A later launch without --scratchpad wants the whole app.
  useEffect(() => {
    let unlisten = null;
    let alive = true;
    backend.onActivate?.(() => setScratchMode(false))?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // Save everything before the window closes. The close always goes ahead:
  // the saves get a moment, then the window goes (the handler returning lets
  // Tauri destroy it). The backend also destroys it after a few seconds,
  // should this page not answer at all.
  useEffect(() => {
    let unlisten = null;
    let alive = true;
    const flush = async () => {
      try {
        await Promise.all([flushRef.current?.(), interfaceStore.flush()]);
      } catch (error) {
        console.error('[close] saving failed:', error);
      }
    };
    // The last edits also go to the server, so the next device has them.
    const flushAndSync = async () => {
      await flush();
      await syncManager.finish();
    };
    backend.window?.onCloseRequested?.(async () => {
      await Promise.race([flushAndSync(), wait(CLOSE_FLUSH_MS)]);
    })?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    const onUnload = (event) => {
      flush();
      // In a browser the page is gone at once: it asks first when something
      // can't be saved that fast.
      if (hosted && storeRef.current?.atRisk) event.preventDefault();
    };
    // On a phone, the last a page may hear is that it's out of sight.
    const onVisibility = () => {
      if (hosted && document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      unlisten?.();
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // The web app: says so when the server can't be reached or wants a new
  // sign-in, for as long as that lasts. The page stays, with its unsaved
  // edits: signing in happens in another tab.
  useEffect(() => {
    let shownToast = null;
    return backend.onConnection?.((state) => {
      if (shownToast) dismissToast(shownToast);
      shownToast = null;
      if (state === 'signedOut') {
        shownToast = toast('You’re signed out. Sign in again to keep saving.', {
          tone: 'error',
          duration: Infinity,
          action: { label: 'Sign in', run: () => window.open(location.origin, '_blank') }
        });
      } else if (state === 'offline') {
        shownToast = toast('Can’t reach the server. Edits are saved once it’s back.', { tone: 'error', duration: Infinity });
      }
    });
  }, []);

  // Vaults added, renamed or removed on other devices.
  useEffect(() => {
    if (!hosted) return undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshVaults().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshVaults]);

  const openVault = useCallback(async (id) => {
    await flushRef.current?.();
    flushRef.current = null;
    setMode(null);
    setCurrent(id);
    backend.setLastVault(id).catch(() => {});
  }, []);

  // Switching vaults keeps the outgoing workspace on screen while the
  // incoming one loads underneath; once that has laid itself out it fades
  // in over the outgoing one, which then goes.
  const [readyId, setReadyId] = useState(null);
  const onWorkspaceReady = useCallback((id) => setReadyId(id), []);
  useEffect(() => {
    if (!current || readyId !== current || shown === current) return undefined;
    const timer = setTimeout(() => setShown(current), shown ? VAULT_FADE_MS : 0);
    return () => clearTimeout(timer);
  }, [readyId, current, shown]);
  // Onboarding replaces the workspace: nothing to keep on screen after it.
  useEffect(() => {
    if (mode) setShown(null);
  }, [mode]);

  const app = useMemo(() => ({
    registerFlush(fn, store) {
      flushRef.current = fn;
      storeRef.current = store;
    },
    openVault,
    addVault() {
      setMode('new');
    },
    vaultActions: {
      switchVault: openVault,
      refreshVaults,
      addVault: () => setMode('new'),
      async relocateVault(id) {
        try {
          const path = await backend.pickFolder();
          if (!path) return;
          await backend.relocateVault(id);
          await refreshVaults();
          toast('Vault folder updated');
        } catch (error) {
          toast(errorText(error), { tone: 'error' });
        }
      },
      async renameVault(id, name) {
        try {
          await backend.renameVault(id, name);
          await refreshVaults();
        } catch (error) {
          toast(errorText(error), { tone: 'error' });
        }
      },
      async removeVault(id) {
        try {
          await backend.removeVault(id);
          await refreshVaults();
        } catch (error) {
          toast(errorText(error), { tone: 'error' });
        }
      },
      revealVault(id) {
        backend.reveal(id, '').catch((error) => toast(errorText(error), { tone: 'error' }));
      }
    }
  }), [openVault, refreshVaults]);

  if (!settings || !vaultInfo) {
    return (
      <>
        <div className="boot" />
        <Toaster />
      </>
    );
  }

  const vault = vaultInfo.vaults.find((item) => item.id === current);
  const outgoing = shown && shown !== current ? vaultInfo.vaults.find((item) => item.id === shown) : null;
  const layers = vault ? [...(outgoing ? [outgoing] : []), vault] : [];

  return (
    <>
      {mode || !vault ? (
        <Onboarding
          key={mode || 'pick'}
          mode={mode || 'pick'}
          vaultInfo={vaultInfo}
          settings={settings}
          update={update}
          onFinish={async (target, then) => {
            if (then) setPendingSettings(then);
            const info = await refreshVaults();
            if (target) openVault(target.id);
            else if (current && info.vaults.some((item) => item.id === current)) setMode(null);
            else setMode('pick');
          }}
        />
      ) : phone ? (
        <PhoneWorkspace key={vault.id} vault={vault} vaults={vaultInfo.vaults} settings={settings} update={update} app={app} />
      ) : (
        <div className="workspace-stack">
          {layers.map((item) => {
            const incoming = item.id === current;
            const entering = incoming && Boolean(outgoing) && readyId !== current;
            return (
              <div
                key={item.id}
                className={`workspace-layer${entering ? ' is-entering' : ''}${incoming ? '' : ' is-leaving'}`}
                {...(incoming ? {} : { inert: '' })}
              >
                <Workspace
                  vault={item}
                  vaults={vaultInfo.vaults}
                  settings={settings}
                  update={update}
                  app={app}
                  platform={platform}
                  foreground={incoming}
                  scratchMode={scratchMode && incoming}
                  onExitScratch={() => setScratchMode(false)}
                  onReady={() => onWorkspaceReady(item.id)}
                  openSettingsAt={incoming ? pendingSettings : null}
                  onSettingsOpened={() => setPendingSettings(null)}
                  scratchRequests={scratch}
                />
              </div>
            );
          })}
        </div>
      )}
      <ResizeEdges platform={platform} />
      <Toaster />
      <Tooltip />
      <MenuHost />
      <DialogHost />
    </>
  );
}

