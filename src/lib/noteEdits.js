// What is typed in the editors, on its way to the notes a beat later.
//
// An edit is kept as the note's id together with the editor *state* it left
// behind, both taken when it was made. The editor itself is never asked
// later: it may be showing another note by then, and that note's text would
// be saved as this one's.
const HAND_OVER_MS = 120;

// `save(id, text)` gives a note its new text.
export function createNoteEdits(save, delay = HAND_OVER_MS) {
  let pending = null; // { id, view, state, timer }

  const flush = () => {
    const item = pending;
    if (!item) return;
    clearTimeout(item.timer);
    pending = null;
    if (item.view.qnPending === item.id) item.view.qnPending = null;
    save(item.id, item.state.doc.toString());
  };

  // The note `id` is `state` now, in `view`. `external`: not typed there but
  // brought in from outside, so there's nothing to hand over; what was typed
  // before it goes along with it, though.
  const change = (id, state, view, external = false) => {
    if (!id) return;
    const same = pending?.id === id && pending.view === view;
    if (external) {
      if (same) pending.state = state;
      return;
    }
    if (pending && !same) flush();
    clearTimeout(pending?.timer);
    // The editor merges a change from outside with what's still on its way.
    view.qnPending = id;
    pending = { id, view, state, timer: setTimeout(flush, delay) };
  };

  return { flush, change };
}
