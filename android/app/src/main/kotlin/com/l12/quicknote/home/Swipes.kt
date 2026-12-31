package com.l12.quicknote.home

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.haptics
import com.l12.quicknote.shared.pressable
import kotlin.math.abs
import kotlinx.coroutines.launch

/** What's behind a row. */
class SwipeAction(val label: String, val icon: Int, val color: Color, val run: () -> Unit)

/** Only one row of a list is open at a time. */
@Stable
class Swipes {
  var open by mutableStateOf<Any?>(null)
}

val LocalSwipes = compositionLocalOf { Swipes() }

/** A row that moves aside. Pulled all the way, it does the first action; the last ones added are next to the row. */
@Composable
fun Swipeable(leading: List<SwipeAction>, trailing: List<SwipeAction>, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
  if (leading.isEmpty() && trailing.isEmpty()) return Box(modifier) { content() }
  val swipes = LocalSwipes.current
  val look = LocalLook.current
  val haptics = haptics()
  val scope = rememberCoroutineScope()
  val own = remember { Any() }
  val at = remember { Animatable(0f) }
  var width by remember { mutableIntStateOf(1) }
  val button = with(LocalDensity.current) { 68.dp.toPx() }
  val isFull = abs(at.value) > width * 0.55f

  suspend fun settle(to: Float) = at.animateTo(to, look.spring())

  LaunchedEffect(swipes.open) { if (swipes.open !== own && at.value != 0f) settle(0f) }
  LaunchedEffect(isFull) { if (isFull) haptics.step() }

  val drag = rememberDraggableState { by ->
    val next = at.value + by
    val isAllowed = if (next > 0) leading.isNotEmpty() else trailing.isNotEmpty()
    scope.launch { at.snapTo(if (isAllowed) next.coerceIn(-width.toFloat(), width.toFloat()) else next * 0.15f) }
  }
  Box(
    modifier.onSizeChanged { width = it.width }
      .semantics {
        customActions = (leading + trailing).map { action ->
          CustomAccessibilityAction(action.label) {
            action.run()
            true
          }
        }
      }
      .draggable(
        drag, Orientation.Horizontal,
        onDragStarted = { swipes.open = own },
        onDragStopped = { speed ->
          val actions = if (at.value > 0) leading else trailing
          val open = button * actions.size
          when {
            abs(at.value) > width * 0.55f && actions.isNotEmpty() -> {
              actions.first().run()
              settle(0f)
              swipes.open = null
            }
            actions.isNotEmpty() && (abs(at.value) > open / 2 && speed * at.value >= -600 || abs(speed) > 900 && speed * at.value > 0) ->
              settle(if (at.value > 0) open else -open)
            else -> {
              settle(0f)
              if (swipes.open === own) swipes.open = null
            }
          }
        },
      ),
  ) {
    for (isLeading in listOf(true, false)) {
      val actions = if (isLeading) leading else trailing
      val isShown = if (isLeading) at.value > 0.5f else at.value < -0.5f
      if (!isShown) continue
      val room = with(LocalDensity.current) { abs(at.value).toDp() }
      Row(
        Modifier.matchParentSize().wrapContentWidth(if (isLeading) Alignment.Start else Alignment.End).width(room).padding(vertical = 3.dp),
        Arrangement.spacedBy(6.dp, if (isLeading) Alignment.Start else Alignment.End),
      ) {
        for (action in if (isLeading) actions else actions.reversed()) {
          val isFirst = action === actions.first()
          if (isFull && !isFirst) continue
          Box(
            Modifier.weight(1f).fillMaxHeight().padding(start = if (isLeading) 0.dp else 6.dp, end = if (isLeading) 6.dp else 0.dp)
              .graphicsLayer { alpha = (abs(at.value) / button).coerceIn(0f, 1f) }
              .pressable(label = action.label) {
                action.run()
                swipes.open = null
              }
              .clip(RoundedCornerShape(look.corner(20))).background(action.color).fillMaxWidth(),
            Alignment.Center,
          ) { if (room > 40.dp) Symbol(action.icon, tint = Color.White, size = 23.dp) }
        }
      }
    }
    Box(Modifier.graphicsLayer { translationX = at.value }) { content() }
  }
}
