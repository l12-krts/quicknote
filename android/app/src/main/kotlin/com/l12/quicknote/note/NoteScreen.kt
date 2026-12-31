package com.l12.quicknote.note

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCompositionContext
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.l12.quicknote.AppModel
import com.l12.quicknote.AppSheet
import com.l12.quicknote.LocalApp
import com.l12.quicknote.LocalEntry
import com.l12.quicknote.LocalIsFront
import com.l12.quicknote.NotePage
import com.l12.quicknote.R
import com.l12.quicknote.Route
import com.l12.quicknote.back
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.core.Preferences.NoteAction
import com.l12.quicknote.delete
import com.l12.quicknote.editor.AttachSource
import com.l12.quicknote.editor.BlockChoice
import com.l12.quicknote.editor.Editor
import com.l12.quicknote.editor.attach
import com.l12.quicknote.editor.insert
import com.l12.quicknote.editor.perform
import com.l12.quicknote.go
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.glass
import com.l12.quicknote.look.rememberBackdrop
import com.l12.quicknote.newNote
import com.l12.quicknote.openDailyNote
import com.l12.quicknote.perform
import com.l12.quicknote.shared
import com.l12.quicknote.shared.BarIcon
import com.l12.quicknote.shared.ComposeButton
import com.l12.quicknote.shared.EdgeFade
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.GlassButton
import com.l12.quicknote.shared.GlassGroup
import com.l12.quicknote.shared.GlassScreen
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.barButton
import com.l12.quicknote.shared.barHeight
import com.l12.quicknote.shared.icon
import com.l12.quicknote.shared.label
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.statusBar
import com.l12.quicknote.symbol
import com.l12.quicknote.title
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.io.File

/** One note, open for writing. */
@Composable
fun NoteScreen(id: String, isNew: Boolean) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val context = LocalContext.current
  val composition = rememberCompositionContext()
  val editor = remember(id) { app.store?.let { Editor(context, app, it, id, look, composition, menus) } } ?: return
  val backdrop = rememberBackdrop()
  val density = LocalDensity.current
  val isFront = LocalIsFront.current
  val entry = LocalEntry.current
  val isOpen = app.path.any { it is Route.Note && it.id == id }

  LaunchedEffect(editor, app.version) { editor.storeChanged() }
  LaunchedEffect(editor, app.preferences) { editor.applyPreferences() }
  LaunchedEffect(editor) {
    if (!isNew) return@LaunchedEffect
    // Not sooner: the keyboard coming up would stop the zoom halfway.
    snapshotFlow { entry == null || entry.shown.value >= 1f && !entry.shown.isRunning }.first { it }
    editor.focusTitle()
  }
  LaunchedEffect(isOpen, isFront) {
    if (!isOpen || !isFront) {
      // Also when another note opens on top of this one.
      editor.endEditing()
      editor.flush()
    }
  }
  // Deleted on another device, or in the list.
  val isGone = app.isLoaded && app.note(id) == null
  LaunchedEffect(isGone) { if (isGone) app.path = app.path.filterNot { it is Route.Note && it.id == id } }
  DisposableEffect(editor) {
    editor.onScroll = { backdrop.changed() }
    onDispose {
      editor.close()
      app.scope.launch {
        editor.titleSaved()
        if (app.path.none { it is Route.Note && it.id == id }) editor.store.settle(id)
      }
    }
  }

  val state = editor.state
  val top = statusBar + barHeight
  val under = WindowInsets.ime.union(WindowInsets.navigationBars)
  GlassScreen(look.page, backdrop, bars = {
    TopBar(editor)
    AnimatedVisibility(
      !state.isBusy && state.find == null, Modifier.align(Alignment.BottomCenter), enter = fadeIn(look.soft()) + slideInVertically(look.spring()) { it / 2 }, exit = fadeOut(look.soft()),
    ) { BottomBar(editor) }
    AnimatedVisibility(state.isBusy && state.find == null, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(under), enter = fadeIn(look.soft()), exit = fadeOut(look.soft())) {
      EditorBar(editor)
    }
    AnimatedVisibility(state.find != null, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(under), enter = fadeIn(look.soft()), exit = fadeOut(look.soft())) { FindBar(editor) }
  }) {
    AndroidView(
      { editor.scroll }, Modifier.fillMaxSize().testTag("note"),
      update = {
        editor.apply(look)
        with(density) { editor.setInsets(top.roundToPx(), under.getBottom(this) + barHeight.roundToPx()) }
      },
    )
    EdgeFade(isTop = true, height = top + 6.dp, color = look.page, solid = 0.8f)
  }
  Attachments(editor)
}

@Composable
private fun BoxScope.TopBar(editor: Editor) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  val state = editor.state
  val shown by animateFloatAsState(if (state.isTitleHidden) 1f else 0f, look.soft(), label = "title")
  Row(
    Modifier.align(Alignment.TopCenter).fillMaxWidth().statusBarsPadding().height(barHeight).padding(horizontal = 16.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
  ) {
    GlassButton(R.drawable.ic_chevron_left, "Back", Modifier.testTag("back")) { app.back() }
    Text(
      state.title, look.font(TextSize.HEADLINE).copy(textAlign = androidx.compose.ui.text.style.TextAlign.Center),
      Modifier.weight(1f).graphicsLayer { alpha = shown }, lines = 1,
    )
    val actions = app.preferences.noteTop
    if (actions.isNotEmpty()) GlassGroup { actions.forEach { BarAction(editor, it) } }
    Box(anchor.modifier) { GlassButton(R.drawable.ic_more_horiz, "More", Modifier.testTag("note-menu")) { menus.show(anchor.bounds) { menu(editor) } } }
  }
}

@Composable
private fun BottomBar(editor: Editor) {
  val preferences = LocalApp.current.preferences
  Row(
    Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.navigationBars).padding(horizontal = 16.dp).padding(bottom = 10.dp), Arrangement.spacedBy(10.dp),
    Alignment.CenterVertically,
  ) {
    if (preferences.noteBarLeading.isNotEmpty()) GlassGroup { preferences.noteBarLeading.forEach { BarAction(editor, it) } }
    Spacer(Modifier.weight(1f))
    val trailing = preferences.noteBarTrailing
    val others = trailing.filter { it != NoteAction.NEW_NOTE }
    if (others.isNotEmpty()) GlassGroup { others.forEach { BarAction(editor, it) } }
    if (NoteAction.NEW_NOTE in trailing) ComposeButton { editor.app.newNote() }
  }
}

@Composable
private fun BarAction(editor: Editor, action: NoteAction) {
  val note = LocalApp.current.note(editor.noteID)
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  Box(anchor.modifier) {
    BarIcon(if (note == null) action.icon else action.symbol(note), if (note == null) action.label else action.title(note), Modifier.testTag("note-${action.name}"), isEnabled = isEnabled(editor, action)) {
      if (action == NoteAction.ATTACH) menus.show(anchor.bounds) { attachMenu(editor) } else run(editor, action)
    }
  }
}

fun attachMenu(editor: Editor): List<MenuItem> = listOf(
  MenuItem.Action("Photo library", R.drawable.ic_photo_library) { editor.state.attach = AttachSource.PHOTOS },
  MenuItem.Action("Take photo", R.drawable.ic_photo_camera) { editor.state.attach = AttachSource.CAMERA },
  MenuItem.Action("Choose file", R.drawable.ic_folder) { editor.state.attach = AttachSource.FILES },
)

private fun menu(editor: Editor): List<MenuItem> = buildList {
  val app = editor.app
  val actions = app.preferences.noteMenu
  val note = app.note(editor.noteID)
  for (action in actions.filter { it != NoteAction.DELETE }) {
    val isSource = app.preferences.markdownDisplay == Preferences.MarkdownDisplay.SOURCE
    when (action) {
      NoteAction.ATTACH -> add(MenuItem.Submenu(action.label, action.icon) { attachMenu(editor) })
      else -> {
        val label = if (action == NoteAction.MARKDOWN && isSource) "Hide Markdown" else if (note == null) action.label else action.title(note)
        add(MenuItem.Action(label, if (note == null) action.icon else action.symbol(note), isEnabled = isEnabled(editor, action)) { run(editor, action) })
      }
    }
  }
  if (NoteAction.DELETE in actions) {
    add(MenuItem.Divider)
    add(MenuItem.Action(NoteAction.DELETE.label, NoteAction.DELETE.icon, isDestructive = true) { run(editor, NoteAction.DELETE) })
  }
}

private fun isEnabled(editor: Editor, action: NoteAction): Boolean = when (action) {
  NoteAction.UNDO -> editor.state.canUndo
  NoteAction.REDO -> editor.state.canRedo
  NoteAction.MOVE, NoteAction.DUPLICATE, NoteAction.PIN, NoteAction.GRAPH, NoteAction.MENTIONS -> editor.app.note(editor.noteID)?.isDraft == false
  else -> true
}

private fun run(editor: Editor, action: NoteAction) {
  val app: AppModel = editor.app
  val note = editor.note ?: return
  fun sheet(page: NotePage) {
    editor.hideKeyboard()
    app.sheet = AppSheet.OfNote(editor, page)
  }
  when (action) {
    NoteAction.CHECKLIST -> editor.perform(FormatAction.CHECKLIST)
    NoteAction.NEW_NOTE -> app.newNote()
    NoteAction.FORMAT -> sheet(NotePage.FORMAT)
    NoteAction.TABLE -> editor.insert(BlockChoice.TABLE)
    NoteAction.NOTE_LINK -> editor.perform(FormatAction.NOTE_LINK)
    NoteAction.UNDO -> editor.undo()
    NoteAction.REDO -> editor.redo()
    NoteAction.FIND -> {
      editor.endEditing()
      editor.find("")
    }
    NoteAction.OUTLINE -> sheet(NotePage.OUTLINE)
    NoteAction.MENTIONS -> sheet(NotePage.LINKS)
    NoteAction.INFO -> sheet(NotePage.INFO)
    NoteAction.GRAPH -> {
      editor.flush()
      app.go(Route.LocalGraph(note.id))
    }
    NoteAction.DAILY_NOTE -> app.openDailyNote()
    NoteAction.RENAME -> editor.focusTitle()
    NoteAction.DELETE -> if (note.isDraft) app.back() else app.delete(note)
    NoteAction.PIN, NoteAction.MOVE, NoteAction.DUPLICATE, NoteAction.COPY -> {
      editor.flush()
      app.perform(action, editor.note ?: note)
    }
    NoteAction.MARKDOWN -> app.preferences = app.preferences.copy(
      markdownDisplay = if (app.preferences.markdownDisplay == Preferences.MarkdownDisplay.SOURCE) Preferences.MarkdownDisplay.NEAR_CARET else Preferences.MarkdownDisplay.SOURCE,
    )
    NoteAction.ATTACH -> editor.state.attach = AttachSource.PHOTOS
  }
}

/** Looking for text in the note. */
@Composable
private fun FindBar(editor: Editor) {
  val look = LocalLook.current
  val find = editor.state.find
  val focus = remember { FocusRequester() }
  LaunchedEffect(Unit) { focus.requestFocus() }
  Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 10.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
    Row(Modifier.weight(1f).glass().height(barButton).padding(start = 16.dp, end = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
      Symbol(R.drawable.ic_search, tint = look.muted, size = 21.dp)
      Field(
        find?.query ?: "", editor::find, "Find in note", Modifier.weight(1f).focusRequester(focus).testTag("find"),
        keyboard = KeyboardOptions(imeAction = ImeAction.Search), actions = KeyboardActions { editor.findNext(1) },
      )
      if (find != null && find.query.isNotEmpty())
        Text(if (find.matches.isEmpty()) "None" else "${find.at + 1} of ${find.matches.size}", look.font(TextSize.FOOTNOTE, color = look.muted), lines = 1)
      BarIcon(R.drawable.ic_expand_more, "Previous match", Modifier.graphicsLayer { rotationZ = 180f }, isEnabled = find?.matches?.isNotEmpty() == true) { editor.findNext(-1) }
      BarIcon(R.drawable.ic_expand_more, "Next match", isEnabled = find?.matches?.isNotEmpty() == true) { editor.findNext(1) }
    }
    GlassButton(R.drawable.ic_close, "Close") {
      editor.hideKeyboard()
      editor.endFind()
    }
  }
}

/** The pickers of the phone: photos, camera, files. */
@Composable
private fun Attachments(editor: Editor) {
  val app = LocalApp.current
  val state = editor.state
  var taken by rememberSaveable { mutableStateOf<String?>(null) }
  val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(20)) { editor.attach(it, arePhotos = true) }
  val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { editor.attach(it) }
  val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { isTaken -> if (isTaken) taken?.let { editor.attach(listOf(Uri.parse(it)), arePhotos = true) } }
  LaunchedEffect(state.attach) {
    val source = state.attach ?: return@LaunchedEffect
    state.attach = null
    try {
      when (source) {
        AttachSource.PHOTOS -> photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        AttachSource.FILES -> files.launch(arrayOf("*/*"))
        AttachSource.CAMERA -> {
          val folder = File(app.context.cacheDir, "photos").also { it.mkdirs() }
          folder.listFiles()?.forEach { it.delete() }
          val place = app.shared(File(folder, "photo.jpg"))
          taken = place.toString()
          camera.launch(place)
        }
      }
    } catch (_: android.content.ActivityNotFoundException) {
      app.show("No app here can do that", R.drawable.ic_warning)
    }
  }
}
