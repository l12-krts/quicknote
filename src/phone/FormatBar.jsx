// Formatting above the keyboard, while a note is being written. The editor
// keeps the focus (and the keyboard) while its buttons are used.
import React, { useRef, useState } from 'react';
import { redo, undo } from '@codemirror/commands';
import { BLOCKS, indentLess, indentMore, insertWikiLink, setHeading, toggleBold, toggleCode, toggleHighlight, toggleItalic, toggleLinePrefix, toggleStrike } from '../editor/commands.js';
import { attachFiles } from '../editor/interactions.js';
import { BLOCK_ICONS } from '../ui/paletteCommands.js';
import { showMenu } from '../ui/Menu.jsx';
import { IconAttach, IconBold, IconBulletList, IconCode, IconHeading, IconHighlight, IconIndent, IconItalic, IconKeyboardHide, IconListOrdered, IconOutdent, IconPlus, IconQuote, IconRedo, IconStrike, IconTask, IconUndo, IconWiki } from '../ui/icons.js';

// One tap for each level, then text again.
function nextHeading(view) {
  const line = view.state.doc.lineAt(view.state.selection.main.head).text;
  const level = /^(#{1,6})\s/.exec(line)?.[1].length || 0;
  setHeading(view, level === 0 ? 1 : level < 3 ? level + 1 : level);
}

const BUTTONS = [
  { label: 'Task', icon: IconTask, run: (view) => toggleLinePrefix(view, 'task') },
  { label: 'Bulleted list', icon: IconBulletList, run: (view) => toggleLinePrefix(view, 'bullet') },
  { label: 'Heading', icon: IconHeading, run: nextHeading },
  { label: 'Bold', icon: IconBold, run: toggleBold },
  { label: 'Italic', icon: IconItalic, run: toggleItalic },
  { label: 'Link to note', icon: IconWiki, run: insertWikiLink },
  { label: 'Indent less', icon: IconOutdent, run: indentLess },
  { label: 'Indent more', icon: IconIndent, run: indentMore },
  { label: 'Numbered list', icon: IconListOrdered, run: (view) => toggleLinePrefix(view, 'ordered') },
  { label: 'Quote', icon: IconQuote, run: (view) => toggleLinePrefix(view, 'quote') },
  { label: 'Highlight', icon: IconHighlight, run: toggleHighlight },
  { label: 'Strikethrough', icon: IconStrike, run: toggleStrike },
  { label: 'Code', icon: IconCode, run: toggleCode },
  { label: 'Undo', icon: IconUndo, run: undo },
  { label: 'Redo', icon: IconRedo, run: redo }
];

const keepFocus = (event) => event.preventDefault();

export default function FormatBar({ getView, context }) {
  const run = (command) => () => {
    const view = getView();
    if (view) command(view);
  };
  const insert = (event) => {
    const view = getView();
    if (!view) return;
    showMenu(event.currentTarget.getBoundingClientRect(), [
      { heading: 'Insert' },
      ...BLOCKS.map((block) => ({ label: block.label, icon: BLOCK_ICONS[block.id], run: () => block.run(view, context) }))
    ]);
  };
  return (
    <div className="phone-format" role="toolbar" aria-label="Formatting" onMouseDown={keepFocus}>
      <div className="phone-format-scroll">
        <button type="button" aria-label="Insert" onClick={insert}><IconPlus /></button>
        <button type="button" aria-label="Attach a photo or file" onClick={run((view) => context.attachFiles(view))}><IconAttach /></button>
        {BUTTONS.map(({ label, icon: Icon, run: command }) => (
          <button key={label} type="button" aria-label={label} onClick={run(command)}><Icon /></button>
        ))}
      </div>
      <button type="button" className="phone-format-done" aria-label="Hide keyboard" onClick={() => document.activeElement?.blur()}><IconKeyboardHide /></button>
    </div>
  );
}

// The file field the attach buttons open: { open(view), element }.
export function useAttach() {
  const field = useRef(null);
  const target = useRef(null);
  const [api] = useState(() => ({
    open(view) {
      target.current = view;
      field.current?.click();
    }
  }));
  const element = (
    <input
      ref={field}
      type="file"
      multiple
      hidden
      onChange={(event) => {
        const files = [...event.target.files];
        event.target.value = '';
        if (files.length && target.current) attachFiles(target.current, files);
      }}
    />
  );
  return { open: api.open, element };
}
