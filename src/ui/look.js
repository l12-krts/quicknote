// The user's theme and settings on the page, in every window of the app.
import { useEffect, useMemo, useState } from 'react';
import { applySettings } from '../lib/settings.js';
import { applyTheme, resolveTheme } from '../lib/themes.js';
import { setVaultIconChoices } from './VaultIcon.jsx';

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

// `settings`: null until they're loaded.
export function useLook(settings) {
  const systemDark = useSystemDark();
  useEffect(() => {
    if (!settings) return;
    applyTheme(resolveTheme(settings.theme, settings.customThemes, systemDark), settings.accent);
    applySettings(settings);
    const vim = settings.vimKeys ? 'on' : 'off';
    if (document.documentElement.dataset.vim !== vim) document.documentElement.dataset.vim = vim;
    setVaultIconChoices(settings.vaultIcons);
  }, [settings, systemDark]);
}
