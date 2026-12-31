// Merging two versions of a note file. The metadata line is merged on its
// own, field by field, so two edits never conflict just because both moved
// `updatedAt`: the id and creation time stay, the newest `updatedAt` wins,
// and `pinned` comes from the side that changed it. The text below it is a
// line merge, then a word merge (merge3.js, mergeText). Pure.
import { mergeText } from '../merge3.js';
import { encodeNoteFile, parseNoteFile } from '../noteFile.js';

const time = (value) => {
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
};

function earliest(...values) {
  const known = values.filter((value) => time(value) !== null);
  return known.sort((a, b) => time(a) - time(b))[0];
}

function latest(...values) {
  const known = values.filter((value) => time(value) !== null);
  return known.sort((a, b) => time(b) - time(a))[0];
}

export function mergeMeta(base = {}, ours = {}, theirs = {}) {
  const meta = {};
  const id = ours.id || theirs.id || base.id;
  if (id) meta.id = id;
  const createdAt = base.createdAt && time(base.createdAt) !== null ? base.createdAt : earliest(ours.createdAt, theirs.createdAt);
  if (createdAt) meta.createdAt = createdAt;
  const updatedAt = latest(ours.updatedAt, theirs.updatedAt);
  if (updatedAt) meta.updatedAt = updatedAt;
  const oursChanged = Boolean(ours.pinned) !== Boolean(base.pinned);
  if (oursChanged ? ours.pinned : theirs.pinned) meta.pinned = true;
  return meta;
}

// { clean, text, conflicts }. `base` may be '' (no common version: both
// sides created the file).
export function mergeNoteText(base, ours, theirs) {
  if (ours === theirs) return { clean: true, text: ours, conflicts: 0 };
  const b = parseNoteFile(base);
  const o = parseNoteFile(ours);
  const t = parseNoteFile(theirs);
  if (!o.hasHeader && !t.hasHeader) {
    const { clean, text, conflicts } = mergeText(base, ours, theirs);
    return { clean, text, conflicts };
  }
  const body = mergeText(b.content, o.content, t.content);
  const meta = mergeMeta(b.meta, o.meta, t.meta);
  return { clean: body.clean, text: encodeNoteFile(meta, body.text), conflicts: body.conflicts };
}

// The id in a note file's metadata line, if it has one.
export function noteIdOf(text) {
  const { meta } = parseNoteFile(text);
  return typeof meta.id === 'string' && meta.id ? meta.id : null;
}
