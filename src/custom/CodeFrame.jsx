// A component's own code, in its locked-down frame (lib/sandbox.js). This is
// the app's side: it answers what the code may ask (reading notes, nothing
// else), sends it the theme's colors, and tells it when notes change.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { sandboxPage } from '../lib/sandbox.js';
import { tasksIn } from '../lib/tasks.js';

const COLORS = ['--bg', '--surface', '--surface-2', '--text', '--text-soft', '--muted', '--border', '--accent', '--accent-soft', '--danger'];
const CHANGE_MS = 400;

const themeNow = () => {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(COLORS.map((name) => [name, style.getPropertyValue(name).trim()]));
};

const about = (note) => ({ id: note.id, title: note.title, folder: note.folder, pinned: note.pinned, createdAt: note.createdAt, updatedAt: note.updatedAt });

const ANSWERS = {
  notes: ({ store }) => store.list.filter((note) => !note.scratch).map(about),
  note({ store }, arg) {
    const note = store.get(arg) || store.resolve(arg);
    return note && !note.scratch ? { ...about(note), content: note.content } : null;
  },
  current({ store, activeId }) {
    const note = activeId && store.get(activeId);
    return note && !note.scratch ? { ...about(note), content: note.content } : null;
  },
  tasks: ({ store }) => store.list.filter((note) => !note.scratch).flatMap((note) => tasksIn(note.content).map((task) => ({ ...task, note: note.id, noteTitle: note.title })))
};

export default function CodeFrame({ code, store, version, activeId, title = 'Code' }) {
  const ref = useRef(null);
  const [problem, setProblem] = useState('');
  const page = useMemo(() => sandboxPage(code), [code.html, code.css, code.js]);
  const latest = useRef(null);
  latest.current = { store, activeId };
  const send = (message) => ref.current?.contentWindow?.postMessage(message, '*');

  useEffect(() => {
    setProblem('');
    const onMessage = (event) => {
      if (event.source !== ref.current?.contentWindow || !event.data?.quicknote) return;
      const { quicknote: kind, id, name, arg, message } = event.data;
      if (kind === 'error') setProblem(String(message || 'Something went wrong').slice(0, 300));
      if (kind !== 'ask') return;
      const answer = Object.hasOwn(ANSWERS, name) ? ANSWERS[name] : null;
      try {
        if (!answer) throw new Error(`There’s no “${name}”`);
        send({ quicknote: 'answer', id, value: answer(latest.current, typeof arg === 'string' ? arg : '') });
      } catch (error) {
        send({ quicknote: 'answer', id, error: String(error?.message || error) });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [page]);

  // The theme is a set of variables on the root element.
  useEffect(() => {
    const observer = new MutationObserver(() => send({ quicknote: 'theme', theme: themeNow() }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-scheme'] });
    return () => observer.disconnect();
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return undefined;
    }
    const timer = setTimeout(() => send({ quicknote: 'change' }), CHANGE_MS);
    return () => clearTimeout(timer);
  }, [version, activeId]);

  return (
    <div className="piece-code">
      <iframe
        ref={ref}
        // A new page is a new frame.
        key={page}
        title={title}
        sandbox="allow-scripts"
        srcDoc={page}
        onLoad={() => {
          // Once more in case the code's own frame was still on its way.
          const tell = () => send({ quicknote: 'theme', theme: themeNow() });
          tell();
          setTimeout(tell, 200);
        }}
      />
      {problem && <p className="piece-problem" role="status">{problem}</p>}
    </div>
  );
}
