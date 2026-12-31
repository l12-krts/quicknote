// The note editor: CodeMirror with live preview. One editor view lives for
// the app's life; opening a note swaps its state (each note keeps its own
// undo history, caret and scroll while the app runs).
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, keymap, placeholder, rectangularSelection, crosshairCursor } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { indentUnit } from '@codemirror/language';
import { editorContext } from './context.js';
import { lineBlocks } from './lineBlocks.js';
import { codeHighlighting } from './theme.js';
import { livePreview, setLivePreview, showTableSource } from './livePreview.js';
import { blockTrigger, completions } from './completions.js';
import { editorKeymap, linkClicks, pasteAndDrop, selectionToolbar, symbolTags, trailingLine } from './interactions.js';
import { blockMorph } from './blockMorph.js';
import { mergeText, textChanges } from '../lib/merge3.js';

const onTouch = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);

const states = new Map(); // note id -> { state, scroll }

const markdownSupport = markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: false, extensions: [lineBlocks] });

// The block trigger and the placeholder that names it.
function triggerExtensions(trigger) {
  return [blockTrigger.of(trigger), placeholder(`Start writing, or type ${trigger} for blocks…`)];
}

function createExtensions(ctx, compartments, onDocChange) {
  return [
    editorContext.of(ctx),
    history(),
    drawSelection(),
    dropCursor(),
    rectangularSelection(),
    crosshairCursor(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    indentUnit.of('\t'),
    EditorState.tabSize.of(4),
    markdownSupport,
    codeHighlighting,
    highlightSelectionMatches({ minSelectionLength: 2 }),
    search({ top: true }),
    compartments.autoPair.of(closeBrackets()),
    compartments.attributes.of(EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' })),
    compartments.trigger.of(triggerExtensions(':')),
    livePreview,
    blockMorph,
    symbolTags,
    completions,
    selectionToolbar,
    linkClicks,
    pasteAndDrop,
    trailingLine,
    ...editorKeymap(),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...markdownKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...defaultKeymap
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onDocChange(update);
    })
  ];
}

const Editor = forwardRef(function Editor({ note, settings, context, onDocChange }, ref) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const noteIdRef = useRef(null);
  // The note's text as the editor last matched it (the base for a merge).
  const syncedRef = useRef(null);
  const compartments = useRef({ autoPair: new Compartment(), attributes: new Compartment(), trigger: new Compartment() }).current;
  const changeRef = useRef(onDocChange);
  changeRef.current = onDocChange;
  const extensionsRef = useRef(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  if (!extensionsRef.current) {
    extensionsRef.current = createExtensions(context, compartments, (update) => {
      const isExternal = update.transactions.some((tr) => tr.isUserEvent('external'));
      if (!isExternal) changeRef.current?.(noteIdRef.current, update.view);
    });
  }

  const reconfigure = (view) => {
    const s = settingsRef.current;
    view.dispatch({
      effects: [
        compartments.autoPair.reconfigure(s.autoPair ? closeBrackets() : []),
        compartments.attributes.reconfigure(EditorView.contentAttributes.of({
          spellcheck: s.spellcheck ? 'true' : 'false',
          // Keyboards on a screen help with both, unless told otherwise.
          autocorrect: s.spellcheck || onTouch ? 'on' : 'off',
          autocapitalize: 'sentences'
        })),
        compartments.trigger.reconfigure(triggerExtensions(s.blockTrigger || ':')),
        setLivePreview.of(s.livePreview)
      ]
    });
  };

  const stateFor = (target) => {
    const cached = states.get(target.id);
    if (cached && cached.state.doc.toString() === target.content) return cached;
    return { state: EditorState.create({ doc: target.content, extensions: extensionsRef.current }), scroll: 0 };
  };

  useEffect(() => {
    const view = new EditorView({ parent: hostRef.current, state: EditorState.create({ doc: '', extensions: extensionsRef.current }) });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Open another note.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !note) return;
    if (noteIdRef.current === note.id) return;
    const scroller = hostRef.current?.closest('.note-scroll');
    if (noteIdRef.current) states.set(noteIdRef.current, { state: view.state, scroll: scroller?.scrollTop || 0 });
    noteIdRef.current = note.id;
    syncedRef.current = note.content;
    const { state, scroll } = stateFor(note);
    view.setState(state);
    reconfigure(view);
    requestAnimationFrame(() => {
      if (scroller) scroller.scrollTop = scroll;
    });
  }, [note?.id]);

  // The note changed outside the editor (another app, sync, a rename's link
  // fix). Only what changed is replaced, so the caret stays where it was.
  // Typing not yet handed to the note is merged with the change; should the
  // two clash, the typing stays and the change is kept aside.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !note || noteIdRef.current !== note.id) return;
    const previous = syncedRef.current;
    syncedRef.current = note.content;
    const current = view.state.doc.toString();
    if (current === note.content) return;
    let target = note.content;
    if (view.qnPendingChange && previous != null && current !== previous) {
      const merged = mergeText(previous, current, note.content);
      if (!merged.clean) {
        context?.keepOtherVersion?.(note.id, note.content, previous);
        return;
      }
      target = merged.text;
    }
    view.dispatch({ changes: textChanges(current, target), userEvent: 'external' });
  }, [note?.content]);

  useEffect(() => {
    if (viewRef.current) reconfigure(viewRef.current);
  }, [settings.autoPair, settings.spellcheck, settings.livePreview, settings.blockTrigger]);

  useImperativeHandle(ref, () => ({
    get view() {
      return viewRef.current;
    },
    focus(where) {
      const view = viewRef.current;
      if (!view) return;
      if (where === 'start') view.dispatch({ selection: { anchor: 0 } });
      if (where === 'end') view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    },
    forget(id) {
      states.delete(id);
    },
    showTableSource(view, pos) {
      view.dispatch({ effects: showTableSource.of(pos), selection: { anchor: pos } });
      view.focus();
    }
  }), []);

  return <div className="editor-host" ref={hostRef} />;
});

export default Editor;
