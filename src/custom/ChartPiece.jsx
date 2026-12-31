// A chart of a table in a note: bars, a line or a pie. One series, so one
// color; what a mark stands for is on the axis, and its value shows while the
// pointer (or the keyboard) is on it.
import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatShare, pieSlices } from '../lib/charts.js';

const HEIGHT_MIN = 60;
const PIE_MOST = 7; // more slices than colors: the rest are "Other"

function useSize() {
  const ref = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    const measure = () => setSize((now) => (now.w === el.clientWidth && now.h === el.clientHeight ? now : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

// Round numbers from the least to the greatest value, 0 included for bars.
export function ticksFor(min, max, count) {
  if (min === max) return min === 0 ? [0, 1] : [Math.min(0, min), Math.max(0, max)];
  const rough = (max - min) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough);
  const ticks = [];
  for (let n = Math.floor(min / step); n * step < max + step * 0.999; n += 1) ticks.push(Number((n * step).toPrecision(12)));
  return ticks;
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

const cut = (text, most) => (text.length > most ? `${text.slice(0, Math.max(1, most - 1))}…` : text);

// A bar with its data end rounded, square on the zero line.
function barPath(x, width, zero, y) {
  const height = Math.abs(zero - y);
  const r = Math.min(4, width / 2, height);
  const s = y < zero ? 1 : -1;
  return `M${x} ${zero}V${y + s * r}Q${x} ${y} ${x + r} ${y}H${x + width - r}Q${x + width} ${y} ${x + width} ${y + s * r}V${zero}Z`;
}

function XYChart({ items, as, label }) {
  const [ref, { w, h }] = useSize();
  const [focus, setFocus] = useState(-1);
  const clip = useId();
  const drawn = useMemo(() => {
    if (!w || h < HEIGHT_MIN) return null;
    const values = items.map((item) => item.value);
    const low = as === 'bars' ? Math.min(0, ...values) : Math.min(...values);
    const high = as === 'bars' ? Math.max(0, ...values) : Math.max(...values);
    const ticks = ticksFor(low, high, Math.max(2, Math.floor((h - 30) / 44)));
    const names = ticks.map((tick) => compact.format(tick));
    const left = Math.max(...names.map((name) => name.length)) * 6.4 + 10;
    const plot = { left, right: w - 6, top: 10, bottom: h - 20 };
    const y = (value) => plot.bottom - ((value - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * (plot.bottom - plot.top);
    const slot = (plot.right - plot.left) / items.length;
    const x = (index) => (as === 'line' && items.length > 1 ? plot.left + 4 + ((plot.right - plot.left - 8) * index) / (items.length - 1) : plot.left + slot * (index + 0.5));
    const every = Math.max(1, Math.ceil((items.length * 44) / (plot.right - plot.left)));
    return { ticks, names, plot, y, x, slot, every };
  }, [items, as, w, h]);

  const pick = (event) => {
    if (!drawn) return;
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * w;
    let best = 0;
    for (let i = 1; i < items.length; i += 1) if (Math.abs(drawn.x(i) - at) < Math.abs(drawn.x(best) - at)) best = i;
    setFocus(at < drawn.plot.left - 8 ? -1 : best);
  };
  const shown = focus >= 0 && focus < items.length ? items[focus] : null;

  return (
    <div className="piece-chart-plot" ref={ref}>
      {drawn && (
        <svg
          width={w}
          height={h}
          role="img"
          tabIndex={0}
          aria-label={`${label}: ${items.map((item) => `${item.label} ${full.format(item.value)}`).join(', ')}`}
          onPointerMove={pick}
          onPointerLeave={() => setFocus(-1)}
          onBlur={() => setFocus(-1)}
          onKeyDown={(event) => {
            const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
            if (!step) return;
            event.preventDefault();
            setFocus((index) => Math.max(0, Math.min(items.length - 1, index + step)));
          }}
        >
          <clipPath id={clip}><rect x={drawn.plot.left} y="0" width={Math.max(0, drawn.plot.right - drawn.plot.left)} height={h} /></clipPath>
          {drawn.ticks.map((tick, i) => (
            <g key={tick}>
              <line className={tick === 0 ? 'chart-zero' : 'chart-grid'} x1={drawn.plot.left} x2={drawn.plot.right} y1={Math.round(drawn.y(tick)) + 0.5} y2={Math.round(drawn.y(tick)) + 0.5} />
              <text className="chart-tick" x={drawn.plot.left - 6} y={drawn.y(tick) + 3.5} textAnchor="end">{drawn.names[i]}</text>
            </g>
          ))}
          {as === 'bars'
            ? items.map((item, i) => {
              const width = Math.max(1, Math.min(24, drawn.slot - 2));
              return <path key={i} className={`chart-bar${focus >= 0 && focus !== i ? ' is-dim' : ''}`} d={barPath(drawn.x(i) - width / 2, width, drawn.y(0), drawn.y(item.value))} />;
            })
            : (
              <g clipPath={`url(#${clip})`}>
                {shown && <line className="chart-cross" x1={drawn.x(focus)} x2={drawn.x(focus)} y1={drawn.plot.top} y2={drawn.plot.bottom} />}
                <path className="chart-line" d={items.map((item, i) => `${i ? 'L' : 'M'}${drawn.x(i).toFixed(1)} ${drawn.y(item.value).toFixed(1)}`).join('')} />
                {(shown || items.length === 1) && <circle className="chart-dot" cx={drawn.x(Math.max(0, focus))} cy={drawn.y(items[Math.max(0, focus)].value)} r="4" />}
              </g>
            )}
          {items.map((item, i) => i % drawn.every === 0 && (
            <text key={i} className="chart-tick" x={drawn.x(i)} y={h - 5} textAnchor={as === 'line' && i === 0 ? 'start' : as === 'line' && i === items.length - 1 ? 'end' : 'middle'}>
              {cut(item.label, Math.max(3, Math.floor((drawn.slot * drawn.every) / 6.2)))}
            </text>
          ))}
        </svg>
      )}
      {drawn && shown && (
        <div className="chart-tip" style={{ left: Math.max(48, Math.min(w - 48, drawn.x(focus))), top: Math.max(26, drawn.y(Math.max(shown.value, as === 'bars' ? 0 : shown.value)) - 8) }}>
          <strong>{full.format(shown.value)}</strong> {shown.label}
        </div>
      )}
    </div>
  );
}

function PieChart({ items, label }) {
  const [focus, setFocus] = useState(-1);
  const slices = useMemo(() => {
    const whole = items.length > PIE_MOST + 1
      ? [...items.slice(0, PIE_MOST), { label: 'Other', value: items.slice(PIE_MOST).reduce((sum, item) => sum + Math.max(0, item.value), 0) }]
      : items;
    return pieSlices(whole.map((item) => ({ label: item.label, amount: item.value })));
  }, [items]);
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  const round = 2 * Math.PI * 40;
  let at = 0;
  const shown = slices[focus];
  return (
    <div className="piece-pie">
      <svg viewBox="0 0 104 104" role="img" aria-label={`${label}: ${slices.map((slice) => `${slice.label} ${formatShare(slice.share)}`).join(', ')}`} onPointerLeave={() => setFocus(-1)}>
        {slices.map((slice, i) => {
          const length = slice.share * round;
          const dash = <circle key={slice.index} className={`chart-slice qn-pie-${slice.color}${focus >= 0 && focus !== i ? ' is-dim' : ''}`} cx="52" cy="52" r="40" strokeDasharray={`${Math.max(0.5, length - (slices.length > 1 ? 1.2 : 0))} ${round}`} strokeDashoffset={-at} onPointerEnter={() => setFocus(i)} />;
          at += length;
          return dash;
        })}
        <text className="chart-pie-value" x="52" y="54" textAnchor="middle">{shown ? formatShare(shown.share) : compact.format(total)}</text>
        <text className="chart-tick" x="52" y="66" textAnchor="middle">{shown ? cut(shown.label, 12) : 'total'}</text>
      </svg>
      <ul className="piece-pie-legend">
        {slices.map((slice, i) => (
          <li key={slice.index} className={focus >= 0 && focus !== i ? 'is-dim' : ''} onPointerEnter={() => setFocus(i)} onPointerLeave={() => setFocus(-1)}>
            <span className={`piece-pie-key qn-pie-${slice.color}`} />
            <span className="piece-pie-label">{slice.label}</span>
            <span className="piece-pie-share">{formatShare(slice.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ChartPiece({ items, as = 'bars', label = 'Chart' }) {
  return as === 'pie' ? <PieChart items={items} label={label} /> : <XYChart items={items} as={as === 'line' ? 'line' : 'bars'} label={label} />;
}
