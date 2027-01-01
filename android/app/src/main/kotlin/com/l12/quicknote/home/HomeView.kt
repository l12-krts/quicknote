package com.l12.quicknote.home

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.AppModel
import com.l12.quicknote.AppSheet
import com.l12.quicknote.LocalApp
import com.l12.quicknote.Prompt
import com.l12.quicknote.R
import com.l12.quicknote.Route
import com.l12.quicknote.core.NoteSearch
import com.l12.quicknote.core.Preferences.HomeAction
import com.l12.quicknote.core.Preferences.HomeSection
import com.l12.quicknote.core.Preferences.NoteList
import com.l12.quicknote.core.SyncStatus
import com.l12.quicknote.go
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.glass
import com.l12.quicknote.newNote
import com.l12.quicknote.openDailyNote
import com.l12.quicknote.settings.SettingsPage
import com.l12.quicknote.shared.BarIcon
import com.l12.quicknote.shared.CardRow
import com.l12.quicknote.shared.ComposeButton
import com.l12.quicknote.shared.EdgeFade
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.GlassButton
import com.l12.quicknote.shared.GlassGroup
import com.l12.quicknote.shared.GlassScreen
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Nothing
import com.l12.quicknote.shared.RowPlace
import com.l12.quicknote.shared.SectionTitle
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.barButton
import com.l12.quicknote.shared.barHeight
import com.l12.quicknote.shared.choice
import com.l12.quicknote.shared.icon
import com.l12.quicknote.shared.label
import com.l12.quicknote.shared.navigationBar
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.statusBar
import com.l12.quicknote.zoomSource
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The first screen: the vault's name, then its sections, then every note. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeView() {
  val app = LocalApp.current
  val look = LocalLook.current
  val focus = LocalFocusManager.current
  val scroll = rememberLazyListState()
  val scope = rememberCoroutineScope()
  val swipes = remember { Swipes() }
  var search by remember { mutableStateOf("") }
  var isSearchOpen by remember { mutableStateOf(false) }
  var results by remember { mutableStateOf<List<NoteSearch.Result>?>(null) }
  var isRefreshing by remember { mutableStateOf(false) }
  val isSearching = search.isNotBlank()

  LaunchedEffect(search, app.store, app.version) {
    val store = app.store
    results = if (search.isBlank() || store == null) null else store.searcher.search(store.list, search)
  }
  LaunchedEffect(app.store, app.version) {
    // The links, tags and tasks follow a little behind the notes.
    delay(150)
    app.store?.updateIndex()
  }
  LaunchedEffect(isSearching) { scroll.scrollToItem(0) }
  LaunchedEffect(scroll.isScrollInProgress) { if (scroll.isScrollInProgress) swipes.open = null }

  fun leaveSearch() {
    search = ""
    isSearchOpen = false
    focus.clearFocus()
  }
  BackHandler(isSearchOpen || isSearching) { leaveSearch() }

  GlassScreen(
    follows = { scroll.firstVisibleItemIndex to scroll.firstVisibleItemScrollOffset },
    bars = {
      EdgeFade(isTop = true, statusBar + barHeight + 2.dp, solid = 0.9f)
      EdgeFade(isTop = false, navigationBar + 76.dp)
      TopBar()
      BottomBar(search, { search = it }, isSearchOpen, { isSearchOpen = it }, ::leaveSearch)
    },
  ) {
    PullToRefreshBox(
      isRefreshing,
      {
        scope.launch {
          isRefreshing = true
          app.sync.syncNow(app.store?.id)
          app.store?.refresh()
          delay(500)
          isRefreshing = false
        }
      },
      Modifier.fillMaxSize().imePadding(),
      indicator = {},
    ) {
      androidx.compose.runtime.CompositionLocalProvider(LocalSwipes provides swipes) {
        LazyColumn(
          Modifier.fillMaxSize().testTag("home"), scroll, PaddingValues(top = statusBar + barHeight, bottom = navigationBar + 96.dp),
        ) {
          if (!app.isLoaded) return@LazyColumn
          if (isSearching) searchResults(app, search, results, look)
          else {
            item("header") { HomeHeader(isRefreshing, Modifier.padding(horizontal = 20.dp)) }
            app.status?.takeIf { it.needsAttention }?.let { item("attention") { AttentionRow(it, moving(look).padding(rowInset).padding(top = 16.dp)) } }
            for (section in app.preferences.home) section(section, app, look)
          }
        }
      }
    }
    if (app.isLoaded && app.notes.isEmpty() && !isSearching) Nothing(
      R.drawable.ic_sticky_note_2, "No Notes", "Tap the compose button to write your first one.", Modifier.align(Alignment.Center).padding(top = 120.dp),
    )
    if (app.store != null && !app.isLoaded) CircularProgressIndicator(Modifier.align(Alignment.Center), look.muted)
  }
}

private fun LazyListScope.section(section: HomeSection, app: AppModel, look: Look) {
  val list = app.preferences.list
  when (section) {
    HomeSection.CAPTURE -> item("capture") { CaptureRow(moving(look).padding(rowInset)) }
    HomeSection.PINNED -> {
      val pinned = app.notes.filter { it.isPinned }
      if (pinned.isEmpty()) return
      item("title/pinned", "title") { SectionTitle("Pinned", moving(look).padding(rowInset)) }
      if (list.layout == NoteList.Layout.GALLERY) item("strip/pinned") { CardStrip(NoteGroups.sorted(pinned, list), "pinned", moving(look)) }
      else plainRows(NoteGroups.sorted(pinned, list), "pinned", look)
    }
    HomeSection.FOLDERS -> foldersSection(app, "", look)
    HomeSection.TASKS -> tasksSection(app, look)
    HomeSection.CALENDAR -> item("calendar") { CalendarSection(moving(look).padding(rowInset)) }
    HomeSection.RECENT -> {
      val recent = app.notes.take(app.preferences.sectionRows)
      if (recent.isEmpty()) return
      item("title/recent", "title") { SectionTitle("Recent", moving(look).padding(rowInset)) }
      item("strip/recent") { CardStrip(recent, "recent", moving(look)) }
    }
    HomeSection.TAGS -> {
      val tags = app.index.tags
      if (tags.isEmpty()) return
      item("title/tags", "title") { SectionTitle("Tags", moving(look).padding(rowInset)) }
      item("tags") { TagsFlow(tags, moving(look).padding(rowInset)) }
    }
    HomeSection.NOTES -> {
      val notes = if (HomeSection.PINNED in app.preferences.home) app.notes.filter { !it.isPinned } else app.notes
      noteRows(NoteGroups.groups(notes, list), "notes", list, look)
    }
  }
}

// The bars

@Composable
private fun BoxScope.TopBar() {
  val app = LocalApp.current
  Row(
    Modifier.align(Alignment.TopCenter).fillMaxWidth().statusBarsPadding().height(barHeight).padding(horizontal = 16.dp), Arrangement.spacedBy(10.dp),
    Alignment.CenterVertically,
  ) {
    VaultMenu(Modifier.weight(1f))
    val actions = app.preferences.homeTop
    if (actions.isNotEmpty()) GlassGroup { for (action in actions) HomeActionIcon(action, isInGroup = true) }
    GlassButton(R.drawable.ic_tune, "Settings and Customize", Modifier.testTag("settings")) { app.sheet = AppSheet.Settings() }
  }
}

@Composable
private fun BoxScope.BottomBar(search: String, onSearch: (String) -> Unit, isOpen: Boolean, onOpen: (Boolean) -> Unit, leave: () -> Unit) {
  val app = LocalApp.current
  val look = LocalLook.current
  val isSearching = isOpen || search.isNotEmpty()
  Row(
    Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 16.dp).padding(bottom = 8.dp, top = 8.dp),
    Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
  ) {
    Row(Modifier.weight(1f).height(barButton).glass().padding(horizontal = 15.dp), Arrangement.spacedBy(9.dp), Alignment.CenterVertically) {
      Symbol(R.drawable.ic_search, size = 21.dp)
      Field(
        search, onSearch, "Search", Modifier.weight(1f).testTag("search").onFocusChanged { if (it.isFocused) onOpen(true) },
        keyboard = KeyboardOptions(imeAction = ImeAction.Search), actions = KeyboardActions { defaultKeyboardAction(ImeAction.Done) },
      )
    }
    AnimatedContent(
      isSearching, transitionSpec = { fadeIn(tween(180)) togetherWith fadeOut(tween(120)) }, label = "bar",
    ) { isX ->
      if (isX) GlassButton(R.drawable.ic_close, "Cancel search", onTap = leave)
      else {
        val actions = app.preferences.homeBar
        if (actions == listOf(HomeAction.NEW_NOTE)) HomeActionIcon(HomeAction.NEW_NOTE, isInGroup = false)
        else Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
          val others = actions.filter { it != HomeAction.NEW_NOTE }
          if (others.isNotEmpty()) GlassGroup { for (action in others) HomeActionIcon(action, isInGroup = true) }
          if (HomeAction.NEW_NOTE in actions) HomeActionIcon(HomeAction.NEW_NOTE, isInGroup = false)
        }
      }
    }
  }
}

@Composable
private fun HomeActionIcon(action: HomeAction, isInGroup: Boolean) {
  val app = LocalApp.current
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  fun run() {
    when (action) {
      HomeAction.NEW_NOTE -> app.newNote("compose")
      HomeAction.DAILY_NOTE -> app.openDailyNote()
      HomeAction.NEW_TASK -> app.prompt = Prompt.NewTask()
      HomeAction.NEW_FOLDER -> app.prompt = Prompt.NewFolder()
      HomeAction.GRAPH -> app.go(Route.Graph)
      HomeAction.VIEW_OPTIONS -> menus.show(anchor.bounds) { viewOptions(app) }
      HomeAction.SYNC_NOW -> {
        app.sync.syncNow()
        app.show(if (app.status == null) "This vault doesn’t sync yet" else "Syncing…", R.drawable.ic_sync)
      }
    }
  }
  val modifier = anchor.modifier.testTag(action.name)
  if (action == HomeAction.NEW_NOTE && !isInGroup) ComposeButton(modifier.zoomSource("compose"), action.label, ::run)
  else BarIcon(action.icon, action.label, modifier, tint = if (action == HomeAction.NEW_NOTE) LocalLook.current.accent else LocalLook.current.text, onTap = ::run)
}

/** Sorting and layout, right from a bar. */
fun viewOptions(app: AppModel): List<MenuItem> {
  val list = app.preferences.list
  fun set(new: NoteList) {
    app.preferences = app.preferences.copy(list = new)
  }
  return NoteList.Layout.entries.map { MenuItem.Action(it.label, it.icon, isChecked = it == list.layout) { set(list.copy(layout = it)) } } + listOf(
    MenuItem.Divider,
    choice("Group by", NoteList.Grouping.entries, list.grouping, { it.label }) { set(list.copy(grouping = it)) },
    choice("Sort by", NoteList.Sort.entries, list.sort, { it.label }) { set(list.copy(sort = it)) },
    MenuItem.Action("Reversed", isChecked = list.isReversed) { set(list.copy(isReversed = !list.isReversed)) },
  )
}

/** The vault's name, which is also the menu that switches vaults, on a line with the settings button. */
@Composable
private fun VaultMenu(modifier: Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  Row(
    modifier.pressable(label = "${app.vaultName}, switch vault") {
      menus.show(anchor.bounds) {
        app.vaultState.vaults.map { vault ->
          MenuItem.Action(vault.name, if (vault.id in app.syncSettings.links) R.drawable.ic_cloud else R.drawable.ic_folder, isChecked = vault.id == app.vaultState.open) {
            app.openVault(vault.id)
          }
        } + listOf(
          MenuItem.Divider,
          MenuItem.Action("New vault…", R.drawable.ic_add) { app.prompt = Prompt.NewVault() },
          MenuItem.Action("Manage vaults…", R.drawable.ic_tune) { app.sheet = AppSheet.Settings(SettingsPage.VAULTS) },
        )
      }
    }.testTag("vault-menu"),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Row(anchor.modifier.padding(start = 4.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
      Text(
        app.vaultName, look.font(TextSize.LARGE_TITLE, FontWeight.Bold), Modifier.weight(1f, fill = false), lines = 1,
        autoSize = TextAutoSize.StepBased(20.sp, TextSize.LARGE_TITLE.size.sp),
      )
      Symbol(R.drawable.ic_expand_more, tint = look.muted.copy(alpha = 0.6f), size = 24.dp)
    }
  }
}

// Under the name

/** How many notes there are, and how their sync is doing. */
@Composable
private fun HomeHeader(isRefreshing: Boolean, modifier: Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
  LaunchedEffect(app.status) {
    while (true) {
      now = System.currentTimeMillis()
      delay(30_000)
    }
  }
  val style = look.font(TextSize.SUBHEADLINE, FontWeight.Medium, look.muted)
  Row(modifier.fillMaxWidth().testTag("home-status").semantics(mergeDescendants = true) {}, Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
    val count = app.notes.size
    Text("$count ${if (count == 1) "Note" else "Notes"}", style, lines = 1)
    val summary = app.status?.summary(now)
    if (summary != null) {
      Text("·", style)
      SyncBadge(summary.tone)
      Text(summary.label, style, Modifier.weight(1f, fill = false), lines = 1)
    } else if (isRefreshing) SyncBadge(SyncStatus.Tone.BUSY)
    if (app.saveError != null) {
      Symbol(R.drawable.ic_warning, tint = look.danger, size = 16.dp)
      Text("Not saved", style, color = look.danger, lines = 1)
    }
  }
}

@Composable
fun SyncBadge(tone: SyncStatus.Tone) {
  val look = LocalLook.current
  val (icon, color) = when (tone) {
    SyncStatus.Tone.OK -> R.drawable.ic_check_circle_fill to look.good
    SyncStatus.Tone.BUSY -> R.drawable.ic_sync to look.muted
    SyncStatus.Tone.MUTED -> R.drawable.ic_cloud_off to look.muted
    SyncStatus.Tone.WARNING -> R.drawable.ic_error to look.warning
    SyncStatus.Tone.ERROR -> R.drawable.ic_warning to look.danger
  }
  AnimatedContent(icon to color, transitionSpec = { fadeIn(tween(200)) togetherWith fadeOut(tween(200)) }, label = "sync") { (icon, color) ->
    if (icon == R.drawable.ic_sync && !look.reducesMotion) {
      val turn by rememberInfiniteTransition(label = "sync").animateFloat(0f, -360f, infiniteRepeatable(tween(1400, easing = LinearEasing)), label = "turn")
      Symbol(icon, Modifier.graphicsLayer { rotationZ = turn }, color, 16.dp)
    } else Symbol(icon, tint = color, size = 16.dp)
  }
}

/** Conflicts and held deletes wait for an answer. */
@Composable
private fun AttentionRow(status: SyncStatus, modifier: Modifier) {
  val app = LocalApp.current
  val look = LocalLook.current
  val conflicts = status.conflicts.size
  CardRow(RowPlace.only, modifier, onTap = { app.sheet = if (conflicts == 0) AppSheet.HeldDeletes else AppSheet.Conflicts }) {
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
      Symbol(R.drawable.ic_error, tint = look.warning)
      Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
        Text(
          if (conflicts == 0) "${status.held?.count ?: 0} deletes on hold" else if (conflicts == 1) "1 note was changed in two places" else "$conflicts notes were changed in two places",
          look.font(TextSize.HEADLINE),
        )
        Text(
          if (conflicts == 0) "Delete them on every device?" else "Both versions are safe. Choose what to keep.", look.font(TextSize.SUBHEADLINE, color = look.muted),
        )
      }
      Symbol(R.drawable.ic_chevron_right, tint = look.muted, size = 19.dp)
    }
  }
}
