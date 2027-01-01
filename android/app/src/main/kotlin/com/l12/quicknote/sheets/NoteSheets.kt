package com.l12.quicknote.sheets

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.produceState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.PlainText
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.core.Stamp
import com.l12.quicknote.core.WikiLink
import com.l12.quicknote.editor.Editor
import com.l12.quicknote.editor.perform
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.open
import com.l12.quicknote.shared.Nothing
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.icon
import com.l12.quicknote.shared.label
import com.l12.quicknote.shared.pressable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.text.NumberFormat
import java.util.Date

@Composable
fun OutlineSheet(editor: Editor, close: () -> Unit) {
  val look = LocalLook.current
  val headings = remember(editor.markdown) { editor.markdown.headings }
  val top = headings.minOfOrNull { it.level } ?: 1
  SheetBar("Outline", close = close)
  if (headings.isEmpty()) Nothing(R.drawable.ic_toc, "No headings", "Headings in the note show up here.", Modifier.padding(top = 30.dp))
  else Form {
    Section {
      for (heading in headings) row {
        FormRow(Modifier.pressable(scale = 1f) {
          close()
          editor.scrollTo(heading.offset)
        }) {
          Text(
            heading.title.ifEmpty { "Untitled" }, look.font(TextSize.BODY, if (heading.level == top) FontWeight.SemiBold else FontWeight.Normal),
            Modifier.padding(start = ((heading.level - top) * 18).dp),
          )
        }
      }
    }
  }
}

/** Notes that link to this one with the lines they do it in, and the ones it links to. */
@Composable
fun LinksSheet(editor: Editor, close: () -> Unit) {
  val app = LocalApp.current
  val store = editor.store
  val index = app.index
  LaunchedEffect(app.version) { store.updateIndex() }
  fun notes(ids: Set<String>?): List<Note> = if (ids == null) emptyList() else app.notes.filter { it.id in ids }
  val from = notes(index.incoming[editor.noteID])
  val to = notes(index.outgoing[editor.noteID])
  SheetBar("Links", close = close)
  if (from.isEmpty() && to.isEmpty()) Nothing(R.drawable.ic_link, "No links yet", "Type [[ in a note to link it to another.", Modifier.padding(top = 30.dp))
  else Form {
    for ((title, notes) in listOf("Linked mentions" to from, "Links from this note" to to)) {
      if (notes.isNotEmpty()) Section(title) {
        for (note in notes) row {
          LinkedNote(note, if (notes !== from) emptyList() else remember(note.content, app.version) {
            note.content.lineSequence().filter { line -> WikiLink.all(line).any { store.resolve(it.reference)?.id == editor.noteID } }.take(3).map(PlainText::inline).toList()
          }) {
            close()
            app.open(note.id)
          }
        }
      }
    }
  }
}

@Composable
private fun LinkedNote(note: Note, lines: List<String>, onTap: () -> Unit) {
  val look = LocalLook.current
  FormRow(Modifier.pressable(scale = 1f, onTap = onTap)) {
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
      Text(note.title, look.font(TextSize.HEADLINE), lines = 1)
      for (line in lines) Text(line, look.font(TextSize.SUBHEADLINE, color = look.muted), lines = 2)
    }
  }
}

@Composable
fun InfoSheet(editor: Editor, close: () -> Unit) {
  val note = LocalApp.current.note(editor.noteID)
  val context = LocalContext.current
  SheetBar("Info", close = close)
  if (note == null) return
  val count by produceState<PlainText.Count?>(null, note.content) { value = withContext(Dispatchers.Default) { PlainText.count(note.content) } }
  fun date(stamp: String?) = Stamp.millis(stamp)?.let { "${DateFormat.getLongDateFormat(context).format(Date(it))}, ${DateFormat.getTimeFormat(context).format(Date(it))}" } ?: "Unknown"
  Form {
    Section {
      row { ValueRow("Edited", date(note.updatedAt)) }
      row { ValueRow("Created", date(note.createdAt)) }
      row { ValueRow("Folder", note.folder.ifEmpty { "None" }) }
      count?.let { count ->
        row { ValueRow("Words", NumberFormat.getIntegerInstance().format(count.words)) }
        row { ValueRow("Characters", NumberFormat.getIntegerInstance().format(count.characters)) }
        row { ValueRow("Reading time", if (count.words < 200) "Under a minute" else "${(count.words + 199) / 200} min") }
      }
      row { ValueRow("File", note.path) }
    }
  }
}

/** All the formatting at once, for when it's not in the bar. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FormatSheet(editor: Editor, close: () -> Unit) {
  val look = LocalLook.current
  val actions = FormatAction.entries.filter { it !in setOf(FormatAction.BLOCK, FormatAction.HIDE_KEYBOARD, FormatAction.UNDO, FormatAction.REDO) }
  SheetBar("Format", close = close)
  Form {
    FlowRow(Modifier.padding(top = 12.dp), Arrangement.spacedBy(12.dp), Arrangement.spacedBy(12.dp), maxItemsInEachRow = 3) {
      for (action in actions) Column(
        Modifier.weight(1f).testTag("sheet-${action.name}").pressable {
          // What asks for more, or writes on, needs the note in front.
          if (action in setOf(FormatAction.ATTACH, FormatAction.NOTE_LINK, FormatAction.LINK, FormatAction.TABLE, FormatAction.MATH)) close()
          editor.perform(action)
        }.background(look.surface, RoundedCornerShape(look.corner(16))).padding(vertical = 14.dp, horizontal = 4.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally,
      ) {
        Symbol(action.icon)
        Text(action.label, look.font(TextSize.CAPTION), lines = 1)
      }
      repeat((3 - actions.size % 3) % 3) { Box(Modifier.weight(1f)) }
    }
  }
}
