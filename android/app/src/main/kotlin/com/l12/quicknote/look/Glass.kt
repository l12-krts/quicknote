package com.l12.quicknote.look

import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.addOutline
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toIntSize

/**
 * What's behind the glass: a screen draws its content into this layer, and the
 * bars over it draw the part under them again, blurred and bent at the edges.
 */
class Backdrop(internal val layer: GraphicsLayer) {
  internal var coordinates: LayoutCoordinates? = null
  internal var drawn by mutableIntStateOf(0)

  /** Read while the glass draws: scrolling moves the content without drawing it again. */
  var follows: () -> Any? = { null }

  /** For content that isn't drawn by Compose. */
  fun changed() {
    drawn++
  }
}

val LocalBackdrop = compositionLocalOf<Backdrop?> { null }

@Composable
fun rememberBackdrop(): Backdrop {
  val layer = rememberGraphicsLayer()
  return remember(layer) { Backdrop(layer) }
}

/** The content the glass shows. It has to be opaque, and may not hold the glass itself. */
fun Modifier.backdrop(backdrop: Backdrop): Modifier =
  graphicsLayer {}
    .onGloballyPositioned { backdrop.coordinates = it }
    .drawWithContent {
      if (size.minDimension < 1) return@drawWithContent
      backdrop.layer.record(size = size.toIntSize()) { this@drawWithContent.drawContent() }
      drawLayer(backdrop.layer)
      Snapshot.withoutReadObservation { backdrop.drawn++ }
    }

/** Blurs, and from Android 13 bends the light at the edges like a lens. */
private class GlassEffect {
  private var made: Triple<Size, Float, Float>? = null
  private var effect: androidx.compose.ui.graphics.RenderEffect? = null

  @RequiresApi(31)
  fun get(size: Size, corner: Float, density: Float): androidx.compose.ui.graphics.RenderEffect {
    val key = Triple(size, corner, density)
    effect?.let { if (made == key) return it }
    val blurred = RenderEffect.createBlurEffect(9 * density, 9 * density, Shader.TileMode.CLAMP)
    val out = if (Build.VERSION.SDK_INT >= 33) bent(blurred, size, corner, density) else blurred
    made = key
    return out.asComposeRenderEffect().also { effect = it }
  }

  @RequiresApi(33)
  private fun bent(inner: RenderEffect, size: Size, corner: Float, density: Float): RenderEffect {
    val shader = RuntimeShader(LENS)
    shader.setFloatUniform("size", size.width, size.height)
    shader.setFloatUniform("corner", corner)
    shader.setFloatUniform("rim", minOf(16 * density, size.minDimension / 2))
    shader.setFloatUniform("bend", 22 * density)
    return RenderEffect.createChainEffect(RenderEffect.createRuntimeShaderEffect(shader, "content"), inner)
  }

  private companion object {
    const val LENS = """
      uniform shader content;
      uniform float2 size;
      uniform float corner;
      uniform float rim;
      uniform float bend;

      half4 main(float2 at) {
        float2 middle = size * 0.5;
        float2 from = at - middle;
        float2 q = abs(from) - middle + corner;
        float outside = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - corner;
        float edge = clamp(1.0 + outside / rim, 0.0, 1.0);
        float2 way = q.x > 0.0 && q.y > 0.0 ? normalize(q) : (q.x > q.y ? float2(1.0, 0.0) : float2(0.0, 1.0));
        half4 color = content.eval(at - way * sign(from) * edge * edge * edge * bend);
        half gray = dot(color.rgb, half3(0.299, 0.587, 0.114));
        return half4(clamp(mix(half3(gray), color.rgb, 1.35), 0.0, 1.0), 1.0);
      }
    """
  }
}

/** Glass in a shape. `tint` colors it through; without a backdrop it's a frosted surface. */
@Composable
fun Modifier.glass(shape: Shape = CircleShape, tint: Color? = null): Modifier {
  val look = LocalLook.current
  val backdrop = LocalBackdrop.current
  val color = tint ?: if (look.tintsGlass) look.accent.copy(alpha = 0.4f) else null
  val fill = if (look.isDark) look.surface.copy(alpha = 0.62f) else look.surface.copy(alpha = 0.66f)
  val rim = Brush.linearGradient(
    if (look.isDark) listOf(Color.White.copy(alpha = 0.34f), Color.White.copy(alpha = 0.06f), Color.White.copy(alpha = 0.18f))
    else listOf(Color.White, Color.White.copy(alpha = 0.35f), Color.White.copy(alpha = 0.8f)),
  )
  val shadow = Shadow(radius = 14.dp, color = Color.Black.copy(alpha = if (look.isDark) 0.35f else 0.13f), offset = DpOffset(0.dp, 4.dp))
  val shadowed = dropShadow(shape, shadow)
  if (backdrop == null || Build.VERSION.SDK_INT < 31) {
    return shadowed.clip(shape).background(look.surface.copy(alpha = 0.98f)).background(color ?: Color.Transparent).border(0.7.dp, rim, shape)
  }
  val layer = rememberGraphicsLayer()
  val effect = remember { GlassEffect() }
  var place by remember { mutableStateOf(Offset.Zero) }
  return shadowed
    .graphicsLayer {}
    .onGloballyPositioned { own -> backdrop.coordinates?.let { if (it.isAttached && own.isAttached) place = it.localPositionOf(own, Offset.Zero) } }
    .drawWithContent {
      backdrop.drawn
      backdrop.follows()
      val outline = shape.createOutline(size, layoutDirection, this)
      val corner = (outline as? Outline.Rounded)?.roundRect?.topLeftCornerRadius?.x ?: 0f
      val path = Path().apply { addOutline(outline) }
      layer.renderEffect = effect.get(size, corner, density)
      layer.record(size = IntSize(size.width.toInt().coerceAtLeast(1), size.height.toInt().coerceAtLeast(1))) {
        drawRect(look.background)
        translate(-place.x, -place.y) { drawLayer(backdrop.layer) }
      }
      clipPath(path) {
        drawLayer(layer)
        drawRect(fill)
        if (color != null) drawRect(color)
      }
      drawOutline(outline, rim, style = Stroke(0.8.dp.toPx()))
      drawContent()
    }
}
