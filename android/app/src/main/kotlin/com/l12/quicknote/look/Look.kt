package com.l12.quicknote.look

import android.content.Context
import android.graphics.Typeface
import android.os.Build
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.l12.quicknote.R
import com.l12.quicknote.core.PieChart
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Shape
import com.l12.quicknote.core.Theme
import com.l12.quicknote.core.ThemeColor
import java.io.File
import kotlin.math.roundToInt

fun Color(color: ThemeColor) = Color(color.argb)

val Color.themeColor get() = ThemeColor(red.toDouble(), green.toDouble(), blue.toDouble(), alpha.toDouble())

/** The interface's text sizes, like the steps of the iOS app. */
enum class TextSize(val size: Int, val weight: FontWeight = FontWeight.Normal) {
  LARGE_TITLE(34), TITLE(28), TITLE2(22), TITLE3(20), HEADLINE(17, FontWeight.SemiBold), BODY(17), CALLOUT(16), SUBHEADLINE(15), FOOTNOTE(13),
  CAPTION(12), CAPTION2(11)
}

/** The colors, shapes and fonts of the moment, worked out from the preferences. */
data class Look(
  val theme: Theme,
  val shape: Shape,
  val interfaceFont: Preferences.Font,
  val noteFont: Preferences.Font,
  val hasRoundA: Boolean,
  val fontSize: Double,
  val lineSpacing: Double,
  val tintsGlass: Boolean,
  /** Plain fades instead of movement: asked for here or in the system. */
  val reducesMotion: Boolean,
  val haptics: Boolean,
) {
  constructor(preferences: Preferences, isDark: Boolean, reducesMotion: Boolean) : this(
    preferences.theme(isDark), preferences.shape, preferences.interfaceFont, preferences.noteFont, preferences.hasRoundA, preferences.fontSize, preferences.lineSpacing,
    preferences.tintsGlass, reducesMotion || preferences.reducesMotion, preferences.haptics,
  )

  val isDark get() = theme.isDark
  private val isSystemLight get() = theme.name == "System" && !theme.isDark

  // Colors

  val background = Color(theme[Theme.Key.BACKGROUND])
  val surface = Color(theme[Theme.Key.SURFACE])
  val raised = Color(theme[Theme.Key.SURFACE2])
  val text = Color(theme[Theme.Key.TEXT])
  val textSoft = Color(theme[Theme.Key.TEXT_SOFT])
  val muted = Color(theme[Theme.Key.MUTED])
  val accent = Color(theme[Theme.Key.ACCENT])
  val danger = Color(theme[Theme.Key.DANGER])
  val line = Color(theme[Theme.Key.BORDER]).let { it.copy(alpha = it.alpha * minOf(1f, shape.lines / 100f)) }

  /** The accent under white icons and text: the accents of dark themes are too bright for them. */
  val accentFill = Color(theme[Theme.Key.ACCENT].underWhite())
  /** Text on the accent. */
  val onAccent = if (theme[Theme.Key.ACCENT].luminance > 0.45) Color.Black else Color.White

  /** What a note is written on: the system's light look has white pages on gray. */
  val pageColor: ThemeColor get() = theme[if (isSystemLight) Theme.Key.SURFACE else Theme.Key.BACKGROUND]
  /** Cards on a page. */
  val cardColor: ThemeColor get() = theme[if (isSystemLight) Theme.Key.BACKGROUND else Theme.Key.SURFACE]
  val page = Color(pageColor)
  val card = Color(cardColor)
  val warning = Color(if (isDark) 0xFFFF9F0A else 0xFFE07800)
  val good = Color(if (isDark) 0xFF30D158 else 0xFF28A745)

  /** The thinnest line there is, or a stronger one when asked for. */
  val lineWidth: Dp get() = if (shape.lines == 0) 0.dp else if (shape.lines > 150) 1.dp else 0.5.dp

  /** The slices and curves of charts, the first in the accent. */
  fun chartColor(index: Int): Color {
    val at = index % PieChart.COLORS
    if (at == 0) return accent
    val color = ThemeColor.parse(chartHexes[at])!!
    // Bright colors are too faint on a white page.
    return Color(if (isDark) color else color.mixed(ThemeColor(0.0, 0.0, 0.0), 0.25))
  }

  // Shape

  fun corner(standard: Int): Dp = (standard * shape.radius / 100f).dp
  fun space(standard: Int): Dp = (standard * shape.density / 100f).dp
  val cardCorner get() = corner(22)
  val shadowStrength get() = shape.shadows / 100f

  // Fonts

  fun font(size: TextSize, weight: FontWeight = size.weight, color: Color = text) =
    TextStyle(color = color, fontSize = size.size.sp, fontWeight = weight, fontFamily = interfaceFont.family(size.size.toFloat()), fontFeatureSettings = features(interfaceFont), lineHeight = (size.size * 1.25f).sp)

  fun noteStyle(size: TextUnit, weight: FontWeight = FontWeight.Normal, color: Color = text) =
    TextStyle(color = color, fontSize = size, fontWeight = weight, fontFamily = noteFont.family(size.value), fontFeatureSettings = features(noteFont), lineHeight = size * lineSpacing)

  /** Which forms of the letters a font uses. */
  fun features(font: Preferences.Font): String? = if (font == Preferences.Font.ALLO && hasRoundA) "ss01" else null

  // Motion

  fun <T> spring(): FiniteAnimationSpec<T> = if (reducesMotion) tween(200) else spring(dampingRatio = 0.86f, stiffness = 420f)
  fun <T> soft(): FiniteAnimationSpec<T> = tween(if (reducesMotion) 200 else 300, easing = FastOutSlowInEasing)

  companion object {
    val chartHexes = listOf("#7c9cff", "#fb923c", "#4ade80", "#f472b6", "#facc15", "#2dd4bf", "#a78bfa", "#94a3b8")
    val standard = Look(Preferences(), isDark = true, reducesMotion = false)
  }
}

val LocalLook = compositionLocalOf { Look.standard }

// Fonts

@OptIn(ExperimentalTextApi::class)
private val nunito = FontFamily(
  listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold).flatMap { weight ->
    val settings = FontVariation.Settings(FontVariation.weight(weight.weight))
    listOf(
      Font(R.font.nunito, weight, FontStyle.Normal, variationSettings = settings),
      Font(R.font.nunito_italic, weight, FontStyle.Italic, variationSettings = settings),
    )
  },
)

private val allos = HashMap<Int, FontFamily>()

/** Allo has its own shapes for each size: finer and closer for titles, sturdier for small print. */
private fun opticalSize(size: Float): Int = size.roundToInt().coerceIn(9, 32)

private fun alloOblique(weight: Int): Int = when {
  weight < 450 -> R.font.allo_oblique
  weight < 550 -> R.font.allo_medium_oblique
  weight < 650 -> R.font.allo_semibold_oblique
  else -> R.font.allo_bold_oblique
}

@OptIn(ExperimentalTextApi::class)
private fun allo(size: Float): FontFamily {
  val optical = opticalSize(size)
  return allos.getOrPut(optical) {
    FontFamily(
      listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold).flatMap { weight ->
        val settings = FontVariation.Settings(FontVariation.weight(weight.weight), FontVariation.Setting("opsz", optical.toFloat()))
        listOf(Font(R.font.allo, weight, FontStyle.Normal, variationSettings = settings), Font(alloOblique(weight.weight), weight, FontStyle.Italic))
      },
    )
  }
}

/** The font for text of a size. */
fun Preferences.Font.family(size: Float): FontFamily =
  when (this) {
    Preferences.Font.ALLO -> allo(size)
    Preferences.Font.SYSTEM -> FontFamily.Default
    Preferences.Font.ROUNDED -> nunito
    Preferences.Font.SERIF -> FontFamily.Serif
    Preferences.Font.MONOSPACED -> FontFamily.Monospace
  }

val Preferences.Font.label: String
  get() = when (this) {
    Preferences.Font.ALLO -> "Allo"
    Preferences.Font.SYSTEM -> "System"
    Preferences.Font.ROUNDED -> "Rounded"
    Preferences.Font.SERIF -> "Serif"
    Preferences.Font.MONOSPACED -> "Mono"
  }

/** Digits of one width, for numbers that change or stand under each other. */
val TextStyle.tabular: TextStyle get() = copy(fontFeatureSettings = listOfNotNull(fontFeatureSettings, "tnum").joinToString())

/** The same fonts for the editor's text, which isn't drawn by Compose. */
object Typefaces {
  private data class Key(val font: Preferences.Font, val weight: Int, val isItalic: Boolean, val optical: Int)

  private val made = HashMap<Key, Typeface>()

  /** Before Android 10, a font with a weight of its own can only be made from a file. */
  private fun file(context: Context, id: Int, name: String): File {
    val file = File(context.codeCacheDir, "$name.ttf")
    if (!file.exists()) {
      val part = File(file.path + ".new")
      context.resources.openRawResource(id).use { from -> part.outputStream().use { from.copyTo(it) } }
      part.renameTo(file)
    }
    return file
  }

  /** `size`: in sp. */
  fun get(context: Context, font: Preferences.Font, weight: Int = 400, isItalic: Boolean = false, size: Float = 16f): Typeface {
    val optical = if (font == Preferences.Font.ALLO && !isItalic) opticalSize(size) else 0
    return made.getOrPut(Key(font, weight, isItalic, optical)) {
      when (font) {
        Preferences.Font.ALLO ->
          if (isItalic) Typeface.Builder(file(context, alloOblique(weight), "allo-oblique-${alloOblique(weight)}")).setWeight(weight).setItalic(true).build() ?: Typeface.DEFAULT
          else Typeface.Builder(file(context, R.font.allo, "allo")).setFontVariationSettings("'wght' $weight, 'opsz' $optical").setWeight(weight).build() ?: Typeface.DEFAULT
        Preferences.Font.ROUNDED ->
          Typeface.Builder(file(context, if (isItalic) R.font.nunito_italic else R.font.nunito, "nunito$isItalic"))
            .setFontVariationSettings("'wght' $weight").setWeight(weight).setItalic(isItalic).build() ?: Typeface.DEFAULT
        else -> {
          val base = when (font) {
            Preferences.Font.SERIF -> Typeface.SERIF
            Preferences.Font.MONOSPACED -> Typeface.MONOSPACE
            else -> Typeface.DEFAULT
          }
          if (Build.VERSION.SDK_INT >= 28) Typeface.create(base, weight, isItalic)
          else Typeface.create(base, (if (weight >= 600) Typeface.BOLD else 0) or (if (isItalic) Typeface.ITALIC else 0))
        }
      }
    }
  }
}
