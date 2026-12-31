package com.l12.quicknote.settings

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.home.SyncBadge
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.sheets.Form
import com.l12.quicknote.sheets.LinkRow
import com.l12.quicknote.sheets.RoundButton
import com.l12.quicknote.sheets.Section
import com.l12.quicknote.sheets.SheetBar

/** One page in a sheet that goes deeper. */
class Page(
  val title: String,
  /** In place of the button that closes the sheet. */
  val done: (@Composable () -> Unit)? = null, val content: @Composable () -> Unit,
)

class Pages(start: List<Page>) {
  var path by mutableStateOf(start)
    private set

  fun open(page: Page) {
    path = path + page
  }

  fun back() {
    if (path.size > 1) path = path.dropLast(1)
  }
}

val LocalPages = staticCompositionLocalOf<Pages> { error("No pages") }

/** Pages that slide in over each other. */
@Composable
fun PageStack(pages: Pages, close: () -> Unit) {
  val look = LocalLook.current
  val states = rememberSaveableStateHolder()
  BackHandler(pages.path.size > 1) { pages.back() }
  CompositionLocalProvider(LocalPages provides pages) {
    AnimatedContent(
      pages.path, Modifier.fillMaxSize(), contentKey = { it.size to it.last() }, label = "pages",
      transitionSpec = {
        val isDeeper = targetState.size > initialState.size
        val change = if (look.reducesMotion) fadeIn(look.soft()) togetherWith fadeOut(look.soft())
        else if (isDeeper) slideInHorizontally(look.spring()) { it } togetherWith slideOutHorizontally(look.spring()) { -it / 4 } + fadeOut(look.soft())
        else slideInHorizontally(look.spring()) { -it / 4 } + fadeIn(look.soft()) togetherWith slideOutHorizontally(look.spring()) { it }
        change.apply { targetContentZIndex = targetState.size.toFloat() }
      },
    ) { path ->
      val page = path.last()
      Column(Modifier.fillMaxSize().background(look.background)) {
        val isFirst = path.size == 1
        SheetBar(page.title, if (isFirst) R.drawable.ic_close else R.drawable.ic_chevron_left, if (isFirst) "Close" else "Back", if (isFirst) close else pages::back) {
          if (page.done != null) page.done.invoke()
          else if (!isFirst) RoundButton(R.drawable.ic_check, "Done", Modifier.testTag("settings-done"), isProminent = true, onTap = close)
        }
        states.SaveableStateProvider("${path.size} ${page.title}") { page.content() }
      }
    }
  }
}

enum class SettingsPage(val label: String, @DrawableRes val icon: Int, val tint: Color) {
  THEME("Colors", R.drawable.ic_palette, Color(0xFFFF2D55)),
  TEXT("Fonts and text", R.drawable.ic_text_fields, Color(0xFF5856D6)),
  SHAPE("Shape and motion", R.drawable.ic_rounded_corner, Color(0xFFFF9500)),
  BARS("Buttons and toolbars", R.drawable.ic_dock_to_bottom, Color(0xFF007AFF)),
  LIST("Notes list", R.drawable.ic_view_list, Color(0xFF30B0C7)),
  HOME("Home screen", R.drawable.ic_home, Color(0xFF34C759)),
  EDITOR("Editor", R.drawable.ic_edit, Color(0xFFAF52DE)),
  SYNC("Sync", R.drawable.ic_sync, Color(0xFF32ADE6)),
  VAULTS("Vaults", R.drawable.ic_database, Color(0xFFA2845E)),
  ABOUT("About", R.drawable.ic_info, Color(0xFF8E8E93));

  val page: Page
    get() = Page(label) {
      when (this) {
        THEME -> ThemeSettings()
        TEXT -> TextSettings()
        SHAPE -> ShapeSettings()
        BARS -> BarSettings()
        LIST -> ListSettings()
        HOME -> HomeSettings()
        EDITOR -> EditorSettings()
        SYNC -> SyncSettingsView()
        VAULTS -> VaultSettings()
        ABOUT -> AboutView()
      }
    }
}

/** Everything about how the app looks and works, over the app itself: pulled halfway down, changes show behind it. */
@Composable
fun SettingsView(start: SettingsPage?, close: () -> Unit) {
  val pages = remember { Pages(listOfNotNull(Page("Settings") { SettingsList() }, start?.page)) }
  PageStack(pages, close)
}

@Composable
private fun SettingsList() {
  val app = LocalApp.current
  val pages = LocalPages.current
  Form {
    for ((title, all) in listOf(
      "Customize" to listOf(SettingsPage.THEME, SettingsPage.TEXT, SettingsPage.SHAPE, SettingsPage.BARS, SettingsPage.LIST, SettingsPage.HOME),
      "Notes" to listOf(SettingsPage.EDITOR, SettingsPage.SYNC, SettingsPage.VAULTS), null to listOf(SettingsPage.ABOUT),
    )) Section(title) {
      for (page in all) row {
        LinkRow(page.label, page.icon, page.tint, Modifier.testTag("settings-${page.name}"), trailing = { if (page == SettingsPage.SYNC) app.status?.let { SyncBadge(it.summary().tone) } }) {
          pages.open(page.page)
        }
      }
    }
  }
}
