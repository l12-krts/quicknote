// The menu of the vault switcher: in the files column, and as a piece of its
// own (custom/pieces.jsx).
import { vaultIconComponent } from './VaultIcon.jsx';
import { IconFolder, IconPlus, IconSettings } from './icons.js';

export const vaultMenuItems = (vault, vaults, actions) => [
  { heading: 'Vaults' },
  ...vaults.map((item) => ({
    label: item.name,
    icon: vaultIconComponent(item),
    checked: item.id === vault.id,
    disabled: item.exists === false,
    run: () => item.id !== vault.id && actions.switchVault(item.id)
  })),
  'separator',
  { label: 'Add vault…', icon: IconPlus, run: () => actions.addVault() },
  { label: 'Manage vaults…', icon: IconSettings, run: () => actions.openSettings('vaults') },
  { label: 'Show vault in folder', icon: IconFolder, run: () => actions.reveal('') }
];
