// The focus timers: each timer piece has one, kept here so that it runs on
// while its piece is out of sight (a closed column, another tab). Work and
// break follow each other until it's paused.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { toast } from '../lib/toast.js';

const timers = new Map(); // piece id -> { phase, running, endsAt, left }
const listeners = new Set();
let interval = 0;
let tick = 0;

const emit = () => {
  tick += 1;
  for (const listener of listeners) listener();
};

const lengthOf = (phase, { work, rest }) => (phase === 'work' ? work : rest) * 60;

function run() {
  const now = Date.now();
  let running = false;
  for (const [id, timer] of timers) {
    if (!timer.running) continue;
    running = true;
    if (now < timer.endsAt) continue;
    const phase = timer.phase === 'work' ? 'rest' : 'work';
    toast(phase === 'rest' ? `Focus done. Take ${timer.lengths.rest} minutes.` : 'Break over. Back to it.', { duration: 10000 });
    timers.set(id, { ...timer, phase, endsAt: now + lengthOf(phase, timer.lengths) * 1000 });
  }
  if (!running) {
    clearInterval(interval);
    interval = 0;
  }
  emit();
}

const start = () => {
  if (!interval) interval = setInterval(run, 250);
};

export function useTimer(id, lengths) {
  const subscribe = useCallback((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);
  useSyncExternalStore(subscribe, () => tick);
  const timer = timers.get(id) || { phase: 'work', running: false, left: lengths.work * 60, lengths };
  const total = lengthOf(timer.phase, lengths);
  // Another length, while it waits at the start: that one.
  useEffect(() => {
    const current = timers.get(id);
    if (current && !current.running && current.left === lengthOf(current.phase, current.lengths)) timers.delete(id);
    else if (current) timers.set(id, { ...current, lengths });
    emit();
  }, [lengths.work, lengths.rest]);
  const left = Math.min(total, timer.running ? Math.max(0, (timer.endsAt - Date.now()) / 1000) : timer.left);
  return {
    phase: timer.phase,
    running: timer.running,
    left,
    total,
    toggle() {
      timers.set(id, timer.running ? { ...timer, running: false, left, lengths } : { ...timer, running: true, endsAt: Date.now() + left * 1000, lengths });
      start();
      emit();
    },
    skip() {
      const phase = timer.phase === 'work' ? 'rest' : 'work';
      const next = lengthOf(phase, lengths);
      timers.set(id, { phase, running: timer.running, left: next, endsAt: Date.now() + next * 1000, lengths });
      emit();
    },
    reset() {
      timers.delete(id);
      emit();
    }
  };
}
