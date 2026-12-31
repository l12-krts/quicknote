// The graph: every note, and a line for each [[link]] between two notes.
// Drag the background to pan (it glides on after a flick), scroll or pinch
// to zoom (eased toward the target, around the pointer), drag a note to move
// it, click one to open it. Hovering a note lights it and its neighbours.
// "Current note" shows only what is within two links of the open note.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import { Segmented, Switch } from './controls.jsx';
import { IconFit, IconZoomIn, IconZoomOut } from './icons.js';

const MIN_K = 0.15;
const MAX_K = 4;
const ZOOM_TAU = 55; // ms: time constant of the eased zoom (≈95% there in 165ms)
const MOVE_TAU = 70; // ms: of animated moves (fit, zoom buttons)
const FRICTION = 0.0042; // per ms: how fast a flicked pan slows down
const clampK = (k) => Math.min(MAX_K, Math.max(MIN_K, k));

function cssVar(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function buildGraph(store, mode, activeId, showOrphans) {
  const { outgoing } = store.linkIndex;
  const notes = store.list.filter((note) => !note.scratch);
  const edges = [];
  const seen = new Set();
  for (const [from, targets] of outgoing) {
    for (const to of targets) {
      const key = from < to ? `${from}|${to}` : `${to}|${from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: from, target: to });
    }
  }
  const degree = new Map();
  for (const edge of edges) {
    degree.set(edge.source, (degree.get(edge.source) || 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) || 0) + 1);
  }
  let keep = null;
  if (mode === 'local' && activeId) {
    const adjacent = new Map();
    for (const edge of edges) {
      if (!adjacent.has(edge.source)) adjacent.set(edge.source, []);
      if (!adjacent.has(edge.target)) adjacent.set(edge.target, []);
      adjacent.get(edge.source).push(edge.target);
      adjacent.get(edge.target).push(edge.source);
    }
    keep = new Set([activeId]);
    let frontier = [activeId];
    for (let depth = 0; depth < 2; depth += 1) {
      const next = [];
      for (const id of frontier) for (const other of adjacent.get(id) || []) if (!keep.has(other)) { keep.add(other); next.push(other); }
      frontier = next;
    }
  }
  const nodes = notes
    .filter((note) => (keep ? keep.has(note.id) : showOrphans || degree.get(note.id) || note.id === activeId))
    .map((note) => ({ id: note.id, title: note.title, degree: degree.get(note.id) || 0 }));
  const ids = new Set(nodes.map((node) => node.id));
  return { nodes, links: edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) };
}

// Same notes, same names, same links: the drawn graph can stay as it is.
function sameGraph(a, b) {
  return a.nodes.length === b.nodes.length && a.links.length === b.links.length
    && a.nodes.every((node, i) => node.id === b.nodes[i].id && node.title === b.nodes[i].title && node.degree === b.nodes[i].degree)
    && a.links.every((link, i) => link.source === b.links[i].source && link.target === b.links[i].target);
}

export default function GraphView({ store, activeId, onOpen }) {
  const [mode, setMode] = useState('all');
  const [showOrphans, setShowOrphans] = useState(true);
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const controls = useRef(null); // { zoomBy, fit }, from the canvas effect
  // The same object while nothing in it changed: typing in a note beside the
  // graph doesn't lay it out from scratch.
  const drawn = useRef(null);
  const graph = useMemo(() => {
    const next = buildGraph(store, mode, activeId, showOrphans);
    if (!drawn.current || !sameGraph(drawn.current, next)) drawn.current = next;
    return drawn.current;
  }, [store.version, mode, activeId, showOrphans]);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  useEffect(() => controls.current?.redraw(), [activeId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const ctx = canvas.getContext('2d');
    const nodes = graph.nodes.map((node) => ({ ...node }));
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const links = graph.links.map((link) => ({ source: byId.get(link.source), target: byId.get(link.target) }));
    const neighbours = new Map(nodes.map((node) => [node.id, new Set()]));
    for (const link of links) {
      neighbours.get(link.source.id).add(link.target.id);
      neighbours.get(link.target.id).add(link.source.id);
    }
    const radius = (node) => 3.5 + Math.sqrt(node.degree) * 1.8;

    const colors = {
      node: cssVar('--muted', '#8c8c95'),
      line: cssVar('--border', '#2d2d32'),
      text: cssVar('--text', '#ececef'),
      accent: cssVar('--accent', '#7c9cff'),
      bg: cssVar('--bg', '#151517')
    };
    const font = cssVar('--font-ui', 'system-ui');
    const reduced = document.documentElement.dataset.motion === 'reduced';

    let width = 0;
    let height = 0;
    let view = { x: 0, y: 0, k: 1 };
    let hover = null;
    let focus = 0; // 0..1, eases toward 1 while hovering
    let frame = 0;
    let dragging = null; // { node } or { pan: true }
    let down = null;
    let fitted = false;
    // Motion: `goal` is where an animated zoom or move is heading; `glide`
    // is the velocity (px/ms) a released pan keeps, slowed by friction.
    let goal = null; // { k, x, y } with an anchor { ax, ay, wx, wy } for zooms
    let glide = null; // { vx, vy }
    let samples = []; // recent pan positions, for the release velocity
    let lastTime = 0;

    const simulation = forceSimulation(nodes)
      .force('link', forceLink(links).distance(56).strength(0.5))
      .force('charge', forceManyBody().strength(-140).distanceMax(420))
      .force('center', forceCenter(0, 0))
      .force('collide', forceCollide().radius((node) => radius(node) + 6))
      .force('x', forceX(0).strength(0.05))
      .force('y', forceY(0).strength(0.05))
      .stop();
    simulation.tick(reduced ? 300 : 120);

    const fitView = () => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of nodes) {
        minX = Math.min(minX, node.x);
        minY = Math.min(minY, node.y);
        maxX = Math.max(maxX, node.x);
        maxY = Math.max(maxY, node.y);
      }
      const k = Math.min(1.6, Math.max(0.25, Math.min((width - 120) / (maxX - minX || 1), (height - 120) / (maxY - minY || 1))));
      return { k, x: width / 2 - ((minX + maxX) / 2) * k, y: height / 2 - ((minY + maxY) / 2) * k };
    };
    const fit = (animated = false) => {
      if (!nodes.length || !width) return;
      glide = null;
      if (animated && !reduced) {
        goal = fitView();
        request();
      } else {
        goal = null;
        view = fitView();
      }
    };

    // Zoom by `factor` around a screen point, eased (or at once for pinches,
    // which arrive as a smooth stream already).
    const zoomAt = (factor, ax, ay, immediate = false) => {
      glide = null;
      const fromK = goal?.anchor && !immediate ? goal.k : view.k;
      const k = clampK(fromK * factor);
      // The world point under the anchor stays under it.
      const wx = (ax - view.x) / view.k;
      const wy = (ay - view.y) / view.k;
      if (immediate || reduced) {
        goal = null;
        view = { k, x: ax - wx * k, y: ay - wy * k };
      } else {
        goal = { k, anchor: { ax, ay, wx, wy } };
      }
      request();
    };

    // One step of the zoom, move and glide animations; true while moving.
    const step = (now) => {
      const dt = Math.min(48, lastTime ? now - lastTime : 16);
      lastTime = now;
      let moving = false;
      if (goal?.anchor) {
        const { ax, ay, wx, wy } = goal.anchor;
        const t = 1 - Math.exp(-dt / ZOOM_TAU);
        let k = view.k + (goal.k - view.k) * t;
        if (Math.abs(goal.k - k) < 0.002 * goal.k) k = goal.k;
        view = { k, x: ax - wx * k, y: ay - wy * k };
        if (k === goal.k) goal = null;
        else moving = true;
      } else if (goal) {
        const t = 1 - Math.exp(-dt / MOVE_TAU);
        const next = { k: view.k + (goal.k - view.k) * t, x: view.x + (goal.x - view.x) * t, y: view.y + (goal.y - view.y) * t };
        if (Math.abs(next.x - goal.x) < 0.3 && Math.abs(next.y - goal.y) < 0.3 && Math.abs(next.k - goal.k) < 0.001) {
          view = { k: goal.k, x: goal.x, y: goal.y };
          goal = null;
        } else {
          view = next;
          moving = true;
        }
      }
      if (glide) {
        view = { ...view, x: view.x + glide.vx * dt, y: view.y + glide.vy * dt };
        const decay = Math.exp(-FRICTION * dt);
        glide = { vx: glide.vx * decay, vy: glide.vy * decay };
        if (Math.hypot(glide.vx, glide.vy) < 0.01) glide = null;
        else moving = true;
      }
      if (!moving) lastTime = 0;
      return moving;
    };

    const draw = (now = performance.now()) => {
      frame = 0;
      const moving = step(now);
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.translate(view.x, view.y);
      ctx.scale(view.k, view.k);
      const lit = hover ? neighbours.get(hover.id) : null;
      const target = hover ? 1 : 0;
      focus += (target - focus) * (reduced ? 1 : 0.22);
      if (Math.abs(target - focus) < 0.01) focus = target;
      const dim = 1 - focus * 0.8;

      ctx.lineWidth = 1 / view.k;
      for (const link of links) {
        const on = hover && (link.source === hover || link.target === hover);
        ctx.globalAlpha = on ? 1 : hover ? dim * 0.8 : 0.9;
        ctx.strokeStyle = on ? colors.accent : colors.line;
        ctx.lineWidth = (on ? 1.5 : 1) / view.k;
        ctx.beginPath();
        ctx.moveTo(link.source.x, link.source.y);
        ctx.lineTo(link.target.x, link.target.y);
        ctx.stroke();
      }
      for (const node of nodes) {
        const isHover = node === hover;
        const isLit = isHover || lit?.has(node.id);
        const isActive = node.id === activeRef.current;
        ctx.globalAlpha = !hover || isLit ? 1 : dim;
        ctx.fillStyle = isHover || isActive ? colors.accent : isLit ? colors.text : colors.node;
        ctx.beginPath();
        ctx.arc(node.x, node.y, radius(node) + (isHover ? 1.5 : 0), 0, Math.PI * 2);
        ctx.fill();
        if (isActive) {
          ctx.strokeStyle = colors.accent;
          ctx.globalAlpha *= 0.35;
          ctx.lineWidth = 3 / view.k;
          ctx.beginPath();
          ctx.arc(node.x, node.y, radius(node) + 4, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      // Labels: everything once zoomed in, else only what's lit.
      const labelAlpha = Math.max(0, Math.min(1, (view.k - 0.75) / 0.5));
      ctx.font = `500 ${10 / view.k}px ${font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const node of nodes) {
        const isLit = node === hover || lit?.has(node.id) || node.id === activeRef.current;
        let alpha = hover ? (isLit ? 1 : labelAlpha * dim) : Math.max(labelAlpha, node.id === activeRef.current ? 1 : 0);
        if (alpha <= 0.02) continue;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = node === hover ? colors.text : cssVarSoft;
        const label = node.title.length > 28 ? `${node.title.slice(0, 27)}…` : node.title;
        ctx.fillText(label, node.x, node.y + radius(node) + 3 / view.k);
      }
      ctx.restore();
      if (focus !== target || moving) request();
    };
    const cssVarSoft = cssVar('--text-soft', '#c9c9cf');
    const request = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };

    simulation.on('tick', request);

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      if (!fitted) {
        fit();
        fitted = true;
      }
      request();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(wrap);
    resize();
    if (!reduced) simulation.alpha(0.3).restart();

    const toWorld = (event) => {
      const rect = canvas.getBoundingClientRect();
      return { x: (event.clientX - rect.left - view.x) / view.k, y: (event.clientY - rect.top - view.y) / view.k };
    };
    const nodeAt = (point) => {
      let best = null;
      let bestDistance = Infinity;
      for (const node of nodes) {
        const distance = Math.hypot(node.x - point.x, node.y - point.y);
        if (distance < radius(node) + 6 / view.k && distance < bestDistance) {
          best = node;
          bestDistance = distance;
        }
      }
      return best;
    };

    const onPointerDown = (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      const point = toWorld(event);
      const node = nodeAt(point);
      down = { x: event.clientX, y: event.clientY, node, moved: false };
      // Grabbing stops a glide or a move where it is.
      glide = null;
      if (goal && !goal.anchor) goal = null;
      samples = [{ t: event.timeStamp, x: event.clientX, y: event.clientY }];
      if (node) {
        dragging = { node };
        node.fx = node.x;
        node.fy = node.y;
        if (!reduced) simulation.alphaTarget(0.2).restart();
      } else {
        dragging = { pan: true, x: event.clientX - view.x, y: event.clientY - view.y };
      }
    };
    const onPointerMove = (event) => {
      if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 3) down.moved = true;
      if (dragging?.node) {
        const point = toWorld(event);
        dragging.node.fx = point.x;
        dragging.node.fy = point.y;
        if (reduced) {
          dragging.node.x = point.x;
          dragging.node.y = point.y;
        }
        request();
        return;
      }
      if (dragging?.pan) {
        if (goal?.anchor) {
          // Panning during an eased zoom: settle the zoom where it is.
          goal = null;
          dragging = { pan: true, x: event.clientX - view.x, y: event.clientY - view.y };
        }
        view = { ...view, x: event.clientX - dragging.x, y: event.clientY - dragging.y };
        samples.push({ t: event.timeStamp, x: event.clientX, y: event.clientY });
        while (samples.length > 2 && event.timeStamp - samples[0].t > 80) samples.shift();
        request();
        return;
      }
      const node = nodeAt(toWorld(event));
      if (node !== hover) {
        hover = node;
        canvas.style.cursor = node ? 'pointer' : 'grab';
        request();
      }
    };
    const onPointerUp = (event) => {
      if (dragging?.node) {
        dragging.node.fx = null;
        dragging.node.fy = null;
        simulation.alphaTarget(0);
      }
      if (down && !down.moved && down.node) openRef.current(down.node.id, event.ctrlKey || event.metaKey || event.button === 1 ? { where: 'tab' } : {});
      // A pan let go while moving keeps going and slows down.
      if (dragging?.pan && down?.moved && !reduced && samples.length > 1) {
        const last = samples[samples.length - 1];
        const first = samples[0];
        const dt = last.t - first.t;
        if (dt > 0 && event.timeStamp - last.t < 60) {
          const vx = (last.x - first.x) / dt;
          const vy = (last.y - first.y) / dt;
          const speed = Math.hypot(vx, vy);
          if (speed > 0.15) {
            const cap = Math.min(1, 4 / speed); // at most 4 px/ms
            glide = { vx: vx * cap, vy: vy * cap };
            request();
          }
        }
      }
      samples = [];
      dragging = null;
      down = null;
      canvas.releasePointerCapture?.(event.pointerId);
    };
    const onWheel = (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      // Lines (deltaMode 1) are about 33px each.
      const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
      // A pinch (ctrlKey) is already a smooth stream: follow it directly.
      // A wheel notch eases toward its target.
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018));
      zoomAt(factor, mx, my, event.ctrlKey && Math.abs(delta) < 40);
    };

    controls.current = {
      redraw: request,
      zoomBy: (factor) => zoomAt(factor, width / 2, height / 2),
      fit: () => fit(true)
    };
    const onLeave = () => {
      if (!dragging && hover) {
        hover = null;
        request();
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.style.cursor = 'grab';

    return () => {
      controls.current = null;
      simulation.stop();
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [graph]);

  return (
    <div className="graph-view" aria-label="Graph">
      <div className="graph-toolbar">
        <Segmented
          label="Show"
          value={mode}
          onChange={setMode}
          options={[{ value: 'all', label: 'All notes' }, { value: 'local', label: 'Current note', disabled: !activeId }]}
        />
        {mode === 'all' && (
          <label className="graph-option">
            <Switch label="Unlinked notes" checked={showOrphans} onChange={setShowOrphans} />
            Unlinked notes
          </label>
        )}
        <span className="graph-stats">{graph.nodes.length} notes · {graph.links.length} links</span>
      </div>
      <div className="graph-canvas" ref={wrapRef}>
        <canvas ref={canvasRef} />
        {graph.nodes.length > 0 && (
          <div className="graph-zoom" role="group" aria-label="Zoom">
            <button type="button" className="icon-button is-small" aria-label="Zoom in" data-tip="Zoom in" data-tip-side="right" onClick={() => controls.current?.zoomBy(1.4)}>
              <IconZoomIn />
            </button>
            <button type="button" className="icon-button is-small" aria-label="Zoom out" data-tip="Zoom out" data-tip-side="right" onClick={() => controls.current?.zoomBy(1 / 1.4)}>
              <IconZoomOut />
            </button>
            <button type="button" className="icon-button is-small" aria-label="Fit to view" data-tip="Fit to view" data-tip-side="right" onClick={() => controls.current?.fit()}>
              <IconFit />
            </button>
          </div>
        )}
        {!graph.nodes.length && <div className="graph-empty">No linked notes yet. Link notes with [[Note name]].</div>}
      </div>
    </div>
  );
}
