package com.l12.quicknote.shared

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import com.l12.quicknote.core.InlineKind
import com.l12.quicknote.core.MarkdownInline
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.substring
import com.l12.quicknote.core.upTo
import com.l12.quicknote.look.Look

/** How a piece of a line looks: a set of bits. */
@JvmInline
value class InlineStyle(val bits: Int) {
  operator fun contains(other: InlineStyle) = bits and other.bits == other.bits
  operator fun plus(other: InlineStyle) = InlineStyle(bits or other.bits)
  val isMono get() = CODE in this || MATH in this

  companion object {
    val NONE = InlineStyle(0)
    val BOLD = InlineStyle(1)
    val ITALIC = InlineStyle(2)
    val STRIKE = InlineStyle(4)
    val HIGHLIGHT = InlineStyle(8)
    val CODE = InlineStyle(16)
    val MATH = InlineStyle(32)
    val LINK = InlineStyle(64)
    val TAG = InlineStyle(128)

    fun of(kind: InlineKind) = when (kind) {
      InlineKind.Strong -> BOLD
      InlineKind.Emphasis -> ITALIC
      InlineKind.Strikethrough -> STRIKE
      InlineKind.Highlight -> HIGHLIGHT
      InlineKind.Code -> CODE
      InlineKind.Math -> MATH
      InlineKind.Tag -> TAG
      InlineKind.Escape -> NONE
      is InlineKind.Link, is InlineKind.Image, is InlineKind.Address, is InlineKind.WikiLink, is InlineKind.WikiEmbed -> LINK
    }
  }
}

/** Where a link goes. */
sealed interface LinkTarget {
  data class Web(val address: String) : LinkTarget
  data class Note(val target: String) : LinkTarget
  /** A file of the vault, or a note by its path. */
  data class File(val path: String) : LinkTarget

  companion object {
    fun of(kind: InlineKind): LinkTarget? = when (kind) {
      is InlineKind.Link -> of(kind.destination)
      is InlineKind.Image -> of(kind.destination)
      is InlineKind.Address -> Web(
        if ("://" in kind.url || kind.url.startsWith("mailto:")) kind.url else if ("@" in kind.url) "mailto:${kind.url}" else "https://${kind.url}",
      )
      is InlineKind.WikiLink -> Note(kind.target)
      is InlineKind.WikiEmbed -> Note(kind.target)
      else -> null
    }

    private val scheme = Regex("^([A-Za-z][A-Za-z0-9+.-]*):")

    fun of(destination: String): LinkTarget? {
      if (destination.isEmpty()) return null
      val scheme = scheme.find(destination)?.groupValues?.get(1)?.lowercase() ?: return File(destination)
      return if (scheme in setOf("http", "https", "mailto", "tel")) Web(destination) else null
    }
  }
}

class InlineRun(val text: String, val style: InlineStyle, val link: LinkTarget? = null)

/** A line of Markdown as text that can be shown, without its marks. */
object InlineText {
  fun runs(text: String, range: Range = 0 upTo text.length): List<InlineRun> {
    if (range.isEmpty) return emptyList()
    val spans = MarkdownInline.spans(text, range)
    if (spans.isEmpty()) return listOf(InlineRun(text.substring(range), InlineStyle.NONE))
    val styles = IntArray(range.length)
    val links = arrayOfNulls<LinkTarget>(range.length)
    val isHidden = BooleanArray(range.length)
    for (span in spans) {
      val style = InlineStyle.of(span.kind).bits
      val link = LinkTarget.of(span.kind)
      val isTag = span.kind == InlineKind.Tag
      for (at in (if (isTag) span.range else span.content).toIntRange()) {
        styles[at - range.from] = styles[at - range.from] or style
        if (link != null) links[at - range.from] = link
      }
      if (!isTag) span.markers.forEach { mark -> for (at in mark.toIntRange()) isHidden[at - range.from] = true }
    }
    return buildList {
      var at = 0
      while (at < range.length) {
        if (isHidden[at]) {
          at++
          continue
        }
        var end = at + 1
        while (end < range.length && !isHidden[end] && styles[end] == styles[at] && links[end] == links[at]) end++
        add(InlineRun(text.substring(range.from + at, range.from + end), InlineStyle(styles[at]), links[at]))
        at = end
      }
    }
  }

  fun styled(
    text: String, look: Look, size: TextUnit, range: Range = 0 upTo text.length, weight: FontWeight? = null, open: ((LinkTarget) -> Unit)? = null,
  ): AnnotatedString = buildAnnotatedString {
    for (run in runs(text, range)) {
      val style = run.style
      val span = SpanStyle(
        color = if (run.link != null || InlineStyle.TAG in style) look.accent else Color.Unspecified,
        fontSize = if (style.isMono) size * 0.9f else size,
        fontWeight = if (InlineStyle.BOLD in style) FontWeight.Bold else weight,
        fontStyle = if (InlineStyle.ITALIC in style) FontStyle.Italic else null,
        fontFamily = if (style.isMono) FontFamily.Monospace else null,
        background = if (InlineStyle.HIGHLIGHT in style) look.accent.copy(alpha = 0.28f) else if (InlineStyle.CODE in style) look.raised else Color.Unspecified,
        textDecoration = when {
          InlineStyle.STRIKE in style -> TextDecoration.LineThrough
          run.link != null -> TextDecoration.Underline
          else -> null
        },
      )
      // A cell's own line breaks.
      val shown = run.text.replace("<br>", "\n")
      if (run.link != null && open != null) {
        withLink(LinkAnnotation.Clickable("link") { open(run.link) }) { withStyle(span) { append(shown) } }
      } else withStyle(span) { append(shown) }
    }
  }
}
