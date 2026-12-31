package com.l12.quicknote.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.l12.quicknote.AppModel
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.Preferences.NoteAction
import com.l12.quicknote.core.Preferences.NoteList
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.blocks.MarkdownView
import com.l12.quicknote.open
import com.l12.quicknote.perform
import com.l12.quicknote.rowDate
import com.l12.quicknote.shared.CardRow
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.RowPlace
import com.l12.quicknote.shared.SectionTitle
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.Thumbnail
import com.l12.quicknote.shared.haptics
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.symbol
import com.l12.quicknote.tint
import com.l12.quicknote.title
import com.l12.quicknote.zoomSource

/** At the sides of every row. */
val rowInset = PaddingValues(horizontal = 16.dp)

/** How rows move when the list changes. */
@Composable
fun LazyItemScope.moving(look: Look): Modifier =
  if (look.reducesMotion) Modifier.animateItem(placementSpec = null) else Modifier.animateItem(placementSpec = look.spring())

/** Notes in groups, as rows of a list or cards of a gallery. `scope`: which part of the screen this is, as a note can be in several. */
fun LazyListScope.noteRows(groups: List<NoteGroup>, scope: String, list: NoteList, look: Look, showsHeadings: Boolean = true) {
  for (group in groups) {
    if (showsHeadings) item("$scope/title/${group.title}", "title") { SectionTitle(group.title, moving(look).padding(rowInset)) }
    if (list.layout == NoteList.Layout.GALLERY) {
      items(group.notes.chunked(2), { "$scope/${it.first().id}" }, { "cards" }) { pair ->
        Row(moving(look).padding(rowInset).padding(bottom = 16.dp), Arrangement.spacedBy(14.dp)) {
          for (note in pair) NoteCard(note, "$scope/${note.id}", Modifier.weight(1f))
          if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
      }
    } else plainRows(group.notes, scope, look)
  }
}

fun LazyListScope.plainRows(notes: List<Note>, scope: String, look: Look) {
  itemsIndexed(notes, { _, note -> "$scope/${note.id}" }, { _, _ -> "note" }) { index, note ->
    NoteRow(note, RowPlace(index, notes.size), "$scope/${note.id}", moving(look).padding(rowInset))
  }
}

/** A row of cards that scrolls sideways. */
@Composable
fun CardStrip(notes: List<Note>, scope: String, modifier: Modifier = Modifier) = BoxWithConstraints(modifier) {
  // As wide as the cards of the list below, which stand in two columns.
  val width = (maxWidth - 46.dp) / 2
  LazyRow(Modifier.fillMaxWidth(), contentPadding = rowInset, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
    items(notes, { it.id }) { NoteCard(it, "$scope/${it.id}", Modifier.width(width).animateItem()) }
  }
}

@Composable
private fun NoteRow(note: Note, place: RowPlace, source: String, modifier: Modifier) {
  val app = LocalApp.current
  val menus = LocalMenus.current
  val haptics = haptics()
  val anchor = rememberAnchor()
  val list = app.preferences.list
  val swipes = LocalSwipes.current
  fun swipes(actions: List<NoteAction>) = actions.map { action -> SwipeAction(action.title(note), action.symbol(note), action.tint) { app.perform(action, note) } }
  Swipeable(swipes(list.leadingSwipe), swipes(list.trailingSwipe), modifier) {
    CardRow(
      place, Modifier.zoomSource(source).then(anchor.modifier).testTag("note-${note.title}"),
      onHold = {
        haptics.hold()
        menus.show(anchor.bounds, { NotePreview(note) }) { noteMenu(app, note.id) }
      },
      onTap = { if (swipes.open == null) app.open(note.id, source) else swipes.open = null },
    ) { RowLabel(note, list) }
  }
}

/** The menu on a long press. */
fun noteMenu(app: AppModel, id: String): List<MenuItem> {
  val note = app.note(id) ?: return emptyList()
  fun item(action: NoteAction) = MenuItem.Action(action.title(note), action.symbol(note), isDestructive = action == NoteAction.DELETE) { app.perform(action, note) }
  return NoteAction.forRows.filter { it != NoteAction.DELETE }.map(::item) + MenuItem.Divider + item(NoteAction.DELETE)
}

@Composable
private fun RowLabel(note: Note, list: NoteList) {
  val app = LocalApp.current
  val look = LocalLook.current
  val texts = app.rows.row(note)
  val date = app.rowDate(if (list.sort == NoteList.Sort.CREATED) note.created else note.modified)
  if (list.layout == NoteList.Layout.COMPACT) {
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
      Text(note.title, look.font(TextSize.BODY, FontWeight.Medium), Modifier.weight(1f), lines = 1)
      if (list.showsDate) Text(date, look.font(TextSize.SUBHEADLINE, color = look.muted), lines = 1)
    }
    return
  }
  Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
      Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        if (note.isPinned) Symbol(R.drawable.ic_keep_fill, tint = look.accent, size = 15.dp, label = "Pinned")
        Text(note.title, look.font(TextSize.HEADLINE), lines = 1)
      }
      if (list.showsDate || list.previewLines > 0) {
        val detail = buildAnnotatedString {
          if (list.showsDate) withStyle(SpanStyle(look.textSoft)) { append("$date  ") }
          if (list.previewLines > 0) append(texts.preview.ifEmpty { "No additional text" })
        }
        Text(detail, look.font(TextSize.SUBHEADLINE, color = look.muted), lines = maxOf(1, list.previewLines))
      }
      if (list.showsFolder || texts.tasks > 0) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        if (list.showsFolder) TightLabel(R.drawable.ic_folder, if (note.folder.isEmpty()) "Notes" else VaultPath.name(note.folder))
        if (texts.tasks > 0) TightLabel(R.drawable.ic_checklist, "${texts.done}/${texts.tasks}")
      }
    }
    val image = if (list.showsThumbnail) texts.image?.let { app.store?.file(it, note) } else null
    if (image != null) Thumbnail(image, Modifier.size(48.dp).clip(RoundedCornerShape(look.corner(10))))
  }
}

@Composable
fun TightLabel(icon: Int, text: String, size: TextSize = TextSize.FOOTNOTE) {
  val look = LocalLook.current
  Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
    Symbol(icon, tint = look.muted, size = 15.dp)
    Text(text, look.font(size, color = look.muted), lines = 1)
  }
}

/** A note as a small page, with its title under it. */
@Composable
fun NoteCard(note: Note, source: String, modifier: Modifier = Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val haptics = haptics()
  val anchor = rememberAnchor()
  val list = app.preferences.list
  val texts = app.rows.row(note)
  val shape = RoundedCornerShape(look.corner(18))
  Column(
    modifier.then(anchor.modifier).testTag("note-${note.title}").pressable(
      onHold = {
        haptics.hold()
        menus.show(anchor.bounds, { NotePreview(note) }) { noteMenu(app, note.id) }
      },
    ) { app.open(note.id, source) },
    Arrangement.spacedBy(2.dp), Alignment.CenterHorizontally,
  ) {
    Box(Modifier.zoomSource(source).fillMaxWidth().height(148.dp).clip(shape).background(look.surface).border(look.lineWidth, look.line, shape)) {
      val image = if (list.showsThumbnail) texts.image?.let { app.store?.file(it, note) } else null
      if (image != null) Thumbnail(image, Modifier.matchParentSize())
      else Text(texts.preview.ifEmpty { " " }, look.font(TextSize.CAPTION, color = look.textSoft), Modifier.padding(12.dp), lines = 8)
    }
    Spacer(Modifier.height(6.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
      if (note.isPinned) Symbol(R.drawable.ic_keep_fill, tint = look.accent, size = 14.dp)
      Text(note.title, look.font(TextSize.SUBHEADLINE, FontWeight.SemiBold), lines = 1)
    }
    if (list.showsDate) Text(app.rowDate(note.modified), look.font(TextSize.CAPTION, color = look.muted), lines = 1)
    if (list.showsFolder && note.folder.isNotEmpty()) TightLabel(R.drawable.ic_folder, VaultPath.name(note.folder), TextSize.CAPTION)
  }
}

/** The top of a note, while its row is held. */
@Composable
private fun NotePreview(note: Note) {
  val look = LocalLook.current
  val text = remember(note) { note.content.take(1500) }
  Column(Modifier.width(330.dp).background(look.page).clipToBounds().height(300.dp).padding(22.dp), Arrangement.spacedBy(10.dp)) {
    Text(note.title, look.font(TextSize.TITLE2, FontWeight.Bold), lines = 2)
    Box(Modifier.wrapContentHeight(Alignment.Top, unbounded = true)) { MarkdownView(text, note) }
  }
}
