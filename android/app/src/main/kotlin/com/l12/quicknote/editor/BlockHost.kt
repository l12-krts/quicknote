package com.l12.quicknote.editor

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.FrameLayout
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.ComposeView
import com.l12.quicknote.R
import com.l12.quicknote.blocks.EmbedBlock
import com.l12.quicknote.blocks.FileBlock
import com.l12.quicknote.blocks.GraphBlock
import com.l12.quicknote.blocks.MathBlock
import com.l12.quicknote.blocks.NoteEmbedBlock
import com.l12.quicknote.blocks.PieBlock
import com.l12.quicknote.blocks.SpoilerBlock
import com.l12.quicknote.blocks.TableBlock
import com.l12.quicknote.core.MarkdownText.Block
import com.l12.quicknote.core.MarkdownText.BlockKind
import com.l12.quicknote.core.Theme
import com.l12.quicknote.shared.MenuItem
import kotlin.math.abs

/** The view of a block, over the lines it comes from. */
@SuppressLint("ViewConstructor")
class BlockHost(private val editor: Editor) : FrameLayout(editor.context) {
  private var kind by mutableStateOf<BlockKind?>(null)
  private var text by mutableStateOf("")
  /** An open spoiler, a loaded page. */
  private var isOpen by mutableStateOf(false)
  var table: TableSession? = null
    private set
  var contentHeight = (44 * editor.styler.dp).toInt()

  /** A first press of the delete key picks a block, the second takes it. */
  var isPicked = false
    set(value) {
      field = value
      invalidate()
    }

  private val border = Paint(Paint.ANTI_ALIAS_FLAG).also { it.style = Paint.Style.STROKE }
  private val content = ComposeView(editor.context).also {
    it.setParentCompositionContext(editor.parent)
    it.setContent { Content() }
  }

  init {
    addView(content)
    setWillNotDraw(false)
  }

  fun show(block: Block, body: String, source: String) {
    if (block.kind is BlockKind.Embed && body != text) isOpen = false
    kind = block.kind
    text = body
    if (block.kind == BlockKind.Table) table?.show(source) ?: run { table = TableSession(editor, this, source) }
  }

  @androidx.compose.runtime.Composable
  private fun Content() {
    val edit = { editor.edit(editor.index(this)) }
    when (val kind = kind) {
      BlockKind.Table -> table?.let { TableBlock(it) }
      BlockKind.Math -> MathBlock(text, edit)
      BlockKind.Pie -> PieBlock(text, edit)
      BlockKind.Graph -> GraphBlock(text, edit)
      BlockKind.Embed -> EmbedBlock(text, isOpen, edit) { isOpen = true }
      is BlockKind.Spoiler -> SpoilerBlock(kind.title, text, editor.note, isOpen, edit) { isOpen = !isOpen }
      is BlockKind.File -> FileBlock(kind.destination, kind.name, kind.width, editor.note, isLoaded = isOpen) { isOpen = true }
      is BlockKind.Note -> NoteEmbedBlock(kind.target)
      else -> {}
    }
  }

  fun dispose() = content.disposeComposition()

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    if (!isPicked) return
    val dp = editor.styler.dp
    border.color = editor.styler.color(Theme.Key.ACCENT)
    border.strokeWidth = 2 * dp
    val radius = editor.styler.look.corner(16).value * dp
    canvas.drawRoundRect(dp, dp, width - dp, height - dp, radius, radius, border)
  }

  // The menu under a long press

  private var down = 0f to 0f
  private val longPress = Runnable {
    val cancel = MotionEvent.obtain(0, 0, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
    super.dispatchTouchEvent(cancel)
    cancel.recycle()
    isHeld = true
    parent?.requestDisallowInterceptTouchEvent(true)
    performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
    showMenu()
  }
  private var isHeld = false

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        isHeld = false
        down = event.x to event.y
        // A press in the open cell selects its text.
        if (table?.isOpen(event.x, event.y) != true) postDelayed(longPress, ViewConfiguration.getLongPressTimeout().toLong())
      }
      MotionEvent.ACTION_MOVE -> {
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        if (abs(event.x - down.first) > slop || abs(event.y - down.second) > slop) removeCallbacks(longPress)
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> removeCallbacks(longPress)
    }
    if (isHeld) return true
    super.dispatchTouchEvent(event)
    return true
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(longPress)
    super.onDetachedFromWindow()
  }

  private fun showMenu() {
    val at = IntArray(2).also(::getLocationInWindow)
    val anchor = Rect(at[0] + down.first, at[1] + down.second, at[0] + down.first, at[1] + down.second)
    val cell = table?.cellAt(down.first, down.second)
    editor.menus.show(anchor) { menu(cell) }
  }

  fun menu(cell: com.l12.quicknote.core.CellPosition?): List<MenuItem> = buildList {
    val table = table
    if (table != null && cell != null) {
      add(MenuItem.Submenu("Row", R.drawable.ic_table_rows) { table.rowActions(cell) })
      add(MenuItem.Submenu("Column", R.drawable.ic_view_column) { table.columnActions(cell) })
      add(MenuItem.Divider)
    }
    val kind = kind
    if (kind != BlockKind.Table && kind !is BlockKind.Note) add(MenuItem.Action("Edit", R.drawable.ic_tune) { editor.edit(editor.index(this@BlockHost)) })
    add(MenuItem.Action("Copy Markdown", R.drawable.ic_content_copy) { editor.copyBlock(this@BlockHost) })
    add(MenuItem.Action("Add line above", R.drawable.ic_arrow_upward) { editor.addLine(this@BlockHost, isAbove = true) })
    add(MenuItem.Action("Add line below", R.drawable.ic_arrow_downward) { editor.addLine(this@BlockHost, isAbove = false) })
    add(MenuItem.Divider)
    add(MenuItem.Action("Delete", R.drawable.ic_delete, isDestructive = true) { editor.deleteBlock(this@BlockHost) })
  }
}
