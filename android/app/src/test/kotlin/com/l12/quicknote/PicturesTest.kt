package com.l12.quicknote

import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.core.graphics.Insets
import androidx.core.view.WindowInsetsCompat
import com.l12.quicknote.core.CellPosition
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.Shape
import com.l12.quicknote.editor.BlockChoice
import com.l12.quicknote.editor.edit
import com.l12.quicknote.editor.insert
import com.l12.quicknote.settings.SettingsPage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Pictures of the screens, for a look at them in `build/pictures`. */
@RunWith(RobolectricTestRunner::class)
class PicturesTest {
  @get:Rule val rule = AppRule()
  private val app get() = rule.app

  @Test
  fun light() {
    rule.picture("home-light")
    for ((title, name) in listOf("Everything at once" to "everything", "Waves" to "waves", "Notes from the workshop" to "code")) {
      rule.open(title)
      rule.picture("note-$name-light")
    }
  }

  @Test
  @Config(qualifiers = "+night")
  fun dark() {
    rule.picture("home-dark")
    for ((title, name) in listOf("Everything at once" to "everything", "Weekend in the hills" to "picture", "Budget" to "budget", "Waves" to "waves")) {
      rule.open(title)
      rule.picture("note-$name-dark")
    }
  }

  @Test
  fun writing() {
    var editor = rule.open("Everything at once")
    val at = editor.markdown.text.indexOf("bold")
    rule.onMain {
      editor.focusBody()
      editor.body.setSelection(at, at + 4)
    }
    rule.settle()
    rule.picture("writing")
    rule.onMain { editor.hosts.firstNotNullOf { it.table }.begin(CellPosition(1, 3)) }
    rule.settle()
    rule.picture("writing-table")
    editor = rule.open("Guitar")
    rule.onMain { editor.focusBody() }
    rule.type(" [[we")
    rule.picture("writing-link")
    rule.erase()
    rule.erase()
    rule.erase()
    rule.erase()
    rule.type("\n:")
    rule.picture("writing-block")
  }

  /** With the status bar, the bar of the gestures and a keyboard. */
  @Test
  fun bars() {
    fun show(keyboard: Int) = rule.onMain {
      rule.scenario.onActivity { activity ->
        fun px(dp: Int) = (dp * activity.resources.displayMetrics.density).toInt()
        val insets = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, px(48), 0, 0))
          .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, px(24))).setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, px(keyboard)))
          .setVisible(WindowInsetsCompat.Type.ime(), keyboard > 0).build()
        activity.window.decorView.dispatchApplyWindowInsets(insets.toWindowInsets())
      }
    }
    show(0)
    rule.settle()
    rule.picture("bars-home")
    val editor = rule.open("Everything at once")
    show(0)
    rule.settle()
    rule.picture("bars-note")
    rule.onMain {
      editor.focusBody()
      editor.body.setSelection(editor.markdown.text.length)
    }
    show(330)
    rule.settle()
    rule.picture("bars-keyboard")
  }

  @Test
  fun blocks() {
    val editor = rule.open("Guitar")
    for (block in listOf(BlockChoice.PIE, BlockChoice.GRAPH, BlockChoice.MATH, BlockChoice.EMBED, BlockChoice.SPOILER)) {
      rule.onMain { editor.insert(block) }
      rule.settle()
      rule.picture("block-${block.name.lowercase()}")
      rule.compose.onNodeWithTag("block-done").performClick()
      rule.settle()
    }
    rule.picture("blocks")
  }

  @Test
  fun sheets() {
    val editor = rule.open("Weekend in the hills")
    for (page in NotePage.entries) {
      rule.onMain { app.sheet = AppSheet.OfNote(editor, page) }
      rule.settle()
      rule.picture("sheet-${page.name.lowercase()}")
    }
    rule.onMain { app.sheet = AppSheet.Move(editor.noteID) }
    rule.settle()
    rule.picture("sheet-move")
  }
}

@RunWith(RobolectricTestRunner::class)
class SettingsPicturesTest {
  @get:Rule val rule = AppRule()
  private val app get() = rule.app

  @Test
  fun pages() {
    for (page in listOf(null) + SettingsPage.entries) {
      rule.onMain { app.sheet = AppSheet.Settings(page) }
      rule.settle()
      rule.picture("settings-${page?.name?.lowercase() ?: "list"}")
      rule.onMain { app.sheet = null }
      rule.settle()
    }
  }

  @Test
  fun themes() {
    rule.onMain { app.preferences = app.preferences.copy(theme = "nightsky", tintsGlass = true, noteFont = Preferences.Font.SERIF, interfaceFont = Preferences.Font.ROUNDED, shape = Shape(40, 90, 200, 0)) }
    rule.settle()
    rule.picture("theme-home")
    rule.open("Weekend in the hills")
    rule.picture("theme-note")
    rule.onMain {
      app.path = emptyList()
      app.preferences = Preferences(home = Preferences.HomeSection.entries, list = Preferences.NoteList(layout = Preferences.NoteList.Layout.GALLERY))
    }
    rule.settle()
    rule.picture("home-everything")
    rule.onMain { app.path = listOf(Route.Graph) }
    rule.settle(3000)
    rule.picture("graph")
  }
}
