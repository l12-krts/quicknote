// Autocomplete: `[[` lists notes to link to; the block trigger (`:` by
// default, or `/`, see Settings → Editor) at the start of a line or after a
// space lists blocks to insert. Neither opens inside code.
import { autocompletion, startCompletion } from '@codemirror/autocomplete';
import { Facet } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { contextOf } from './context.js';
import { BLOCKS } from './commands.js';
import { fuzzyMatch, isWordAnchored } from '../lib/search.js';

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

export const blockTrigger = Facet.define({ combine: (values) => (values.length ? values[values.length - 1] : ':') });

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function inCode(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (/^(FencedCode|CodeBlock|InlineCode|CodeText|HTMLBlock|Comment)/.test(node.name)) return true;
  }
  return false;
}

function blockSource(context) {
  const trigger = context.state.facet(blockTrigger);
  const before = context.matchBefore(new RegExp(`(?:^|\\s)${escapeRegExp(trigger)}[\\w-]*$`));
  if (!before) return null;
  const at = before.text.lastIndexOf(trigger);
  const from = before.from + at;
  const query = before.text.slice(at + 1);
  // Not in the middle of a word: `/` or `:` typed before text stays itself.
  if (!context.explicit && !query && /\S/.test(context.state.sliceDoc(context.pos, context.pos + 1))) return null;
  if (inCode(context.state, from)) return null;
  const ctx = contextOf(context.view);
  // Label matches first (as a substring, or by letters that start words),
  // then keyword prefixes (`:hr` finds Divider); best first.
  const ranked = BLOCKS.map((block, index) => {
    if (!query) return { block, score: -index };
    const label = fuzzyMatch(query, block.label);
    if (label && isWordAnchored(block.label, label.indices)) return { block, score: 10000 + label.score };
    const words = String(block.keywords || '').toLowerCase().split(/\s+/);
    if (words.some((word) => word.startsWith(query.toLowerCase()))) return { block, score: -index };
    return null;
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  const options = ranked.map(({ block }, index) => ({
    label: `${trigger}${block.label}`,
    displayLabel: block.label,
    detail: block.hint,
    type: `block-${block.id}`,
    boost: 99 - Math.min(index, 198),
    apply: (view, _completion, applyFrom, applyTo) => {
      view.dispatch({ changes: { from: applyFrom, to: applyTo }, userEvent: 'delete.complete' });
      block.run(view, ctx);
    }
  }));
  if (!options.length) return null;
  return { from, options, filter: false };
}

export const completions = autocompletion({
  override: [wikiLinkSource, blockSource],
  icons: false,
  closeOnBlur: true,
  activateOnTyping: true,
  maxRenderedOptions: 40,
  optionClass: (option) => `cm-completion-${String(option.type || '').split('-')[0]}`
});

export { startCompletion };
