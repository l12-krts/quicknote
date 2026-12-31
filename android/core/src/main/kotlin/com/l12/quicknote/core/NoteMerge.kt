package com.l12.quicknote.core

// Merging two versions of a note file. The first line is merged on its own,
// field by field, so two edits never conflict just because both moved
// `updatedAt`: the id and creation time stay, the newest `updatedAt` wins, and
// `pinned` comes from the side that changed it.

private fun mergeMeta(base: NoteMeta, ours: NoteMeta, theirs: NoteMeta): NoteMeta {
  fun dated(vararg values: String?) = values.mapNotNull { text -> Stamp.millis(text)?.let { text!! to it } }
  return NoteMeta(
    id = ours.id ?: theirs.id ?: base.id,
    createdAt = if (Stamp.millis(base.createdAt) != null) base.createdAt else dated(ours.createdAt, theirs.createdAt).minByOrNull { it.second }?.first,
    // The first of equals, as in the desktop's stable sort.
    updatedAt = dated(ours.updatedAt, theirs.updatedAt).maxByOrNull { it.second }?.first,
    pinned = if (ours.pinned != base.pinned) ours.pinned else theirs.pinned,
  )
}

/**
 * Merge two versions of a note file. `base` may be empty (no common version:
 * both sides created the file).
 */
fun mergeNoteText(base: String, ours: String, theirs: String): MergeResult {
  if (ours == theirs) return MergeResult(true, ours, 0)
  val b = NoteFile.parse(base)
  val o = NoteFile.parse(ours)
  val t = NoteFile.parse(theirs)
  if (!o.hasHeader && !t.hasHeader) return mergeText(base, ours, theirs)
  val body = mergeText(b.content, o.content, t.content)
  return MergeResult(body.clean, NoteFile(mergeMeta(b.meta, o.meta, t.meta), body.text).encoded(), body.conflicts)
}
