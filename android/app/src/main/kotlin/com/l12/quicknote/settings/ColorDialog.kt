package com.l12.quicknote.settings

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.l12.quicknote.CardDialog
import com.l12.quicknote.DialogButtons
import com.l12.quicknote.core.ThemeColor
import com.l12.quicknote.look.Color
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.themeColor
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.Text

/** Follows a finger from where it comes down. */
private fun Modifier.followed(at: (Float, Float) -> Unit): Modifier = pointerInput(Unit) {
  awaitEachGesture {
    var touch = awaitFirstDown()
    while (touch.pressed) {
      at((touch.position.x / size.width).coerceIn(0f, 1f), (touch.position.y / size.height).coerceIn(0f, 1f))
      touch.consume()
      touch = awaitPointerEvent().changes.firstOrNull { it.id == touch.id } ?: return@awaitEachGesture
    }
  }
}

private fun DrawScope.knob(at: Offset, color: Color) {
  drawCircle(Color.Black.copy(alpha = 0.25f), 13.dp.toPx(), at)
  drawCircle(Color.White, 12.dp.toPx(), at)
  drawCircle(color, 9.dp.toPx(), at)
}

/** Any color: how strong and bright in the square, which one in the bar, or its code. */
@Composable
fun ColorDialog(title: String, start: ThemeColor, close: () -> Unit, choose: (ThemeColor) -> Unit) {
  val look = LocalLook.current
  val first = remember { FloatArray(3).also { android.graphics.Color.colorToHSV(start.argb, it) } }
  var hue by remember { mutableStateOf(first[0]) }
  var strength by remember { mutableStateOf(first[1]) }
  var light by remember { mutableStateOf(first[2]) }
  val color = Color.hsv(hue, strength, light)
  var code by remember { mutableStateOf(start.copy(alpha = 1.0).hex) }
  fun picked() {
    code = Color.hsv(hue, strength, light).themeColor.hex
  }
  val pickedNow by rememberUpdatedState(::picked)
  CardDialog(close) {
    Text(title, look.font(TextSize.HEADLINE), Modifier.padding(horizontal = 4.dp))
    Spacer(Modifier.height(16.dp))
    Canvas(
      Modifier.semantics { contentDescription = "Strength and brightness" }.testTag("color-square").fillMaxWidth().height(200.dp).followed { x, y ->
        strength = x
        light = 1 - y
        pickedNow()
      },
    ) {
      val corner = CornerRadius(16.dp.toPx())
      drawRoundRect(Brush.horizontalGradient(listOf(Color.White, Color.hsv(hue, 1f, 1f))), cornerRadius = corner)
      drawRoundRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black)), cornerRadius = corner)
      drawRoundRect(look.muted.copy(alpha = 0.3f), cornerRadius = corner, style = Stroke(1f))
      knob(Offset(strength * size.width, (1 - light) * size.height), color)
    }
    Spacer(Modifier.height(18.dp))
    Canvas(
      Modifier.semantics { contentDescription = "Color" }.testTag("color-hue").fillMaxWidth().height(26.dp).followed { x, _ ->
        hue = (x * 360).coerceAtMost(359.9f)
        // A gray has no color to change.
        if (strength < 0.05f) strength = 0.7f
        if (light < 0.05f) light = 0.9f
        pickedNow()
      },
    ) {
      drawRoundRect(Brush.horizontalGradient((0..6).map { Color.hsv((it * 60f).coerceAtMost(359.9f), 1f, 1f) }), cornerRadius = CornerRadius(size.height / 2))
      knob(Offset((hue / 360 * size.width).coerceIn(size.height / 2, size.width - size.height / 2), size.height / 2), Color.hsv(hue, 1f, 1f))
    }
    Spacer(Modifier.height(18.dp))
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
      Box(Modifier.size(38.dp).background(color, CircleShape).border(1.dp, look.muted.copy(alpha = 0.3f), CircleShape))
      Field(
        code, { typed ->
          code = typed
          ThemeColor.parse(typed)?.let { read ->
            val hsv = FloatArray(3).also { android.graphics.Color.colorToHSV(read.argb, it) }
            hue = hsv[0].coerceIn(0f, 359.9f)
            strength = hsv[1]
            light = hsv[2]
          }
        },
        "#7c9cff", Modifier.testTag("color-code").weight(1f).clip(RoundedCornerShape(look.corner(12))).background(look.raised.copy(alpha = 0.7f)).padding(horizontal = 14.dp, vertical = 10.dp),
        look.font(TextSize.BODY).copy(fontFamily = FontFamily.Monospace), keyboard = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false),
      )
    }
    Spacer(Modifier.height(20.dp))
    DialogButtons("Use It", cancel = close) {
      // As typed, when it was: the way over hue and light rounds.
      choose((ThemeColor.parse(code) ?: color.themeColor).copy(alpha = 1.0))
      close()
    }
  }
}
