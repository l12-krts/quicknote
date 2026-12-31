package com.l12.quicknote.sheets

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import com.l12.quicknote.AppSheet
import com.l12.quicknote.LocalApp
import com.l12.quicknote.NotePage
import com.l12.quicknote.R
import com.l12.quicknote.ToastView
import com.l12.quicknote.look.LocalBackdrop
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.settings.ConflictsSheet
import com.l12.quicknote.settings.HeldDeletesSheet
import com.l12.quicknote.settings.SettingsView
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuLayer
import com.l12.quicknote.shared.Menus
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.statusBar
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Shows the sheet that's open: over everything, and pulled down to close. */
@Composable
fun SheetHost() {
  val app = LocalApp.current
  val look = LocalLook.current
  val scope = rememberCoroutineScope()
  val menus = remember { Menus() }
  // Stays while it's on its way out.
  var last by remember { mutableStateOf<AppSheet?>(null) }
  BoxWithConstraints(Modifier.fillMaxSize()) {
    val away = constraints.maxHeight.toFloat()
    val tall = with(LocalDensity.current) { (statusBar + 8.dp).toPx() }
    /** Where the sheet's upper edge is. */
    val top = remember(away) { Animatable(if (app.sheet == null) away else tall) }
    val motion: AnimationSpec<Float> = if (look.reducesMotion) tween(200) else spring(dampingRatio = 0.92f, stiffness = 380f)
    fun rest(sheet: AppSheet) = if (sheet is AppSheet.OfNote || sheet is AppSheet.HeldDeletes) maxOf(tall, away * 0.42f) else tall
    LaunchedEffect(app.sheet, away) {
      val sheet = app.sheet
      if (sheet != null) {
        val isSwap = last != null
        last = sheet
        if (!isSwap || top.value >= away) top.animateTo(rest(sheet), motion)
      } else if (last != null) {
        top.animateTo(away, if (look.reducesMotion) tween(200) else tween(260))
        last = null
      }
    }
    val sheet = last ?: return@BoxWithConstraints
    BackHandler(app.sheet != null) { app.sheet = null }

    fun stops(sheet: AppSheet) = listOfNotNull(tall, rest(sheet), if (sheet is AppSheet.Settings) away * 0.5f else null)

    fun settle(speed: Float) {
      scope.launch {
        val aim = top.value + speed * 0.12f
        val stop = (stops(sheet) + away).minBy { abs(it - aim) }
        if (stop == away) app.sheet = null else top.animateTo(stop, motion, speed)
      }
    }

    fun pull(by: Float): Float {
      val next = (top.value + by).coerceIn(tall, away)
      val moved = next - top.value
      if (moved != 0f) scope.launch { top.snapTo(next) }
      return moved
    }

    val scrolling = remember(sheet, away) {
      object : NestedScrollConnection {
        override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset =
          if (available.y < 0 && top.value > tall && source == NestedScrollSource.UserInput) Offset(0f, pull(available.y)) else Offset.Zero

        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
          if (available.y > 0 && source == NestedScrollSource.UserInput) Offset(0f, pull(available.y)) else Offset.Zero

        override suspend fun onPreFling(available: Velocity): Velocity {
          if (top.value in stops(sheet)) return Velocity.Zero
          settle(available.y)
          return available
        }
      }
    }
    Box(
      Modifier.fillMaxSize().graphicsLayer {
        // With the settings halfway down, what they change shows as it is.
        val from = if (sheet is AppSheet.Settings) away * 0.5f else away
        alpha = ((from - top.value) / (from * 0.6f)).coerceIn(0f, 1f)
      }.background(Color.Black.copy(alpha = if (look.isDark) 0.5f else 0.3f))
        .pointerInput(Unit) { detectTapGestures { app.sheet = null } },
    )
    Column(
      Modifier.align(Alignment.TopCenter).widthIn(max = 640.dp).fillMaxWidth()
        .layout { measurable, limits ->
          // As high as what's left under its edge, so its end can be reached.
          val height = (away - minOf(top.value, rest(sheet))).toInt().coerceAtLeast(0)
          val placed = measurable.measure(Constraints.fixed(limits.maxWidth, height))
          layout(limits.maxWidth, constraints.maxHeight) { placed.place(0, top.value.toInt()) }
        }
        .clip(RoundedCornerShape(topStart = look.corner(34), topEnd = look.corner(34))).background(look.background)
        .pointerInput(Unit) { detectTapGestures {} }
        .draggable(rememberDraggableState { pull(it) }, Orientation.Vertical, onDragStopped = { settle(it) })
        .nestedScroll(scrolling).imePadding(),
    ) {
      Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 7.dp).size(36.dp, 5.dp).background(look.muted.copy(alpha = 0.4f), CircleShape))
      CompositionLocalProvider(LocalMenus provides menus, LocalBackdrop provides null) { SheetContent(sheet) { app.sheet = null } }
    }
    CompositionLocalProvider(LocalBackdrop provides null) {
      ToastView()
      MenuLayer(menus)
    }
  }
}

@Composable
private fun SheetContent(sheet: AppSheet, close: () -> Unit) {
  when (sheet) {
    is AppSheet.Settings -> SettingsView(sheet.page, close)
    is AppSheet.Move -> MoveNoteSheet(sheet.noteID, close)
    is AppSheet.MoveFolder -> MoveFolderSheet(sheet.path, close)
    AppSheet.Conflicts -> ConflictsSheet(close)
    AppSheet.HeldDeletes -> HeldDeletesSheet(close)
    is AppSheet.Block -> BlockSheet(sheet.editor, sheet.edit, close)
    is AppSheet.OfNote -> when (sheet.page) {
      NotePage.OUTLINE -> OutlineSheet(sheet.editor, close)
      NotePage.LINKS -> LinksSheet(sheet.editor, close)
      NotePage.INFO -> InfoSheet(sheet.editor, close)
      NotePage.FORMAT -> FormatSheet(sheet.editor, close)
    }
  }
}

/** A sheet's title between its buttons. */
@Composable
fun SheetBar(title: String, @DrawableRes icon: Int = R.drawable.ic_close, label: String = "Close", close: () -> Unit, done: (@Composable () -> Unit)? = null) {
  val look = LocalLook.current
  Box(Modifier.fillMaxWidth().height(60.dp).padding(horizontal = 14.dp)) {
    RoundButton(icon, label, Modifier.align(Alignment.CenterStart), onTap = close)
    Text(title, look.font(TextSize.HEADLINE), Modifier.align(Alignment.Center).padding(horizontal = 56.dp).semantics { heading() }, lines = 1)
    Box(Modifier.align(Alignment.CenterEnd)) { done?.invoke() }
  }
}

@Composable
fun RoundButton(@DrawableRes icon: Int, label: String, modifier: Modifier = Modifier, isProminent: Boolean = false, isEnabled: Boolean = true, onTap: () -> Unit) {
  val look = LocalLook.current
  val fill = if (isProminent) look.accentFill else look.raised
  Box(
    modifier.pressable(isEnabled, label, scale = 0.92f, onTap = onTap).size(42.dp).background(if (isEnabled) fill else fill.copy(alpha = 0.4f), CircleShape), Alignment.Center,
  ) { Symbol(icon, tint = if (isProminent) Color.White else look.text, size = 22.dp) }
}
