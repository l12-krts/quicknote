import Foundation

// Merging two versions of a note file. The first line is merged on its own,
// field by field, so two edits never conflict just because both moved
// `updatedAt`: the id and creation time stay, the newest `updatedAt` wins, and
// `pinned` comes from the side that changed it.

func mergeMeta(base: NoteMeta, ours: NoteMeta, theirs: NoteMeta) -> NoteMeta {
  let dated = { (values: [String?]) in values.compactMap { value in Stamp.date(value).map { (text: value!, date: $0) } } }
  var meta = NoteMeta(id: ours.id ?? theirs.id ?? base.id)
  let created = dated([ours.createdAt, theirs.createdAt])
  meta.createdAt = Stamp.date(base.createdAt) != nil ? base.createdAt : (created.min { $0.date < $1.date })?.text
  // The first of equals, as in the desktop's stable sort.
  meta.updatedAt = dated([ours.updatedAt, theirs.updatedAt]).reduce(nil as (text: String, date: Date)?) { best, next in
    guard let best else { return next }
    return next.date > best.date ? next : best
  }?.text
  meta.pinned = ours.pinned != base.pinned ? ours.pinned : theirs.pinned
  return meta
}

/// Merge two versions of a note file. `base` may be empty (no common version:
/// both sides created the file).
public func mergeNoteText(base: String, ours: String, theirs: String) -> MergeResult {
  if identical(ours, theirs) { return MergeResult(clean: true, text: ours, conflicts: 0) }
  let b = NoteFile(parsing: base)
  let o = NoteFile(parsing: ours)
  let t = NoteFile(parsing: theirs)
  if !o.hasHeader, !t.hasHeader { return mergeText(base: base, ours: ours, theirs: theirs) }
  let body = mergeText(base: b.content, ours: o.content, theirs: t.content)
  let meta = mergeMeta(base: b.meta, ours: o.meta, theirs: t.meta)
  return MergeResult(clean: body.clean, text: NoteFile(meta: meta, content: body.text).encoded(), conflicts: body.conflicts)
}
