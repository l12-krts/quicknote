import { Command } from 'cmdk';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export const COMMANDS = [
  { id: 'exit', label: 'exit', hint: 'Go to notes menu' },
  { id: 'settings', label: 'settings', hint: 'Open settings' },
  { id: 'rename', label: 'rename', hint: 'Rename current note' },
  { id: 'copyall', label: 'copyall', hint: 'Copy entire note' },
  { id: 'exportmd', label: 'exportmd', hint: 'Export note as Markdown' },
  { id: 'importmd', label: 'importmd', hint: 'Import a Markdown file as a new note' },
  { id: 'help', label: 'help', hint: 'Help Menu' }
];

// Listed last in the editor's palette while the open note is a scratch note
// (last, so Enter on the palette's first item still runs `exit`).
export const KEEP_COMMAND = { id: 'keep', label: 'keep', hint: 'Save scratchpad to vault' };

// Commands whose own flow already puts focus where it belongs (after `keep` the
// editor hands back the caret the palette saved, as for any closing palette);
// the palette's Enter path skips the `quicknote:focus-editor` dispatch for these ids.
export const NO_REFOCUS_COMMANDS = ['exit', 'rename', 'settings', 'deleteall', 'keep'];

export default function CommandPalette({ open, setOpen, onCommand, commands = COMMANDS, title = 'Commands' }) {
  const inputRef = useRef(null);
  const [query, setQuery] = useState('');
  const [activeValue, setActiveValue] = useState("")

  // A fresh query each time it opens — cleared before the first paint, and not
  // on close, so the list doesn't jump while the palette fades out.
  useLayoutEffect(() => {
    if (open) setQuery('');
  }, [open]);

  // Autofocus input when command palette opens
  useEffect(() => {
    if (open && inputRef.current) {
      // Small delay to ensure the dialog is fully rendered
      setTimeout(() => {
        inputRef.current?.focus();
        const end = inputRef.current?.value?.length ?? 0;
        inputRef.current?.setSelectionRange(end, end);
        window.dispatchEvent(new CustomEvent('quicknote:hide-cursor'));
      }, 10);
    } else if (!open) {
      window.dispatchEvent(new CustomEvent('quicknote:show-cursor'));
    }
  }, [open]);

  const runCommand = (id) => {
    onCommand?.(id);
    setOpen(false);
  };

  const handleInputKeyDown = (event) => {
    if ((event.key === 'j' || event.key === 'k') && !query.trim() && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const nextEvent = new KeyboardEvent('keydown', {
        key: event.key === 'j' ? 'ArrowDown' : 'ArrowUp',
        bubbles: true
      });
      event.currentTarget.dispatchEvent(nextEvent);
      return;
    }

    if (event.key === 'j' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const nextEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true });
      event.currentTarget.dispatchEvent(nextEvent);
      return;
    }
    if (event.key === 'k' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const nextEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true });
      event.currentTarget.dispatchEvent(nextEvent);
      return;
    }

    if (event.key !== 'Enter') return;
    event.preventDefault(); // Prevent propagation and default behavior immediately
    const value = query.trim().toLowerCase();
    if (!value) {
      if (activeValue) {
        runCommand(activeValue);
        // Only focus editor for commands that don't already manage focus themselves.
        if (!NO_REFOCUS_COMMANDS.includes(activeValue)) {
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('quicknote:focus-editor'));
          }, 10);
        }
      }
      return;
    }



    const exactMatch = commands.find((command) => command.label === value);
    const prefixMatch = commands.find((command) => command.label.startsWith(value));
    const looseMatch = commands.find((command) => command.label.includes(value));
    const match = exactMatch || prefixMatch || looseMatch;
    if (!match) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    runCommand(match.id);
    if (!NO_REFOCUS_COMMANDS.includes(match.id)) {
      window.dispatchEvent(new CustomEvent('quicknote:focus-editor'));
    }
  };

  return (
    
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      className="bg-black/0"
    >
      {/* The dim and the panel fade / scale in and out ([cmdk-dialog][data-state]
          in styles.css; the dialog stays mounted until the exit has played). */}
      <div className='fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]' />
      <div className="fixed inset-0 flex items-center justify-center p-4 z-50 overflow-hidden">
      <Command value={activeValue} onValueChange={setActiveValue} className="qn-command !rounded-[32px] bg-zinc-900 border border-zinc-800 text-white p-4 w-full max-w-sm shadow-lg overflow-hidden">
        <Command.Input
          ref={inputRef}
          value={query}
          onValueChange={setQuery}
          onKeyDown={handleInputKeyDown}
          placeholder="Type a command or search..."
          className="qn-input qn-command-input bg-zinc-800 text-zinc-100 border-none p-3 mb-2 outline-none focus:outline-none w-full" 
        />
        <Command.List className="max-h-60 overflow-y-auto p-2 overflow-x-hidden no-scrollbar">
          <Command.Empty>No results found.</Command.Empty>

          <Command.Group heading={title}>
            {commands.map((command) => (
              <Command.Item
                key={command.id}
                value={command.id}
                onSelect={() => runCommand(command.id)}
                className="qn-command-item p-2 data-[selected=true]:bg-zinc-800 data-[selected=true]:text-zinc-100 flex items-center justify-between"
              >
                <div className="flex flex-col">
                  <span className="text-sm">{command.label}</span>
                </div>
              </Command.Item>
            ))}
          </Command.Group>
        </Command.List>
      </Command>
      </div>
    </Command.Dialog>
    
  );
}
