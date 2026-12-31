package com.l12.quicknote.editor

import android.graphics.Canvas
import com.l12.quicknote.core.Theme
import com.l12.quicknote.look.Look
import org.scilab.forge.jlatexmath.TeXConstants
import org.scilab.forge.jlatexmath.TeXFormula
import org.scilab.forge.jlatexmath.TeXIcon
import ru.noties.jlatexmath.awt.AndroidGraphics2D
import ru.noties.jlatexmath.awt.Color
import ru.noties.jlatexmath.awt.Insets

/** TeX that can be drawn. */
class Formula private constructor(private val icon: TeXIcon) {
  val width = icon.trueIconWidth
  val height = icon.trueIconHeight
  /** How far it reaches below the line it stands on. */
  val descent = icon.trueIconDepth

  /** With its start and its baseline at a place. */
  fun draw(canvas: Canvas, x: Float, baseline: Float) {
    val count = canvas.save()
    canvas.translate(x, baseline - (height - descent))
    icon.paintIcon(null, AndroidGraphics2D().also { it.setCanvas(canvas) }, 0, 0)
    canvas.restoreToCount(count)
  }

  private data class Key(val tex: String, val size: Float, val color: Int, val style: Int)

  companion object {
    private val made = HashMap<Key, Formula?>()

    /** Nothing for TeX this can't draw: its source is shown then. */
    fun inline(tex: String, look: Look, size: Float) = make(tex, look, size, TeXConstants.STYLE_TEXT)
    fun display(tex: String, look: Look, size: Float) = make(tex, look, size, TeXConstants.STYLE_DISPLAY)

    private fun make(given: String, look: Look, size: Float, style: Int): Formula? {
      val tex = given.trim()
      if (tex.isEmpty()) return null
      val key = Key(tex, size, look.theme[Theme.Key.TEXT].argb, style)
      if (key in made) return made[key]
      if (made.size > 400) made.clear()
      val formula = try {
        val icon = TeXFormula(tex).TeXIconBuilder().setStyle(style).setSize(size * 1.08f).setFGColor(Color(key.color)).build()
        icon.setInsets(Insets(0, 0, 0, 0), true)
        Formula(icon).takeIf { it.width > 0 }
      } catch (_: Exception) {
        null
      } catch (_: StackOverflowError) {
        null
      }
      made[key] = formula
      return formula
    }
  }
}
