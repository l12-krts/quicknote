package com.l12.quicknote.home

import kotlin.math.abs
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector2D
import androidx.compose.animation.core.TwoWayConverter
import androidx.compose.animation.core.exponentialDecay
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.LocalIsFront
import com.l12.quicknote.R
import com.l12.quicknote.back
import com.l12.quicknote.core.Note
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.open
import com.l12.quicknote.shared.EdgeFade
import com.l12.quicknote.shared.GlassButton
import com.l12.quicknote.shared.GlassScreen
import com.l12.quicknote.shared.Nothing
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.barHeight
import com.l12.quicknote.shared.statusBar
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.coroutines.launch

/** The notes and the links between them, as a map that settles by itself. `noteID`: the one in the middle; none for all of them. */
@Composable
fun GraphScreen(noteID: String?) {
  val app = LocalApp.current
  val look = LocalLook.current
  val scope = rememberCoroutineScope()
  val map = remember { GraphMap() }
  val text = rememberTextMeasurer(256)
  var zoom by remember { mutableFloatStateOf(1f) }
  val pan = remember { Animatable(Offset.Zero, TwoWayConverter({ offset: Offset -> AnimationVector2D(offset.x, offset.y) }, { Offset(it.v1, it.v2) })) }
  var frame by remember { mutableIntStateOf(0) }
  var isStill by remember { mutableStateOf(true) }
  var isReady by remember { mutableStateOf(false) }
  val isFront = LocalIsFront.current
  val dots = LocalDensity.current.density
  var screen by remember { mutableStateOf(IntSize.Zero) }

  LaunchedEffect(app.store, app.version) {
    val store = app.store ?: return@LaunchedEffect
    store.updateIndex()
    map.show(store.list, app.index.outgoing, noteID)
    if (look.reducesMotion) map.settle()
    isReady = true
    isStill = map.isStill
    frame++
  }
  LaunchedEffect(isStill, isFront) {
    var last = 0L
    while (!isStill && isFront) withFrameMillis { now ->
      // In steps of the same size on any screen.
      val steps = if (last == 0L) 1 else ((now - last) * 60 / 1000f).roundToInt().coerceIn(0, 3)
      if (steps > 0 || last == 0L) {
        repeat(steps) { map.move() }
        last = now
        frame++
        isStill = map.isStill
      }
    }
  }

  GlassScreen(
    follows = { frame },
    bars = {
      EdgeFade(isTop = true, statusBar + barHeight)
      Row(
        Modifier.align(Alignment.TopCenter).fillMaxWidth().statusBarsPadding().height(barHeight).padding(horizontal = 16.dp), Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
      ) {
        GlassButton(R.drawable.ic_chevron_left, "Back") { app.back() }
        Box(Modifier.weight(1f), Alignment.Center) { Text(noteID?.let { app.note(it)?.title } ?: "Graph", look.font(TextSize.HEADLINE), lines = 1) }
        GlassButton(R.drawable.ic_center_focus_strong, "Show all") {
          // All of them between the bars, and none larger than twice.
          val from = zoom
          val to = map.fit((screen.width / dots - 90).coerceAtLeast(100f), (screen.height / dots - 260).coerceAtLeast(100f)).coerceIn(0.15f, 2f)
          scope.launch { Animatable(0f).animateTo(1f, look.spring()) { zoom = from + (to - from) * value } }
          scope.launch { pan.animateTo(Offset.Zero, look.spring()) }
        }
      }
    },
  ) {
    Canvas(
      Modifier.fillMaxSize().onSizeChanged { screen = it }.testTag("graph").semantics { contentDescription = "Graph of ${frame.let { map.nodes.size }} notes" }.pointerInput(Unit) {
        fun point(place: Offset): Offset = (place - Offset(size.width / 2f, size.height / 2f) - pan.value) / (zoom * density)
        awaitEachGesture {
          val down = awaitFirstDown()
          scope.launch { pan.stop() }
          val grabbed = map.node(point(down.position), 24 / zoom)
          val speed = VelocityTracker()
          var moved = 0f
          var isPinched = false
          while (true) {
            val event = awaitPointerEvent()
            val fingers = event.changes.count { it.pressed }
            if (fingers > 1) {
              isPinched = true
              map.release()
              val by = event.calculateZoom()
              val at = event.calculateCentroid(useCurrent = false) - Offset(size.width / 2f, size.height / 2f)
              val new = (zoom * by).coerceIn(0.15f, 5f)
              val next = at - (at - pan.value) * (new / zoom) + event.calculatePan()
              zoom = new
              scope.launch { pan.snapTo(next) }
            } else if (fingers == 1) {
              val change = event.changes.first { it.pressed }
              speed.addPosition(change.uptimeMillis, change.position)
              moved = maxOf(moved, (change.position - down.position).getDistance())
              if (!isPinched && moved > viewConfiguration.touchSlop) {
                if (grabbed != null) {
                  map.hold(grabbed, point(change.position))
                  isStill = false
                } else {
                  val next = pan.value + event.calculatePan()
                  scope.launch { pan.snapTo(next) }
                }
              }
            }
            event.changes.forEach { if (it.positionChanged()) it.consume() }
            if (event.changes.all { it.changedToUp() || !it.pressed }) break
          }
          map.release()
          if (moved <= viewConfiguration.touchSlop && !isPinched) {
            map.node(point(down.position), 26 / zoom)?.let { app.open(map.nodes[it].id) }
          } else if (grabbed == null && !isPinched && !look.reducesMotion) {
            // It glides on a little.
            val velocity = speed.calculateVelocity()
            scope.launch { pan.animateDecay(Offset(velocity.x, velocity.y), exponentialDecay(2.2f)) }
          }
        }
      },
    ) {
      frame
      val center = Offset(size.width / 2, size.height / 2) + pan.value
      fun place(node: GraphMap.Node) = center + Offset(node.x, node.y) * (zoom * density)
      for (edge in map.edges) drawLine(look.muted.copy(alpha = 0.35f), place(map.nodes[edge.a]), place(map.nodes[edge.b]), 1.dp.toPx())
      val showsNames = if (map.nodes.size < 60) zoom > 0.5f else zoom > 1.1f
      val margin = 60.dp.toPx()
      val style = look.font(TextSize.CAPTION2, color = look.textSoft)
      for (node in map.nodes) {
        val at = place(node)
        if (at.x < -margin || at.y < -margin || at.x > size.width + margin || at.y > size.height + margin) continue
        val isCenter = node.id == noteID
        val radius = (4 + minOf(10f, sqrt(node.links.toFloat()) * 2.2f)) * zoom.coerceIn(0.6f, 1.4f) * density
        drawCircle(if (isCenter || node.links > 0) look.accent.copy(alpha = if (isCenter) 1f else 0.8f) else look.muted, radius, at)
        if (isCenter) drawCircle(look.accent.copy(alpha = 0.25f), radius + 2.5.dp.toPx(), at, style = Stroke(5.dp.toPx()))
        if (showsNames || isCenter) {
          val name = text.measure(node.title, style, TextOverflow.Ellipsis, maxLines = 1, constraints = Constraints(maxWidth = 160.dp.roundToPx()))
          drawText(name, topLeft = Offset(at.x - name.size.width / 2f, at.y + radius + 4.dp.toPx()))
        }
      }
    }
    if (isReady && map.nodes.size < 2) Nothing(R.drawable.ic_hub, "No Links Yet", "Type [[ in a note to link it to another.", Modifier.align(Alignment.Center))
  }
}

/** Where the graph's notes are: linked ones pull each other close, all others push apart. */
class GraphMap {
  class Node(val id: String, var title: String, var x: Float, var y: Float) {
    var links = 0
    var dx = 0f
    var dy = 0f
  }

  data class Edge(val a: Int, val b: Int)

  var nodes: List<Node> = emptyList()
    private set
  var edges: List<Edge> = emptyList()
    private set
  private var heat = 0f
  private var held: Pair<Int, Offset>? = null

  val isStill get() = nodes.isEmpty() || heat <= 0.01f && held == null

  fun show(all: List<Note>, links: Map<String, Set<String>>, center: String?) {
    val notes = if (center == null) all else near(center, links).let { wanted -> all.filter { it.id in wanted } }
    val before = nodes.associateBy { it.id }
    val made = notes.mapIndexed { number, note ->
      // A spiral, so the first frame already has room for each.
      val turn = number * 2.4f
      val reach = 14 * sqrt(number + 1f)
      Node(note.id, note.title, before[note.id]?.x ?: (cos(turn) * reach), before[note.id]?.y ?: (sin(turn) * reach))
    }
    val index = made.withIndex().associate { it.value.id to it.index }
    val seen = HashSet<Pair<Int, Int>>()
    val joined = buildList {
      for ((from, targets) in links) for (target in targets) {
        val a = index[from] ?: continue
        val b = index[target] ?: continue
        if (a == b || !seen.add(minOf(a, b) to maxOf(a, b))) continue
        add(Edge(minOf(a, b), maxOf(a, b)))
        made[a].links++
        made[b].links++
      }
    }
    if (made.map { it.id } == nodes.map { it.id } && joined.toSet() == edges.toSet()) {
      made.forEachIndexed { number, node -> nodes[number].title = node.title }
      return
    }
    // The numbers mean other notes now.
    held = null
    nodes = made
    edges = joined
    heat = maxOf(heat, if (before.isEmpty()) 1f else 0.4f)
  }

  /** The note, its neighbors, and theirs. */
  private fun near(center: String, links: Map<String, Set<String>>): Set<String> {
    var near = setOf(center)
    repeat(2) {
      if (near.size > 60) return near
      val next = near.toMutableSet()
      for ((from, to) in links) {
        if (from in near) next += to
        if (to.any { it in near }) next += from
      }
      near = next
    }
    return near
  }

  fun hold(node: Int, place: Offset) {
    held = node to place
    heat = maxOf(heat, 0.35f)
  }

  fun release() {
    held = null
  }

  fun settle() {
    while (heat > 0.01f) move()
  }

  /** How much larger the map can be drawn in a place of this size, from its middle. */
  fun fit(width: Float, height: Float): Float {
    val x = nodes.maxOfOrNull { abs(it.x) } ?: 0f
    val y = nodes.maxOfOrNull { abs(it.y) } ?: 0f
    return minOf(width / 2 / maxOf(x, 1f), height / 2 / maxOf(y, 1f))
  }

  fun node(place: Offset, reach: Float): Int? =
    nodes.indices.map { it to hypot(nodes[it].x - place.x, nodes[it].y - place.y) }.filter { it.second < reach }.minByOrNull { it.second }?.first

  fun move() {
    if (nodes.isEmpty()) return
    val reach = 170f
    // Only notes in cells next to each other push: far ones hardly would.
    fun cell(at: Float) = floor(at / reach).toInt()
    val cells = nodes.indices.groupBy { cell(nodes[it].x) to cell(nodes[it].y) }
    nodes.forEachIndexed { index, node ->
      var pushX = -node.x * 0.012f
      var pushY = -node.y * 0.012f
      for (dx in -1..1) for (dy in -1..1) for (other in cells[cell(node.x) + dx to cell(node.y) + dy].orEmpty()) {
        if (other == index) continue
        var x = node.x - nodes[other].x
        var y = node.y - nodes[other].y
        var distance = hypot(x, y)
        if (distance < 0.5f) {
          x = index % 7 - 3f
          y = index % 5 - 2f
          distance = 3f
        }
        if (distance >= reach) continue
        val strength = 420 / (distance * distance) + (1 - distance / reach) * 0.35f
        pushX += x / distance * strength
        pushY += y / distance * strength
      }
      node.dx += pushX * heat
      node.dy += pushY * heat
    }
    for (edge in edges) {
      val (a, b) = nodes[edge.a] to nodes[edge.b]
      val (x, y) = (b.x - a.x) to (b.y - a.y)
      val distance = maxOf(1f, hypot(x, y))
      val pull = (distance - 78) * 0.055f * heat / maxOf(1f, sqrt(minOf(a.links, b.links).toFloat()))
      a.dx += x / distance * pull
      a.dy += y / distance * pull
      b.dx -= x / distance * pull
      b.dy -= y / distance * pull
    }
    for (node in nodes) {
      node.dx *= 0.82f
      node.dy *= 0.82f
      node.x += node.dx
      node.y += node.dy
    }
    held?.let { (index, place) ->
      nodes.getOrNull(index)?.apply {
        x = place.x
        y = place.y
        dx = 0f
        dy = 0f
      }
    }
    heat *= 0.988f
  }
}
