package com.l12.quicknote.home

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.l12.quicknote.AppModel
import com.l12.quicknote.LocalApp
import com.l12.quicknote.Prompt
import com.l12.quicknote.R
import com.l12.quicknote.back
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.NoteSearch
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.VaultFolder
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.core.upTo
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.newNote
import com.l12.quicknote.open
import com.l12.quicknote.rowDate
import com.l12.quicknote.shared.CardRow
import com.l12.quicknote.shared.ComposeButton
import com.l12.quicknote.shared.EdgeFade
import com.l12.quicknote.shared.GlassButton
import com.l12.quicknote.shared.GlassScreen
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Nothing
import com.l12.quicknote.shared.RowPlace
import com.l12.quicknote.shared.SectionTitle
import com.l12.quicknote.shared.SmallButton
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.barButton
import com.l12.quicknote.shared.barHeight
import com.l12.quicknote.shared.navigationBar
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.statusBar
import com.l12.quicknote.zoomSource

/** What the search field found, the best first. */
fun LazyListScope.searchResults(app: AppModel, query: String, results: List<NoteSearch.Result>?, look: Look) {
  // None while it's still looking.
  if (results == null) return
  if (results.isEmpty()) {
    item("nothing") { Nothing(R.drawable.ic_search, "No Results for “${query.trim()}”", "Check the spelling or try other words.", Modifier.padding(top = 60.dp)) }
    return
  }
  item("results") { SectionTitle("${results.size} ${if (results.size == 1) "result" else "results"}", Modifier.padding(rowInset)) }
  val found = results.mapNotNull { result -> app.note(result.id)?.let { it to result } }
  itemsIndexed(found, { _, (note, _) -> "search/${note.id}" }) { index, (note, result) -> ResultRow(note, result, RowPlace(index, found.size), moving(look).padding(rowInset)) }
}

@Composable
private fun ResultRow(note: Note, result: NoteSearch.Result, place: RowPlace, modifier: Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  val source = "search/${note.id}"
  fun highlighted(text: String, ranges: List<Range>) = AnnotatedString(
    text, ranges.filter { it.from >= 0 && it.to <= text.length && !it.isEmpty }.map { AnnotatedString.Range(SpanStyle(look.accent), it.from, it.to) },
  )
  CardRow(
    place, modifier.then(anchor.modifier).zoomSource(source).testTag("note-${note.title}"), onHold = { menus.show(anchor.bounds) { noteMenu(app, note.id) } },
    onTap = { app.open(note.id, source) },
  ) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
      Text(highlighted(note.title, result.titleOffsets.map { it upTo it + 1 }), look.font(TextSize.HEADLINE), lines = 1)
      result.excerpt?.let { Text(highlighted(it.text, it.ranges), look.font(TextSize.SUBHEADLINE, color = look.muted), lines = 2) }
      TightLabel(R.drawable.ic_folder, note.folder.ifEmpty { "Notes" })
    }
  }
}

/** A screen with a big title and a list, for the lists below the first one. */
@Composable
private fun ListScreen(
  title: String, subtitle: String, showsCompose: Boolean = true, menuIcon: Int = R.drawable.ic_more_horiz, menuLabel: String = "More",
  menu: (() -> List<MenuItem>)? = null, onMenu: (() -> Unit)? = null, content: LazyListScope.() -> Unit,
) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  val scroll = rememberLazyListState()
  val swipes = remember { Swipes() }
  val past = with(LocalDensity.current) { 40.dp.toPx() }
  val isPast by remember { derivedStateOf { scroll.firstVisibleItemIndex > 0 || scroll.firstVisibleItemScrollOffset > past } }
  val shownTitle by animateFloatAsState(if (isPast) 1f else 0f, label = "title")
  LaunchedEffect(scroll.isScrollInProgress) { if (scroll.isScrollInProgress) swipes.open = null }
  GlassScreen(
    follows = { scroll.firstVisibleItemIndex to scroll.firstVisibleItemScrollOffset },
    bars = {
      EdgeFade(isTop = true, statusBar + barHeight + 10.dp)
      EdgeFade(isTop = false, navigationBar + (if (showsCompose) 76.dp else 24.dp))
      Row(
        Modifier.align(Alignment.TopCenter).fillMaxWidth().statusBarsPadding().height(barHeight).padding(horizontal = 16.dp), Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
      ) {
        GlassButton(R.drawable.ic_chevron_left, "Back") { app.back() }
        Box(Modifier.weight(1f), Alignment.Center) {
          Text(title, look.font(TextSize.HEADLINE), Modifier.graphicsLayer { alpha = shownTitle }, lines = 1)
        }
        if (menu != null || onMenu != null) GlassButton(menuIcon, menuLabel, anchor.modifier) { if (menu != null) menus.show(anchor.bounds, items = menu) else onMenu?.invoke() }
        else Spacer(Modifier.size(barButton))
      }
      if (showsCompose) ComposeButton(
        Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp).zoomSource("compose/$title"),
      ) { app.newNote("compose/$title") }
    },
  ) {
    CompositionLocalProvider(LocalSwipes provides swipes) {
      LazyColumn(Modifier.fillMaxSize(), scroll, PaddingValues(top = statusBar + barHeight, bottom = navigationBar + 96.dp)) {
        item("header") {
          Column(Modifier.padding(horizontal = 20.dp), Arrangement.spacedBy(2.dp)) {
            Text(title, look.font(TextSize.LARGE_TITLE, FontWeight.Bold), Modifier.semantics { heading() })
            if (subtitle.isNotEmpty()) Text(subtitle, look.font(TextSize.SUBHEADLINE, FontWeight.Medium, look.muted))
          }
        }
        content()
      }
    }
  }
}

private fun count(notes: Int) = "$notes ${if (notes == 1) "Note" else "Notes"}"

@Composable
fun FolderView(folder: String) {
  val app = LocalApp.current
  val look = LocalLook.current
  val notes = app.version.let { app.store?.notesIn(folder).orEmpty() }
  ListScreen(VaultPath.name(folder), count(notes.size), menu = { viewOptions(app) + MenuItem.Divider + folderMenu(app, folder) }) {
    foldersSection(app, folder, look)
    noteRows(NoteGroups.groups(notes, app.preferences.list), "folder/$folder", app.preferences.list, look)
  }
}

@Composable
fun TagView(tag: String) {
  val app = LocalApp.current
  val look = LocalLook.current
  val ids = app.index.tags.firstOrNull { it.name.equals(tag, ignoreCase = true) }?.notes.orEmpty()
  val notes = app.notes.filter { it.id in ids }
  ListScreen("#$tag", count(notes.size), showsCompose = false, menuLabel = "View options", menu = { viewOptions(app) }) {
    noteRows(NoteGroups.groups(notes, app.preferences.list), "tag/$tag", app.preferences.list, look)
  }
}

/** Every open task, by the note it's in. */
@Composable
fun TasksView() {
  val app = LocalApp.current
  val look = LocalLook.current
  val all = app.index.openTasks
  val groups = all.groupBy { it.noteID }.mapNotNull { (id, tasks) -> app.note(id)?.let { it to tasks } }.sortedByDescending { it.first.modified }
  ListScreen("Tasks", "${all.size} open", showsCompose = false, menuIcon = R.drawable.ic_add, menuLabel = "New task", onMenu = { app.prompt = Prompt.NewTask() }) {
    for ((note, tasks) in groups) {
      item("title/${note.id}", "title") { SectionTitle(note.title, moving(look).padding(rowInset)) }
      itemsIndexed(tasks, { _, entry -> entry.id }, { _, _ -> "task" }) { index, entry ->
        TaskRow(entry, RowPlace(index, tasks.size), moving(look).padding(rowInset), showsNote = false)
      }
    }
    if (all.isEmpty()) item("nothing") { Nothing(R.drawable.ic_checklist, "Nothing to Do", "Tasks from your notes show up here.", Modifier.padding(top = 60.dp)) }
  }
}

/** Deleted notes, kept in the vault's trash for a while. */
@Composable
fun TrashView() {
  val app = LocalApp.current
  val look = LocalLook.current
  var files by remember { mutableStateOf<List<VaultFolder.TrashedFile>?>(null) }
  LaunchedEffect(app.version) { files = app.store?.trashedNotes().orEmpty() }
  ListScreen("Recently Deleted", "Notes are kept for 30 days", showsCompose = false) {
    val shown = files ?: return@ListScreen
    if (shown.isEmpty()) {
      item("nothing") { Nothing(R.drawable.ic_delete, "Nothing Here", modifier = Modifier.padding(top = 60.dp)) }
      return@ListScreen
    }
    item("room") { Spacer(Modifier.height(14.dp)) }
    itemsIndexed(shown, { _, file -> file.id }) { index, file ->
      CardRow(RowPlace(index, shown.size), moving(look).padding(rowInset)) {
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
          Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(file.title, look.font(TextSize.HEADLINE), lines = 1)
            Text("Deleted ${app.rowDate(file.deleted)}", look.font(TextSize.SUBHEADLINE, color = look.muted), lines = 1)
          }
          SmallButton("Restore") {
            app.attempt {
              app.store?.restore(file)
              files = app.store?.trashedNotes().orEmpty()
            }
          }
        }
      }
    }
  }
}
