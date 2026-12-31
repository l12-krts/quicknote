package com.l12.quicknote

import com.l12.quicknote.core.MarkdownText
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.PlainText
import com.l12.quicknote.shared.FileKind

/** The previews and thumbnails of the rows: worked out once per text. */
class RowTexts {
  class Row(val of: Note, val preview: String, val image: String?, val done: Int, val tasks: Int)

  private val rows = HashMap<String, Row>()

  fun clear() = rows.clear()

  fun row(note: Note): Row {
    rows[note.id]?.let { if (it.of.content === note.content || it.of == note) return it }
    val head = MarkdownText(note.content.take(4000))
    val image = head.blocks.firstNotNullOfOrNull { block -> (block.kind as? MarkdownText.BlockKind.File)?.destination?.takeIf { FileKind.of(it) == FileKind.IMAGE } }
    val tasks = head.lines.mapNotNull { it.kind as? MarkdownText.Kind.Task }
    return Row(note, PlainText.preview(note.content, 220), image, tasks.count { it.isDone }, tasks.size).also { rows[note.id] = it }
  }
}
