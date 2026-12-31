// What Customize mode knows about the page: the app on the stage, or the
// component or window on its artboard. Boxes are in the surface's own pixels
// ({ x, y, w, h }, as if it weren't zoomed); points on the screen come from
// the pointer.
import { screenRect } from './stage.js';

const boxAround = (box, least) => {
  const x = Math.max(0, (least - box.width) / 2);
  const y = Math.max(0, (least - box.height) / 2);
  return { left: box.left - x, right: box.right + x, top: box.top - y, bottom: box.bottom + y };
};
const holds = (box, { x, y }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

// `root()`: the element; `view()`: { x, y, scale }; `offsetOf(pieceId)`: how
// far a piece still is from its place (it may be gliding).
export function createSurface({ root, view, offsetOf }) {
  const toLocal = ({ x, y }) => {
    const at = view();
    return { x: (x - at.x) / at.scale, y: (y - at.y) / at.scale };
  };
  const toScreen = (box) => {
    const at = view();
    return { x: at.x + box.x * at.scale, y: at.y + box.y * at.scale, w: box.w * at.scale, h: box.h * at.scale };
  };
  // Where the layout has it: without the way it's still gliding.
  const boxOf = (el) => {
    const at = view();
    const rect = screenRect(el);
    const box = { x: (rect.x - at.x) / at.scale, y: (rect.y - at.y) / at.scale, w: rect.width / at.scale, h: rect.height / at.scale };
    for (let piece = el.closest('[data-piece]'); piece; piece = piece.parentElement.closest('[data-piece]')) {
      const { x, y } = offsetOf(piece.dataset.piece);
      box.x -= x;
      box.y -= y;
    }
    return box;
  };
  const query = (selector) => root()?.querySelector(selector) || null;
  const all = (selector) => [...(root()?.querySelectorAll(selector) || [])];
  const isShown = (el) => !el.closest('.side-column.is-closed');
  const elementOf = (id) => query(`[data-piece="${CSS.escape(id)}"]`);
  const zoneElement = (id) => query(`[data-zone="${CSS.escape(id)}"]`);

  return {
    root,
    view,
    toLocal,
    toScreen,
    boxOf,
    elementOf,
    zoneElement,
    isShown,
    size: () => ({ W: root().offsetWidth, H: root().offsetHeight }),
    elements: () => new Map(all('[data-piece]').map((el) => [el.dataset.piece, el])),
    // The piece at a point on the screen: the innermost and topmost one.
    pieceAt(point) {
      let hit = null;
      for (const el of all('[data-piece]')) {
        if (!isShown(el) || !holds(boxAround(screenRect(el), 12), point)) continue;
        const column = el.closest('[data-kind="column"]');
        if (column && !holds(screenRect(column), point)) continue; // scrolled away
        hit = el;
      }
      return hit;
    },
    // A list's pieces but one, in order.
    boxesIn: (zone, skip) => [...(zoneElement(zone)?.children || [])].filter((el) => el.dataset.piece && el.dataset.piece !== skip).map(boxOf),
    isRow(zone) {
      const el = zoneElement(zone);
      return Boolean(el && (el.dataset.kind === 'bar' || el.classList.contains('is-row')));
    },
    // The stacks something may go into: not into itself.
    stacks: (skip) => all('[data-kind="stack"]')
      .filter((el) => isShown(el) && !(skip && el.closest(`[data-piece="${CSS.escape(skip)}"]`)))
      .map((el) => ({ zone: el.dataset.zone, box: boxOf(el), row: el.classList.contains('is-row') })),
    // What floats over the notes, but one: the last is on top.
    panels: (skip) => all('.shell-float > [data-piece]').filter((el) => el.dataset.piece !== skip).map((el) => ({ id: el.dataset.piece, zone: `in:${el.dataset.piece}`, box: boxOf(el) })),
    floatArea: () => boxOf(query('.shell-float')),
    // The shell's measures (see shellZoneAt in drop.js).
    shell() {
      const app = root();
      // Up to what's in them: on a bar of their own, the ends are as wide as
      // there's room.
      const startRight = Math.max(0, ...all('.shell-start > .window-controls, .shell-start > .zone > *').map((el) => boxOf(el)).map((box) => box.x + box.w));
      const endLeft = Math.min(app.offsetWidth, ...all('.shell-end > .window-controls, .shell-end > .zone > *').map((el) => boxOf(el).x));
      const center = zoneElement('center');
      const bottom = query('.shell-bottom');
      const width = (side) => {
        const el = query(`.side-column.is-${side}`);
        return el.classList.contains('is-closed') ? 0 : el.offsetWidth;
      };
      return {
        W: app.offsetWidth,
        H: app.offsetHeight,
        bar: query('.shell-start').offsetHeight,
        startRight,
        endLeft,
        center: center?.children.length ? boxOf(center) : null,
        bottom: bottom.classList.contains('is-empty') ? 0 : bottom.offsetHeight,
        left: width('left'),
        right: width('right')
      };
    }
  };
}

// Where each zone of the shell is, to show it while something is dragged.
export function shellZoneBoxes(shell) {
  const { W, H, bar } = shell;
  const bottom = shell.bottom || 24;
  const low = H - bottom;
  const third = W / 3;
  const left = shell.left || 40;
  const right = shell.right || 40;
  const start = Math.max(shell.startRight, 60);
  const end = Math.min(shell.endLeft, W - 60);
  const middle = shell.center || { x: W / 2 - 80, w: 160 };
  return {
    start: { x: 0, y: 0, w: start, h: bar },
    center: { x: middle.x - 8, y: 0, w: middle.w + 16, h: bar },
    end: { x: end, y: 0, w: W - end, h: bar },
    left: { x: 0, y: bar, w: left, h: low - bar },
    right: { x: W - right, y: bar, w: right, h: low - bar },
    bottomStart: { x: 0, y: low, w: third, h: bottom },
    bottomCenter: { x: third, y: low, w: third, h: bottom },
    bottomEnd: { x: third * 2, y: low, w: third, h: bottom },
    float: { x: shell.left, y: bar, w: W - shell.left - shell.right, h: low - bar }
  };
}
