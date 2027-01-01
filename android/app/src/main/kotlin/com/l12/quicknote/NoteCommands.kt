package com.l12.quicknote

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.text.format.DateFormat
import android.webkit.MimeTypeMap
import androidx.annotation.DrawableRes
import androidx.compose.ui.graphics.Color
import androidx.core.content.FileProvider
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.NoteIndex
import com.l12.quicknote.core.NoteTask
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Preferences.NoteAction
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.shared.icon
import com.l12.quicknote.shared.label
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Date
import java.util.Locale

// What rows, swipes and menus do with a note.

fun AppModel.open(id: String, source: String? = null) = go(Route.Note(id, source))

fun AppModel.go(route: Route) {
  if (path.lastOrNull() != route) path = path + route
}

fun AppModel.back() {
  path = path.dropLast(1)
}

/** Where a new note goes from the screen that's open. */
private val AppModel.newNoteFolder: String
  get() {
    if (!preferences.newNotesInFolder) return ""
    for (route in path.asReversed()) {
      when (route) {
        is Route.Folder -> return route.path
        is Route.Note -> note(route.id)?.let { return it.folder }
        else -> {}
      }
    }
    return ""
  }

fun AppModel.newNote(source: String? = null) {
  val note = store?.draft(newNoteFolder) ?: return
  go(Route.Note(note.id, source, isNew = true))
}

private val AppModel.dailyFolder: String get() = VaultPath.safeFolder(preferences.dailyFolder)

fun AppModel.dailyNote(day: LocalDate = LocalDate.now()): Note? =
  version.let { store?.noteAt(VaultPath.note(dailyFolder, day.toString())) }

private fun AppModel.makeDailyNote(day: LocalDate = LocalDate.now()): Note? = dailyNote(day) ?: store?.create(dailyFolder, day.toString())

fun AppModel.openDailyNote(day: LocalDate = LocalDate.now(), source: String? = null) {
  makeDailyNote(day)?.let { open(it.id, source) }
}

/** Text to the end of today's note. */
fun AppModel.capture(given: String, asTask: Boolean = false) {
  val text = given.trim()
  val note = if (text.isEmpty()) null else makeDailyNote()
  if (note == null) return
  store?.setContent(note.id, NoteTask.append(if (asTask) "- [ ] $text" else text, note.content))
  show(if (asTask) "Task added to today’s note" else "Added to today’s note", R.drawable.ic_check_circle_fill, "Open") { open(note.id) }
}

fun AppModel.delete(note: Note) {
  val store = store ?: return
  if (path.any { it is Route.Note && it.id == note.id }) path = path.filterNot { it is Route.Note && it.id == note.id }
  attempt {
    val deleted = store.delete(note.id) ?: return@attempt
    show("“${deleted.title}” deleted", R.drawable.ic_delete, "Undo") { attempt { store.restore(deleted) } }
  }
}

fun AppModel.deleteFolder(folder: String) {
  val store = store ?: return
  attempt {
    val deleted = store.deleteFolder(folder)
    path = path.filterNot { it is Route.Folder && (it.path == folder || VaultPath.isInside(it.path, folder)) }
    show("“${deleted.title}” deleted", R.drawable.ic_delete, "Undo") { attempt { store.restore(deleted) } }
  }
}

fun AppModel.setTask(entry: NoteIndex.TaskEntry, isDone: Boolean) {
  val note = store?.note(entry.noteID) ?: return
  entry.task.setting(isDone, note.content)?.let { store?.setContent(note.id, it) }
}

fun AppModel.copy(note: Note) = copy(note.content, "Markdown copied")

fun AppModel.copy(text: String, message: String) {
  context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Quicknote", text))
  show(message, R.drawable.ic_content_copy)
}

/** An action on a row; the ones that need the open note aren't here. */
fun AppModel.perform(action: NoteAction, note: Note) {
  when (action) {
    NoteAction.PIN -> store?.setPinned(note.id, !note.isPinned)
    NoteAction.MOVE -> sheet = AppSheet.Move(note.id)
    NoteAction.RENAME -> prompt = Prompt.RenameNote(note)
    NoteAction.DUPLICATE -> store?.duplicate(note.id)
    NoteAction.COPY -> copy(note)
    NoteAction.DELETE -> delete(note)
    else -> {}
  }
}

fun NoteAction.title(note: Note): String = if (this == NoteAction.PIN && note.isPinned) "Unpin" else label

@DrawableRes
fun NoteAction.symbol(note: Note): Int = if (this == NoteAction.PIN && note.isPinned) R.drawable.ic_keep_off else icon

val NoteAction.tint: Color
  get() = when (this) {
    NoteAction.PIN -> Color(0xFFFF9500)
    NoteAction.MOVE -> Color(0xFF5E5CE6)
    NoteAction.RENAME -> Color(0xFF30A5B8)
    NoteAction.DUPLICATE -> Color(0xFF0A7AFF)
    NoteAction.DELETE -> Color(0xFFFF3B30)
    else -> Color(0xFF8E8E93)
  }

// Other apps

/** Opens a file of the vault in the app the phone has for it. */
fun AppModel.openFile(file: File) {
  val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"
  start(Intent(Intent.ACTION_VIEW).setDataAndType(shared(file), type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "No app here opens this file")
}

fun AppModel.share(file: File, type: String) {
  val send = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, shared(file)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  start(Intent.createChooser(send, null), "Nothing here can take the file")
}

fun AppModel.shared(file: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)

fun AppModel.openWeb(address: String) = start(Intent(Intent.ACTION_VIEW, Uri.parse(address)), "No app here opens this address")

private fun AppModel.start(intent: Intent, otherwise: String) {
  runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.onFailure { show(otherwise, R.drawable.ic_warning) }
}

// Dates

fun day(millis: Long): LocalDate = Instant.ofEpochMilli(millis).atZone(ZoneId.systemDefault()).toLocalDate()

/** How dates read in the list: a time today, a weekday this week, then the date. */
fun AppModel.rowDate(millis: Long, today: LocalDate = LocalDate.now()): String {
  val day = day(millis)
  return when {
    day == today -> DateFormat.getTimeFormat(context).format(Date(millis))
    day == today.minusDays(1) -> "Yesterday"
    day > today.minusDays(7) && day < today -> day.dayOfWeek.getDisplayName(TextStyle.FULL_STANDALONE, Locale.getDefault())
    else -> DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT).format(day)
  }
}
