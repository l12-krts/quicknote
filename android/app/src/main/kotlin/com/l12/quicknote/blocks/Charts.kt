package com.l12.quicknote.blocks

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import com.l12.quicknote.R
import com.l12.quicknote.core.GraphExpression
import com.l12.quicknote.core.PieChart
import com.l12.quicknote.core.numberText
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.tabular
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.tap
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.round

/** What an empty or unfinished block says. */
@Composable
fun BlockHint(icon: Int, text: String, onTap: (() -> Unit)? = null) {
  val look = LocalLook.current
  Row(
    (if (onTap == null) Modifier else Modifier.tap(onTap = onTap)).fillMaxWidth().background(look.card, RoundedCornerShape(look.corner(14))).padding(14.dp),
    Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
  ) {
    Symbol(icon, tint = look.muted, size = 20.dp)
    Text(text, look.font(TextSize.SUBHEADLINE, color = look.muted))
  }
}

@Composable
fun PieBlock(body: String, edit: (() -> Unit)? = null) {
  val look = LocalLook.current
  val slices = remember(body) { PieChart.parse(body).slices }
  if (slices.isEmpty()) return BlockHint(R.drawable.ic_pie_chart, "Pie chart: tap to add amounts", edit)
  Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(look.corner(16))).background(look.card).then(if (edit == null) Modifier else Modifier.tap(onTap = edit)).padding(16.dp)
      .clearAndSetSemantics { contentDescription = "Pie chart: " + slices.joinToString { "${it.label} ${it.percent}" } },
    Arrangement.spacedBy(20.dp), Alignment.CenterVertically,
  ) {
    Canvas(Modifier.size(128.dp)) {
      val ring = size.minDimension * 0.21f
      val gap = if (slices.size > 1) 1.6f else 0f
      var angle = -90f
      for (slice in slices) {
        val sweep = (slice.share * 360).toFloat()
        drawArc(
          look.chartColor(slice.id), angle + gap / 2, (sweep - gap).coerceAtLeast(0.6f), false, Offset(ring / 2, ring / 2), Size(size.width - ring, size.height - ring),
          style = Stroke(ring),
        )
        angle += sweep
      }
    }
    Column(Modifier.weight(1f), Arrangement.spacedBy(7.dp)) {
      for (slice in slices) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(9.dp).background(look.chartColor(slice.id), CircleShape))
        Text(slice.label, look.font(TextSize.SUBHEADLINE), Modifier.weight(1f), lines = 1)
        Text(slice.percent, look.font(TextSize.SUBHEADLINE, FontWeight.Medium, look.textSoft).tabular)
      }
    }
  }
}

/** The curves in pieces, and how high and low to show: a value near a pole doesn't flatten the rest. */
private class Plot(body: String) {
  val graphs = GraphExpression.all(body)
  val curves = graphs.flatMapIndexed { index, graph -> graph.curves().map { index to it } }
  val unread = GraphExpression.lines(body).filter { GraphExpression.parse(it) == null }
  val low: Double
  val high: Double

  init {
    val values = curves.flatMap { curve -> curve.second.map { it.y } }.sorted()
    var low = values.firstOrNull() ?: -1.0
    var high = values.lastOrNull() ?: 1.0
    if (values.size > 40) {
      val a = values[values.size / 20]
      val b = values[values.size - 1 - values.size / 20]
      val reach = maxOf(b - a, 1e-6)
      low = maxOf(low, a - reach * 0.5)
      high = minOf(high, b + reach * 0.5)
    }
    if (high - low < 1e-9) {
      low -= 1
      high += 1
    }
    val space = (high - low) * 0.08
    this.low = low - space
    this.high = high + space
  }

  /** Round numbers to put lines at. */
  val ticks: List<Double>
    get() {
      val rough = (high - low) / 4
      val power = 10.0.pow(floor(log10(rough)))
      val step = power * when (rough / power) {
        in 0.0..1.5 -> 1
        in 1.5..3.5 -> 2
        in 3.5..7.5 -> 5
        else -> 10
      }
      return generateSequence(kotlin.math.ceil(low / step) * step) { it + step }.takeWhile { it <= high }.map { round(it / step) * step }.toList()
    }
}

@Composable
fun GraphBlock(body: String, edit: (() -> Unit)? = null) {
  val look = LocalLook.current
  val plot = remember(body) { Plot(body) }
  if (plot.curves.isEmpty()) return BlockHint(R.drawable.ic_show_chart, "Graph: tap to write a function of x, like sin(x)", edit)
  var at by remember { mutableStateOf<Double?>(null) }
  val texts = rememberTextMeasurer()
  val small = look.font(TextSize.CAPTION2, color = look.muted)
  Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(look.corner(16))).background(look.card).padding(14.dp), Arrangement.spacedBy(10.dp),
  ) {
    FlowRow(
      (if (edit == null) Modifier else Modifier.tap(onTap = edit)).fillMaxWidth(), Arrangement.spacedBy(14.dp), Arrangement.spacedBy(4.dp),
    ) {
      plot.graphs.forEachIndexed { index, graph ->
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
          Box(Modifier.size(14.dp, 4.dp).background(look.chartColor(index), CircleShape))
          Text(graph.text, look.font(TextSize.FOOTNOTE).copy(fontFamily = FontFamily.Monospace))
          at?.let(graph::value)?.let { Text(numberText(round(it * 1000) / 1000), look.font(TextSize.FOOTNOTE, color = look.muted).tabular) }
        }
      }
    }
    Canvas(
      Modifier.fillMaxWidth().height(190.dp)
        .pointerInput(plot) {
          val label = 30.dp.toPx()
          fun show(x: Float) {
            at = (x / (size.width - label) * 20.0 - 10).coerceIn(-10.0, 10.0)
          }
          detectHorizontalDragGestures({ show(it.x) }, { at = null }, { at = null }) { change, _ ->
            change.consume()
            show(change.position.x)
          }
        }
        .clearAndSetSemantics { contentDescription = "Graph of " + plot.graphs.joinToString { it.text } },
    ) {
      val right = size.width - 30.dp.toPx()
      val bottom = size.height - 18.dp.toPx()
      val thin = 1.dp.toPx() * 0.7f
      fun x(value: Double) = ((value + 10) / 20 * right).toFloat()
      fun y(value: Double) = ((plot.high - value) / (plot.high - plot.low) * bottom).toFloat()
      val grid = look.line.copy(alpha = look.line.alpha * 0.6f)
      for (tick in listOf(-10.0, -5.0, 0.0, 5.0, 10.0)) {
        drawLine(if (tick == 0.0) look.muted.copy(alpha = 0.5f) else grid, Offset(x(tick), 0f), Offset(x(tick), bottom), thin)
        val text = texts.measure(numberText(tick), small)
        drawText(text, topLeft = Offset((x(tick) - text.size.width / 2).coerceIn(0f, right - text.size.width), bottom + 4.dp.toPx()))
      }
      for (tick in plot.ticks) {
        drawLine(if (tick == 0.0) look.muted.copy(alpha = 0.5f) else grid, Offset(0f, y(tick)), Offset(right, y(tick)), thin)
        val text = texts.measure(numberText(tick), small)
        drawText(text, topLeft = Offset(right + 5.dp.toPx(), (y(tick) - text.size.height / 2).coerceIn(0f, bottom - text.size.height)))
      }
      clipRect(right = right, bottom = bottom) {
        for ((color, points) in plot.curves) {
          val path = Path()
          points.forEachIndexed { index, point -> if (index == 0) path.moveTo(x(point.x), y(point.y)) else path.lineTo(x(point.x), y(point.y)) }
          drawPath(path, look.chartColor(color), style = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
      }
      at?.let { value ->
        drawLine(look.accent.copy(alpha = 0.6f), Offset(x(value), 0f), Offset(x(value), bottom), 1.dp.toPx())
        plot.graphs.forEachIndexed { index, graph ->
          graph.value(value)?.takeIf { it in plot.low..plot.high }?.let { drawCircle(look.chartColor(index), 4.5.dp.toPx(), Offset(x(value), y(it))) }
        }
      }
    }
    if (plot.unread.isNotEmpty()) Text("Can’t draw ${plot.unread.joinToString()}", look.font(TextSize.FOOTNOTE, color = look.danger))
  }
}
