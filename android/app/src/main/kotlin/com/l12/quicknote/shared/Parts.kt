package com.l12.quicknote.shared

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.annotation.DrawableRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import com.l12.quicknote.R
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.glass
import java.io.File

// Text and icons

@Composable
fun Text(
  text: String, style: TextStyle, modifier: Modifier = Modifier, color: Color? = null, lines: Int = Int.MAX_VALUE, autoSize: TextAutoSize? = null,
) = BasicText(text, modifier, if (color == null) style else style.copy(color = color), overflow = TextOverflow.Ellipsis, maxLines = lines, autoSize = autoSize)

@Composable
fun Text(text: AnnotatedString, style: TextStyle, modifier: Modifier = Modifier, color: Color? = null, lines: Int = Int.MAX_VALUE) =
  BasicText(text, modifier, if (color == null) style else style.copy(color = color), overflow = TextOverflow.Ellipsis, maxLines = lines)

/** An icon; without a label it only decorates. */
@Composable
fun Symbol(@DrawableRes icon: Int, modifier: Modifier = Modifier, tint: Color = LocalLook.current.text, size: Dp = 24.dp, label: String? = null) =
  Image(painterResource(icon), label, modifier.size(size), colorFilter = ColorFilter.tint(tint))

// Touch

/** Taps that are felt, if wanted. */
class Haptics(private val view: View, private val isOn: Boolean) {
  fun tap() = play(HapticFeedbackConstants.VIRTUAL_KEY)
  fun hold() = play(HapticFeedbackConstants.LONG_PRESS)
  fun done() = play(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY)
  fun step() = play(if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK)

  private fun play(kind: Int) {
    if (isOn) view.performHapticFeedback(kind)
  }
}

@Composable
fun haptics(): Haptics {
  val view = LocalView.current
  val isOn = LocalLook.current.haptics
  return remember(view, isOn) { Haptics(view, isOn) }
}

/** Gives a little under the finger. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Modifier.pressable(
  isEnabled: Boolean = true, label: String? = null, role: Role? = Role.Button, scale: Float = 0.97f, onHold: (() -> Unit)? = null, onTap: () -> Unit,
): Modifier {
  val touches = remember { MutableInteractionSource() }
  val isPressed by touches.collectIsPressedAsState()
  val look = LocalLook.current
  val pressed by animateFloatAsState(if (isPressed) 1f else 0f, spring(dampingRatio = 0.6f, stiffness = 700f), label = "press")
  return graphicsLayer {
    val by = if (look.reducesMotion) 1f else 1 + (scale - 1) * pressed
    scaleX = by
    scaleY = by
    if (scale < 1) alpha = 1 - 0.15f * pressed.coerceIn(0f, 1f)
  }
    .semantics { if (label != null) contentDescription = label }
    .combinedClickable(touches, null, isEnabled, role = role, onLongClick = onHold, onClick = onTap)
}

/** A tap without any show. */
@Composable
fun Modifier.tap(isEnabled: Boolean = true, label: String? = null, onTap: () -> Unit): Modifier =
  semantics { if (label != null) contentDescription = label }
    .combinedClickable(remember { MutableInteractionSource() }, null, isEnabled, role = Role.Button, onClick = onTap)

// Cards

/** Where a row stands in its card. */
data class RowPlace(val isFirst: Boolean, val isLast: Boolean) {
  constructor(index: Int, count: Int) : this(index == 0, index == count - 1)

  companion object {
    val only = RowPlace(isFirst = true, isLast = true)
  }
}

fun Look.shape(place: RowPlace): Shape {
  val (top, bottom) = (if (place.isFirst) cardCorner else 0.dp) to (if (place.isLast) cardCorner else 0.dp)
  return RoundedCornerShape(top, top, bottom, bottom)
}

/**
 * A piece of a card in a list: the rows draw it themselves, so corners, lines,
 * spacing and shadows are the user's.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CardRow(
  place: RowPlace, modifier: Modifier = Modifier, lineInset: Dp = 16.dp, isEnabled: Boolean = true, onHold: (() -> Unit)? = null, onTap: (() -> Unit)? = null,
  content: @Composable BoxScope.() -> Unit,
) {
  val look = LocalLook.current
  val touches = remember { MutableInteractionSource() }
  val isPressed by touches.collectIsPressedAsState()
  val fill by animateColorAsState(if (isPressed) look.raised else look.surface, tween(if (isPressed) 0 else 250), label = "row")
  val shape = look.shape(place)
  val shadow = if (look.isDark || !place.isLast || look.shadowStrength == 0f) Modifier
  else (if (place.isFirst) Modifier else Modifier.drawWithContent {
    // Not over the row above.
    clipRect(-100f, 0f, size.width + 100, size.height + 100) { this@drawWithContent.drawContent() }
  }).dropShadow(shape, Shadow(radius = 8.dp, color = Color.Black.copy(alpha = 0.05f * look.shadowStrength), offset = DpOffset(0.dp, 3.dp)))
  Box(
    modifier.fillMaxWidth().then(shadow).clip(shape).drawBehind {
      drawRect(fill)
      if (!place.isLast && look.lineWidth > 0.dp) {
        val width = look.lineWidth.toPx().coerceAtLeast(1f)
        drawRect(look.line, Offset(lineInset.toPx(), size.height - width), Size(size.width - lineInset.toPx(), width))
      }
    }
      .then(if (onTap == null) Modifier else Modifier.combinedClickable(touches, null, isEnabled, role = Role.Button, onLongClick = onHold, onClick = onTap))
      .padding(horizontal = 16.dp, vertical = look.space(11)),
    content = content,
  )
}

/** A section's title in the list, like the date groups in Notes. */
@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier, trailing: @Composable RowScope.() -> Unit = {}) {
  val look = LocalLook.current
  Row(
    modifier.fillMaxWidth().padding(horizontal = 4.dp).padding(top = look.space(22), bottom = look.space(9)), Arrangement.SpaceBetween, Alignment.CenterVertically,
  ) {
    Text(text, look.font(TextSize.TITLE3, androidx.compose.ui.text.font.FontWeight.Bold), Modifier.weight(1f).semantics { heading() }, lines = 1)
    trailing()
  }
}

/** What stands where a list has nothing. */
@Composable
fun Nothing(@DrawableRes icon: Int, title: String, detail: String = "", modifier: Modifier = Modifier) {
  val look = LocalLook.current
  Column(modifier.fillMaxWidth().padding(horizontal = 32.dp), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
    Symbol(icon, tint = look.muted, size = 48.dp)
    Spacer(Modifier.height(4.dp))
    Text(title, look.font(TextSize.TITLE3, androidx.compose.ui.text.font.FontWeight.Bold))
    if (detail.isNotEmpty()) Text(detail, look.font(TextSize.SUBHEADLINE, color = look.muted).copy(textAlign = androidx.compose.ui.text.style.TextAlign.Center))
  }
}

/** A picture of the vault, filling its frame. */
@Composable
fun Thumbnail(file: File, modifier: Modifier = Modifier) {
  val look = LocalLook.current
  var width by remember { mutableStateOf(0) }
  var image by remember(file, width) { mutableStateOf(if (width == 0) null else ImageLoader.ready(file, width)) }
  val wasReady = remember(file, width) { image != null }
  val shown by animateFloatAsState(if (image == null) 0f else 1f, tween(if (wasReady) 0 else 200), label = "picture")
  LaunchedEffect(file, width) { if (width > 0 && image == null) image = ImageLoader.image(file, width) }
  Box(modifier.background(look.raised).onSizeChanged { width = maxOf(it.width, it.height) * 3 / 2 }) {
    image?.let { Image(it.asImageBitmap(), null, Modifier.matchParentSize().graphicsLayer { alpha = shown }, contentScale = ContentScale.Crop) }
  }
}

// Buttons on glass

val barButton = 48.dp

/** One round button. */
@Composable
fun GlassButton(@DrawableRes icon: Int, label: String, modifier: Modifier = Modifier, tint: Color = LocalLook.current.text, isEnabled: Boolean = true, onTap: () -> Unit) =
  Box(modifier.pressable(isEnabled, label, scale = 1.08f, onTap = onTap).glass().size(barButton), Alignment.Center) {
    Symbol(icon, tint = tint, size = 23.dp)
  }

/** Several in one pill. */
@Composable
fun GlassGroup(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) =
  Row(modifier.glass().height(barButton).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically, content = content)

@Composable
fun BarIcon(
  @DrawableRes icon: Int, label: String, modifier: Modifier = Modifier, tint: Color = LocalLook.current.text, isEnabled: Boolean = true, size: Dp = 23.dp,
  onTap: () -> Unit,
) = Box(modifier.pressable(isEnabled, label, scale = 0.85f, onTap = onTap).size(44.dp), Alignment.Center) {
  Symbol(icon, tint = if (isEnabled) tint else tint.copy(alpha = 0.3f), size = size)
}

/** The button for a new note stands out in its bar: the accent color with a white icon. */
@Composable
fun ComposeButton(modifier: Modifier = Modifier, label: String = "New note", onTap: () -> Unit) {
  val look = LocalLook.current
  Box(modifier.pressable(label = label, scale = 1.08f, onTap = onTap).glass(tint = look.accentFill.copy(alpha = 0.96f)).size(barButton), Alignment.Center) {
    Symbol(R.drawable.ic_edit_square, tint = Color.White, size = 23.dp)
  }
}

/** A wide button. */
@Composable
fun WideButton(text: String, modifier: Modifier = Modifier, isProminent: Boolean = false, isEnabled: Boolean = true, color: Color? = null, onTap: () -> Unit) {
  val look = LocalLook.current
  val fill = if (isProminent) look.accentFill else look.surface
  Box(
    modifier.pressable(isEnabled, onTap = onTap).clip(CircleShape).background(if (isEnabled) fill else fill.copy(alpha = 0.4f)).padding(horizontal = 20.dp, vertical = 14.dp),
    Alignment.Center,
  ) { Text(text, look.font(TextSize.HEADLINE, color = color ?: if (isProminent) Color.White else look.text), lines = 1) }
}

/** A small pill with a word in it. */
@Composable
fun SmallButton(text: String, modifier: Modifier = Modifier, isEnabled: Boolean = true, color: Color? = null, onTap: () -> Unit) {
  val look = LocalLook.current
  Box(modifier.pressable(isEnabled, onTap = onTap).clip(CircleShape).background(look.raised).padding(horizontal = 14.dp, vertical = 7.dp), Alignment.Center) {
    Text(text, look.font(TextSize.SUBHEADLINE, androidx.compose.ui.text.font.FontWeight.Medium, color ?: look.accent), lines = 1)
  }
}

// Text fields

@Composable
fun Field(
  value: String, onChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier, style: TextStyle = LocalLook.current.font(TextSize.BODY),
  lines: IntRange = 1..1, keyboard: KeyboardOptions = KeyboardOptions.Default, actions: KeyboardActions = KeyboardActions.Default,
  transformation: VisualTransformation = VisualTransformation.None,
) {
  val look = LocalLook.current
  BasicTextField(
    value, onChange, modifier, textStyle = style, singleLine = lines.last == 1, minLines = lines.first, maxLines = lines.last, keyboardOptions = keyboard,
    keyboardActions = actions, visualTransformation = transformation, cursorBrush = SolidColor(look.accent),
    decorationBox = { field ->
      Box(propagateMinConstraints = true) {
        if (value.isEmpty()) Text(placeholder, style, color = look.muted, lines = lines.last)
        field()
      }
    },
  )
}
