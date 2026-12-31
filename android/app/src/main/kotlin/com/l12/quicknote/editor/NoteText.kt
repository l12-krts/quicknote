package com.l12.quicknote.editor

import android.annotation.SuppressLint
import android.content.ClipDescription
import android.content.Context
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.Drawable
import android.os.Build
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.Layout
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.ScrollView
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.upTo
import com.l12.quicknote.look.Look
import kotlin.math.roundToInt

/** The page scrolls between the bars, which are glass over it. */
@SuppressLint("ViewConstructor")
class EditorScroll(context: Context, private val editor: Editor) : ScrollView(context) {
  init {
    isFillViewport = true
    clipToPadding = false
    isSaveEnabled = false
    isVerticalScrollBarEnabled = true
    scrollBarStyle = SCROLLBARS_OUTSIDE_OVERLAY
    scrollBarSize = (3 * resources.displayMetrics.density).toInt()
  }

  /** What's visible between the bars, in the page's coordinates. */
  val window get() = scrollY upTo scrollY + height - paddingTop - paddingBottom

  override fun computeScrollDeltaToGetChildRectOnScreen(rect: Rect): Int {
    if (childCount == 0 || height == 0) return 0
    val top = scrollY + paddingTop
    val bottom = scrollY + height - paddingBottom
    val space = (12 * resources.displayMetrics.density).toInt()
    val delta = when {
      rect.height() > bottom - top -> if (rect.top > bottom) rect.top - top else if (rect.bottom < top) rect.bottom - bottom else 0
      rect.bottom + space > bottom -> rect.bottom + space - bottom
      rect.top - space < top -> rect.top - space - top
      else -> 0
    }
    val lowest = maxOf(0, getChildAt(0).height + paddingTop + paddingBottom - height)
    return delta.coerceIn(-scrollY, maxOf(0, lowest - scrollY))
  }

  override fun onScrollChanged(left: Int, top: Int, oldLeft: Int, oldTop: Int) {
    super.onScrollChanged(left, top, oldLeft, oldTop)
    editor.scrolled()
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    if (oldHeight > 0) post { editor.keepCaretVisible() }
  }
}

/** The title, the text under it, and the blocks' views where the text left room for them. */
@SuppressLint("ViewConstructor")
class Page(context: Context, private val editor: Editor) : ViewGroup(context) {
  private var laidOutWidth = 0

  init {
    // The page takes the focus a field gives up: else the title would get it.
    isFocusableInTouchMode = true
    descendantFocusability = FOCUS_BEFORE_DESCENDANTS
    defaultFocusHighlightEnabled = false
  }

  override fun onMeasure(widthSpec: Int, heightSpec: Int) {
    val width = MeasureSpec.getSize(widthSpec)
    val dp = resources.displayMetrics.density
    val content = maxOf(40, width - 2 * (Editor.MARGIN * dp).roundToInt())
    fun exactly(size: Int) = MeasureSpec.makeMeasureSpec(size, MeasureSpec.EXACTLY)
    val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
    for (host in editor.hosts) host.measure(exactly(content), free)
    if (width != laidOutWidth) {
      laidOutWidth = width
      editor.widthChanged()
    } else editor.roomsChanged()
    editor.title.measure(exactly(content), free)
    val top = editor.title.measuredHeight + (8 * dp).roundToInt() + (editor.styler.size * 0.7f).roundToInt()
    // The text takes the taps under it too.
    editor.body.minHeight = maxOf(0, MeasureSpec.getSize(heightSpec) - top)
    editor.body.measure(exactly(content + 2 * (Styler.OUTSET * dp).roundToInt()), free)
    setMeasuredDimension(width, maxOf(top + editor.body.measuredHeight, MeasureSpec.getSize(heightSpec)))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val dp = resources.displayMetrics.density
    val margin = (Editor.MARGIN * dp).roundToInt()
    val title = editor.title
    title.layout(margin, (8 * dp).roundToInt(), margin + title.measuredWidth, (8 * dp).roundToInt() + title.measuredHeight)
    val from = title.bottom + (editor.styler.size * 0.7f).roundToInt()
    val outset = (Styler.OUTSET * dp).roundToInt()
    editor.body.layout(margin - outset, from, margin - outset + editor.body.measuredWidth, from + editor.body.measuredHeight)
    editor.placeBlocks(margin, from)
  }
}

/** The note's text. What stands behind and beside it is painted by the editor. */
@SuppressLint("ViewConstructor")
class NoteText(context: Context, val editor: Editor) : EditText(context) {
  private var isReady = false
  /** A change far from the caret doesn't scroll to it. */
  private var holdsScroll = false
  private var pressed: Hit? = null
  private var downAt = 0f to 0f

  /** Something in the text that takes a tap itself. */
  class Hit(val isLink: Boolean, val run: () -> Unit)

  init {
    background = null
    isSaveEnabled = false
    includeFontPadding = false
    gravity = Gravity.TOP or Gravity.START
    val outset = (Styler.OUTSET * resources.displayMetrics.density).roundToInt()
    setPadding(outset, 0, outset, (120 * resources.displayMetrics.density).toInt())
    setEditableFactory(NoteEditable.Factory)
    breakStrategy = Layout.BREAK_STRATEGY_SIMPLE
    hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
    imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_FULLSCREEN
    inputType = TYPE or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
    contentDescription = null
    isReady = true
    addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(text: CharSequence, start: Int, count: Int, after: Int) = editor.textWillChange()
      override fun onTextChanged(text: CharSequence, start: Int, before: Int, count: Int) = editor.textDidChange(start, before, count)
      override fun afterTextChanged(text: Editable) = editor.textIsChanged()
    })
    customSelectionActionModeCallback = editor.selectionMenu
  }

  fun style(look: Look, styler: Styler) {
    typeface = styler.body.typeface
    fontFeatureSettings = styler.features
    setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, styler.size)
    setTextColor(styler.color(com.l12.quicknote.core.Theme.Key.TEXT))
    val accent = styler.color(com.l12.quicknote.core.Theme.Key.ACCENT)
    highlightColor = accent.faded(0.3f)
    if (Build.VERSION.SDK_INT >= 29) {
      setTextCursorDrawable(Caret(editor, accent))
      colorHandles(accent)
    }
  }

  fun applyInput(spellcheck: Boolean, autocorrect: Boolean) {
    checksSpelling = spellcheck
    val type = TYPE or if (autocorrect) InputType.TYPE_TEXT_FLAG_AUTO_CORRECT else InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    if (type != inputType) {
      setRawInputType(type)
      if (isFocused) editor.restartInput()
    }
  }

  private var checksSpelling = true
  override fun isSuggestionsEnabled() = checksSpelling && super.isSuggestionsEnabled()

  override fun onSelectionChanged(start: Int, end: Int) {
    super.onSelectionChanged(start, end)
    if (isReady) editor.selectionMoved()
  }

  override fun onFocusChanged(isFocused: Boolean, direction: Int, previous: Rect?) {
    super.onFocusChanged(isFocused, direction, previous)
    editor.focusChanged(isFocused)
  }

  override fun onDraw(canvas: Canvas) {
    canvas.save()
    canvas.translate(totalPaddingLeft.toFloat(), totalPaddingTop.toFloat())
    editor.paint(canvas)
    canvas.restore()
    super.onDraw(canvas)
  }

  fun holdScroll() {
    holdsScroll = true
    postOnAnimation { post { holdsScroll = false } }
  }

  override fun requestRectangleOnScreen(rectangle: Rect?, immediate: Boolean): Boolean = !holdsScroll && super.requestRectangleOnScreen(rectangle, immediate)

  // Taps

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        downAt = event.x to event.y
        pressed = editor.hit(event.x - totalPaddingLeft, event.y - totalPaddingTop)
        if (pressed?.isLink == false) return true
      }
      MotionEvent.ACTION_MOVE -> {
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        if (maxOf(kotlin.math.abs(event.x - downAt.first), kotlin.math.abs(event.y - downAt.second)) > slop) {
          val wasOwn = pressed?.isLink == false
          pressed = null
          if (wasOwn) return true
        } else if (pressed?.isLink == false) return true
      }
      MotionEvent.ACTION_UP -> {
        val hit = pressed
        pressed = null
        if (hit != null && (!hit.isLink || event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout())) {
          if (hit.isLink) {
            val cancel = MotionEvent.obtain(event).also { it.action = MotionEvent.ACTION_CANCEL }
            super.onTouchEvent(cancel)
            cancel.recycle()
          }
          hit.run()
          return true
        }
      }
      MotionEvent.ACTION_CANCEL -> pressed = null
    }
    return super.onTouchEvent(event)
  }

  // Keys

  override fun onKeyDown(code: Int, event: KeyEvent): Boolean {
    if (code == KeyEvent.KEYCODE_TAB && !event.isCtrlPressed && !event.isAltPressed) {
      editor.perform(if (event.isShiftPressed) FormatAction.OUTDENT else FormatAction.INDENT)
      return true
    }
    if (event.isCtrlPressed && !event.isAltPressed) shortcut(code, event.isShiftPressed)?.let {
      editor.perform(it)
      return true
    }
    return super.onKeyDown(code, event)
  }

  override fun onKeyShortcut(code: Int, event: KeyEvent): Boolean {
    val action = shortcut(code, event.isShiftPressed) ?: return super.onKeyShortcut(code, event)
    editor.perform(action)
    return true
  }

  private fun shortcut(code: Int, isShifted: Boolean): FormatAction? = when {
    code == KeyEvent.KEYCODE_Z -> if (isShifted) FormatAction.REDO else FormatAction.UNDO
    code == KeyEvent.KEYCODE_Y && !isShifted -> FormatAction.REDO
    code == KeyEvent.KEYCODE_B && !isShifted -> FormatAction.BOLD
    code == KeyEvent.KEYCODE_I && !isShifted -> FormatAction.ITALIC
    code == KeyEvent.KEYCODE_K && !isShifted -> FormatAction.LINK
    code == KeyEvent.KEYCODE_X && isShifted -> FormatAction.STRIKETHROUGH
    code == KeyEvent.KEYCODE_H && isShifted -> FormatAction.HIGHLIGHT
    code == KeyEvent.KEYCODE_L && isShifted -> FormatAction.CHECKLIST
    else -> null
  }

  override fun onTextContextMenuItem(id: Int): Boolean = when (id) {
    android.R.id.undo -> true.also { editor.undo() }
    android.R.id.redo -> true.also { editor.redo() }
    // Only the letters: other apps' colors and fonts have no place in Markdown.
    android.R.id.paste, android.R.id.pasteAsPlainText -> editor.paste() || super.onTextContextMenuItem(android.R.id.pasteAsPlainText)
    else -> super.onTextContextMenuItem(id)
  }

  companion object {
    private const val TYPE = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
    fun isImage(description: ClipDescription?) = description?.hasMimeType("image/*") == true
  }
}

private fun EditText.colorHandles(color: Int) {
  if (Build.VERSION.SDK_INT < 29) return
  textSelectHandle?.mutate()?.let { setTextSelectHandle(it.also { it.setTint(color) }) }
  textSelectHandleLeft?.mutate()?.let { setTextSelectHandleLeft(it.also { it.setTint(color) }) }
  textSelectHandleRight?.mutate()?.let { setTextSelectHandleRight(it.also { it.setTint(color) }) }
}

/**
 * The caret as tall as the text it's in, whatever the line's spacing is and
 * however small a hidden mark next to it.
 */
private class Caret(private val editor: Editor, color: Int) : Drawable() {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = color }
  private val width = 2 * editor.styler.dp

  override fun draw(canvas: Canvas) {
    val (top, bottom) = editor.caretHeight() ?: (bounds.top.toFloat() to bounds.bottom.toFloat())
    canvas.drawRoundRect(bounds.left.toFloat(), top, bounds.left + width, bottom, width / 2, width / 2, paint)
  }

  override fun getIntrinsicWidth() = width.roundToInt()
  override fun setAlpha(alpha: Int) = Unit
  override fun setColorFilter(filter: ColorFilter?) = Unit
  @Deprecated("Deprecated in Java")
  override fun getOpacity() = PixelFormat.TRANSLUCENT
}

/** The note's title, at the top of the text and scrolling with it. */
@SuppressLint("ViewConstructor")
class TitleField(context: Context, private val editor: Editor) : EditText(context) {
  init {
    background = null
    isSaveEnabled = false
    includeFontPadding = false
    setPadding(0, 0, 0, 0)
    gravity = Gravity.TOP or Gravity.START
    hint = "Title"
    // One line to the keyboard, as many as it needs to the eye.
    setRawInputType(InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES)
    imeOptions = EditorInfo.IME_ACTION_NEXT or EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_FULLSCREEN
    isSingleLine = false
    setHorizontallyScrolling(false)
    maxLines = 12
    filters = arrayOf(InputFilter { source, start, end, _, _, _ -> if ('\n' in source.subSequence(start, end)) source.subSequence(start, end).toString().replace('\n', ' ') else null })
    setOnEditorActionListener { _, _, event ->
      if (event == null || event.action == KeyEvent.ACTION_DOWN) editor.focusBody()
      true
    }
    addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(text: CharSequence, start: Int, count: Int, after: Int) = Unit
      override fun onTextChanged(text: CharSequence, start: Int, before: Int, count: Int) = Unit
      override fun afterTextChanged(text: Editable) = editor.titleChanged()
    })
  }

  override fun onKeyDown(code: Int, event: KeyEvent): Boolean {
    if (code != KeyEvent.KEYCODE_ENTER && code != KeyEvent.KEYCODE_NUMPAD_ENTER) return super.onKeyDown(code, event)
    editor.focusBody()
    return true
  }

  override fun onTextContextMenuItem(id: Int) = super.onTextContextMenuItem(if (id == android.R.id.paste) android.R.id.pasteAsPlainText else id)

  fun style(look: Look, styler: Styler) {
    val face = styler.face((styler.size * 1.72f).roundToInt().toFloat(), 700)
    typeface = face.typeface
    fontFeatureSettings = styler.features
    setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, face.size)
    setTextColor(styler.color(com.l12.quicknote.core.Theme.Key.TEXT))
    setHintTextColor(styler.color(com.l12.quicknote.core.Theme.Key.MUTED).faded(0.6f))
    val accent = styler.color(com.l12.quicknote.core.Theme.Key.ACCENT)
    highlightColor = accent.faded(0.3f)
    if (Build.VERSION.SDK_INT >= 29) {
      setTextCursorDrawable(android.graphics.drawable.GradientDrawable().also {
        it.setColor(accent)
        it.setSize((2 * styler.dp).roundToInt(), 1)
        it.cornerRadius = styler.dp
      })
      colorHandles(accent)
    }
  }

  override fun onFocusChanged(isFocused: Boolean, direction: Int, previous: Rect?) {
    super.onFocusChanged(isFocused, direction, previous)
    editor.titleFocusChanged(isFocused)
  }
}
