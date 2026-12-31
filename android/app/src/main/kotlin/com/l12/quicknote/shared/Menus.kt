package com.l12.quicknote.shared

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.l12.quicknote.R
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.glass
import kotlin.math.roundToInt

/** What a menu holds. */
sealed interface MenuItem {
  class Action(
    val label: String, @DrawableRes val icon: Int? = null, val isDestructive: Boolean = false, val isChecked: Boolean? = null, val isEnabled: Boolean = true,
    val run: () -> Unit,
  ) : MenuItem

  /** Opens in place. */
  class Submenu(val label: String, @DrawableRes val icon: Int? = null, val detail: String = "", val items: () -> List<MenuItem>) : MenuItem
  class Title(val text: String) : MenuItem
  data object Divider : MenuItem
}

/** One of several, as a menu inside a menu. */
fun <T> choice(label: String, all: List<T>, now: T, name: (T) -> String, icon: Int? = null, choose: (T) -> Unit) =
  MenuItem.Submenu(label, icon, name(now)) { all.map { MenuItem.Action(name(it), isChecked = it == now) { choose(it) } } }

/** The menu that's open in a window, if any. */
@Stable
class Menus {
  class Open(val anchor: Rect, val preview: (@Composable () -> Unit)?, val items: () -> List<MenuItem>)

  var open by mutableStateOf<Open?>(null)
    private set

  fun show(anchor: Rect, preview: (@Composable () -> Unit)? = null, items: () -> List<MenuItem>) {
    open = Open(anchor, preview, items)
  }

  fun close() {
    open = null
  }
}

val LocalMenus = compositionLocalOf { Menus() }

/** Remembers where a view is, for the menu that opens from it. */
class Anchor {
  private var coordinates: LayoutCoordinates? = null
  val modifier = Modifier.onGloballyPositioned { coordinates = it }
  val bounds: Rect get() = coordinates?.takeIf { it.isAttached }?.boundsInRoot() ?: Rect.Zero
}

@Composable
fun rememberAnchor() = remember { Anchor() }

/** Over everything else in its window: the menu, and the row it's for. */
@Composable
fun MenuLayer(menus: Menus) {
  var last by remember { mutableStateOf<Menus.Open?>(null) }
  val shown = remember { Animatable(0f) }
  val look = LocalLook.current
  LaunchedEffect(menus.open) {
    val open = menus.open
    if (open != null) {
      if (last !== open) shown.snapTo(0f)
      last = open
      shown.animateTo(1f, if (look.reducesMotion) tween(150) else spring(dampingRatio = 0.78f, stiffness = 520f))
    } else if (last != null) {
      shown.animateTo(0f, tween(140))
      last = null
    }
  }
  BackHandler(menus.open != null) { menus.close() }
  val open = last ?: return
  val insets = WindowInsets.safeDrawing
  Box(
    Modifier.fillMaxSize()
      .graphicsLayer { alpha = shown.value.coerceIn(0f, 1f) }
      .background(if (open.preview == null) Color.Black.copy(alpha = if (look.isDark) 0.18f else 0.06f) else Color.Black.copy(alpha = if (look.isDark) 0.55f else 0.28f))
      .pointerInput(open) { detectTapGestures { menus.close() } },
  )
  val isRight = remember(open) { mutableStateOf(false) }
  val isAbove = remember(open) { mutableStateOf(false) }
  Layout({
    if (open.preview != null) Box(
      Modifier.layoutId("preview").graphicsLayer {
        val by = if (look.reducesMotion) 1f else 0.85f + 0.15f * shown.value
        scaleX = by
        scaleY = by
        alpha = shown.value.coerceIn(0f, 1f)
      }.clip(RoundedCornerShape(look.corner(26))),
    ) { open.preview.invoke() }
    Box(
      Modifier.layoutId("menu").graphicsLayer {
        transformOrigin = TransformOrigin(if (isRight.value) 1f else 0f, if (isAbove.value) 1f else 0f)
        val by = if (look.reducesMotion) 1f else 0.5f + 0.5f * shown.value
        scaleX = by
        scaleY = by
        alpha = (shown.value * 1.4f).coerceIn(0f, 1f)
      },
    ) { MenuList(open.items) { menus.close() } }
  }, Modifier.fillMaxSize()) { measurables, constraints ->
    val gap = 8.dp.roundToPx()
    val side = 12.dp.roundToPx()
    val top = insets.getTop(this) + side
    val bottom = constraints.maxHeight - insets.getBottom(this) - side
    val loose = Constraints(maxWidth = constraints.maxWidth - 2 * side, maxHeight = (bottom - top).coerceAtLeast(0))
    val menu = measurables.first { it.layoutId == "menu" }.measure(loose)
    val preview = measurables.firstOrNull { it.layoutId == "preview" }
      ?.measure(loose.copy(maxHeight = (bottom - top - menu.height - gap).coerceIn(0, 420.dp.roundToPx())))
    layout(constraints.maxWidth, constraints.maxHeight) {
      val anchor = open.anchor
      isRight.value = anchor.center.x > constraints.maxWidth / 2
      if (preview != null) {
        val y = (anchor.top.roundToInt() - 40.dp.roundToPx()).coerceIn(top, (bottom - preview.height - gap - menu.height).coerceAtLeast(top))
        val x = (constraints.maxWidth - preview.width) / 2
        preview.place(x, y)
        isAbove.value = false
        menu.place(x.coerceAtLeast(side), y + preview.height + gap)
      } else {
        val x = if (isRight.value) anchor.right.roundToInt() - menu.width else anchor.left.roundToInt()
        val below = anchor.bottom.roundToInt() + gap
        isAbove.value = below + menu.height > bottom && anchor.top - gap - menu.height >= top
        val y = if (isAbove.value) anchor.top.roundToInt() - gap - menu.height else below.coerceAtMost((bottom - menu.height).coerceAtLeast(top))
        menu.place(x.coerceIn(side, (constraints.maxWidth - side - menu.width).coerceAtLeast(side)), y)
      }
    }
  }
}

@Composable
private fun MenuList(items: () -> List<MenuItem>, close: () -> Unit) {
  val look = LocalLook.current
  // The label, not the item: items are made anew with every change.
  var submenu by remember { mutableStateOf<String?>(null) }
  val all = items()
  val inside = all.filterIsInstance<MenuItem.Submenu>().firstOrNull { it.label == submenu }
  Column(
    Modifier.width(260.dp).glass(RoundedCornerShape(look.corner(26))).pointerInput(Unit) { detectTapGestures {} }
      .heightIn(max = 520.dp).verticalScroll(rememberScrollState()).padding(vertical = 8.dp),
  ) {
    if (inside != null) {
      MenuRow(inside.label, null, look.muted, leading = R.drawable.ic_chevron_left) { submenu = null }
      Line()
    }
    val shown = inside?.items?.invoke() ?: all
    val hasChecks = shown.any { it is MenuItem.Action && it.isChecked != null }
    for (item in shown) when (item) {
      is MenuItem.Divider -> Line()
      is MenuItem.Title -> Text(item.text, look.font(TextSize.FOOTNOTE, color = look.muted), Modifier.padding(horizontal = 18.dp, vertical = 7.dp))
      is MenuItem.Submenu -> MenuRow(item.label, item.icon, look.text, detail = item.detail, trailing = R.drawable.ic_chevron_right, indents = hasChecks) { submenu = item.label }
      is MenuItem.Action -> MenuRow(
        item.label, item.icon, if (item.isDestructive) look.danger else look.text, leading = if (item.isChecked == true) R.drawable.ic_check else null,
        indents = hasChecks, isEnabled = item.isEnabled,
      ) {
        item.run()
        if (item.isChecked == null || inside == null) close()
      }
    }
  }
}

@Composable
private fun Line() {
  val look = LocalLook.current
  Box(Modifier.padding(horizontal = 18.dp, vertical = 6.dp).fillMaxWidth().height(look.lineWidth.coerceAtLeast(0.5.dp)).background(look.muted.copy(alpha = 0.3f)))
}

@Composable
private fun MenuRow(
  text: String, icon: Int?, color: Color, detail: String = "", leading: Int? = null, trailing: Int? = null, indents: Boolean = false, isEnabled: Boolean = true,
  onTap: () -> Unit,
) {
  val look = LocalLook.current
  Row(
    Modifier.fillMaxWidth().pressable(isEnabled, onTap = onTap).semantics(mergeDescendants = true) { if (leading == R.drawable.ic_check) contentDescription = "$text, selected" }
      .padding(horizontal = 18.dp, vertical = 11.dp).graphicsLayer { alpha = if (isEnabled) 1f else 0.4f },
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
  ) {
    if (leading != null) Symbol(leading, tint = color, size = 19.dp) else if (indents) Box(Modifier.width(19.dp))
    if (icon != null) Symbol(icon, tint = color, size = 21.dp)
    Text(text, look.font(TextSize.CALLOUT, color = color), Modifier.weight(1f), lines = 1)
    if (detail.isNotEmpty()) Text(detail, look.font(TextSize.SUBHEADLINE, color = look.muted), lines = 1)
    if (trailing != null) Symbol(trailing, tint = look.muted, size = 18.dp)
  }
}
