// What a floating panel has around it while the app is in use, only near the
// pointer: a grip to move it, a button to close it, and edges to resize it.
// Everything goes into the layout, as if it were done in Customize mode.
import React, { useContext, useRef } from 'react';
import { flushSync } from 'react-dom';
import { layoutFor, removePiece, setDoc, updatePiece } from '../lib/interface.js';
import { floatStep, placeOf, snapFloat, snapFloatSize } from '../lib/placing.js';
import { toast } from '../lib/toast.js';
import { interfaceStore } from '../state/interfaceStore.js';
import { IconClose } from '../ui/icons.js';
import { holdBox, panelLeast, stretchedTo, trackPointer } from './floating.js';
import { PieceContext } from './pieces.jsx';

const EDGES = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'];
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export default function FloatChrome({ panel }) {
  const env = useContext(PieceContext);
  const ref = useRef(null);

  const change = (update) => {
    const { id } = layoutFor(interfaceStore.value, env.vault.id);
    flushSync(() => interfaceStore.update((iface) => setDoc(iface, 'layout', id, update)));
  };
  // Its element, its area and where it is now (also midway).
  const measure = () => {
    const el = ref.current.closest('.piece');
    const area = el.offsetParent;
    const box = el.getBoundingClientRect();
    const around = area.getBoundingClientRect();
    return { el, W: area.clientWidth, H: area.clientHeight, box: { x: box.left - around.left, y: box.top - around.top, w: box.width, h: box.height } };
  };
  const put = (box, W, H) => {
    const next = { w: Math.round(box.w), h: Math.round(box.h), place: placeOf(box, W, H) };
    change((layout) => updatePiece(layout, panel.id, next));
    return next;
  };

  const start = (event, edges) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const { el, W, H, box } = measure();
    const hold = holdBox(el);
    hold.set(box);
    el.classList.add('is-held');
    const least = panelLeast(panel);
    const at = ({ dx, dy }) => (edges ? stretchedTo(box, edges, dx, dy, least) : { ...box, x: box.x + dx, y: box.y + dy });
    trackPointer(event, (by) => hold.set(at(by)), ({ kept, velocity, ...by }) => {
      const from = at(by);
      if (!kept || (!by.dx && !by.dy)) {
        hold.settle(from, box, panel, { onRest: () => el.classList.remove('is-held') });
        return;
      }
      const to = edges ? snapFloatSize(from, edges, W, H, least) : snapFloat(from, W, H);
      const next = put(to, W, H);
      hold.settle(from, to, next, { velocity: edges ? null : velocity, onRest: () => el.classList.remove('is-held') });
    });
  };
  const onKey = (event) => {
    const by = ARROWS[event.key];
    if (!by) return;
    event.preventDefault();
    const { W, H, box } = measure();
    put(snapFloat({ ...box, x: box.x + by[0] * floatStep(W), y: box.y + by[1] * floatStep(H) }, W, H), W, H);
  };
  const close = () => {
    const before = interfaceStore.value;
    change((layout) => removePiece(layout, panel.id));
    const after = interfaceStore.value;
    toast('Closed the floating panel', { action: { label: 'Undo', run: () => interfaceStore.value === after && interfaceStore.set(before) } });
  };

  return (
    <div ref={ref} className="float-chrome">
      {EDGES.map((edge) => <span key={edge} className={`float-edge is-${edge}`} onPointerDown={(event) => start(event, edge)} />)}
      <button type="button" className="float-grip" aria-label="Move (arrow keys)" onPointerDown={(event) => start(event, null)} onKeyDown={onKey} />
      <button type="button" className="float-close" aria-label="Close" onClick={close}><IconClose /></button>
    </div>
  );
}
