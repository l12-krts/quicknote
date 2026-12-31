package com.l12.quicknote.editor

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.util.TypedValue
import androidx.compose.ui.graphics.toArgb
import com.l12.quicknote.R
import com.l12.quicknote.core.InlineKind
import com.l12.quicknote.core.MarkdownInline
import com.l12.quicknote.core.MarkdownText
import com.l12.quicknote.core.MarkdownText.BlockKind
import com.l12.quicknote.core.MarkdownText.Kind
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.Theme
import com.l12.quicknote.core.ThemeColor
import com.l12.quicknote.core.upTo
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.Typefaces
import com.l12.quicknote.shared.InlineStyle
import kotlin.math.pow
import kotlin.math.roundToInt

/** A typeface at a size, and how far it reaches from its baseline. */
class Face(val typeface: Typeface, val size: Float) {
  val ascent: Int
  val descent: Int
  val capHeight: Float

  init {
    val paint = Paint().also {
      it.typeface = typeface
      it.textSize = size
    }
    val metrics = paint.fontMetricsInt
    ascent = metrics.ascent
    descent = metrics.descent
    val bounds = android.graphics.Rect().also { paint.getTextBounds("H", 0, 1, it) }
    capHeight = bounds.height().toFloat()
  }

  val height get() = descent - ascent
}

/** `ThemeColor` with less of it. */
fun Int.faded(alpha: Float): Int = (this and 0xFFFFFF) or ((((this ushr 24) * alpha).roundToInt()) shl 24)

/**
 * Turns a line of a note into spans: the whole look of the editor's text. Marks
 * that aren't shown keep their place in the text but take no room.
 */
class Styler(private val context: Context, look: Look, var display: Preferences.MarkdownDisplay) {
  var look = look
    set(value) {
      if (value == field) return
      field = value
      reset()
    }

  var size = 0f
    private set
  lateinit var body: Face
    private set
  /** The room for a list item's mark. */
  var gutter = 0f
    private set
  val dp: Float get() = context.resources.displayMetrics.density
  private val faces = HashMap<Triple<Float, Int, Int>, Face>()

  init {
    reset()
  }

  fun reset() {
    size = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, look.fontSize.toFloat(), context.resources.displayMetrics)
    faces.clear()
    body = face(size)
    gutter = (size * 2).roundToInt().toFloat()
  }

  fun face(size: Float, weight: Int = 400, style: InlineStyle = InlineStyle.NONE): Face {
    val isMono = style.isMono
    val heavy = if (InlineStyle.BOLD in style) maxOf(weight, 700) else weight
    val flags = (if (InlineStyle.ITALIC in style) 1 else 0) or (if (isMono) 2 else 0)
    return faces.getOrPut(Triple(size, heavy, flags)) {
      Face(Typefaces.get(context, if (isMono) Preferences.Font.MONOSPACED else look.noteFont, heavy, InlineStyle.ITALIC in style, size / context.resources.displayMetrics.density), if (isMono) size * 0.9f else size)
    }
  }

  private fun mono(size: Float, weight: Int = 400, isItalic: Boolean = false): Face =
    faces.getOrPut(Triple(size, weight, if (isItalic) 7 else 6)) { Face(Typefaces.get(context, Preferences.Font.MONOSPACED, weight, isItalic), size) }

  /** Which forms of the letters the notes' font uses. */
  val features: String? get() = look.features(look.noteFont)

  fun color(key: Theme.Key): Int = look.theme[key].argb
  private val text get() = color(Theme.Key.TEXT)
  private val muted get() = color(Theme.Key.MUTED)
  private val accent get() = color(Theme.Key.ACCENT)

  private fun spacing(height: Int): Int = (height * (look.lineSpacing - 1)).roundToInt()

  // Marks

  /** Marks around text, and where the caret has to be for them to show. */
  class Mark(val range: Range, val near: Range)

  /** The marks on a line that come and go with the caret. */
  fun marks(index: Int, note: MarkdownText): List<Mark> {
    val line = note.lines[index]
    when (line.kind) {
      is Kind.Block, Kind.Blank -> return emptyList()
      Kind.Divider -> return listOf(Mark(line.marker.to upTo line.range.to, line.range))
      else -> {}
    }
    return buildList {
      if (line.kind is Kind.Heading) add(Mark(line.quoteMarker.to upTo line.marker.to, line.range))
      line.callout?.takeIf { it.isTitle }?.let { add(Mark(it.marker, it.marker)) }
      for (span in MarkdownInline.spans(note.text, line.content)) if (span.kind != InlineKind.Tag) span.markers.forEach { add(Mark(it, span.range)) }
    }
  }

  // Lines

  class Run(val from: Int, val to: Int, val span: OwnSpan)

  private class LineLook(val size: Float, val weight: Int, val color: Int, val face: Face, val indent: Float, val before: Float, val after: Float, val isStruck: Boolean)

  private fun look(line: MarkdownText.Line): LineLook {
    var at = size
    var weight = 400
    var color = text
    var before = 0f
    var after = 0f
    val kind = line.kind
    if (kind is Kind.Heading) {
      at = (size * headingScale(kind.level)).roundToInt().toFloat()
      weight = 700
      before = size * if (kind.level == 1) 0.75f else if (kind.level == 2) 0.65f else 0.5f
      after = size * 0.15f
    }
    val isDone = kind is Kind.Task && kind.isDone
    if (isDone) color = muted
    val callout = line.callout
    if (callout?.isTitle == true) {
      weight = 600
      color = Callout(callout.type, look).color
      before = 8 * dp
    } else if (line.quote > 0 && callout == null) color = color(Theme.Key.TEXT_SOFT)
    var indent = line.quote * QUOTE * dp
    if (callout != null) indent += (2 - OUTSET) * dp
    if (callout?.isTitle == true) indent += at * 1.45f
    if (line.isListItem) {
      indent += gutter * (1 + line.depth * 0.8f)
      after = 2 * dp
    } else if (line.depth > 0) indent += gutter * (1 + (line.depth - 1) * 0.8f)
    if (kind == Kind.Divider) {
      before = 4 * dp
      after = 4 * dp
    }
    return LineLook(at, weight, color, face(at, weight), indent, before, after, isDone)
  }

  /** The font a line is written in. */
  fun face(line: MarkdownText.Line): Face =
    if (display == Preferences.MarkdownDisplay.SOURCE) mono(size * 0.92f) else if (line.kind is Kind.Block) mono(size * 0.86f) else look(line).face

  /** `shown`: how far a mark is out, from 0 to 1. `room`: the height of a block drawn as one thing; none for one shown as text. */
  fun runs(index: Int, note: MarkdownText, shown: (Range) -> Float, room: (Int) -> Int?): List<Run> {
    val line = note.lines[index]
    // The line break belongs to its line.
    val from = line.range.from
    val end = minOf(line.range.to + 1, note.text.length)
    if (end <= from) return emptyList()
    if (display == Preferences.MarkdownDisplay.SOURCE) return source(line, from, end, note)
    val kind = line.kind
    if (kind is Kind.Block) {
      val height = room(kind.index) ?: return code(line, index, from, end, note.blocks[kind.index], note)
      val isFirst = note.blocks[kind.index].lines.from == index
      return listOf(Run(from, end, hide()), Run(from, end, LineSpan(0, 0, 0, room = if (isFirst) height else 0)))
    }
    val style = look(line)
    val face = style.face
    val out = mutableListOf(
      Run(from, end, LineSpan(style.indent.roundToInt(), face.ascent, face.descent, spacing(body.height), style.before.roundToInt(), style.after.roundToInt())),
    )
    val count = line.range.length
    val styles = IntArray(count)
    // 0: shown; 1: never shown; 2 and up: a mark that comes and goes.
    val hides = IntArray(count)
    // Where hidden marks leave some room: a code chip reaches past its letters.
    val gaps = HashSet<Int>()
    val formulas = mutableListOf<Range>()
    val marks = marks(index, note)
    val amounts = marks.map { shown(it.range) }
    for (at in line.quoteMarker.toIntRange()) hides[at - from] = 1
    if (line.isListItem) for (at in line.marker.toIntRange()) hides[at - from] = 1
    if (kind == Kind.Paragraph && line.depth > 0) {
      // The indentation of text under a list item is the gutter's.
      var at = line.marker.to
      while (at < line.range.to && (note.text[at] == ' ' || note.text[at] == '\t')) hides[at++ - from] = 1
    }
    marks.forEachIndexed { number, mark -> for (at in mark.range.toIntRange()) hides[at - from] = number + 2 }
    for (span in MarkdownInline.spans(note.text, line.content)) {
      val bits = InlineStyle.of(span.kind).bits
      for (at in (if (span.kind == InlineKind.Tag) span.range else span.content).toIntRange()) styles[at - from] = styles[at - from] or bits
      if (span.kind == InlineKind.Code) for (mark in span.markers) gaps += (if (mark.from < span.content.from) mark.to - 1 else mark.from) - from
      val first = span.markers.firstOrNull()
      if (span.kind == InlineKind.Math && first != null && shown(first) == 0f) {
        val formula = Formula.inline(note[span.content], look, size) ?: continue
        formulas += span.range
        out += Run(span.range.from, span.range.to, FormulaSpan(formula))
      }
    }
    var at = 0
    while (at < count) {
      formulas.firstOrNull { it.from == from + at }?.let { at = it.to - from }
      if (at >= count) break
      var stop = at + 1
      while (stop < count && styles[stop] == styles[at] && hides[stop] == hides[at] && (hides[at] == 0 || (stop in gaps) == (at in gaps)) && formulas.none { it.from == from + stop }) stop++
      val run = InlineStyle(styles[at])
      if (hides[at] != 0) {
        val amount = if (hides[at] == 1) 0f else amounts[hides[at] - 2]
        val least = if (at in gaps) 8 * dp else HIDDEN
        out += Run(
          from + at, from + stop,
          if (amount <= 0) hide(least) else TextSpan(face.typeface, if (amount >= 1) face.size else maxOf(least, face.size * amount), muted.faded(minOf(1f, amount))),
        )
      } else {
        val own = face(style.size, style.weight, run)
        val color = if (InlineStyle.LINK in run || InlineStyle.TAG in run) accent else style.color
        out += Run(from + at, from + stop, TextSpan(own.typeface, own.size, color, InlineStyle.LINK in run, style.isStruck || InlineStyle.STRIKE in run))
        if (InlineStyle.HIGHLIGHT in run) out += Run(from + at, from + stop, ChipSpan(accent.faded(0.26f), own))
        if (InlineStyle.CODE in run) out += Run(from + at, from + stop, ChipSpan(color(Theme.Key.SURFACE2), own))
      }
      at = stop
    }
    if (end > line.range.to) out += Run(line.range.to, end, TextSpan(face.typeface, face.size, style.color))
    return out
  }

  private fun hide(size: Float = HIDDEN) = TextSpan(Typeface.DEFAULT, size, 0)

  // Code

  private fun code(line: MarkdownText.Line, index: Int, from: Int, end: Int, block: MarkdownText.Block, note: MarkdownText): List<Run> {
    val face = mono(size * 0.86f)
    val isOpening = block.lines.from == index
    val isLast = index == block.lines.to - 1
    val isFence = isOpening || block.isClosed && isLast
    val pale = isFence || block.kind == BlockKind.FrontMatter
    val own = if (isFence) mono(size * 0.86f * 0.85f) else face
    val out = mutableListOf(
      Run(
        from, end,
        LineSpan(((CODE_PADDING - OUTSET) * dp).roundToInt(), face.ascent, face.descent, (face.height * 0.18f).roundToInt(), if (isOpening) (8 * dp).toInt() else 0, if (isLast) (8 * dp).toInt() else 0),
      ),
      Run(from, end, TextSpan(own.typeface, own.size, if (pale) muted else text)),
    )
    val kind = block.kind
    if (kind is BlockKind.Code && !isFence && !line.range.isEmpty) for (token in CodeColors.tokens(note[line.range], kind.language)) {
      val color = when (token.kind) {
        CodeColors.Kind.COMMENT -> muted
        CodeColors.Kind.STRING -> look.chartColor(2).toArgb()
        CodeColors.Kind.NUMBER -> look.chartColor(1).toArgb()
        CodeColors.Kind.KEYWORD -> accent
      }
      out += Run(from + token.from, from + token.to, TextSpan(face.typeface, face.size, color))
    }
    return out
  }

  // Source

  /** Everything as written, with the marks paler than the text. */
  private fun source(line: MarkdownText.Line, from: Int, end: Int, note: MarkdownText): List<Run> {
    val face = mono(size * 0.92f)
    val base = if (line.kind is Kind.Heading) mono(size * 0.92f, 700) else face
    val color = if (line.kind is Kind.Block) color(Theme.Key.TEXT_SOFT) else text
    val out = mutableListOf(Run(from, end, LineSpan(0, face.ascent, face.descent, spacing(face.height))), Run(from, end, TextSpan(base.typeface, base.size, color)))
    val marks = mutableListOf(line.marker)
    line.callout?.let { marks += it.marker }
    if (line.kind !is Kind.Block) for (span in MarkdownInline.spans(note.text, line.content)) {
      marks += span.markers
      val style = InlineStyle.of(span.kind)
      val own = if (InlineStyle.BOLD in style) mono(size * 0.92f, 700) else if (InlineStyle.ITALIC in style) mono(size * 0.92f, 400, isItalic = true) else base
      if (!span.content.isEmpty) out += Run(
        span.content.from, span.content.to,
        TextSpan(own.typeface, own.size, if (InlineStyle.LINK in style || InlineStyle.TAG in style) accent else color, isStruck = InlineStyle.STRIKE in style),
      )
    }
    for (mark in marks) if (!mark.isEmpty) out += Run(mark.from, mark.to, TextSpan(base.typeface, base.size, muted))
    return out
  }

  companion object {
    const val HIDDEN = 0.01f
    /** Boxes around text reach this far over the text's sides. */
    const val OUTSET = 10
    const val QUOTE = 16
    const val CODE_PADDING = 14

    fun headingScale(level: Int): Float = when (level) {
      1 -> 1.62f
      2 -> 1.32f
      3 -> 1.14f
      else -> 1f
    }

    /** How marks come out: fast at first. */
    fun eased(time: Float): Float = 1 - (1 - time.coerceIn(0f, 1f)).pow(3)
  }
}

/** A callout's color and icon, by its type. */
class Callout(type: String, look: Look) {
  val color: Int
  val icon: Int

  init {
    fun shaded(hex: String): Int = ThemeColor.parse(hex)!!.let { if (look.isDark) it else it.mixed(ThemeColor(0.0, 0.0, 0.0), 0.2) }.argb
    val (color, icon) = when (type) {
      "tip" -> shaded("#3fb950") to R.drawable.ic_lightbulb
      "success", "check", "done" -> shaded("#3fb950") to R.drawable.ic_check_circle_fill
      "warning", "caution", "attention", "important" -> shaded("#d29922") to R.drawable.ic_warning
      "danger", "error", "failure" -> look.theme[Theme.Key.DANGER].argb to R.drawable.ic_error
      "bug" -> look.theme[Theme.Key.DANGER].argb to R.drawable.ic_bug_report
      "question", "help", "faq" -> shaded("#a371f7") to R.drawable.ic_help
      "example" -> shaded("#a371f7") to R.drawable.ic_view_list
      "quote", "cite" -> look.theme[Theme.Key.MUTED].argb to R.drawable.ic_format_quote
      else -> look.theme[Theme.Key.ACCENT].argb to R.drawable.ic_info
    }
    this.color = color
    this.icon = icon
  }
}

/** Enough coloring to read code by, for any language, a line at a time. */
object CodeColors {
  enum class Kind { COMMENT, STRING, NUMBER, KEYWORD }
  class Token(val kind: Kind, val from: Int, val to: Int)

  private const val KEYWORDS =
    "as|async|await|break|case|catch|class|const|continue|def|default|defer|do|elif|else|enum|export|extension|extends|false|final|finally|fn|for|from|fun|func|function|go|guard|if|impl|import|in|interface|is|lambda|let|loop|match|mod|mut|new|nil|None|not|null|object|or|and|override|package|private|protected|protocol|public|pub|return|select|self|static|struct|super|switch|this|throw|throws|trait|true|True|False|try|type|typeof|undefined|use|val|var|void|when|where|while|with|yield|insert|update|delete|create|table|join|group|order|by|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|CREATE|TABLE|JOIN|GROUP|ORDER|BY|AND|OR|NOT|NULL"
  private const val REST = "\\b(0x[0-9a-fA-F]+|\\d[\\d_]*(?:\\.\\d+)?)\\b|\\b($KEYWORDS)\\b"
  private val slashes = Regex("(//.*$|/\\*.*?(?:\\*/|$))|(\"(?:[^\"\\\\]|\\\\.)*\"?|'(?:[^'\\\\]|\\\\.)*'?|`(?:[^`\\\\]|\\\\.)*`?)|$REST")
  private val hashes = Regex("(#.*$|--\\s.*$)|(\"(?:[^\"\\\\]|\\\\.)*\"?|'(?:[^'\\\\]|\\\\.)*'?)|$REST")
  private val usesHashes =
    setOf("py", "python", "rb", "ruby", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ini", "r", "perl", "sql", "dockerfile", "make", "makefile")
  private val plain = setOf("", "text", "txt", "plain", "md", "markdown")

  fun tokens(line: String, language: String): List<Token> {
    val name = language.lowercase()
    if (line.length > 2000 || name in plain) return emptyList()
    return (if (name in usesHashes) hashes else slashes).findAll(line).map { match ->
      Token(Kind.entries[(1..4).first { match.groups[it] != null } - 1], match.range.first, match.range.last + 1)
    }.toList()
  }
}
