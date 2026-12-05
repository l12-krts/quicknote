// Text with some characters (indices) or ranges marked, for search results.
import React from 'react';

export function HighlightIndices({ text, indices }) {
  if (!indices?.length) return text;
  const set = new Set(indices);
  const parts = [];
  let run = '';
  let marked = false;
  for (let i = 0; i < text.length; i += 1) {
    const on = set.has(i);
    if (on !== marked && run) {
      parts.push(marked ? <mark key={i}>{run}</mark> : run);
      run = '';
    }
    marked = on;
    run += text[i];
  }
  if (run) parts.push(marked ? <mark key="end">{run}</mark> : run);
  return parts;
}

export function HighlightRanges({ text, ranges }) {
  if (!ranges?.length) return text;
  const parts = [];
  let at = 0;
  ranges.forEach(([from, to], index) => {
    if (from < at) return;
    if (from > at) parts.push(text.slice(at, from));
    parts.push(<mark key={index}>{text.slice(from, to)}</mark>);
    at = to;
  });
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
