// Autocomplete: `[[` lists notes to link to, `/` at the start of a line or
// after a space lists blocks to insert.
import { autocompletion, startCompletion } from '@codemirror/autocomplete';
import { contextOf } from './context.js';
import { BLOCKS } from './commands.js';
import { fuzzyMatch } from '../lib/search.js';

function wikiLinkSource(context) {
  const before = context.matchBefore(/\[\[[^[\]\n|]*$/);
  if (!before) return null;
  const query = before.text.slice(2);
  const from = before.from + 2;
  const ctx = contextOf(context.view);
  const notes = ctx.linkSuggestions?.(query) || [];
  const options = notes.map((item, index) => ({
    label: item.link,
    displayLabel: item.title,
    detail: item.folder || '',
    type: 'note',
    boost: -index,
    apply: (view, _completion, applyFrom, applyTo) => {
      const after = view.state.sliceDoc(applyTo, applyTo + 2);
      const insert = `${item.link}]]`;
      view.dispatch({
        changes: { from: applyFrom, to: applyTo + (after === ']]' ? 2 : 0), insert },
        selection: { anchor: applyFrom + insert.length },
        userEvent: 'input.complete'
      });
    }
  }));
  const typed = query.trim();
  if (typed && !notes.some((item) => item.title.toLowerCase() === typed.toLowerCase())) {
    options.push({
      label: typed,
      displayLabel: `Create “${typed}”`,
      type: 'create',
      boost: -999,
      apply: (view, _completion, applyFrom, applyTo) => {
        const after = view.state.sliceDoc(applyTo, applyTo + 2);
        const insert = `${typed}]]`;
        view.dispatch({
          changes: { from: applyFrom, to: applyTo + (after === ']]' ? 2 : 0), insert },
          selection: { anchor: applyFrom + insert.length },
          userEvent: 'input.complete'
        });
      }
    });
  }
  return { from, options, filter: false, validFor: /^[^[\]\n|]*$/ };
}

function slashSource(context) {
  const before = context.matchBefore(/(?:^|\s)[/:][\w-]*$/);
  if (!before) return null;
  const at = before.text.search(/[/:]/);
  const from = before.from + at;
  const trigger = before.text[at];
  const query = before.text.slice(at + 1);
  // `:` only when a word follows (`:table`), so a typed colon stays a colon.
  if (trigger === ':' && !query) return null;
  if (!context.explicit && trigger === '/' && /\S/.test(context.state.sliceDoc(context.pos, context.pos + 1))) return null;
  const ctx = contextOf(context.view);
  const options = BLOCKS.map((block) => {
    const match = query ? (fuzzyMatch(query, block.label) || fuzzyMatch(query, block.keywords)) : { score: 0 };
    if (!match) return null;
    return {
      label: `${trigger}${block.label}`,
      displayLabel: block.label,
      detail: block.hint,
      type: `block-${block.id}`,
      boost: match.score / 100,
      apply: (view, _completion, applyFrom, applyTo) => {
        view.dispatch({ changes: { from: applyFrom, to: applyTo }, userEvent: 'delete.complete' });
        block.run(view, ctx);
      }
    };
  }).filter(Boolean);
  if (!options.length) return null;
  return { from, options, filter: false };
}

export const completions = autocompletion({
  override: [wikiLinkSource, slashSource],
  icons: false,
  closeOnBlur: true,
  activateOnTyping: true,
  maxRenderedOptions: 40,
  optionClass: (option) => `cm-completion-${String(option.type || '').split('-')[0]}`,
  addToOptions: [
    {
      render(completion) {
        if (!String(completion.type || '').startsWith('block-')) return null;
        const icon = document.createElement('span');
        icon.className = 'cm-completion-icon-block';
        icon.textContent = completion.detail?.slice(0, 3) || '';
        return icon;
      },
      position: 20
    }
  ]
});

export { startCompletion };
