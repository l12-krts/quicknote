package com.l12.quicknote.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.NoteFile
import com.l12.quicknote.core.SyncConflict
import com.l12.quicknote.core.SyncEngine
import com.l12.quicknote.core.changedLines
import com.l12.quicknote.core.hasConflictMarkers
import com.l12.quicknote.core.mergeNoteText
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Nothing
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.WideButton
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.sheets.Form
import com.l12.quicknote.sheets.FormRow
import com.l12.quicknote.sheets.RoundButton
import com.l12.quicknote.sheets.Section
import com.l12.quicknote.sheets.Segments
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The notes that were changed in two places. */
@Composable
fun ConflictsSheet(close: () -> Unit) {
  val pages = remember { Pages(listOf(Page("Conflicts") { ConflictList() })) }
  PageStack(pages, close)
}

@Composable
private fun ConflictList() {
  val look = LocalLook.current
  val pages = LocalPages.current
  val conflicts = LocalApp.current.status?.conflicts.orEmpty()
  if (conflicts.isEmpty()) return AllDone()
  Form {
    Section(footer = "The notes here keep this phone’s version until you choose.") {
      for (conflict in conflicts) row {
        FormRow(Modifier.testTag("conflict-${conflict.title}").pressable(scale = 1f) { pages.open(Page(conflict.title) { ConflictView(conflict, pages::back) }) }) {
          Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
            Text(conflict.title, look.font(TextSize.BODY, FontWeight.SemiBold), lines = 1)
            Text(other(conflict), look.font(TextSize.FOOTNOTE, color = look.muted))
          }
          Symbol(R.drawable.ic_chevron_right, tint = look.muted, size = 20.dp)
        }
      }
    }
  }
}

@Composable
private fun AllDone() = Nothing(R.drawable.ic_check_circle, "All sorted out", "No note is waiting for you.", Modifier.padding(top = 60.dp))

private fun other(conflict: SyncConflict): String {
  val who = if (conflict.theirs.local) "another app on this phone" else conflict.theirs.deviceName ?: "another device"
  val updated = conflict.theirs.updated ?: return "Also changed by $who"
  return "Also changed by $who, ${android.text.format.DateUtils.getRelativeTimeSpanString(updated.toLong())}"
}

private enum class Side(val label: String, val confirm: String) {
  MERGED("Together", "Use This"), OURS("This phone", "Keep This Phone’s"), THEIRS("The other", "Keep the Other")
}

@Composable
private fun ConflictView(conflict: SyncConflict, back: () -> Unit) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val store = app.store ?: return
  var side by remember { mutableStateOf(Side.MERGED) }
  var ours by remember { mutableStateOf<String?>(null) }
  var merged by remember { mutableStateOf("") }
  /** The merge's own dates, id and pin. */
  var frame by remember { mutableStateOf(NoteFile.parse("")) }
  var isBusy by remember { mutableStateOf(false) }

  fun merge(text: String) {
    frame = NoteFile.parse(mergeNoteText(conflict.base.text, text, conflict.theirs.text).text)
    merged = frame.content
  }

  fun choose(choice: SyncEngine.Choice) {
    isBusy = true
    app.scope.launch {
      try {
        app.sync.resolve(conflict, store.id, choice)
        back()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        app.show(error)
      }
      isBusy = false
    }
  }
  LaunchedEffect(Unit) {
    app.flushEditors()
    store.flush()
    val text = withContext(Dispatchers.IO) { runCatching { store.folder.readText(conflict.path) }.getOrDefault("") }
    ours = text
    merge(text)
  }
  if (app.status?.conflicts.orEmpty().none { it.key == conflict.key } && !isBusy) return AllDone()

  val mono = look.font(TextSize.BODY).copy(fontFamily = FontFamily.Monospace, fontSize = (look.fontSize - 2).sp, lineHeight = (look.fontSize * 1.35).sp)
  val oursText = remember(ours) { NoteFile.parse(ours ?: "").content }
  val theirsText = remember { NoteFile.parse(conflict.theirs.text).content }
  val isOpen = side == Side.MERGED && hasConflictMarkers(merged)
  Column(Modifier.fillMaxSize()) {
    Text(other(conflict), look.font(TextSize.FOOTNOTE, color = look.muted).copy(textAlign = TextAlign.Center), Modifier.fillMaxWidth().padding(horizontal = 20.dp))
    Segments(Side.entries, side, { it.label }, Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) { side = it }
    Box(Modifier.weight(1f).fillMaxWidth().background(look.page)) {
      when (side) {
        Side.MERGED -> Field(
          merged, { merged = it }, "", Modifier.testTag("merged").fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), mono, 1..Int.MAX_VALUE,
          KeyboardOptions(autoCorrectEnabled = false),
        )
        Side.OURS -> DiffText(oursText, theirsText)
        Side.THEIRS -> DiffText(theirsText, oursText)
      }
    }
    Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp), Arrangement.spacedBy(12.dp)) {
      if (isOpen) Text(
        "Keep what you want between the <<<<<<< and >>>>>>> lines, and remove those lines.", look.font(TextSize.FOOTNOTE, color = look.muted).copy(textAlign = TextAlign.Center),
        Modifier.fillMaxWidth(),
      )
      Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        WideButton(side.confirm, Modifier.weight(1f).testTag("resolve"), isProminent = true, isEnabled = ours != null && !isBusy && !isOpen) {
          choose(
            when (side) {
              Side.OURS -> SyncEngine.Choice.Ours
              Side.THEIRS -> SyncEngine.Choice.Theirs
              Side.MERGED -> SyncEngine.Choice.Text(if (frame.hasHeader) frame.copy(content = merged).encoded() else merged)
            },
          )
        }
        val anchor = rememberAnchor()
        Box(anchor.modifier) {
          RoundButton(R.drawable.ic_more_horiz, "More", isEnabled = !isBusy) {
            menus.show(anchor.bounds) {
              listOf(
                MenuItem.Action("Keep both as two notes", R.drawable.ic_content_copy) { choose(SyncEngine.Choice.Both) },
                MenuItem.Action("Start the merge over", R.drawable.ic_undo) { ours?.let(::merge) },
              )
            }
          }
        }
      }
    }
  }
}

/** A version of a note, with the lines the other doesn't have marked. */
@Composable
private fun DiffText(text: String, against: String) {
  val look = LocalLook.current
  val lines = remember(text) { text.split('\n') }
  val changed = remember(text, against) { changedLines(text, against) }
  SelectionContainer {
    LazyColumn(Modifier.fillMaxSize().padding(vertical = 8.dp)) {
      itemsIndexed(lines) { index, line ->
        Text(
          line.ifEmpty { " " }, look.font(TextSize.BODY).copy(fontFamily = FontFamily.Monospace, fontSize = (look.fontSize - 2).sp, lineHeight = (look.fontSize * 1.35).sp),
          Modifier.fillMaxWidth().background(if (index in changed) look.accent.copy(alpha = 0.16f) else Color.Transparent).padding(horizontal = 16.dp, vertical = 2.dp),
        )
      }
    }
  }
}

/** A lot of notes went away here at once: is that meant for every device? */
@Composable
fun HeldDeletesSheet(close: () -> Unit) {
  val app = LocalApp.current
  val look = LocalLook.current
  val held = app.status?.held
  // Still there while the sheet goes away.
  val shown = remember { arrayOf(held) }
  if (held != null) shown[0] = held
  var isBusy by remember { mutableStateOf(false) }
  fun settle(choice: SyncEngine.HeldChoice) {
    val vault = app.store?.id ?: return
    isBusy = true
    app.scope.launch {
      try {
        app.sync.settleDeletes(vault, choice)
        close()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        app.show(error)
      }
      isBusy = false
    }
  }
  Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 24.dp, vertical = 26.dp), Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally) {
    Symbol(R.drawable.ic_restore_from_trash, tint = look.warning, size = 52.dp)
    Text("Delete ${shown[0]?.count ?: 0} of ${shown[0]?.total ?: 0} files everywhere?", look.font(TextSize.TITLE2, FontWeight.Bold).copy(textAlign = TextAlign.Center))
    Text(
      "They’re gone from this phone. Because it’s so many, they’re still on the server and on your other devices.",
      look.font(TextSize.BODY, color = look.muted).copy(textAlign = TextAlign.Center),
    )
    Spacer(Modifier.height(4.dp))
    WideButton("Bring Them Back", Modifier.fillMaxWidth(), isProminent = true, isEnabled = !isBusy && held != null) { settle(SyncEngine.HeldChoice.RESTORE) }
    WideButton("Delete Everywhere", Modifier.fillMaxWidth(), isEnabled = !isBusy && held != null, color = look.danger) { settle(SyncEngine.HeldChoice.DELETE) }
  }
}
