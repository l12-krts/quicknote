package com.l12.quicknote

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import com.l12.quicknote.home.FolderView
import com.l12.quicknote.home.GraphScreen
import com.l12.quicknote.home.HomeView
import com.l12.quicknote.home.TagView
import com.l12.quicknote.home.TasksView
import com.l12.quicknote.home.TrashView
import com.l12.quicknote.look.LocalBackdrop
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.backdrop
import com.l12.quicknote.look.rememberBackdrop
import com.l12.quicknote.note.NoteScreen
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuLayer
import com.l12.quicknote.shared.Menus
import com.l12.quicknote.shared.barHeight
import com.l12.quicknote.shared.statusBar
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/** Where the rows are that a note can open out of. */
class ZoomSources {
  private val places = HashMap<String, LayoutCoordinates>()

  fun put(id: String, place: LayoutCoordinates) {
    places[id] = place
  }

  fun bounds(id: String?, root: LayoutCoordinates?): Rect? {
    val place = places[id]?.takeIf { it.isAttached } ?: return null
    if (root == null || !root.isAttached) return null
    return root.localBoundingBoxOf(place, clipBounds = false).takeIf { it.width > 0 && it.height > 0 }
  }
}

val LocalZoomSources = compositionLocalOf { ZoomSources() }

/** A note opened with this source grows out of this view. */
@Composable
fun Modifier.zoomSource(id: String): Modifier {
  val sources = LocalZoomSources.current
  return onGloballyPositioned { sources.put(id, it) }
}

/** An open screen. */
@Stable
class Entry(route: Route) {
  var route by mutableStateOf(route)
  /** 1 when it fills the screen. */
  val shown = Animatable(0f)
  var isLeaving by mutableStateOf(false)
  /** Where it came out of, looked up again when it goes. */
  var source: Rect? = null
}

/** Whether the screen is the one in front, with nothing moving. */
val LocalIsFront = compositionLocalOf { true }

/** The screen something is on; none for the first one. */
val LocalEntry = compositionLocalOf<Entry?> { null }

/** The list and the screens opened from it. */
@Composable
fun MainView() {
  val app = LocalApp.current
  val look = LocalLook.current
  val menus = remember { Menus() }
  val zoom = remember { ZoomSources() }
  val backdrop = rememberBackdrop()
  val scope = rememberCoroutineScope()
  val stack = remember { mutableStateListOf<Entry>() }
  var root by remember { mutableStateOf<LayoutCoordinates?>(null) }
  val motion: AnimationSpec<Float> = if (look.reducesMotion) tween(220) else spring(dampingRatio = 0.9f, stiffness = 330f)

  // The stack follows the app's path, and what goes is seen going.
  LaunchedEffect(app.path) {
    val path = app.path
    val open = stack.filter { !it.isLeaving }
    var same = 0
    while (same < open.size && same < path.size && open[same].route == path[same]) same++
    if (same < open.size && open.size == path.size && open[same].route is Route.Folder && path[same] is Route.Folder) {
      open.forEachIndexed { index, entry -> entry.route = path[index] }
      return@LaunchedEffect
    }
    val gone = open.drop(same)
    val new = path.drop(same)
    gone.dropLast(1).forEach { stack.remove(it) }
    gone.lastOrNull()?.let { entry ->
      if (new.isNotEmpty()) stack.remove(entry)
      else {
        entry.isLeaving = true
        entry.source = zoom.bounds(entry.route.source, root)
        scope.launch {
          entry.shown.animateTo(0f, motion)
          stack.remove(entry)
        }
      }
    }
    new.forEachIndexed { index, route ->
      val entry = Entry(route)
      stack += entry
      if (index < new.size - 1) entry.shown.snapTo(1f)
      else {
        entry.source = zoom.bounds(route.source, root)
        scope.launch { entry.shown.animateTo(1f, motion) }
      }
    }
  }

  PredictiveBackHandler(app.path.isNotEmpty() && menus.open == null) { events ->
    val entry = stack.lastOrNull { !it.isLeaving }
    try {
      events.collect { event -> if (!look.reducesMotion) entry?.shown?.snapTo(1 - 0.35f * event.progress) }
      app.back()
    } catch (error: CancellationException) {
      scope.launch { entry?.shown?.animateTo(1f, motion) }
      throw error
    }
  }

  CompositionLocalProvider(LocalMenus provides menus, LocalZoomSources provides zoom, LocalBackdrop provides backdrop) {
    Box(Modifier.fillMaxSize().onGloballyPositioned { root = it }) {
      Box(Modifier.fillMaxSize().backdrop(backdrop).background(look.background)) {
        Layer(null, stack.firstOrNull()) { HomeView() }
        stack.forEachIndexed { index, entry ->
          key(entry) { Layer(entry, stack.getOrNull(index + 1)) { Destination(entry.route) } }
        }
      }
      ToastView()
      MenuLayer(menus)
    }
  }
}

@Composable
private fun Destination(route: Route) {
  when (route) {
    is Route.Note -> NoteScreen(route.id, route.isNew)
    is Route.Folder -> FolderView(route.path)
    is Route.Tag -> TagView(route.name)
    Route.Tasks -> TasksView()
    Route.Trash -> TrashView()
    Route.Graph -> GraphScreen(null)
    is Route.LocalGraph -> GraphScreen(route.noteID)
  }
}

/**
 * One screen of the stack: it grows out of its row, or slides in from the side,
 * and gives way a little to the one over it.
 */
@Composable
private fun Layer(entry: Entry?, over: Entry?, content: @Composable BoxScope.() -> Unit) {
  val look = LocalLook.current
  val isStill = look.reducesMotion
  val isCovered = over != null && !over.isLeaving && over.shown.value >= 1f
  val roundest = with(LocalDensity.current) { 34.dp.toPx() }
  val card = with(LocalDensity.current) { look.cardCorner.toPx() }
  val own = if (entry == null) Modifier else Modifier.graphicsLayer {
    val shown = entry.shown.value.coerceIn(0f, 1.05f)
    val source = entry.source
    transformOrigin = TransformOrigin(0f, 0f)
    if (shown >= 1f) return@graphicsLayer
    if (isStill) {
      alpha = shown
    } else if (source != null) {
      // Its width follows the row's, its height only as far as it's cut off.
      val at = lerp(source, Rect(0f, 0f, size.width, size.height), shown)
      val by = at.width / size.width
      scaleX = by
      scaleY = by
      translationX = at.left
      translationY = at.top
      alpha = (shown * 5f).coerceIn(0f, 1f)
      clip = true
      val corner = (card + (roundest - card) * shown) / by
      shape = GenericShape { size, _ -> addRoundRect(RoundRect(0f, 0f, size.width, at.height / by, CornerRadius(corner))) }
    } else if (entry.route is Route.Note) {
      // Its row isn't on the screen anymore.
      scaleX = 0.8f + 0.2f * shown
      scaleY = scaleX
      translationX = size.width * (1 - scaleX) / 2
      translationY = size.height * (1 - scaleY) / 2
      alpha = shown
    } else {
      translationX = size.width * (1 - shown)
      shadowElevation = 12.dp.toPx()
    }
  }
  // A screen that's on its way, or under one that's coming, takes no touches:
  // they are meant for what was there before. Only the way back stays open.
  val covering by rememberUpdatedState(over)
  fun takesTouches(): Boolean =
    covering.let { it == null || it.isLeaving } && (entry == null || !entry.isLeaving && !(entry.shown.isRunning && entry.shown.value < 0.95f))
  val back = with(LocalDensity.current) { Offset(76.dp.toPx(), (statusBar + barHeight).toPx()) }
  Box(
    Modifier.fillMaxSize()
      .graphicsLayer {
        val by = over?.shown?.value?.coerceIn(0f, 1f) ?: 0f
        if (!isStill && over != null && over.source == null && over.route !is Route.Note) translationX = -0.25f * size.width * by
      }
      .then(own)
      .drawWithContent {
        // What nobody sees isn't drawn.
        if (isCovered) return@drawWithContent
        drawContent()
        val by = over?.shown?.value?.coerceIn(0f, 1f) ?: 0f
        if (by > 0 && !isStill) drawRect(Color.Black.copy(alpha = (if (look.isDark) 0.45f else 0.16f) * by))
      }
      .then(if (isCovered) Modifier.clearAndSetSemantics {} else Modifier)
      .pointerInput(back) {
        awaitPointerEventScope {
          while (true) for (change in awaitPointerEvent(PointerEventPass.Initial).changes) {
            if (!takesTouches() && (entry == null || change.position.x > back.x || change.position.y > back.y)) change.consume()
          }
        }
      }
      .then(if (entry == null) Modifier else Modifier.pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } }),
  ) { CompositionLocalProvider(LocalIsFront provides (over == null || over.isLeaving), LocalEntry provides entry) { content() } }
}
