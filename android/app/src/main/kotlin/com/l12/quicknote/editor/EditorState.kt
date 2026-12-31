package com.l12.quicknote.editor

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.l12.quicknote.core.MarkdownEditing
import com.l12.quicknote.core.MarkdownText
import com.l12.quicknote.core.Range

/** What the bars around the editor show of it. */
class EditorState {
  /** The body has the keyboard. */
  var isEditing by mutableStateOf(false)
  var isEditingTitle by mutableStateOf(false)
  var wraps by mutableStateOf(emptySet<MarkdownEditing.Wrap>())
  var headingLevel by mutableIntStateOf(0)
  var line by mutableStateOf<MarkdownText.Kind>(MarkdownText.Kind.Blank)
  var isQuote by mutableStateOf(false)
  var canUndo by mutableStateOf(false)
  var canRedo by mutableStateOf(false)
  /** `[[` or the block menu being typed. */
  var trigger by mutableStateOf<MarkdownEditing.Trigger?>(null)
  /** The table with a cell being edited. */
  var table by mutableStateOf<TableSession?>(null)
  var attach by mutableStateOf<AttachSource?>(null)
  var find by mutableStateOf<Find?>(null)
  var title by mutableStateOf("")
  var isTitleHidden by mutableStateOf(false)

  val isBusy get() = isEditing || isEditingTitle || table != null
}

/** Looking for text in the note. */
data class Find(val query: String = "", val matches: List<Range> = emptyList(), val at: Int = 0)

enum class AttachSource { PHOTOS, CAMERA, FILES }

/** A block to change in a sheet: its kind, and the text between its fences. */
data class BlockEdit(
  val kind: Kind,
  /** Which block of the note. */
  val index: Int, val title: String = "", val body: String, val width: Int? = null, val isNew: Boolean = false,
) {
  enum class Kind { PIE, GRAPH, MATH, EMBED, SPOILER, IMAGE, CODE }
}
