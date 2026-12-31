package com.l12.quicknote.sheets

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.l12.quicknote.R
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.tabular
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.haptics
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.tap

/** The sections of a settings page, one under the other. */
@Composable
fun Form(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
  Column(modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).navigationBarsPadding().padding(bottom = 32.dp), content = content)

class Rows {
  internal val all = mutableListOf<@Composable () -> Unit>()

  fun row(content: @Composable () -> Unit) {
    all += content
  }
}

/** Rows in a card, with a title over it and words under it. */
@Composable
fun Section(title: String? = null, footer: String? = null, rows: Rows.() -> Unit) {
  val look = LocalLook.current
  if (title != null) Text(title, look.font(TextSize.FOOTNOTE, color = look.muted), Modifier.padding(start = 16.dp, end = 16.dp, top = 22.dp, bottom = 7.dp).semantics { heading() })
  else Spacer(Modifier.height(18.dp))
  Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(look.cardCorner)).background(look.surface)) {
    Rows().apply(rows).all.forEachIndexed { index, row ->
      if (index > 0) Box(Modifier.padding(start = 16.dp).fillMaxWidth().height(look.lineWidth).background(look.line))
      row()
    }
  }
  if (footer != null) Text(footer, look.font(TextSize.FOOTNOTE, color = look.muted), Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp))
}

@Composable
fun FormRow(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) =
  Row(modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically, content)

/** A name and what it is. */
@Composable
fun ValueRow(name: String, value: String) {
  val look = LocalLook.current
  FormRow {
    Text(name, look.font(TextSize.BODY))
    androidx.compose.foundation.text.selection.SelectionContainer(Modifier.weight(1f)) {
      Text(value, look.font(TextSize.BODY, color = look.muted).copy(textAlign = androidx.compose.ui.text.style.TextAlign.End), Modifier.fillMaxWidth())
    }
  }
}

@Composable
fun ToggleRow(name: String, isOn: Boolean, detail: String = "", isEnabled: Boolean = true, change: (Boolean) -> Unit) {
  val look = LocalLook.current
  val haptics = haptics()
  FormRow(
    Modifier.toggleable(isOn, enabled = isEnabled, role = Role.Switch) {
      haptics.tap()
      change(it)
    },
  ) {
    Column(Modifier.weight(1f)) {
      Text(name, look.font(TextSize.BODY))
      if (detail.isNotEmpty()) Text(detail, look.font(TextSize.FOOTNOTE, color = look.muted))
    }
    Switch(isOn, isEnabled)
  }
}

@Composable
private fun Switch(isOn: Boolean, isEnabled: Boolean) {
  val look = LocalLook.current
  val at by animateFloatAsState(if (isOn) 1f else 0f, look.spring(), label = "switch")
  Box(
    Modifier.size(52.dp, 31.dp).graphicsLayer { alpha = if (isEnabled) 1f else 0.4f }
      .background(androidx.compose.ui.graphics.lerp(look.muted.copy(alpha = 0.35f), look.accent, at.coerceIn(0f, 1f)), CircleShape).padding(2.dp),
  ) { Box(Modifier.offset { androidx.compose.ui.unit.IntOffset((21.dp.toPx() * at).toInt(), 0) }.size(27.dp).shadow(2.dp, CircleShape).background(Color.White, CircleShape)) }
}

/** A choice that opens as a menu. */
@Composable
fun MenuRow(name: String, value: String, items: () -> List<MenuItem>) {
  val look = LocalLook.current
  val menus = LocalMenus.current
  val anchor = rememberAnchor()
  FormRow(Modifier.tap { menus.show(anchor.bounds, items = items) }) {
    Text(name, look.font(TextSize.BODY), Modifier.weight(1f))
    Row(anchor.modifier, Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
      Text(value, look.font(TextSize.BODY, color = look.muted), lines = 1)
      Symbol(R.drawable.ic_unfold_more, tint = look.muted, size = 18.dp)
    }
  }
}

fun <T> choices(all: List<T>, now: T, name: (T) -> String, icon: ((T) -> Int)? = null, choose: (T) -> Unit): List<MenuItem> =
  all.map { MenuItem.Action(name(it), icon?.invoke(it), isChecked = it == now) { choose(it) } }

/** Goes to another page. */
@Composable
fun LinkRow(
  name: String, @DrawableRes icon: Int? = null, tint: Color? = null, modifier: Modifier = Modifier, detail: String = "", trailing: @Composable () -> Unit = {},
  onTap: () -> Unit,
) {
  val look = LocalLook.current
  FormRow(modifier.pressable(scale = 1f, onTap = onTap)) {
    if (icon != null) Box(Modifier.size(31.dp).background(tint ?: look.accent, RoundedCornerShape(look.corner(9))), Alignment.Center) { Symbol(icon, tint = Color.White, size = 20.dp) }
    Text(name, look.font(TextSize.BODY), Modifier.weight(1f), lines = 1)
    if (detail.isNotEmpty()) Text(detail, look.font(TextSize.BODY, color = look.muted), lines = 1)
    trailing()
    Symbol(R.drawable.ic_chevron_right, tint = look.muted.copy(alpha = 0.7f), size = 20.dp)
  }
}

/** Something to do, written in the accent. */
@Composable
fun ButtonRow(
  name: String, @DrawableRes icon: Int? = null, modifier: Modifier = Modifier, isDestructive: Boolean = false, isEnabled: Boolean = true, isBusy: Boolean = false,
  onTap: () -> Unit,
) {
  val look = LocalLook.current
  val color = if (!isEnabled) look.muted else if (isDestructive) look.danger else look.accent
  FormRow(modifier.pressable(isEnabled, scale = 1f, onTap = onTap)) {
    if (icon != null) Symbol(icon, tint = color, size = 21.dp)
    Text(name, look.font(TextSize.BODY, color = color), Modifier.weight(1f))
    if (isBusy) Spinner()
  }
}

@Composable
fun FieldRow(
  value: String, placeholder: String, change: (String) -> Unit, modifier: Modifier = Modifier, name: String? = null, lines: IntRange = 1..1,
  style: TextStyle = LocalLook.current.font(TextSize.BODY), keyboard: KeyboardOptions = KeyboardOptions.Default, actions: KeyboardActions = KeyboardActions.Default,
  transformation: VisualTransformation = VisualTransformation.None, trailing: @Composable () -> Unit = {},
) = FormRow {
  if (name != null) Text(name, LocalLook.current.font(TextSize.BODY))
  Field(value, change, placeholder, modifier.weight(1f).semantics { contentDescription = name ?: placeholder }, style, lines, keyboard, actions, transformation)
  trailing()
}

/** A value picked by sliding. */
@Composable
fun SliderRow(name: String, value: Double, range: ClosedFloatingPointRange<Double>, step: Double, shown: String, change: (Double) -> Unit) {
  val look = LocalLook.current
  val changeNow by rememberUpdatedState(change)
  val haptics = haptics()
  val last = remember { doubleArrayOf(value) }
  last[0] = value
  val length = range.endInclusive - range.start
  fun set(at: Double) {
    val new = (Math.round((range.start + at * length) / step) * step).coerceIn(range)
    if (kotlin.math.abs(new - last[0]) < step / 2) return
    last[0] = new
    haptics.step()
    changeNow(new)
  }
  Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 12.dp, bottom = 6.dp)) {
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
      Text(name, look.font(TextSize.BODY))
      Text(shown, look.font(TextSize.BODY, color = look.muted).tabular)
    }
    val at = ((value - range.start) / length).toFloat().coerceIn(0f, 1f)
    Canvas(
      Modifier.testTag("slider-$name").fillMaxWidth().height(40.dp).semantics {
        contentDescription = name
        stateDescription = shown
        progressBarRangeInfo = ProgressBarRangeInfo(value.toFloat(), range.start.toFloat()..range.endInclusive.toFloat())
        setProgress { target ->
          set((target - range.start) / length)
          true
        }
      }.pointerInput(range, step) {
        val knob = 13.dp.toPx()
        fun place(x: Float) = ((x - knob) / (size.width - 2 * knob)).toDouble().coerceIn(0.0, 1.0)
        awaitEachGesture {
          val down = awaitFirstDown()
          // Sideways it slides; up and down is the list's.
          val start = awaitHorizontalTouchSlopOrCancellation(down.id) { touch, _ -> touch.consume() }
          if (start == null) {
            if (currentEvent.changes.all { !it.pressed && !it.isConsumed }) set(place(down.position.x))
            return@awaitEachGesture
          }
          set(place(start.position.x))
          horizontalDrag(start.id) {
            it.consume()
            set(place(it.position.x))
          }
        }
      },
    ) {
      val knob = 13.dp.toPx()
      val thick = 5.dp.toPx()
      val x = knob + at * (size.width - 2 * knob)
      val y = size.height / 2
      drawLine(look.muted.copy(alpha = 0.3f), Offset(thick, y), Offset(size.width - thick, y), thick, StrokeCap.Round)
      drawLine(look.accent, Offset(thick, y), Offset(x, y), thick, StrokeCap.Round)
      drawCircle(Color.Black.copy(alpha = 0.08f), knob + 2.dp.toPx(), Offset(x, y + 1.dp.toPx()))
      drawCircle(Color.Black.copy(alpha = 0.1f), knob + 0.75.dp.toPx(), Offset(x, y + 0.5.dp.toPx()))
      drawCircle(Color.White, knob, Offset(x, y))
    }
  }
}

/** Still working. */
@Composable
fun Spinner() = androidx.compose.material3.CircularProgressIndicator(Modifier.size(20.dp), LocalLook.current.muted, 2.dp)

/** A number that goes up and down by one. */
@Composable
fun StepperRow(name: String, value: Int, range: IntRange, change: (Int) -> Unit) {
  val look = LocalLook.current
  FormRow {
    Text("$name: $value", look.font(TextSize.BODY), Modifier.weight(1f))
    Row(Modifier.background(look.raised, CircleShape), verticalAlignment = Alignment.CenterVertically) {
      for (step in listOf(-1, 1)) {
        val isEnabled = value + step in range
        Box(Modifier.tap(isEnabled, if (step < 0) "Less" else "More") { change(value + step) }.size(46.dp, 34.dp), Alignment.Center) {
          Symbol(if (step < 0) R.drawable.ic_remove else R.drawable.ic_add, tint = if (isEnabled) look.text else look.muted.copy(alpha = 0.5f), size = 20.dp)
        }
        if (step < 0) Box(Modifier.size(1.dp, 18.dp).background(look.muted.copy(alpha = 0.4f)))
      }
    }
  }
}

/** One of a few, side by side. */
@Composable
fun <T> Segments(all: List<T>, now: T, name: (T) -> String, modifier: Modifier = Modifier, icon: ((T) -> Int)? = null, choose: (T) -> Unit) {
  val look = LocalLook.current
  Row(modifier.fillMaxWidth().background(look.raised, CircleShape).padding(3.dp)) {
    for (item in all) {
      val on by animateFloatAsState(if (item == now) 1f else 0f, look.soft(), label = "segment")
      Row(
        Modifier.weight(1f).semantics { selected = item == now }.tap { choose(item) }
          .background((if (look.isDark) look.muted.copy(alpha = 0.55f) else Color.White).let { it.copy(alpha = it.alpha * on) }, CircleShape).padding(vertical = 8.dp),
        Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
      ) {
        if (icon != null) Symbol(icon(item), size = 18.dp)
        Text(name(item), look.font(TextSize.SUBHEADLINE, if (item == now) androidx.compose.ui.text.font.FontWeight.SemiBold else androidx.compose.ui.text.font.FontWeight.Normal), lines = 1)
      }
    }
  }
}
