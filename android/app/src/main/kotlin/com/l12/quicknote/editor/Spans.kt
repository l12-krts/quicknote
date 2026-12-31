package com.l12.quicknote.editor

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Editable
import android.text.Layout
import android.text.SpanWatcher
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.LeadingMarginSpan
import android.text.style.LineHeightSpan
import android.text.style.MetricAffectingSpan
import android.text.style.ParagraphStyle
import android.text.style.ReplacementSpan
import android.text.style.UpdateLayout
import kotlin.math.roundToInt

/** What the editor put on its text itself. */
interface OwnSpan

/** The look of a run of text. */
class TextSpan(val typeface: Typeface, val size: Float, val color: Int, val isUnderlined: Boolean = false, val isStruck: Boolean = false) :
  MetricAffectingSpan(), OwnSpan {
  override fun updateMeasureState(paint: TextPaint) {
    paint.typeface = typeface
    paint.textSize = size
  }

  override fun updateDrawState(paint: TextPaint) {
    updateMeasureState(paint)
    paint.color = color
    // The keyboard underlines what it is composing: that stays.
    if (isUnderlined) paint.isUnderlineText = true
    if (isStruck) paint.isStrikeThruText = true
  }
}

/** A color drawn behind the text in a rounded shape: code, highlights. */
class ChipSpan(val color: Int, val face: Face) : OwnSpan

/** A formula drawn in place of its source. */
class FormulaSpan(val formula: Formula) : ReplacementSpan(), OwnSpan {
  override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, metrics: Paint.FontMetricsInt?): Int {
    metrics?.apply {
      ascent = minOf(ascent, -(formula.height - formula.descent).roundToInt() - 2)
      descent = maxOf(descent, formula.descent.roundToInt() + 2)
      top = ascent
      bottom = descent
    }
    return formula.width.roundToInt() + 2
  }

  override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, baseline: Int, bottom: Int, paint: Paint) =
    formula.draw(canvas, x + 1, baseline.toFloat())
}

/**
 * A line of the note: how far in it stands and how tall its rows are. A line
 * behind a block's view makes the room for it, or none.
 */
class LineSpan(
  private val indent: Int, private val ascent: Int, private val descent: Int, private val spacing: Int = 0, private val before: Int = 0, private val after: Int = 0,
  val room: Int = -1,
) : LeadingMarginSpan, LineHeightSpan, OwnSpan {
  override fun getLeadingMargin(isFirst: Boolean) = indent

  override fun drawLeadingMargin(
    canvas: Canvas, paint: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int, text: CharSequence, start: Int, end: Int, isFirst: Boolean, layout: Layout,
  ) = Unit

  override fun chooseHeight(text: CharSequence, start: Int, end: Int, at: Int, height: Int, metrics: Paint.FontMetricsInt) {
    text as Spanned
    val isFirst = start <= text.getSpanStart(this)
    if (room >= 0) {
      metrics.ascent = if (isFirst) -room else 0
      metrics.descent = 0
    } else {
      metrics.ascent = minOf(metrics.ascent, ascent) - if (isFirst) before else 0
      metrics.descent = maxOf(metrics.descent, descent) + spacing + if (end >= text.getSpanEnd(this)) after else 0
    }
    metrics.top = metrics.ascent
    metrics.bottom = metrics.descent
  }
}

/** Makes the layout measure and draw a piece of the text again. */
private class Signal : UpdateLayout, ParagraphStyle

/**
 * The editor's text. Many spans change at once when a line is styled again; the
 * layout only hears about them when they are all there.
 */
class NoteEditable(text: CharSequence) : SpannableStringBuilder(text) {
  private var isQuiet = false

  @Suppress("UNCHECKED_CAST")
  override fun <T : Any?> getSpans(start: Int, end: Int, kind: Class<T>?): Array<T> =
    if (isQuiet && kind == SpanWatcher::class.java) java.lang.reflect.Array.newInstance(kind, 0) as Array<T> else super.getSpans(start, end, kind)

  /** Changes spans between two places, which are laid out once afterwards. */
  fun restyle(from: Int, to: Int, change: () -> Unit) {
    isQuiet = true
    try {
      change()
    } finally {
      isQuiet = false
    }
    val signal = Signal()
    setSpan(signal, from, to, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
    isQuiet = true
    removeSpan(signal)
    isQuiet = false
  }

  object Factory : Editable.Factory() {
    override fun newEditable(text: CharSequence): Editable = text as? NoteEditable ?: NoteEditable(text)
  }
}
