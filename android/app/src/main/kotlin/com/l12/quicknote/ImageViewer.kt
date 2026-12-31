package com.l12.quicknote

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.shared.ImageLoader
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.pressable
import kotlinx.coroutines.launch
import java.io.File
import kotlin.math.abs

/** A picture over the whole screen: pinch or tap twice to look closer, pull it away to close. */
@Composable
fun ImageViewer() {
  val app = LocalApp.current
  var last by remember { mutableStateOf<File?>(null) }
  val shown = remember { Animatable(0f) }
  LaunchedEffect(app.viewed) {
    app.viewed?.let { last = it }
    if (app.viewed != null) shown.animateTo(1f, tween(220)) else if (last != null) {
      shown.animateTo(0f, tween(180))
      last = null
    }
  }
  last?.let { Viewer(it, { shown.value }) { app.viewed = null } }
}

@Composable
private fun Viewer(file: File, shown: () -> Float, close: () -> Unit) {
  val app = LocalApp.current
  val look = LocalLook.current
  val scope = rememberCoroutineScope()
  var screen by remember { mutableStateOf(IntSize.Zero) }
  var image by remember(file) { mutableStateOf(ImageLoader.ready(file, 2000)) }
  LaunchedEffect(file) { if (image == null) image = ImageLoader.image(file, 2000) }
  var scale by remember { mutableFloatStateOf(1f) }
  var offset by remember { mutableStateOf(Offset.Zero) }
  /** How far it's pulled away while it isn't zoomed. */
  val pulled = remember { Animatable(0f) }
  val motion: AnimationSpec<Float> = if (look.reducesMotion) tween(150) else spring(0.85f, 400f)
  BackHandler(app.viewed != null, close)

  /** The picture's edges stay at the screen's. */
  fun bounded(at: Offset, scale: Float): Offset {
    val picture = image ?: return Offset.Zero
    val fit = minOf(screen.width / picture.width.toFloat(), screen.height / picture.height.toFloat())
    val x = ((picture.width * fit * scale - screen.width) / 2).coerceAtLeast(0f)
    val y = ((picture.height * fit * scale - screen.height) / 2).coerceAtLeast(0f)
    return Offset(at.x.coerceIn(-x, x), at.y.coerceIn(-y, y))
  }

  fun zoom(to: Float, at: Offset) {
    val (from, start) = scale to offset
    val focus = at - Offset(screen.width / 2f, screen.height / 2f)
    val end = bounded(focus - (focus - start) * (to / from), to)
    scope.launch {
      Animatable(0f).animateTo(1f, motion) {
        scale = from + (to - from) * value
        offset = start + (end - start) * value
      }
    }
  }
  Box(
    Modifier.fillMaxSize().testTag("viewer").graphicsLayer { alpha = shown() }
      .background(Color.Black.copy(alpha = 1f - (abs(pulled.value) / 1600f).coerceAtMost(0.6f)))
      .pointerInput(file) { detectTapGestures(onDoubleTap = { zoom(if (scale > 1.05f) 1f else 2.5f, it) }) }
      .pointerInput(file) {
        awaitEachGesture {
          awaitFirstDown(requireUnconsumed = false)
          screen = size
          val speed = VelocityTracker()
          var isPull = false
          while (true) {
            val event = awaitPointerEvent()
            if (event.changes.none { it.pressed }) break
            val by = event.calculateZoom()
            val pan = event.calculatePan()
            if (event.changes.size > 1 || scale > 1.01f) {
              val new = (scale * by).coerceIn(1f, 6f)
              val focus = event.calculateCentroid() - Offset(size.width / 2f, size.height / 2f)
              if (focus.x.isFinite()) offset = bounded(focus - (focus - offset) * (new / scale) + pan, new)
              scale = new
            } else {
              isPull = true
              speed.addPosition(event.changes[0].uptimeMillis, event.changes[0].position)
              scope.launch { pulled.snapTo(pulled.value + pan.y) }
            }
            event.changes.forEach { if (it.positionChanged()) it.consume() }
          }
          if (isPull) {
            val pace = speed.calculateVelocity().y
            if (abs(pulled.value + pace * 0.15f) > size.height / 5f) {
              close()
              scope.launch { pulled.animateTo(if (pulled.value + pace > 0) size.height.toFloat() else -size.height.toFloat(), tween(260)) }
            } else scope.launch { pulled.animateTo(0f, motion, pace) }
          }
        }
      },
  ) {
    image?.let {
      Image(
        it.asImageBitmap(), file.name,
        Modifier.fillMaxSize().graphicsLayer {
          scaleX = scale * (1 - (abs(pulled.value) / 4000f).coerceAtMost(0.2f))
          scaleY = scaleX
          translationX = offset.x
          translationY = offset.y + pulled.value
        },
        contentScale = ContentScale.Fit,
      )
    }
    Row(Modifier.fillMaxWidth().statusBarsPadding().padding(16.dp), Arrangement.SpaceBetween) {
      for ((icon, label, run) in listOf(
        Triple(R.drawable.ic_close, "Close", close),
        Triple(R.drawable.ic_share, "Share") { app.share(file, android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "image/*") },
      )) Box(Modifier.pressable(label = label, scale = 0.9f, onTap = run).size(44.dp).background(Color(0x80303034), CircleShape), Alignment.Center) { Symbol(icon, tint = Color.White, size = 22.dp) }
    }
  }
}
