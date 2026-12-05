// QuickNote: loads settings and the vault list, then shows onboarding (first
// run, or when no vault can be opened) or the workspace of the open vault.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backend } from './lib/backend.js';
import { applySettings, loadSettings, saveSettings } from './lib/settings.js';
import { applyTheme, resolveTheme } from './lib/themes.js';
import { toast } from './lib/toast.js';
import Workspace from './ui/Workspace.jsx';
import Onboarding from './ui/Onboarding.jsx';
import Toaster from './ui/Toaster.jsx';
import Tooltip from './ui/Tooltip.jsx';
import { MenuHost } from './ui/Menu.jsx';
import { DialogHost } from './ui/Dialog.jsx';
import { ResizeEdges } from './ui/TitleBar.jsx';
import { setVaultIconChoices } from './ui/VaultIcon.jsx';

const errorText = (error) => String(error?.message || error);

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

function useSystemDark() {
  const query = useMemo(() => window.matchMedia('(prefers-color-scheme: dark)'), []);
  const [dark, setDark] = useState(query.matches);
  useEffect(() => {
    const onChange = () => setDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [query]);
  return dark;
}

export default function App() {
  const [settings, setSettings] = useState(null);
  const [vaultInfo, setVaultInfo] = useState(null); // { vaults, last, default_path }
  const [current, setCurrent] = useState(null); // open vault id
  const [mode, setMode] = useState(null); // null | 'first' | 'new' | 'pick'
  const [platform, setPlatform] = useState('');
  const flushRef = useRef(null);
  const scratch = useMemo(createScratchChannel, []);
  const systemDark = useSystemDark();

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
        loadSettings(),
        backend.listVaults().catch((error) => {
          toast(`Couldn’t read the vault list: ${errorText(error)}`, { tone: 'error' });
          return { vaults: [], last: null, default_path: '' };
        }),
        backend.launchOptions().catch(() => ({}))
      ]);
      setPlatform(launch?.platform || '');
      scratch.setInitial(Boolean(launch?.scratchpad));
      setVaultInfo(info);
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
      }
    })();
  }, []);

  // Theme and settings onto the document.
  useEffect(() => {
    if (!settings) return;
    applyTheme(resolveTheme(settings.theme, settings.customThemes, systemDark), settings.accent);
    applySettings(settings);
    document.documentElement.dataset.vim = settings.vimKeys ? 'on' : 'off';
    setVaultIconChoices(settings.vaultIcons);
  }, [settings, systemDark]);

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

  // Save everything before the window closes.
  useEffect(() => {
    let unlisten = null;
    let alive = true;
    const flush = () => flushRef.current?.();
    backend.window?.onCloseRequested?.(async () => {
      await flush();
    })?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    const onUnload = () => {
      flush();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      alive = false;
      unlisten?.();
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const openVault = useCallback(async (id) => {
    await flushRef.current?.();
    flushRef.current = null;
    setMode(null);
    setCurrent(id);
    backend.setLastVault(id).catch(() => {});
  }, []);

  const app = useMemo(() => ({
    registerFlush(fn) {
      flushRef.current = fn;
    },
    openVault,
    addVault() {
      setMode('new');
    },
    vaultActions: {
      switchVault: openVault,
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
    return <div className="boot" />;
  }

  const vault = vaultInfo.vaults.find((item) => item.id === current);

  return (
    <>
      {mode || !vault ? (
        <Onboarding
          key={mode || 'pick'}
          mode={mode || 'pick'}
          vaultInfo={vaultInfo}
          settings={settings}
          update={update}
          onFinish={async (target) => {
            const info = await refreshVaults();
            if (target) openVault(target.id);
            else if (current && info.vaults.some((item) => item.id === current)) setMode(null);
            else setMode('pick');
          }}
        />
      ) : (
        <Workspace
          key={vault.id}
          vault={vault}
          vaults={vaultInfo.vaults}
          settings={settings}
          update={update}
          app={app}
          platform={platform}
          scratchRequests={scratch}
        />
      )}
      <ResizeEdges platform={platform} />
      <Toaster />
      <Tooltip />
      <MenuHost />
      <DialogHost />
    </>
  );
}

