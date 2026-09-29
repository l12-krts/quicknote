// The :pie and :graph blocks: their data and the SVG they draw. Pure (SVG as
// text), so Node can test it. Colors are classes — .qn-chart-* in styles.css,
// from the theme's colors — never fixed values, so every theme works.

export const CHART_COLORS = 8;

export function escapeSvgText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---- Pie ----------------------------------------------------------------------
// Stored as `Label:amount, Label:amount` (older blocks may have `;` or line
// breaks between slices, or bare amounts).

// A slice's amount as a number (`1,5`, `40%` and ` 7 ` read too), or NaN.
export function pieAmount(text) {
  const cleaned = String(text ?? '').trim().replace(/%$/, '').replace(',', '.');
  return cleaned === '' ? NaN : Number(cleaned);
}

// The slices as written — [{ label, amount }] with both as text — for the editor.
// A comma separates slices, except a decimal comma in an amount (`Tea:1,5`).
export function parsePieItems(value) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const parts = [];
  let current = '';
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    const decimalComma = c === ',' && /\d$/.test(current) && /^\d/.test(raw.slice(i + 1)) && current.includes(':');
    if (c === ';' || c === '\n' || (c === ',' && !decimalComma)) {
      parts.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  parts.push(current);
  return parts.map((item) => {
    const colon = item.lastIndexOf(':');
    return colon === -1
      ? { label: '', amount: item.trim() }
      : { label: item.slice(0, colon).trim(), amount: item.slice(colon + 1).trim() };
  }).filter((item) => item.label || item.amount);
}

// Back to the stored text. A label loses the characters that separate slices;
// a slice with neither label nor amount is left out.
export function serializePieItems(items) {
  return (items || [])
    .map((item, index) => {
      const label = String(item.label ?? '').replace(/[,;:\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
      const amount = pieAmount(item.amount);
      if (!label && !Number.isFinite(amount)) return null;
      return `${label || `Slice ${index + 1}`}:${Number.isFinite(amount) ? amount : 0}`;
    })
    .filter(Boolean)
    .join(', ');
}

// The slices a chart draws: labelled, positive amounts, each with its share
// (0–1), its item's index and a color index (from its place among the items,
// so a color stays with its row in the editor).
export function pieSlices(items) {
  const slices = (items || [])
    .map((item, index) => ({
      label: String(item.label || '').trim() || `Slice ${index + 1}`,
      amount: pieAmount(item.amount),
      index,
      color: index % CHART_COLORS
    }))
    .filter((slice) => Number.isFinite(slice.amount) && slice.amount > 0);
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  return slices.map((slice) => ({ ...slice, share: total ? slice.amount / total : 0 }));
}

export function formatShare(share) {
  const percent = share * 100;
  return `${percent >= 10 || percent === 0 ? Math.round(percent) : Math.round(percent * 10) / 10}%`;
}

function donutPaths(slices, cx, cy, radius, hole) {
  if (slices.length === 0) {
    return `<circle class="qn-chart-empty" cx="${cx}" cy="${cy}" r="${radius}"/><circle class="qn-chart-hole" cx="${cx}" cy="${cy}" r="${hole}"/>`;
  }
  let angle = -90;
  const point = (degrees, r) => {
    const radians = (Math.PI / 180) * degrees;
    return `${(cx + r * Math.cos(radians)).toFixed(2)} ${(cy + r * Math.sin(radians)).toFixed(2)}`;
  };
  const paths = slices.map((slice) => {
    const sweep = slice.share * 360;
    const start = angle;
    angle += sweep;
    if (sweep >= 359.99) return `<circle class="qn-chart-fill-${slice.color}" cx="${cx}" cy="${cy}" r="${radius}"/>`;
    const large = sweep > 180 ? 1 : 0;
    return `<path class="qn-chart-fill-${slice.color}" d="M ${cx} ${cy} L ${point(start, radius)} A ${radius} ${radius} 0 ${large} 1 ${point(angle, radius)} Z"/>`;
  }).join('');
  return `${paths}<circle class="qn-chart-hole" cx="${cx}" cy="${cy}" r="${hole}"/>`;
}

// The pie block's chart: a donut and a legend of every slice (the first
// `legendRows`, then "+N more").
export function createPieSvg(value, { legendRows = 8 } = {}) {
  const slices = pieSlices(parsePieItems(value));
  const shown = slices.slice(0, legendRows);
  const more = slices.length - shown.length;
  const rowHeight = 17;
  const legendHeight = (shown.length + (more > 0 ? 1 : 0)) * rowHeight;
  const height = Math.max(108, legendHeight + 20);
  const cy = height / 2;
  const legendTop = cy - legendHeight / 2;
  const legend = shown.map((slice, index) => {
    const y = legendTop + index * rowHeight;
    return `<rect class="qn-chart-fill-${slice.color}" x="118" y="${(y + 4.5).toFixed(1)}" width="8" height="8" rx="2"/>`
      + `<text class="qn-chart-label" x="132" y="${(y + 12.5).toFixed(1)}">${escapeSvgText(slice.label)}</text>`
      + `<text class="qn-chart-muted" x="272" y="${(y + 12.5).toFixed(1)}" text-anchor="end">${formatShare(slice.share)}</text>`;
  }).join('');
  const moreText = more > 0
    ? `<text class="qn-chart-muted" x="132" y="${(legendTop + shown.length * rowHeight + 12.5).toFixed(1)}">+${more} more</text>`
    : '';
  return `<svg class="qn-chart-svg" viewBox="0 0 280 ${height}" width="320" height="${Math.round(height * (320 / 280))}" role="img" aria-label="pie chart">`
    + `<rect class="qn-chart-bg" width="280" height="${height}" rx="8"/>`
    + donutPaths(slices, 56, cy, 46, 18)
    + legend
    + moreText
    + '</svg>';
}

// The editor's bigger preview: the donut alone, the highlighted slice (or the
// total) in its middle.
export function createPieDonutSvg(items, { focus = -1, size = 168 } = {}) {
  const slices = pieSlices(items);
  const center = size / 2;
  const radius = center - 4;
  const hole = radius * 0.58;
  const focused = slices.find((slice) => slice.index === focus);
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  const middle = focused
    ? `<text class="qn-chart-big" x="${center}" y="${center + 2}" text-anchor="middle">${formatShare(focused.share)}</text>`
      + `<text class="qn-chart-muted" x="${center}" y="${center + 20}" text-anchor="middle">${escapeSvgText(focused.label.length > 14 ? `${focused.label.slice(0, 13)}…` : focused.label)}</text>`
    : `<text class="qn-chart-big" x="${center}" y="${center + 2}" text-anchor="middle">${slices.length ? escapeSvgText(String(Math.round(total * 100) / 100)) : '—'}</text>`
      + `<text class="qn-chart-muted" x="${center}" y="${center + 20}" text-anchor="middle">total</text>`;
  return `<svg class="qn-chart-svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="pie chart preview">`
    + donutPaths(slices, center, center, radius, hole)
    + middle
    + '</svg>';
}

// ---- Graph --------------------------------------------------------------------

function normalizeMathExpression(value) {
  return String(value || '')
    .replace(/^y\s*=\s*/i, '')
    .replace(/\^/g, '**')
    .replace(/\b(sin|cos|tan|sqrt|abs|log|exp|pow|min|max|floor|ceil|round|PI|E)\b/g, 'Math.$1');
}

function evaluateGraphExpression(expression, x) {
  const normalized = normalizeMathExpression(expression);
  if (!/^[\d\s+\-*/().,xMathPIEabscdefgilmnopqrstuw]+$/.test(normalized)) return null;
  try {
    const result = Function('x', `"use strict"; return (${normalized});`)(x);
    return Number.isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

export function createGraphSvg(value) {
  const width = 320;
  const height = 150;
  const padding = 10;
  const points = [];

  for (let i = 0; i <= 80; i += 1) {
    const x = -10 + (20 * i) / 80;
    const y = evaluateGraphExpression(value, x);
    if (y == null) continue;
    points.push({ x, y });
  }

  const valid = points.filter((point) => Math.abs(point.y) < 1000);
  const yValues = valid.map((point) => point.y);
  const minY = Math.min(-1, ...yValues);
  const maxY = Math.max(1, ...yValues);
  const spanY = maxY - minY || 1;
  const mapX = (x) => padding + ((x + 10) / 20) * (width - padding * 2);
  const mapY = (y) => height - padding - ((y - minY) / spanY) * (height - padding * 2);
  const polyline = valid.map((point) => `${mapX(point.x).toFixed(1)},${mapY(point.y).toFixed(1)}`).join(' ');
  const zeroY = mapY(0);
  const zeroX = mapX(0);

  return `<svg class="qn-chart-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="graph">`
    + `<rect class="qn-chart-bg" width="${width}" height="${height}" rx="8"/>`
    + `<line class="qn-chart-axis" x1="${padding}" y1="${zeroY}" x2="${width - padding}" y2="${zeroY}"/>`
    + `<line class="qn-chart-axis" x1="${zeroX}" y1="${padding}" x2="${zeroX}" y2="${height - padding}"/>`
    + `<polyline class="qn-chart-line" points="${polyline}"/>`
    + `<text class="qn-chart-muted" x="12" y="18">y=${escapeSvgText(String(value || '').replace(/^y\s*=\s*/i, ''))}</text>`
    + '</svg>';
}
