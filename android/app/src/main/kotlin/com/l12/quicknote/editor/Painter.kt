package com.l12.quicknote.editor

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.text.TextPaint
import androidx.compose.ui.graphics.toArgb
import com.l12.quicknote.core.MarkdownText
import com.l12.quicknote.core.MarkdownText.Kind
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.Theme
import com.l12.quicknote.core.upTo
import kotlin.math.roundToInt

/**
 * Draws what stands behind and beside the text: chips, code blocks, quote bars,
 * bullets, numbers and checkboxes. Only what's on the screen and a bit around it.
 */
class Painter(private val editor: Editor) {
  private val styler get() = editor.styler
  private val look get() = styler.look
  private val dp get() = styler.dp
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).also {
    it.style = Paint.Style.STROKE
    it.strokeCap = Paint.Cap.ROUND
    it.strokeJoin = Paint.Join.ROUND
  }
  private val letters = TextPaint(Paint.ANTI_ALIAS_FLAG)
  private val box = RectF()
  private val path = Path()
  private var painted = 0 upTo 0
  private var toggle: Pair<Int, Long>? = null

  fun covers(window: Range) = window.from >= painted.from && window.to <= painted.to

  /** A task's box was tapped: it fills or empties before the eye. */
  fun toggled(line: Int) {
    toggle = line to System.nanoTime()
  }

  fun paint(canvas: Canvas) {
    val layout = editor.body.layout ?: return
    val note = editor.markdown
    if (editor.text.length != note.text.length || layout.text.length != note.text.length) return
    val window = editor.visible
    painted = window.from - window.length - 1 upTo window.to + window.length + 1
    val letters = layout.getLineStart(layout.getLineForVertical(maxOf(0, painted.from))) upTo layout.getLineEnd(layout.getLineForVertical(painted.to))
    val lines = note.lineIndex(letters.from)..note.lineIndex(minOf(letters.to, note.text.length))
    if (styler.display != Preferences.MarkdownDisplay.SOURCE) {
      var paintedBlock = -1
      var quoteEnd = -1
      for (index in lines) {
        val line = note.lines[index]
        when (val kind = line.kind) {
          is Kind.Block -> if (kind.index != paintedBlock) {
            paintedBlock = kind.index
            paintCode(canvas, kind.index)
          }
          else -> {}
        }
        if (line.quote > 0 && index > quoteEnd) quoteEnd = paintQuote(canvas, index)
        when (val kind = line.kind) {
          Kind.Bullet -> paintBullet(canvas, line, index)
          is Kind.Ordered -> paintNumber(canvas, kind.number, line, index)
          is Kind.Task -> paintCheck(canvas, kind.isDone, line, index)
          Kind.Divider -> {
            val (top, bottom) = editor.lineRect(index)
            fill.color = styler.color(Theme.Key.BORDER)
            canvas.drawRect(0f, (top + bottom) / 2 - dp / 2, layout.width.toFloat(), (top + bottom) / 2 + dp / 2, fill)
          }
          else -> {}
        }
      }
      val radius = minOf(6f, look.corner(5).value) * dp
      for (chip in editor.text.getSpans(letters.from, letters.to, ChipSpan::class.java)) {
        fill.color = chip.color
        paintRange(canvas, editor.text.getSpanStart(chip) upTo editor.text.getSpanEnd(chip), chip.face, 3 * dp, radius)
      }
    }
    editor.state.find?.let { find ->
      find.matches.forEachIndexed { index, match ->
        if (!match.overlaps(letters) || match.to > note.text.length) return@forEachIndexed
        val line = note.lines[note.lineIndex(match.from)]
        if ((line.kind as? Kind.Block)?.let { editor.room(it.index) } != null) return@forEachIndexed
        fill.color = look.warning.toArgb().faded(if (index == find.at) 0.75f else 0.3f)
        paintRange(canvas, match, styler.face(line), 1.5f * dp, 4 * dp)
      }
    }
  }

  /** A rounded shape behind some letters, in each row they're in. */
  private fun paintRange(canvas: Canvas, range: Range, face: Face, space: Float, radius: Float) {
    val layout = editor.body.layout
    if (range.isEmpty) return
    for (row in layout.getLineForOffset(range.from)..layout.getLineForOffset(range.to)) {
      val from = maxOf(range.from, layout.getLineStart(row))
      val to = minOf(range.to, layout.getLineVisibleEnd(row))
      if (to <= from) continue
      val a = layout.getPrimaryHorizontal(from)
      val b = if (to == layout.getLineEnd(row) || to == layout.getLineVisibleEnd(row)) layout.getLineRight(row) else layout.getPrimaryHorizontal(to)
      val base = layout.getLineBaseline(row).toFloat()
      box.set(minOf(a, b) - space, base + face.ascent * 0.95f - dp, maxOf(a, b) + space, base + face.descent + dp)
      canvas.drawRoundRect(box, radius, radius, fill)
    }
  }

  private fun box(top: Float, bottom: Float) {
    val outset = Styler.OUTSET * dp
    box.set(-outset, top + dp, editor.body.layout.width + outset, bottom - dp)
  }

  private fun paintCode(canvas: Canvas, block: Int) {
    if (editor.room(block) != null) return
    val lines = editor.markdown.blocks[block].lines
    box(editor.lineRect(lines.from).first, editor.lineRect(lines.to - 1).second)
    fill.color = look.cardColor.argb
    val radius = look.corner(14).value * dp
    canvas.drawRoundRect(box, radius, radius, fill)
  }

  // Lists

  private fun indent(line: MarkdownText.Line) = line.quote * Styler.QUOTE * dp + (if (line.callout == null) 0f else (2 - Styler.OUTSET) * dp) + styler.gutter * line.depth * 0.8f
  private fun middle(index: Int) = editor.baseline(index) - styler.body.capHeight / 2

  private fun paintBullet(canvas: Canvas, line: MarkdownText.Line, index: Int) {
    val x = indent(line) + styler.gutter * 0.5f
    val y = middle(index)
    val radius = styler.size * 0.17f
    val color = styler.color(Theme.Key.TEXT_SOFT)
    fill.color = color
    when (line.depth % 3) {
      0 -> canvas.drawCircle(x, y, radius, fill)
      1 -> {
        stroke.color = color
        stroke.strokeWidth = 1.2f * dp
        canvas.drawCircle(x, y, radius - 0.6f * dp, stroke)
      }
      else -> canvas.drawRect(x - radius * 0.85f, y - radius * 0.85f, x + radius * 0.85f, y + radius * 0.85f, fill)
    }
  }

  private fun paintNumber(canvas: Canvas, number: String, line: MarkdownText.Line, index: Int) {
    letters.typeface = styler.body.typeface
    letters.fontFeatureSettings = listOfNotNull(styler.features, "tnum").joinToString()
    letters.textSize = styler.size
    letters.color = styler.color(Theme.Key.TEXT_SOFT)
    canvas.drawText(number, indent(line) + styler.gutter * 0.78f - letters.measureText(number), editor.baseline(index), letters)
  }

  private fun checkX(line: MarkdownText.Line) = indent(line) + styler.size * 0.62f

  private fun paintCheck(canvas: Canvas, isDone: Boolean, line: MarkdownText.Line, index: Int) {
    val x = checkX(line)
    val y = middle(index)
    val radius = styler.size * 0.58f
    val time = toggle?.takeIf { it.first == index && !look.reducesMotion }?.let { (System.nanoTime() - it.second) / 220_000_000f } ?: 1f
    if (time < 1) editor.body.postInvalidateOnAnimation() else if (toggle?.first == index) toggle = null
    val eased = Styler.eased(time)
    val amount = if (isDone) eased else 1 - eased
    if (amount < 1) {
      stroke.color = styler.color(Theme.Key.MUTED)
      stroke.strokeWidth = 1.5f * dp
      canvas.drawCircle(x, y, radius - 0.75f * dp, stroke)
    }
    if (amount > 0) {
      fill.color = styler.color(Theme.Key.ACCENT).faded(amount)
      canvas.drawCircle(x, y, radius * (0.6f + 0.4f * amount), fill)
      stroke.color = look.onAccent.toArgb().faded(amount)
      stroke.strokeWidth = styler.size * 0.11f
      path.rewind()
      path.moveTo(x - radius * 0.42f, y + radius * 0.03f)
      path.lineTo(x - radius * 0.1f, y + radius * 0.35f)
      path.lineTo(x + radius * 0.45f, y - radius * 0.32f)
      canvas.drawPath(path, stroke)
    }
  }

  /** The task whose box is at a place. */
  fun check(x: Float, y: Float): Int? {
    val layout = editor.body.layout ?: return null
    val note = editor.markdown
    if (y < 0 || y > layout.height) return null
    val index = note.lineIndex(minOf(layout.getLineStart(layout.getLineForVertical(y.toInt())), note.text.length))
    val line = note.lines[index]
    if (line.kind !is Kind.Task) return null
    val reach = maxOf(22 * dp, styler.size * 0.9f)
    return index.takeIf { kotlin.math.abs(x - checkX(line)) < reach && kotlin.math.abs(y - middle(index)) < reach }
  }

  // Quotes

  /** The bar or the box of the quote a line is in. Returns its last line. */
  private fun paintQuote(canvas: Canvas, index: Int): Int {
    val lines = editor.markdown.lines
    fun isSame(other: Int) = other in lines.indices && lines[other].quote > 0 && (lines[index].callout == null) == (lines[other].callout == null)
    var first = index
    while (lines[first].callout?.isTitle != true && isSame(first - 1)) first--
    var last = index
    while (isSame(last + 1) && lines[last + 1].callout?.isTitle != true) last++
    val callout = lines[first].callout
    if (callout != null) {
      val kind = Callout(callout.type, look)
      box(editor.lineRect(first).first, editor.lineRect(last).second + 5 * dp)
      fill.color = kind.color.faded(if (look.isDark) 0.13f else 0.1f)
      val radius = look.corner(14).value * dp
      canvas.drawRoundRect(box, radius, radius, fill)
      if (callout.isTitle) {
        val side = styler.size * 1.2f
        val x = 3 * dp + styler.size * 0.6f
        val y = middle(first)
        editor.context.getDrawable(kind.icon)?.mutate()?.let {
          it.setTint(kind.color)
          it.setBounds((x - side / 2).roundToInt(), (y - side / 2).roundToInt(), (x + side / 2).roundToInt(), (y + side / 2).roundToInt())
          it.draw(canvas)
        }
      }
    } else {
      fill.color = styler.color(Theme.Key.ACCENT).faded(0.55f)
      for (level in 0 until (first..last).maxOf { lines[it].quote }) {
        val from = (first..last).first { lines[it].quote > level }
        val to = (first..last).last { lines[it].quote > level }
        val x = level * Styler.QUOTE * dp
        canvas.drawRoundRect(x, editor.lineRect(from).first, x + 3 * dp, editor.lineRect(to).second, 1.5f * dp, 1.5f * dp, fill)
      }
    }
    return last
  }
}
