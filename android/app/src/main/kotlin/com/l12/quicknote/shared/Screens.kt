package com.l12.quicknote.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.l12.quicknote.look.Backdrop
import com.l12.quicknote.look.LocalBackdrop
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.backdrop
import com.l12.quicknote.look.rememberBackdrop

val statusBar: Dp @Composable get() = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
val navigationBar: Dp @Composable get() = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

/** The bar's buttons and the room around them. */
val barHeight = 60.dp

/** Content that goes under its bars, which are glass over it. */
@Composable
fun GlassScreen(
  background: Color = LocalLook.current.background, backdrop: Backdrop = rememberBackdrop(), follows: () -> Any? = { null }, bars: @Composable BoxScope.() -> Unit,
  content: @Composable BoxScope.() -> Unit,
) {
  backdrop.follows = follows
  Box(Modifier.fillMaxSize()) {
    Box(Modifier.fillMaxSize().backdrop(backdrop).background(background), content = content)
    CompositionLocalProvider(LocalBackdrop provides backdrop) { bars() }
  }
}

/** The content fades out under a bar, so what's in the bar stays readable. */
@Composable
fun BoxScope.EdgeFade(isTop: Boolean, height: Dp, color: Color = LocalLook.current.background, solid: Float = 0.55f) {
  val colors = arrayOf(0f to color.copy(alpha = 0.96f), solid to color.copy(alpha = 0.82f), 1f to color.copy(alpha = 0f))
  Box(
    Modifier.align(if (isTop) Alignment.TopCenter else Alignment.BottomCenter).fillMaxWidth().height(height)
      .background(if (isTop) Brush.verticalGradient(*colors) else Brush.verticalGradient(*colors.map { (at, color) -> 1 - at to color }.reversed().toTypedArray())),
  )
}
