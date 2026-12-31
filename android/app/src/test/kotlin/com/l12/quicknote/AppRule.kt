package com.l12.quicknote

import android.content.Intent
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.PixelCopy
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.core.view.children
import com.l12.quicknote.editor.Editor
import com.l12.quicknote.editor.NoteText
import java.io.File
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.rules.TestRule
import org.junit.runner.Description
import org.junit.runners.model.Statement
import org.robolectric.shadows.ShadowLooper

/** The app, with the demo notes unless told otherwise, for a test to use and to take pictures of. */
class AppRule(private val isDemo: Boolean = true, val compose: ComposeTestRule = createEmptyComposeRule()) : TestRule {
  lateinit var scenario: ActivityScenario<MainActivity>
    private set
  val app: AppModel get() = ApplicationProvider.getApplicationContext<QuicknoteApp>().model()

  private val start = object : ExternalResource() {
    override fun before() {
      androidx.test.espresso.IdlingPolicies.setMasterPolicyTimeout(15, java.util.concurrent.TimeUnit.SECONDS)
      val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java).putExtra(MainActivity.DEMO, isDemo)
      scenario = ActivityScenario.launch(intent)
      if (isDemo) until { app.isLoaded && app.index.tags.isNotEmpty() }
      compose.waitForIdle()
    }

    override fun after() = scenario.close()
  }

  override fun apply(base: Statement, description: Description): Statement = RuleChain.outerRule(compose).around(start).apply(base, description)

  fun open(title: String): Editor {
    onMain { app.path = listOf(Route.Note(app.notes.first { it.title == title }.id, null)) }
    settle()
    return editor
  }

  /** The one of the note that's open. */
  val editor: Editor
    get() {
      lateinit var found: Editor
      scenario.onActivity { activity ->
        fun look(view: View): NoteText? = if (view is NoteText) view else (view as? ViewGroup)?.children?.toList()?.asReversed()?.firstNotNullOfOrNull(::look)
        found = look(activity.window.decorView)!!.editor
      }
      return found
    }

  /** Types as a keyboard does. */
  fun type(text: String) {
    onMain {
      val connection = editor.body.onCreateInputConnection(EditorInfo())!!
      for (char in text) if (char == '\n') connection.commitText("\n", 1) else connection.commitText(char.toString(), 1)
    }
    settle(100)
  }

  fun erase() {
    onMain { editor.body.onCreateInputConnection(EditorInfo())!!.deleteSurroundingText(1, 0) }
    settle(100)
  }

  fun <T> onMain(work: () -> T): T = compose.runOnUiThread(work).also { compose.waitForIdle() }

  /** Waits for other threads too, whose answers only come in when the main one is told to look. Its delays pass as well. */
  fun until(isDone: () -> Boolean) = compose.waitUntil(15_000) {
    ShadowLooper.idleMainLooper(20, java.util.concurrent.TimeUnit.MILLISECONDS)
    isDone()
  }

  /** In steps: a dialog's window lays itself out between frames. */
  fun frames(millis: Long = 1200) = repeat(8) {
    compose.mainClock.advanceTimeBy(millis / 8)
    ShadowLooper.idleMainLooper()
  }

  /**
   * Types into the dialog's field, which has to have the focus by itself, and confirms with the keyboard. Without
   * Compose's own test functions: they wait for the caret of a second window to stop.
   */
  fun answerDialog(text: String) {
    val windows = Class.forName("android.view.WindowManagerGlobal").let { type ->
      type.getDeclaredField("mViews").also { it.isAccessible = true }.get(type.getMethod("getInstance").invoke(null)) as List<*>
    }
    scenario.onActivity {
      val connection = (windows.last() as View).findFocus().onCreateInputConnection(EditorInfo())!!
      connection.commitText(text, 1)
      ShadowLooper.idleMainLooper()
      compose.mainClock.advanceTimeBy(100)
      connection.performEditorAction(EditorInfo.IME_ACTION_DONE)
    }
    frames()
  }

  /** Until what moves has stopped, and pictures and formulas are there. */
  fun settle(millis: Long = 1200) {
    frames(millis)
    Thread.sleep(250)
    compose.waitForIdle()
    ShadowLooper.idleMainLooper(millis, java.util.concurrent.TimeUnit.MILLISECONDS)
    compose.waitForIdle()
  }

  /** What the app's window shows, blur and shaders included; not a dialog's, which has its own. */
  fun picture(name: String) {
    compose.waitForIdle()
    scenario.onActivity { activity ->
      val view = activity.window.decorView
      val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
      PixelCopy.request(activity.window, bitmap, {}, Handler(Looper.getMainLooper()))
      ShadowLooper.idleMainLooper()
      val folder = File(System.getProperty("pictures") ?: "build/pictures").also { it.mkdirs() }
      File(folder, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
  }
}
