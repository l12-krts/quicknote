package com.l12.quicknote.settings

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.l12.quicknote.R
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.haptics
import com.l12.quicknote.shared.tap
import com.l12.quicknote.sheets.Form
import com.l12.quicknote.sheets.FormRow
import com.l12.quicknote.sheets.Section
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/** How an action is called and drawn, for any of the bars' kinds. */
class ActionLook<T>(val label: (T) -> String, val icon: (T) -> Int)

/** Choose from a set and put the chosen ones in order. */
@Composable
fun <T : Enum<T>> ActionPicker(
  chosen: List<T>, choices: List<T>, shows: ActionLook<T>, limit: Int = Int.MAX_VALUE, required: Set<T> = emptySet(), footer: String = "Drag to change the order.",
  extra: @Composable () -> Unit = {}, change: (List<T>) -> Unit,
) {
  val look = LocalLook.current
  val left = choices.filter { it !in chosen }
  Form {
    Section("Shown", footer) {
      if (chosen.isEmpty()) row { FormRow { Text("Nothing here", look.font(TextSize.BODY, color = look.muted)) } } else row { Sortable(chosen, shows, required, change) }
    }
    if (left.isNotEmpty()) Section("More", if (chosen.size >= limit) "There’s room for $limit." else null) {
      for (action in left) row {
        FormRow {
          Badge(R.drawable.ic_add, look.good, "Add ${shows.label(action)}", chosen.size < limit) { change(chosen + action) }
          Symbol(shows.icon(action), tint = look.textSoft, size = 22.dp)
          Text(shows.label(action), look.font(TextSize.BODY, color = look.textSoft), Modifier.weight(1f), lines = 1)
        }
      }
    }
    extra()
  }
}

@Composable
private fun Badge(icon: Int, color: Color, label: String, isEnabled: Boolean, onTap: () -> Unit) =
  Box(Modifier.testTag(label).tap(isEnabled, label, onTap).size(32.dp), Alignment.Center) {
    Box(Modifier.size(23.dp).background(if (isEnabled) color else LocalLook.current.muted.copy(alpha = 0.4f), CircleShape), Alignment.Center) { Symbol(icon, tint = Color.White, size = 17.dp) }
  }

private val rowHeight = 52.dp

/** Rows of one height: a dragged one changes places as it passes the others. */
@Composable
private fun <T : Enum<T>> Sortable(items: List<T>, shows: ActionLook<T>, required: Set<T>, change: (List<T>) -> Unit) {
  val look = LocalLook.current
  val haptics = haptics()
  val scope = rememberCoroutineScope()
  val height = with(LocalDensity.current) { rowHeight.toPx() }
  var dragged by remember { mutableStateOf<T?>(null) }
  var pulled by remember { mutableFloatStateOf(0f) }
  // Ahead of the settings: two steps can come between two frames.
  val order = remember { arrayOf(items) }
  order[0] = items
  val changeNow by rememberUpdatedState(change)

  fun moved(item: T, by: Int): Boolean {
    val at = order[0].indexOf(item)
    if (at < 0 || at + by !in order[0].indices) return false
    order[0] = order[0].toMutableList().apply { add(at + by, removeAt(at)) }
    changeNow(order[0])
    return true
  }
  Column {
    items.forEachIndexed { index, item ->
      key(item) {
        // Slides to the place it has now.
        val slide = remember { Animatable(0f) }
        val last = remember { intArrayOf(index) }
        // Before it's drawn in the new place.
        SideEffect {
          val from = (last[0] - index) * height
          last[0] = index
          if (from != 0f && dragged != item) scope.launch(start = CoroutineStart.UNDISPATCHED) {
            slide.snapTo(slide.value + from)
            slide.animateTo(0f, look.spring())
          }
        }
        val isDragged = dragged == item
        Box(
          Modifier.fillMaxWidth().height(rowHeight).zIndex(if (isDragged) 1f else 0f).graphicsLayer { translationY = if (isDragged) pulled else slide.value }
            .then(if (isDragged) Modifier.shadow(8.dp).background(look.raised) else Modifier),
        ) {
          FormRow {
            val label = shows.label(item)
            Badge(R.drawable.ic_remove, look.danger, "Remove $label", item !in required) { changeNow(order[0] - item) }
            Symbol(shows.icon(item), size = 22.dp)
            Text(label, look.font(TextSize.BODY), Modifier.weight(1f), lines = 1)
            Box(
              Modifier.testTag("drag-$label").semantics {
                contentDescription = "Move $label"
                customActions = listOf(CustomAccessibilityAction("Up") { moved(item, -1) }, CustomAccessibilityAction("Down") { moved(item, 1) })
              }.pointerInput(item) {
                detectVerticalDragGestures(
                  onDragStart = {
                    haptics.hold()
                    pulled = 0f
                    dragged = item
                  },
                  onDragEnd = {
                    val rest = pulled
                    dragged = null
                    scope.launch {
                      slide.snapTo(rest)
                      slide.animateTo(0f, look.spring())
                    }
                  },
                  onDragCancel = { dragged = null },
                ) { touch, by ->
                  touch.consume()
                  pulled += by
                  val step = if (pulled > height / 2) 1 else if (pulled < -height / 2) -1 else 0
                  if (step != 0 && moved(item, step)) {
                    pulled -= step * height
                    haptics.step()
                  }
                }
              }.size(40.dp, 44.dp),
              Alignment.Center,
            ) { Symbol(R.drawable.ic_drag_indicator, tint = look.muted, size = 22.dp) }
          }
          if (index < items.lastIndex && !isDragged) Box(Modifier.align(Alignment.BottomStart).padding(start = 60.dp).fillMaxWidth().height(look.lineWidth).background(look.line))
        }
      }
    }
  }
}
