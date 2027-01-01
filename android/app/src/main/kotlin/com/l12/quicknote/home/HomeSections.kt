package com.l12.quicknote.home

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.l12.quicknote.AppModel
import com.l12.quicknote.AppSheet
import com.l12.quicknote.LocalApp
import com.l12.quicknote.Prompt
import com.l12.quicknote.R
import com.l12.quicknote.Route
import com.l12.quicknote.capture
import com.l12.quicknote.core.NoteIndex
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.dailyNote
import com.l12.quicknote.deleteFolder
import com.l12.quicknote.go
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.open
import com.l12.quicknote.openDailyNote
import com.l12.quicknote.setTask
import com.l12.quicknote.shared.CardRow
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.RowPlace
import com.l12.quicknote.shared.SectionTitle
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.haptics
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.tap
import com.l12.quicknote.tint
import com.l12.quicknote.core.Preferences.NoteAction
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.WeekFields
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Quick capture

@Composable
fun CaptureRow(modifier: Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  val focus = LocalFocusManager.current
  var text by remember { mutableStateOf("") }
  var isTask by remember { mutableStateOf(false) }
  Box(modifier.padding(top = look.space(18))) {
    CardRow(RowPlace.only) {
      Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Box(Modifier.pressable(label = if (isTask) "Add as text" else "Add as a task", scale = 0.85f) { isTask = !isTask }.size(26.dp), Alignment.Center) {
          Crossfade(isTask, animationSpec = tween(200), label = "kind") { Symbol(if (it) R.drawable.ic_radio_button_unchecked else R.drawable.ic_bolt) }
        }
        Field(
          text, { text = it }, if (isTask) "Add a task for today" else "Write something down", Modifier.weight(1f).padding(vertical = 2.dp), lines = 1..6,
          keyboard = KeyboardOptions(KeyboardCapitalization.Sentences),
        )
        AnimatedVisibility(text.isNotBlank(), enter = fadeIn() + scaleIn(look.spring()), exit = fadeOut() + scaleOut()) {
          Box(
            Modifier.pressable(label = "Add to today’s note", scale = 0.85f) {
              app.capture(text, isTask)
              text = ""
              focus.clearFocus()
            }.clip(CircleShape).background(look.text).size(28.dp),
            Alignment.Center,
          ) { Symbol(R.drawable.ic_arrow_upward, tint = look.background, size = 19.dp) }
        }
      }
    }
  }
}

// Folders

fun folderMenu(app: AppModel, folder: String): List<MenuItem> = listOf(
  MenuItem.Action("New folder inside", R.drawable.ic_create_new_folder) { app.prompt = Prompt.NewFolder(folder) },
  MenuItem.Action("Rename", R.drawable.ic_edit) { app.prompt = Prompt.RenameFolder(folder) },
  MenuItem.Action("Move", R.drawable.ic_drive_file_move) { app.sheet = AppSheet.MoveFolder(folder) },
  MenuItem.Divider,
  MenuItem.Action("Delete", R.drawable.ic_delete, isDestructive = true) { app.deleteFolder(folder) },
)

fun LazyListScope.foldersSection(app: AppModel, parent: String, look: Look) {
  val folders = app.version.let { app.store?.subfolders(parent).orEmpty() }
  val isTop = parent.isEmpty()
  if (folders.isEmpty() && !isTop) return
  item("title/folders", "title") {
    SectionTitle("Folders", moving(look).padding(rowInset)) {
      Box(Modifier.pressable(label = "New folder", scale = 0.85f) { app.prompt = Prompt.NewFolder(parent) }.testTag("new-folder").padding(horizontal = 4.dp)) {
        Symbol(R.drawable.ic_create_new_folder, size = 23.dp)
      }
    }
  }
  val rows = folders.size + if (isTop) 1 else 0
  itemsIndexed(folders, { _, folder -> "folder/$folder" }, { _, _ -> "folder" }) { index, folder ->
    val menus = LocalMenus.current
    val haptics = haptics()
    val anchor = rememberAnchor()
    Swipeable(
      emptyList(),
      listOf(
        SwipeAction("Delete", R.drawable.ic_delete, NoteAction.DELETE.tint) { app.deleteFolder(folder) },
        SwipeAction("Rename", R.drawable.ic_edit, NoteAction.RENAME.tint) { app.prompt = Prompt.RenameFolder(folder) },
      ),
      moving(look).padding(rowInset),
    ) {
      CardRow(
        RowPlace(index, rows), anchor.modifier.testTag("folder-$folder"), lineInset = 56.dp,
        onHold = {
          haptics.hold()
          menus.show(anchor.bounds) { folderMenu(app, folder) }
        },
        onTap = { app.go(Route.Folder(folder)) },
      ) { FolderLabel(VaultPath.name(folder), R.drawable.ic_folder, app.version.let { app.store?.notesIn(folder, deep = true)?.size }) }
    }
  }
  if (isTop) item("folder/ trash", "folder") {
    CardRow(RowPlace(rows - 1, rows), moving(look).padding(rowInset), onTap = { app.go(Route.Trash) }) {
      FolderLabel("Recently Deleted", R.drawable.ic_delete, null)
    }
  }
}

@Composable
private fun FolderLabel(name: String, icon: Int, count: Int?) {
  val look = LocalLook.current
  Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    Box(Modifier.size(28.dp, 24.dp), Alignment.Center) { Symbol(icon, tint = look.accent, size = 24.dp) }
    Text(name, look.font(TextSize.BODY), Modifier.weight(1f), lines = 1)
    if (count != null) Text("$count", look.font(TextSize.BODY, color = look.muted))
    Symbol(R.drawable.ic_chevron_right, tint = look.muted.copy(alpha = 0.7f), size = 19.dp)
  }
}

// Tasks

@Composable
fun TaskRow(entry: NoteIndex.TaskEntry, place: RowPlace, modifier: Modifier, showsNote: Boolean = true) {
  val app = LocalApp.current
  val look = LocalLook.current
  val haptics = haptics()
  val scope = rememberCoroutineScope()
  var isDone by remember { mutableStateOf(false) }
  CardRow(place, modifier, lineInset = 52.dp, onTap = { app.open(entry.noteID) }) {
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
      Box(
        Modifier.pressable(!isDone, "Done: ${entry.task.label}", scale = 0.8f) {
          isDone = true
          haptics.done()
          scope.launch {
            // The tick is seen before the row goes.
            delay(450)
            app.setTask(entry, isDone = true)
            // Still here: the note says something else by now.
            delay(2000)
            isDone = false
          }
        }.size(24.dp),
      ) {
        Crossfade(isDone, animationSpec = tween(180), label = "done") {
          Symbol(if (it) R.drawable.ic_check_circle_fill else R.drawable.ic_radio_button_unchecked, tint = if (it) look.accent else look.muted)
        }
      }
      Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
        Text(entry.task.label, look.font(TextSize.BODY, color = if (isDone) look.muted else look.text).copy(textDecoration = if (isDone) TextDecoration.LineThrough else null), lines = 2)
        if (showsNote) app.note(entry.noteID)?.let { Text(it.title, look.font(TextSize.FOOTNOTE, color = look.muted), lines = 1) }
      }
    }
  }
}

fun LazyListScope.tasksSection(app: AppModel, look: Look) {
  val tasks = app.index.openTasks
  if (tasks.isEmpty()) return
  item("title/tasks", "title") {
    SectionTitle("Tasks", moving(look).padding(rowInset)) {
      Text("All ${tasks.size}", look.font(TextSize.SUBHEADLINE, FontWeight.Medium, look.accent), Modifier.pressable { app.go(Route.Tasks) }.padding(4.dp))
    }
  }
  val shown = tasks.take(app.preferences.sectionRows)
  itemsIndexed(shown, { _, entry -> "tasks/${entry.id}" }, { _, _ -> "task" }) { index, entry ->
    TaskRow(entry, RowPlace(index, shown.size), moving(look).padding(rowInset))
  }
}

// Calendar

@Composable
fun CalendarSection(modifier: Modifier) {
  val look = LocalLook.current
  var month by remember { mutableStateOf(YearMonth.now()) }
  val locale = LocalConfiguration.current.locales[0]
  val first = WeekFields.of(locale).firstDayOfWeek
  Box(modifier.padding(top = look.space(22))) {
    CardRow(RowPlace.only) {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(month.atDay(1).format(DateTimeFormatter.ofPattern("LLLL yyyy", locale)).replaceFirstChar { it.titlecase(locale) }, look.font(TextSize.HEADLINE), Modifier.weight(1f))
          Box(Modifier.pressable(label = "Previous month", scale = 0.85f) { month = month.minusMonths(1) }.size(38.dp, 30.dp), Alignment.Center) { Symbol(R.drawable.ic_chevron_left) }
          Box(Modifier.pressable(label = "Next month", scale = 0.85f) { month = month.plusMonths(1) }.size(38.dp, 30.dp), Alignment.Center) { Symbol(R.drawable.ic_chevron_right) }
        }
        Row {
          for (day in 0 until 7) Text(
            DayOfWeek.of((first.value - 1 + day) % 7 + 1).getDisplayName(TextStyle.NARROW_STANDALONE, locale),
            look.font(TextSize.CAPTION2, FontWeight.SemiBold, look.muted).copy(textAlign = TextAlign.Center), Modifier.weight(1f),
          )
        }
        Crossfade(month, animationSpec = look.soft(), label = "month") { shown ->
          val lead = (shown.atDay(1).dayOfWeek.value - first.value + 7) % 7
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            for (week in 0..5) Row(Modifier.height(37.dp)) {
              for (day in 0 until 7) {
                val number = week * 7 + day - lead + 1
                Box(Modifier.weight(1f)) { if (number in 1..shown.lengthOfMonth()) DayCell(shown.atDay(number)) }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun DayCell(day: LocalDate) {
  val app = LocalApp.current
  val look = LocalLook.current
  val isToday = day == LocalDate.now()
  val hasNote = app.dailyNote(day) != null
  val name = day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG))
  Column(
    Modifier.fillMaxWidth().tap(label = if (hasNote) "$name, has a note" else name) { app.openDailyNote(day) }, Arrangement.spacedBy(2.dp), Alignment.CenterHorizontally,
  ) {
    Box(Modifier.size(30.dp).clip(CircleShape).background(if (isToday) look.accent else Color.Transparent), Alignment.Center) {
      Text("${day.dayOfMonth}", look.font(TextSize.CALLOUT, if (isToday) FontWeight.Bold else FontWeight.Normal, if (isToday) look.onAccent else look.text))
    }
    Box(Modifier.size(4.dp).clip(CircleShape).background(if (hasNote) look.accent else Color.Transparent))
  }
}

// Tags

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TagsFlow(tags: List<NoteIndex.Tag>, modifier: Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  FlowRow(modifier, Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) {
    for (tag in tags) Row(
      Modifier.pressable { app.go(Route.Tag(tag.name)) }.clip(RoundedCornerShape(look.corner(16))).background(look.surface).padding(horizontal = 13.dp, vertical = 8.dp),
      Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
    ) {
      Text("#${tag.name}", look.font(TextSize.SUBHEADLINE, FontWeight.Medium))
      Text("${tag.notes.size}", look.font(TextSize.FOOTNOTE, color = look.muted))
    }
  }
}
