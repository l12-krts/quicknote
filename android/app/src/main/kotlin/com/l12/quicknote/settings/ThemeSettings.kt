package com.l12.quicknote.settings

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.l12.quicknote.AppModel
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Theme
import com.l12.quicknote.core.ThemeColor
import com.l12.quicknote.look.Color
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.tap
import com.l12.quicknote.sheets.ButtonRow
import com.l12.quicknote.sheets.FieldRow
import com.l12.quicknote.sheets.Form
import com.l12.quicknote.sheets.FormRow
import com.l12.quicknote.sheets.RoundButton
import com.l12.quicknote.sheets.Section
import com.l12.quicknote.sheets.ToggleRow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class ThemeChoice(val id: String, val theme: Theme, val name: String = theme.name)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ThemeSettings() {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = LocalMenus.current
  val pages = LocalPages.current
  val now = app.preferences
  var saving by remember { mutableStateOf<Theme?>(null) }
  var ownAccent by remember { mutableStateOf(false) }
  val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { address ->
    if (address != null) app.attempt {
      val text = withContext(Dispatchers.IO) { app.context.contentResolver.openInputStream(address)?.use { String(it.readBytes()) } } ?: ""
      val theme = Theme.fromFile(text, address.lastPathSegment?.substringAfterLast('/') ?: "Theme")
      if (theme == null) app.show("That file isn’t a theme", R.drawable.ic_warning) else app.preferences = app.preferences.adding(theme)
    }
  }
  val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { address ->
    val theme = saving
    if (address != null && theme != null) app.attempt {
      withContext(Dispatchers.IO) { app.context.contentResolver.openOutputStream(address, "wt")?.use { it.write(theme.file(app.preferences.shape).toByteArray()) } }
      app.show("Theme saved", R.drawable.ic_check_circle_fill)
    }
  }
  fun edit(choice: ThemeChoice, name: String, original: String?) = pages.open(themeEditor(app, pages, choice.theme.copy(name = name), original))

  val choices = listOf(ThemeChoice("system", if (look.isDark) Theme.systemDark else Theme.systemLight)) + Theme.builtIn.map { ThemeChoice(it.id, it.theme) } +
    now.customThemes.map { ThemeChoice(Preferences.CUSTOM + it.name, it) }
  Form {
    Text("Theme", look.font(TextSize.FOOTNOTE, color = look.muted), Modifier.padding(start = 16.dp, top = 16.dp, bottom = 9.dp).semantics { heading() })
    FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Arrangement.spacedBy(14.dp), maxItemsInEachRow = 3) {
      for (choice in choices) {
        val isOwn = choice.id.startsWith(Preferences.CUSTOM)
        val anchor = rememberAnchor()
        Box(
          Modifier.weight(1f).then(anchor.modifier).testTag("theme-${choice.id}").semantics { selected = now.theme == choice.id }.pressable(onHold = {
            menus.show(anchor.bounds) {
              listOfNotNull(
                MenuItem.Action("Edit a copy", R.drawable.ic_tune) { edit(choice, "${choice.name} copy", null) },
                if (isOwn) MenuItem.Action("Edit", R.drawable.ic_edit) { edit(choice, choice.name, choice.name) } else null,
                if (isOwn) MenuItem.Action("Save as a file", R.drawable.ic_download) {
                  saving = choice.theme
                  save.launch("${choice.name}.json")
                } else null,
                if (isOwn) MenuItem.Action("Delete", R.drawable.ic_delete, isDestructive = true) { app.preferences = app.preferences.removingTheme(choice.name) } else null,
              )
            }
          }) { app.preferences = app.preferences.copy(theme = choice.id) },
        ) { ThemeCard(choice.theme, choice.name, now.theme == choice.id) }
      }
      repeat((3 - choices.size % 3) % 3) { Spacer(Modifier.weight(1f)) }
    }
    Section("Accent") {
      row {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
          Swatch(Color(now.copy(accent = null).theme(look.isDark)[Theme.Key.ACCENT]), "The theme’s", now.accent == null, R.drawable.ic_contrast) {
            app.preferences = app.preferences.copy(accent = null)
          }
          for (accent in Theme.accents) Swatch(Color(accent.color), accent.name, now.accent == accent.color) { app.preferences = app.preferences.copy(accent = accent.color) }
          val own = now.accent?.takeIf { accent -> Theme.accents.none { it.color == accent } }
          Swatch(own?.let(::Color), "Own accent", own != null, R.drawable.ic_palette) { ownAccent = true }
        }
      }
      row { ToggleRow("Tint the glass", now.tintsGlass) { app.preferences = app.preferences.copy(tintsGlass = it) } }
    }
    Section(footer = "Hold a theme for more. Theme files are the desktop app’s: JSON, or Markdown with the JSON in it.") {
      row { ButtonRow("Make Your Own Theme", R.drawable.ic_palette, Modifier.testTag("new-theme")) { edit(ThemeChoice("", look.theme), "My theme", null) } }
      row { ButtonRow("Open a Theme File", R.drawable.ic_upload_file) { open.launch(arrayOf("application/json", "text/*", "application/octet-stream")) } }
    }
  }
  if (ownAccent) ColorDialog("Own Accent", look.theme[Theme.Key.ACCENT], { ownAccent = false }) { app.preferences = app.preferences.copy(accent = it) }
}

@Composable
private fun Swatch(color: Color?, name: String, isOn: Boolean, icon: Int? = null, onTap: () -> Unit) {
  val look = LocalLook.current
  val fill = if (color == null) Brush.sweepGradient((0..6).map { Color.hsv((it * 60f).coerceAtMost(359.9f), 0.7f, 1f) }) else Brush.linearGradient(listOf(color, color))
  Box(
    Modifier.semantics {
      selected = isOn
      contentDescription = name
    }.tap(onTap = onTap).border(2.dp, if (isOn) look.text else Color.Transparent, CircleShape).padding(5.dp).size(30.dp).background(fill, CircleShape),
    Alignment.Center,
  ) { if (icon != null) Symbol(icon, tint = Color.White.copy(alpha = 0.95f), size = 17.dp) }
}

@Composable
private fun ThemeCard(theme: Theme, name: String, isOn: Boolean, modifier: Modifier = Modifier) {
  val look = LocalLook.current
  @Composable
  fun Bar(key: Theme.Key, width: Dp, height: Dp) = Box(Modifier.size(width, height).background(Color(theme[key]), CircleShape))
  Column(modifier.fillMaxWidth(), Arrangement.spacedBy(7.dp), Alignment.CenterHorizontally) {
    val shape = RoundedCornerShape(16.dp)
    Column(
      Modifier.fillMaxWidth().height(84.dp).clip(shape).background(Color(theme[Theme.Key.BACKGROUND]))
        .border(if (isOn) 2.5.dp else 1.dp, if (isOn) look.accent else look.muted.copy(alpha = 0.35f), shape).padding(10.dp),
      Arrangement.spacedBy(5.dp),
    ) {
      Bar(Theme.Key.TEXT, 40.dp, 6.dp)
      Column(Modifier.fillMaxWidth().background(Color(theme[Theme.Key.SURFACE]), RoundedCornerShape(7.dp)).padding(7.dp), Arrangement.spacedBy(5.dp)) {
        Bar(Theme.Key.TEXT_SOFT, 52.dp, 4.dp)
        Bar(Theme.Key.MUTED, 36.dp, 4.dp)
      }
      Box(Modifier.align(Alignment.End).size(13.dp).background(Color(theme[Theme.Key.ACCENT]), CircleShape))
    }
    Text(name, look.font(TextSize.CAPTION, if (isOn) FontWeight.SemiBold else FontWeight.Normal, if (isOn) look.text else look.muted), lines = 1)
  }
}

/** The page where a theme is made; `original`: the one it takes the place of. */
private fun themeEditor(app: AppModel, pages: Pages, start: Theme, original: String?): Page {
  val draft = mutableStateOf(start)
  return Page(if (original == null) "New Theme" else "Edit Theme", {
    RoundButton(R.drawable.ic_check, "Save", Modifier.testTag("theme-save"), isProminent = true) {
      // An accent over the theme's would hide the new one.
      app.preferences = app.preferences.copy(accent = null).adding(draft.value, replacing = original)
      pages.back()
    }
  }) { ThemeEditor(draft) }
}

@Composable
private fun ThemeEditor(draft: MutableState<Theme>) {
  val look = LocalLook.current
  var theme by draft
  var picking by remember { mutableStateOf<Theme.Key?>(null) }
  Form {
    Box(Modifier.fillMaxWidth().padding(top = 16.dp), Alignment.Center) { ThemeCard(theme, theme.name, false, Modifier.width(170.dp)) }
    Section("Name") { row { FieldRow(theme.name, "My theme", { theme = theme.copy(name = it.take(40)) }) } }
    val isFaint = theme[Theme.Key.TEXT].contrast(theme[Theme.Key.BACKGROUND]) < 4.5
    Section("Colors", if (isFaint) "The text is hard to read on this background." else null) {
      for (key in Theme.Key.entries) row {
        FormRow(Modifier.pressable(scale = 1f) { picking = key }) {
          Text(key.label, look.font(TextSize.BODY), Modifier.weight(1f))
          Text(theme[key].hex, look.font(TextSize.FOOTNOTE, color = look.muted))
          Box(Modifier.size(30.dp).background(Color(theme[key]), CircleShape).border(1.dp, look.muted.copy(alpha = 0.4f), CircleShape))
        }
      }
    }
  }
  picking?.let { key -> ColorDialog(key.label, theme[key], { picking = null }) { color: ThemeColor -> theme = theme.setting(key, color) } }
}
