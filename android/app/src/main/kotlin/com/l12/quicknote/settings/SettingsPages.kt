package com.l12.quicknote.settings

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.AppModel
import com.l12.quicknote.BuildConfig
import com.l12.quicknote.ConfirmDialog
import com.l12.quicknote.LocalApp
import com.l12.quicknote.Prompt
import com.l12.quicknote.R
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.core.Preferences.HomeAction
import com.l12.quicknote.core.Preferences.HomeSection
import com.l12.quicknote.core.Preferences.NoteAction
import com.l12.quicknote.core.Preferences.NoteList
import com.l12.quicknote.core.Shape
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.core.Vault
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.label
import com.l12.quicknote.openWeb
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.icon
import com.l12.quicknote.shared.label
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.tap
import com.l12.quicknote.sheets.ButtonRow
import com.l12.quicknote.sheets.Form
import com.l12.quicknote.sheets.FormRow
import com.l12.quicknote.sheets.LinkRow
import com.l12.quicknote.sheets.MenuRow
import com.l12.quicknote.sheets.Section
import com.l12.quicknote.sheets.Segments
import com.l12.quicknote.sheets.SliderRow
import com.l12.quicknote.sheets.StepperRow
import com.l12.quicknote.sheets.ToggleRow
import com.l12.quicknote.sheets.choices
import kotlinx.coroutines.launch
import java.time.LocalDate
import kotlin.math.roundToInt

private fun AppModel.set(change: Preferences.() -> Preferences) {
  preferences = preferences.change()
}

@Composable
fun TextSettings() {
  val app = LocalApp.current
  val look = LocalLook.current
  val now = app.preferences
  Form {
    Column(Modifier.padding(top = 14.dp).fillMaxWidth().background(look.card, RoundedCornerShape(look.cardCorner)).padding(18.dp), Arrangement.spacedBy(6.dp)) {
      Text("Notes look like this", look.noteStyle((look.fontSize * 1.4).sp, FontWeight.Bold))
      Text("The quick brown fox jumps over the lazy dog, then writes it down in Markdown.", look.noteStyle(look.fontSize.sp))
    }
    Section("Notes") {
      row { MenuRow("Font", now.noteFont.label) { choices(Preferences.Font.entries, now.noteFont, { it.label }) { app.set { copy(noteFont = it) } } } }
      row { SliderRow("Text size", now.fontSize, Preferences.fontSizes, 1.0, "${now.fontSize.roundToInt()}") { app.set { copy(fontSize = it) } } }
      row { SliderRow("Line spacing", now.lineSpacing, Preferences.lineSpacings, 0.05, "${(now.lineSpacing * 100).roundToInt()}%") { app.set { copy(lineSpacing = it) } } }
    }
    Section("Lists, bars and menus", "Sizes also follow the text size in the phone’s own settings.") {
      row { MenuRow("Font", now.interfaceFont.label) { choices(Preferences.Font.entries, now.interfaceFont, { it.label }) { app.set { copy(interfaceFont = it) } } } }
    }
    if (Preferences.Font.ALLO in listOf(now.noteFont, now.interfaceFont)) Section("Allo", "The round ɑ, with no curve over it, as in the desktop app.") {
      row { ToggleRow("Single-storey a", now.hasRoundA) { app.set { copy(hasRoundA = it) } } }
    }
  }
}

@Composable
fun ShapeSettings() {
  val app = LocalApp.current
  val shape = app.preferences.shape
  fun percent(value: Int, canBeNone: Boolean = false) = if (canBeNone && value == 0) "None" else "$value%"
  Form {
    Section("Shape") {
      row { SliderRow("Corners", shape.radius.toDouble(), 0.0..200.0, 10.0, percent(shape.radius)) { app.set { copy(shape = this.shape.copy(radius = it.toInt())) } } }
      row { SliderRow("Spacing", shape.density.toDouble(), 80.0..130.0, 5.0, percent(shape.density)) { app.set { copy(shape = this.shape.copy(density = it.toInt())) } } }
      row { SliderRow("Lines", shape.lines.toDouble(), 0.0..250.0, 25.0, percent(shape.lines, true)) { app.set { copy(shape = this.shape.copy(lines = it.toInt())) } } }
      row { SliderRow("Shadows", shape.shadows.toDouble(), 0.0..200.0, 25.0, percent(shape.shadows, true)) { app.set { copy(shape = this.shape.copy(shadows = it.toInt())) } } }
      row { ButtonRow("Reset", isEnabled = shape != Shape()) { app.set { copy(shape = Shape()) } } }
    }
    Section("Motion and touch", "Notes open with a zoom out of their row. With less motion they fade in.") {
      row { ToggleRow("Less motion", app.preferences.reducesMotion) { app.set { copy(reducesMotion = it) } } }
      row { ToggleRow("Haptics", app.preferences.haptics) { app.set { copy(haptics = it) } } }
    }
  }
}

private val noteLook = ActionLook<NoteAction>({ it.label }, { it.icon })
private val homeLook = ActionLook<HomeAction>({ it.label }, { it.icon })
private val formatLook = ActionLook<FormatAction>({ it.label }, { it.icon })
private val sectionLook = ActionLook<HomeSection>({ it.label }, { it.icon })

@Composable
fun ListSettings() {
  val app = LocalApp.current
  val pages = LocalPages.current
  val list = app.preferences.list
  fun set(change: NoteList.() -> NoteList) = app.set { copy(list = this.list.change()) }
  Form {
    Section("Layout") {
      row { Box(Modifier.padding(12.dp)) { Segments(NoteList.Layout.entries, list.layout, { it.label }, Modifier.testTag("layout"), { it.icon }) { set { copy(layout = it) } } } }
      if (list.layout != NoteList.Layout.COMPACT) {
        row { StepperRow("Preview lines", list.previewLines, 0..3) { set { copy(previewLines = it) } } }
        row { ToggleRow("Folder", list.showsFolder) { set { copy(showsFolder = it) } } }
        row { ToggleRow("Pictures", list.showsThumbnail) { set { copy(showsThumbnail = it) } } }
      }
      row { ToggleRow("Date", list.showsDate) { set { copy(showsDate = it) } } }
    }
    Section("Order") {
      row { MenuRow("Group by", list.grouping.label) { choices(NoteList.Grouping.entries, list.grouping, { it.label }) { set { copy(grouping = it) } } } }
      row { MenuRow("Sort by", list.sort.label) { choices(NoteList.Sort.entries, list.sort, { it.label }) { set { copy(sort = it) } } } }
      row { ToggleRow("Reversed", list.isReversed) { set { copy(isReversed = it) } } }
    }
    Section("Swipes") {
      row {
        LinkRow("Swipe right") {
          pages.open(Page("Swipe Right") { ActionPicker(app.preferences.list.leadingSwipe, NoteAction.forRows, noteLook, 3) { set { copy(leadingSwipe = it) } } })
        }
      }
      row {
        LinkRow("Swipe left") {
          pages.open(Page("Swipe Left") { ActionPicker(app.preferences.list.trailingSwipe, NoteAction.forRows, noteLook, 3) { set { copy(trailingSwipe = it) } } })
        }
      }
    }
  }
}

@Composable
fun HomeSettings() {
  val app = LocalApp.current
  ActionPicker(
    app.preferences.home, HomeSection.entries, sectionLook, required = setOf(HomeSection.NOTES), footer = "Drag to change the order. All notes can move but always stays.",
    extra = {
      Section { row { StepperRow("Tasks and recent notes", app.preferences.sectionRows, Preferences.sectionRowCounts) { app.set { copy(sectionRows = it) } } } }
    },
  ) { app.set { copy(home = it) } }
}

@Composable
fun BarSettings() {
  val app = LocalApp.current
  val now = app.preferences
  // The note bar's buttons: what's there with the keyboard away.
  val bar = NoteAction.entries.filter { it != NoteAction.RENAME }
  Form {
    Section("Notes list") {
      row { BarLink("Beside the settings button", now.homeTop, homeLook, "Top of the List") { ActionPicker(app.preferences.homeTop, HomeAction.entries, homeLook, 3) { app.set { copy(homeTop = it) } } } }
      row { BarLink("Beside the search field", now.homeBar, homeLook, "Bottom of the List") { ActionPicker(app.preferences.homeBar, HomeAction.entries, homeLook, 3) { app.set { copy(homeBar = it) } } } }
    }
    Section("Note") {
      row { BarLink("Bottom left", now.noteBarLeading, noteLook) { ActionPicker(app.preferences.noteBarLeading, bar, noteLook, 5) { app.set { copy(noteBarLeading = it) } } } }
      row { BarLink("Bottom right", now.noteBarTrailing, noteLook) { ActionPicker(app.preferences.noteBarTrailing, bar, noteLook, 3) { app.set { copy(noteBarTrailing = it) } } } }
      row { BarLink("Beside the menu", now.noteTop, noteLook, "Top Right") { ActionPicker(app.preferences.noteTop, bar, noteLook, 3) { app.set { copy(noteTop = it) } } } }
      row { BarLink("The ⋯ menu", now.noteMenu, noteLook, "The Menu") { ActionPicker(app.preferences.noteMenu, NoteAction.entries, noteLook) { app.set { copy(noteMenu = it) } } } }
    }
    Section("Over the keyboard") {
      row { BarLink("Formatting", now.formatBar, formatLook) { ActionPicker(app.preferences.formatBar, FormatAction.entries, formatLook) { app.set { copy(formatBar = it) } } } }
    }
    Section {
      row {
        ButtonRow("Reset All Bars", isDestructive = true) {
          val standard = Preferences()
          app.set {
            copy(
              homeTop = standard.homeTop, homeBar = standard.homeBar, noteBarLeading = standard.noteBarLeading, noteBarTrailing = standard.noteBarTrailing,
              noteTop = standard.noteTop, noteMenu = standard.noteMenu, formatBar = standard.formatBar,
            )
          }
        }
      }
    }
  }
}

/** A bar by its icons, going to where it's changed. */
@Composable
private fun <T> BarLink(name: String, actions: List<T>, shows: ActionLook<T>, title: String = name, picker: @Composable () -> Unit) {
  val look = LocalLook.current
  val pages = LocalPages.current
  FormRow(Modifier.pressable(scale = 1f) { pages.open(Page(title, content = picker)) }) {
    Column(Modifier.weight(1f), Arrangement.spacedBy(7.dp)) {
      Text(name, look.font(TextSize.BODY))
      if (actions.isEmpty()) Text("Nothing", look.font(TextSize.FOOTNOTE, color = look.muted))
      else Row(horizontalArrangement = Arrangement.spacedBy(11.dp)) { for (action in actions.take(9)) Symbol(shows.icon(action), tint = look.muted, size = 18.dp) }
    }
    Symbol(R.drawable.ic_chevron_right, tint = look.muted.copy(alpha = 0.7f), size = 20.dp)
  }
}

@Composable
fun EditorSettings() {
  val app = LocalApp.current
  val look = LocalLook.current
  val now = app.preferences
  Form {
    Section("Show Markdown marks", "Marks are the ** and # that format the text. Notes stay Markdown files either way.") {
      for ((display, name) in listOf(
        Preferences.MarkdownDisplay.NEAR_CARET to "Near the caret", Preferences.MarkdownDisplay.HIDDEN to "Never", Preferences.MarkdownDisplay.SOURCE to "Always, as plain source",
      )) row {
        val isOn = now.markdownDisplay == display
        FormRow(Modifier.semantics {
          selected = isOn
          role = Role.RadioButton
        }.tap { app.set { copy(markdownDisplay = display) } }) {
          Text(name, look.font(TextSize.BODY), Modifier.weight(1f))
          if (isOn) Symbol(R.drawable.ic_check, tint = look.accent, size = 21.dp)
        }
      }
    }
    Section("Writing") {
      row { MenuRow("Block menu opens with", now.blockTrigger) { choices(Preferences.blockTriggers, now.blockTrigger, { it }) { app.set { copy(blockTrigger = it) } } } }
      row { ToggleRow("Check spelling", now.spellcheck) { app.set { copy(spellcheck = it) } } }
      row { ToggleRow("Correct while typing", now.autocorrect) { app.set { copy(autocorrect = it) } } }
    }
    Section(footer = "Off, a page or a video in a note loads when you tap it, so its site doesn’t hear from your phone before.") {
      row { ToggleRow("Load web pages right away", now.loadsEmbeds) { app.set { copy(loadsEmbeds = it) } } }
    }
    Section(footer = "Quick capture and the calendar write in the day’s note, like ${VaultPath.join(now.dailyFolder, LocalDate.now().toString())}.") {
      row {
        FormRow {
          Text("Daily notes folder", look.font(TextSize.BODY))
          Field(
            now.dailyFolder, { app.set { copy(dailyFolder = it) } }, "Journal", Modifier.weight(1f), look.font(TextSize.BODY, color = look.muted).copy(textAlign = TextAlign.End),
            keyboard = KeyboardOptions(autoCorrectEnabled = false),
          )
        }
      }
      row { ToggleRow("New notes go in the open folder", now.newNotesInFolder) { app.set { copy(newNotesInFolder = it) } } }
    }
  }
}

@Composable
fun VaultSettings() {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  var deleting by remember { mutableStateOf<Vault?>(null) }
  val links = app.syncSettings.links
  Form {
    Section(footer = "Each vault is a folder of Markdown files. Other apps can open them in the Files app, under Quicknote.") {
      for (vault in app.vaultState.vaults) row {
        val anchor = rememberAnchor()
        fun more() = menus.show(anchor.bounds) {
          listOf(
            MenuItem.Action("Rename", R.drawable.ic_edit) { app.prompt = Prompt.RenameVault(vault.id, vault.name) },
            MenuItem.Action("Delete", R.drawable.ic_delete, isDestructive = true) { deleting = vault },
          )
        }
        FormRow(Modifier.testTag("vault-${vault.name}").pressable(scale = 1f, onHold = ::more) { app.openVault(vault.id) }) {
          Box(Modifier.size(22.dp)) { if (vault.id == app.vaultState.open) Symbol(R.drawable.ic_check, tint = look.accent, size = 21.dp) }
          Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(vault.name, look.font(TextSize.BODY), lines = 1)
            Text(links[vault.id]?.let { "Syncs with “${it.name}”" } ?: "On this phone only", look.font(TextSize.FOOTNOTE, color = look.muted), lines = 1)
          }
          Box(anchor.modifier.tap(label = "More for ${vault.name}", onTap = ::more).size(40.dp), Alignment.Center) { Symbol(R.drawable.ic_more_horiz, tint = look.muted, size = 22.dp) }
        }
      }
      row { ButtonRow("New Vault", R.drawable.ic_add) { app.prompt = Prompt.NewVault() } }
    }
  }
  deleting?.let { vault ->
    ConfirmDialog(
      "Delete “${vault.name}” from this phone?",
      if (links[vault.id] == null) "Its notes are only on this phone. This can’t be undone." else "The notes stay on the server and on your other devices.",
      "Delete Vault", { deleting = null },
    ) { app.scope.launch { app.deleteVault(vault.id) } }
  }
}

@Composable
fun AboutView() {
  val app = LocalApp.current
  val look = LocalLook.current
  val pages = LocalPages.current
  Form {
    Column(Modifier.fillMaxWidth().padding(top = 18.dp), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
      Image(painterResource(R.drawable.logo), null, Modifier.size(96.dp), colorFilter = ColorFilter.tint(look.text))
      Text("Quicknote", look.font(TextSize.TITLE2, FontWeight.Bold))
      Text("Version ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})", look.font(TextSize.BODY, color = look.muted))
    }
    Section { row { ButtonRow("Source Code", R.drawable.ic_code) { app.openWeb("https://github.com/l12-krts/quicknote") } } }
    Section("Made with") {
      for ((name, license, address) in listOf(
        Triple("JLaTeXMath, for formulas", "GPL 2 or later, with an exception for apps that use it", "https://github.com/noties/jlatexmath-android"),
        Triple("Material Symbols, the icons", "Apache License 2.0", "https://github.com/google/material-design-icons"),
        Triple("OkHttp, Kotlin and Jetpack Compose", "Apache License 2.0", "https://www.apache.org/licenses/LICENSE-2.0"),
      )) row { Credit(name, license) { app.openWeb(address) } }
      for ((name, use) in listOf("Allo" to "Quicknote’s font", "Nunito" to "the rounded font")) row {
        Credit("$name, $use", "SIL Open Font License 1.1") {
          val text = app.context.assets.open("${name.lowercase()}-license.txt").use { String(it.readBytes()) }
          pages.open(Page(name) { Form { Text(text, look.font(TextSize.FOOTNOTE), Modifier.padding(top = 12.dp)) } })
        }
      }
    }
    Spacer(Modifier.height(8.dp))
  }
}

@Composable
private fun Credit(name: String, license: String, onTap: () -> Unit) {
  val look = LocalLook.current
  FormRow(Modifier.pressable(scale = 1f, onTap = onTap)) {
    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
      Text(name, look.font(TextSize.BODY))
      Text(license, look.font(TextSize.FOOTNOTE, color = look.muted))
    }
    Symbol(R.drawable.ic_chevron_right, tint = look.muted.copy(alpha = 0.7f), size = 20.dp)
  }
}
