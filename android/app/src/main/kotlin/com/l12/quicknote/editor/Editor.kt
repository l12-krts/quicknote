package com.l12.quicknote.editor

import android.content.Context
import android.text.Spanned
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.InputMethodManager
import androidx.compose.runtime.CompositionContext
import com.l12.quicknote.AppModel
import com.l12.quicknote.Flushable
import com.l12.quicknote.core.EditorChange
import com.l12.quicknote.core.MarkdownEditing
import com.l12.quicknote.core.MarkdownInline
import com.l12.quicknote.core.MarkdownText
import com.l12.quicknote.core.MarkdownText.BlockKind
import com.l12.quicknote.core.MarkdownText.Kind
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.SymbolTags
import com.l12.quicknote.core.VaultStore
import com.l12.quicknote.core.substring
import com.l12.quicknote.core.textEdits
import com.l12.quicknote.core.upTo
import com.l12.quicknote.look.Look
import com.l12.quicknote.open
import com.l12.quicknote.shared.LinkTarget
import com.l12.quicknote.shared.Menus
import com.l12.quicknote.shared.label
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.util.TreeSet
import kotlin.math.roundToInt

/**
 * The editor of one note: the text is the note's Markdown, character by
 * character, styled as it reads; blocks like tables and charts stand as views
 * over the lines they come from.
 */
class Editor(val context: Context, val app: AppModel, val store: VaultStore, val noteID: String, look: Look, val parent: CompositionContext, val menus: Menus) : Flushable {
  val state = EditorState()
  val styler = Styler(context, look, app.preferences.markdownDisplay)
  var markdown = MarkdownText("")
    private set
  private val painter = Painter(this)

  /** The views of the blocks drawn as one thing, by the block's index. */
  private var items: List<BlockHost?> = emptyList()
  val hosts get() = items.filterNotNull()
  private val reveals = HashMap<Range, Reveal>()
  private var isRevealing = false
  /** The page was measured: there is a width to lay blocks out in. */
  private var isReady = false
  private var isApplying = false
  private var isChanging = false
  private var isSelecting = false
  private var lastSelection = Range.at(0)
  private var selectedBlock: BlockHost? = null
  private val undoing = UndoStack()
  /** The one open in a sheet. */
  var editedItem: BlockHost? = null
  /**
   * The text as this editor and the store last agreed on it, and the title it
   * was given to show. What differs from them was written here.
   */
  private var agreed = ""
  private var shownTitle = ""

  /** What changed since the text was last read, and how it was before that. */
  private var touched: Range? = null
  private var caretBefore = Range.at(0)
  private var change: Triple<Int, Int, Int>? = null

  private class Reveal(var from: Float, var to: Float, var start: Long, var value: Float)

  val selectionMenu = object : ActionMode.Callback {
    private val actions =
      listOf(Preferences.FormatAction.BOLD, Preferences.FormatAction.ITALIC, Preferences.FormatAction.HIGHLIGHT, Preferences.FormatAction.STRIKETHROUGH,
        Preferences.FormatAction.CODE, Preferences.FormatAction.LINK, Preferences.FormatAction.NOTE_LINK)

    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
      if (styler.display != Preferences.MarkdownDisplay.SOURCE) actions.forEachIndexed { index, action -> menu.add(Menu.NONE, FIRST_ID + index, 20 + index, action.label) }
      return true
    }

    override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false

    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
      val action = actions.getOrNull(item.itemId - FIRST_ID) ?: return false
      perform(action)
      mode.finish()
      return true
    }

    override fun onDestroyActionMode(mode: ActionMode) = Unit
  }

  val scroll = EditorScroll(context, this)
  val page = Page(context, this)
  val title = TitleField(context, this)
  val body = NoteText(context, this)
  /** Called when the text moves under the bars. */
  var onScroll: () -> Unit = {}

  init {
    page.addView(title)
    page.addView(body)
    scroll.addView(page)
    style()
    applyPreferences()
    show(note?.content ?: "")
    showTitle()
    app.register(this)
  }

  val note: Note? get() = store.note(noteID)
  val text: NoteEditable get() = body.text as NoteEditable

  // The store

  private fun showTitle() {
    if (state.isEditingTitle) return
    val shown = note?.let { if (store.isUntitled(it.id)) "" else it.title } ?: ""
    if (title.text.toString() != shown) title.setText(shown)
    shownTitle = shown
    state.title = shown
  }

  /** The text as the store has it: a sync may have changed it. */
  fun storeChanged() {
    if (isChanging) return
    write()
    val note = note ?: return
    showTitle()
    val shown = markdown.text
    agreed = note.content
    if (shown == note.content) return
    var caret = selection
    val edits = textEdits(shown, note.content)
    finishComposing()
    edit {
      for (edit in edits.reversed()) {
        text.replace(edit.range.from, edit.range.to, edit.insert)
        caret = caret.after(edit.range, edit.insert.length)
      }
    }
    // What undo would put back isn't there any more.
    undoing.clear()
    body.holdScroll()
    textChanged(isTyping = false, isFromStore = true)
    select(caret)
  }

  private fun Range.after(changed: Range, count: Int): Range {
    val grown = count - changed.length
    return when {
      changed.to <= from -> moved(grown)
      changed.from < from -> Range.at(changed.from + minOf(count, from - changed.from))
      changed.from < to -> from upTo changed.from
      else -> this
    }
  }

  /**
   * What was written here goes to the store. A sync may have changed the note
   * since: then both stay.
   */
  private fun write() {
    val text = markdown.text
    if (text == agreed) return
    store.edit(noteID, agreed, text)
    agreed = text
  }

  /**
   * Everything the editor still holds goes to the store. It may hold nothing,
   * and an older text than the store: a note can be open twice, or under
   * another one.
   */
  override fun flush() {
    state.table?.commit()
    write()
    commitTitle()
  }

  fun focusTitle() {
    scroll.smoothScrollTo(0, 0)
    title.requestFocus()
    showKeyboard(title)
  }

  fun focusBody() {
    body.requestFocus()
    showKeyboard(body)
  }

  private val keyboard get() = context.getSystemService(InputMethodManager::class.java)
  private fun showKeyboard(view: View) = view.post { keyboard.showSoftInput(view, 0) }
  fun restartInput() = keyboard.restartInput(body)

  fun hideKeyboard() {
    keyboard.hideSoftInputFromWindow(page.windowToken, 0)
  }

  fun endEditing() {
    state.table?.end()
    hideKeyboard()
    if (page.findFocus() != null) page.requestFocus()
  }

  fun titleChanged() {
    if (isReady) state.title = title.text.toString()
  }

  fun titleFocusChanged(isFocused: Boolean) {
    state.isEditingTitle = isFocused
    if (isFocused) return
    commitTitle()
    // Nothing of its own: the title may be another by now.
    if (title.text.toString().trim().let { it.isEmpty() || it == shownTitle } && savingTitle?.isActive != true) showTitle()
  }

  private var savingTitle: Job? = null
  suspend fun titleSaved() = savingTitle?.join()

  fun commitTitle() {
    val new = title.text.toString().trim()
    val note = note ?: return
    if (new.isEmpty() || new == shownTitle || new == note.title && !store.isUntitled(noteID)) return
    shownTitle = new
    val before = savingTitle
    savingTitle = app.scope.launch {
      before?.join()
      try {
        store.rename(noteID, new)
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        app.show(error)
      }
      if (!state.isEditingTitle) showTitle()
    }
  }

  // Text in, text out

  private fun show(content: String) {
    isApplying = true
    body.setText(content)
    isApplying = false
    touched = null
    markdown = MarkdownText(content)
    agreed = content
    items = markdown.blocks.indices.map { if (isWidget(markdown.blocks[it])) makeItem(it) else null }
  }

  /** Changes the text without reading it again after each step. */
  private fun edit(change: () -> Unit) {
    val wasApplying = isApplying
    isApplying = true
    body.beginBatchEdit()
    try {
      change()
    } finally {
      body.endBatchEdit()
      isApplying = wasApplying
    }
  }

  fun textWillChange() {
    if (isApplying) return
    caretBefore = body.selectionStart upTo body.selectionEnd
    isChanging = true
  }

  fun textDidChange(start: Int, before: Int, count: Int) {
    val old = touched
    touched = if (old == null) start upTo start + count else {
      val grown = count - before
      minOf(old.from, start) upTo maxOf(start + count, if (old.to >= start + before) old.to + grown else start + count)
    }
    if (!isApplying) change = Triple(start, before, count)
  }

  /** Someone typed, pasted or deleted. */
  fun textIsChanged() {
    if (isApplying) return
    isChanging = false
    val old = markdown.text
    val now = text.toString()
    val (start, before, count) = change ?: return
    change = null
    // What really changed: keyboards replace a whole word to add a letter.
    var from = start
    var end = start + before
    var newEnd = start + count
    while (from < end && from < newEnd && old[from] == now[from]) from++
    while (end > from && newEnd > from && old[end - 1] == now[newEnd - 1]) {
      end--
      newEnd--
    }
    val typed = EditorChange(from upTo end, now.substring(from, newEnd), Range.at(newEnd))
    picked = null
    val better = if (styler.display == Preferences.MarkdownDisplay.SOURCE || now == old) null else intercept(typed, caretBefore)
    if (better != null) edit { replace(now, better.appliedTo(old)) }
    textChanged(isTyping = true)
    if (better != null) select(better.selection)
    selectionChanged(isAnimated = false)
    updateTrigger()
    picked?.let {
      it.isPicked = true
      selectedBlock = it
      picked = null
    }
  }

  /** The least that turns the text into another. */
  private fun replace(now: String, wanted: String) {
    val (head, tail) = same(now, wanted)
    if (head + tail < maxOf(now.length, wanted.length)) text.replace(head, now.length - tail, wanted.substring(head, wanted.length - tail))
  }

  private var picked: BlockHost? = null

  /** What a key does in a list, at a block or after a tag, in place of what it typed. */
  private fun intercept(typed: EditorChange, caret: Range): EditorChange? {
    val range = typed.range
    val editing = MarkdownEditing(markdown, if (caret.to <= markdown.text.length) caret else Range.at(range.from))
    if (typed.text.isEmpty()) {
      selectedBlock?.let { block -> index(block)?.let { return deletion(it) } }
      if (range.length == 1 && caret.isEmpty && caret.from == range.to) {
        val index = markdown.lineIndex(caret.from)
        val line = markdown.lines[index]
        val before = markdown.lines.getOrNull(index - 1)?.kind as? Kind.Block
        val item = before?.let { items.getOrNull(it.index) }
        if (line.marker.isEmpty && caret.from == line.range.from && item != null) {
          // First the block is picked, then a second press takes it.
          picked = item
          return EditorChange(caret, "", caret)
        }
        editing.backspace()?.let { return it }
      }
    }
    // Blocks go as a whole or not at all.
    if (!range.isEmpty) {
      var whole = range
      markdown.blocks.forEachIndexed { index, block -> if (room(index) != null && block.range.overlaps(whole)) whole = minOf(whole.from, block.range.from) upTo maxOf(whole.to, block.range.to) }
      if (whole != range) return EditorChange(whole, typed.text, Range.at(whole.from + typed.text.length))
    }
    if (typed.text == "\n") return (if (range.isEmpty) MarkdownEditing(markdown, range) else editing).newline()
    if (typed.text == " " && range.isEmpty) {
      val line = markdown.lines[markdown.lineIndex(range.from)]
      if (line.kind !is Kind.Block) SymbolTags.tag(markdown.text, line.range, range.from)?.let { tag ->
        return EditorChange(tag.range, tag.symbol + " ", Range.at(tag.range.from + tag.symbol.length + 1))
      }
    }
    return null
  }

  /** Read the text again and restyle the lines that aren't what they were. */
  private fun textChanged(isTyping: Boolean, isFromStore: Boolean = false, isUndoing: Boolean = false) {
    val old = markdown
    val now = text.toString()
    markdown = MarkdownText(now)
    var (head, tail) = same(old.text, now)
    if (!isFromStore && !isUndoing && head + tail < maxOf(now.length, old.text.length)) {
      undoing.add(UndoStack.Edit(head, old.text.substring(head, old.text.length - tail), now.substring(head, now.length - tail), caretBefore, isTyping))
    }
    touched?.let {
      // Put back or replaced by the same: the letters are new all the same.
      head = minOf(head, it.from)
      tail = minOf(tail, now.length - it.to)
    }
    touched = null
    deselectBlock()
    val dirty = dirtyLines(old, head, tail)
    // Marks that were out may be on a line the edit didn't touch.
    for (mark in reveals.keys) {
      val index = old.lineIndex(mark.from)
      for (line in listOf(index, index + markdown.lines.size - old.lines.size)) if (line in markdown.lines.indices) dirty += line
    }
    reveals.clear()
    dirty += updateItems(old, head, tail)
    dirty += setReveals(isAnimated = false)
    restyle(dirty)
    if (!isFromStore) write()
    updateState()
    page.requestLayout()
  }

  /** How much two texts have in common at the start and at the end. */
  private fun same(a: String, b: String): Pair<Int, Int> {
    val count = minOf(a.length, b.length)
    var head = 0
    while (head < count && a[head] == b[head]) head++
    var tail = 0
    while (tail < count - head && a[a.length - 1 - tail] == b[b.length - 1 - tail]) tail++
    return head to tail
  }

  private fun dirtyLines(old: MarkdownText, head: Int, tail: Int): TreeSet<Int> {
    val before = old.lines
    val after = markdown.lines
    fun isSame(a: MarkdownText.Line, b: MarkdownText.Line, shift: Int): Boolean {
      if (a.range.length != b.range.length || a.range.from + shift != b.range.from || a.depth != b.depth || a.quote != b.quote || a.marker.length != b.marker.length ||
        a.callout?.type != b.callout?.type || a.callout?.isTitle != b.callout?.isTitle
      ) return false
      val x = a.kind
      val y = b.kind
      if (x is Kind.Block && y is Kind.Block) {
        val one = old.blocks[x.index]
        val other = markdown.blocks[y.index]
        return one.kind == other.kind && one.isClosed == other.isClosed && one.lines.length == other.lines.length && one.range.from + shift == other.range.from
      }
      return x == y
    }
    var first = 0
    while (first < minOf(before.size, after.size) && after[first].range.to < head && isSame(before[first], after[first], 0)) first++
    var last = after.size - 1
    val shift = markdown.text.length - old.text.length
    val untouched = markdown.text.length - tail
    while (last > first && last - after.size + before.size >= first && after[last].range.from > untouched && isSame(before[last - after.size + before.size], after[last], shift)) last--
    return TreeSet<Int>().also { it += first..maxOf(first, last) }
  }

  /** Styles lines again, those next to each other in one go. */
  private fun restyle(lines: Set<Int>) {
    if (!isReady || lines.isEmpty() || text.length != markdown.text.length) return
    val sorted = lines.filter { it in markdown.lines.indices }.sorted()
    var at = 0
    body.beginBatchEdit()
    while (at < sorted.size) {
      var end = at
      while (end + 1 < sorted.size && sorted[end + 1] == sorted[end] + 1) end++
      restyle(sorted[at], sorted[end])
      at = end + 1
    }
    body.endBatchEdit()
    body.invalidate()
  }

  private fun restyle(first: Int, last: Int) {
    val text = text
    val from = markdown.lines[first].range.from
    val to = minOf(markdown.lines[last].range.to + 1, text.length)
    if (to <= from) return
    text.restyle(from, to) {
      for (span in text.getSpans(from, to, OwnSpan::class.java)) text.removeSpan(span)
      for (index in first..last) for (run in styler.runs(index, markdown, ::shown, ::room)) text.setSpan(run.span, run.from, run.to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
  }

  private fun restyleAll() = restyle(markdown.lines.indices.toSet())

  // Look

  private fun style() {
    body.style(styler.look, styler)
    title.style(styler.look, styler)
  }

  fun applyPreferences() {
    val preferences = app.preferences
    body.applyInput(preferences.spellcheck, preferences.autocorrect)
    if (styler.display == preferences.markdownDisplay) return
    styler.display = preferences.markdownDisplay
    items.forEach { it?.let(page::removeView) }
    items = markdown.blocks.indices.map { if (isWidget(markdown.blocks[it])) makeItem(it) else null }
    redraw()
  }

  fun apply(look: Look) {
    if (look == styler.look) return
    styler.look = look
    style()
    redraw()
  }

  private fun redraw() {
    reveals.clear()
    setReveals(isAnimated = false)
    items.forEach { it?.requestLayout() }
    if (isReady) restyleAll()
    page.requestLayout()
  }

  /** The bars' room. */
  fun setInsets(top: Int, bottom: Int) {
    if (scroll.paddingTop == top && scroll.paddingBottom == bottom) return
    val grew = bottom > scroll.paddingBottom
    scroll.setPadding(0, top, 0, bottom)
    if (grew) scroll.post { keepCaretVisible() }
  }

  fun keepCaretVisible() {
    if (body.isFocused) body.bringPointIntoView(body.selectionEnd)
  }

  fun scrolled() {
    val hidden = scroll.scrollY > title.bottom - 6 * styler.dp
    if (state.isTitleHidden != hidden) state.isTitleHidden = hidden
    if (!painter.covers(visible)) body.invalidate()
    onScroll()
  }

  /** What's visible of the text, in its own coordinates. */
  val visible: Range get() = scroll.window.moved(-body.top - body.totalPaddingTop)

  // Blocks

  private fun isWidget(block: MarkdownText.Block): Boolean =
    styler.display != Preferences.MarkdownDisplay.SOURCE && block.isClosed && block.kind !is BlockKind.Code && block.kind != BlockKind.FrontMatter

  private val blockSpace get() = (8 * styler.dp).roundToInt()

  /** The height kept free for a block's view; none when it's shown as text. */
  fun room(block: Int): Int? = items.getOrNull(block)?.let { it.contentHeight + 2 * blockSpace }

  private fun makeItem(index: Int): BlockHost {
    val item = BlockHost(this)
    val block = markdown.blocks[index]
    item.show(block, markdown[block.body], markdown[block.range])
    page.addView(item)
    return item
  }

  /** The page has another width, or its first one. */
  fun widthChanged() {
    isReady = true
    for (item in items) item?.contentHeight = item.measuredHeight
    restyleAll()
    updateState()
  }

  /** A picture came in, a spoiler opened: more or less room. */
  fun roomsChanged() {
    val dirty = TreeSet<Int>()
    items.forEachIndexed { index, item ->
      if (item != null && item.contentHeight != item.measuredHeight) {
        item.contentHeight = item.measuredHeight
        dirty += markdown.blocks[index].lines.toIntRange()
      }
    }
    if (dirty.isNotEmpty()) {
      body.holdScroll()
      restyle(dirty)
    }
  }

  /** Puts the blocks' views where the text left room. */
  fun placeBlocks(left: Int, top: Int) {
    val layout = body.layout ?: return
    items.forEachIndexed { index, item ->
      if (item == null) return@forEachIndexed
      val block = markdown.blocks[index]
      val y = top + layout.getLineTop(layout.getLineForOffset(minOf(block.range.from, text.length))) + blockSpace
      item.layout(left, y, left + item.measuredWidth, y + item.measuredHeight)
    }
  }

  /** The blocks after an edit keep the views they had. Returns the lines whose room changed. */
  private fun updateItems(old: MarkdownText, head: Int, tail: Int): Set<Int> {
    val before = old.blocks
    val after = markdown.blocks
    val next = arrayOfNulls<BlockHost>(after.size)
    val used = HashSet<BlockHost>()
    val changed = TreeSet<Int>()
    fun take(from: Int, to: Int) {
      val item = items[from] ?: return
      if (!isWidget(after[to])) return
      next[to] = item
      used += item
    }
    var first = 0
    while (first < minOf(before.size, after.size) && after[first].range.to <= head && before[first].kind == after[first].kind && before[first].lines == after[first].lines) {
      take(first, first)
      first++
    }
    var last = 0
    while (last < minOf(before.size, after.size) - first) {
      val a = before.size - 1 - last
      val b = after.size - 1 - last
      if (after[b].range.from < markdown.text.length - tail || before[a].kind != after[b].kind || before[a].range.length != after[b].range.length) break
      take(a, b)
      last++
    }
    var at = first
    for (index in first until after.size - last) {
      if (!isWidget(after[index])) continue
      val match = (at until before.size - last).firstOrNull { items[it] != null && before[it].kind::class == after[index].kind::class } ?: continue
      take(match, index)
      at = match + 1
    }
    for (item in items) if (item != null && item !in used) page.removeView(item)
    items = after.indices.map { index ->
      val item = next[index]
      if (item != null) {
        item.show(after[index], markdown[after[index].body], markdown[after[index].range])
        item
      } else if (isWidget(after[index])) {
        changed += after[index].lines.toIntRange()
        makeItem(index).also { measure(it) }
      } else null
    }
    return changed
  }

  /** A new block's room is known before the text is laid out. */
  private fun measure(item: BlockHost) {
    val width = page.width - 2 * (MARGIN * styler.dp).roundToInt()
    if (width <= 0 || !page.isAttachedToWindow) return
    item.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
    item.contentHeight = item.measuredHeight
  }

  fun index(item: BlockHost): Int? = items.indexOf(item).takeIf { it >= 0 }
  fun item(index: Int): BlockHost? = items.getOrNull(index)

  // Marks near the caret

  private fun shown(mark: Range): Float = when (styler.display) {
    Preferences.MarkdownDisplay.SOURCE -> 1f
    Preferences.MarkdownDisplay.HIDDEN -> 0f
    Preferences.MarkdownDisplay.NEAR_CARET -> reveals[mark]?.value ?: 0f
  }

  /** The marks that should be out where the caret is now. */
  private fun wanted(): Set<Range> {
    if (styler.display != Preferences.MarkdownDisplay.NEAR_CARET || !state.isEditing) return emptySet()
    val selection = selection
    val index = markdown.lineIndex(selection.from)
    if (selection.to > markdown.lines[index].range.to) return emptySet()
    return styler.marks(index, markdown).filter { it.near.from <= selection.to && it.near.to >= selection.from && !it.range.isEmpty }.map { it.range }.toSet()
  }

  /** Returns the lines to style again; when animated, the frames do that. */
  private fun setReveals(isAnimated: Boolean): Set<Int> {
    val wanted = wanted()
    val moves = isAnimated && !styler.look.reducesMotion
    val now = System.nanoTime()
    val touched = TreeSet<Int>()
    for (mark in reveals.keys + wanted) {
      val target = if (mark in wanted) 1f else 0f
      val current = reveals[mark]
      if ((current?.to ?: 0f) == target) continue
      if (mark.from <= markdown.text.length) touched += markdown.lineIndex(mark.from)
      if (moves) reveals[mark] = Reveal(current?.value ?: 0f, target, now, current?.value ?: 0f)
      else if (target == 1f) reveals[mark] = Reveal(1f, 1f, now, 1f)
      else reveals.remove(mark)
    }
    if (touched.isEmpty() || !moves) return touched
    if (!isRevealing) {
      isRevealing = true
      body.postOnAnimation(::stepReveals)
    }
    return emptySet()
  }

  private fun stepReveals() {
    val touched = TreeSet<Int>()
    val now = System.nanoTime()
    var isRunning = false
    for ((mark, reveal) in reveals.toMap()) {
      if (reveal.value == reveal.to) continue
      val time = (now - reveal.start) / REVEAL_NANOS
      reveal.value = if (time >= 1) reveal.to else reveal.from + (reveal.to - reveal.from) * Styler.eased(time)
      if (mark.to <= markdown.text.length) touched += markdown.lineIndex(mark.from)
      if (time < 1) isRunning = true else if (reveal.to == 0f) reveals.remove(mark)
    }
    restyle(touched)
    isRevealing = isRunning
    if (isRunning) body.postOnAnimation(::stepReveals)
  }

  // Changing the text

  val selection: Range
    get() {
      val count = markdown.text.length
      val from = body.selectionStart.coerceIn(0, count)
      val to = body.selectionEnd.coerceIn(0, count)
      return minOf(from, to) upTo maxOf(from, to)
    }

  val editing get() = MarkdownEditing(markdown, selection)

  fun select(range: Range) {
    val count = text.length
    val from = range.from.coerceIn(0, count)
    val to = range.to.coerceIn(from, count)
    isSelecting = true
    body.setSelection(from, to)
    isSelecting = false
  }

  /** What the keyboard is still composing stays as it is. */
  private fun finishComposing() {
    if (BaseInputConnection.getComposingSpanStart(text) < 0) return
    BaseInputConnection.removeComposingSpans(text)
    if (body.isFocused) restartInput()
  }

  /** A change as if it were typed: undo takes it back. */
  fun apply(change: EditorChange, isTyping: Boolean = false, keepsScroll: Boolean = false) {
    if (text.length != markdown.text.length || change.range.to > text.length) return
    finishComposing()
    caretBefore = selection
    if (keepsScroll) body.holdScroll()
    edit { text.replace(change.range.from, change.range.to, change.text) }
    textChanged(isTyping = false)
    select(change.selection)
    selectionChanged(isAnimated = false)
    if (isTyping) updateTrigger()
  }

  fun undo() = replay(undoing.undo())
  fun redo() = replay(undoing.redo())

  private fun replay(change: EditorChange?) {
    if (change == null || change.range.to > text.length) return
    finishComposing()
    edit { text.replace(change.range.from, change.range.to, change.text) }
    textChanged(isTyping = false, isUndoing = true)
    select(change.selection)
    selectionChanged(isAnimated = false)
  }

  /** Other text for a block, from its view or its sheet. */
  fun replaceBlock(index: Int, with: String) {
    val range = markdown.blocks.getOrNull(index)?.range ?: return
    if (markdown[range] == with) return
    apply(EditorChange(range, with, selection.after(range, with.length)), keepsScroll = true)
  }

  private fun deletion(index: Int): EditorChange {
    val range = markdown.blocks[index].range
    // With its line break; the last line of a note stays.
    val end = minOf(range.to + 1, markdown.text.length)
    val start = if (end == range.to && range.from > 0) range.from - 1 else range.from
    return EditorChange(start upTo end, "", Range.at(start))
  }

  fun deleteBlock(item: BlockHost) {
    index(item)?.let { apply(deletion(it), keepsScroll = true) }
  }

  fun addLine(item: BlockHost, isAbove: Boolean) {
    val range = markdown.blocks[index(item) ?: return].range
    val at = if (isAbove) range.from else range.to
    focusBody()
    apply(EditorChange(Range.at(at), "\n", Range.at(if (isAbove) at else at + 1)))
  }

  private fun deselectBlock() {
    selectedBlock?.isPicked = false
    selectedBlock = null
  }

  // Selection

  fun selectionMoved() {
    if (isApplying || isChanging || isSelecting) return
    selectionChanged(isAnimated = true)
    updateTrigger()
  }

  private fun selectionChanged(isAnimated: Boolean) {
    if (markdown.text.length != text.length) return
    snapped(selection)?.let { select(it) }
    if (selection != lastSelection) deselectBlock()
    lastSelection = selection
    restyle(setReveals(isAnimated))
    updateState()
  }

  /**
   * A caret in front of a list item's text or inside a block's source goes to
   * the next place where text can be typed.
   */
  private fun snapped(range: Range): Range? {
    if (!range.isEmpty || styler.display == Preferences.MarkdownDisplay.SOURCE) return null
    val at = range.from
    val isUp = at < lastSelection.from
    var index = markdown.lineIndex(at)
    fun isBlock(line: Int) = (markdown.lines[line].kind as? Kind.Block)?.let { room(it.index) != null } == true
    if (isBlock(index)) {
      var up = index
      while (up >= 0 && isBlock(up)) up--
      var down = index
      while (down < markdown.lines.size && isBlock(down)) down++
      if (isUp && up >= 0) return Range.at(markdown.lines[up].range.to)
      if (down < markdown.lines.size) {
        val line = markdown.lines[down]
        return Range.at(if (line.isListItem) maxOf(line.range.from, line.marker.to) else line.range.from)
      }
      return if (up >= 0) Range.at(markdown.lines[up].range.to) else null
    }
    val line = markdown.lines[index]
    val start = if (line.isListItem) line.marker.to else line.quoteMarker.to
    if (at >= start) return null
    if (isUp && lastSelection.from == start && index > 0) {
      index--
      return Range.at(markdown.lines[index].range.to)
    }
    return Range.at(start)
  }

  /** A note that ends in a block gets a line to go on writing on. */
  private fun ensureLastLine() {
    val last = markdown.lines.last().kind as? Kind.Block ?: return
    if (room(last.index) == null) return
    val end = markdown.text.length
    apply(EditorChange(Range.at(end), "\n", Range.at(end + 1)))
  }

  fun focusChanged(isFocused: Boolean) {
    state.isEditing = isFocused
    deselectBlock()
    if (isFocused) {
      ensureLastLine()
      selectionChanged(isAnimated = true)
    } else {
      state.trigger = null
      restyle(setReveals(isAnimated = true))
    }
  }

  private fun updateState() {
    val editing = editing
    val line = markdown.lines[markdown.lineIndex(selection.from)]
    state.wraps = MarkdownEditing.Wrap.entries.filter(editing::isWrapped).toSet()
    state.headingLevel = editing.headingLevel
    state.line = line.kind
    state.isQuote = line.quote > 0
    state.canUndo = undoing.canUndo
    state.canRedo = undoing.canRedo
  }

  private fun updateTrigger() {
    state.trigger = if (state.isEditing && styler.display != Preferences.MarkdownDisplay.SOURCE) editing.trigger(app.preferences.blockTrigger) else null
  }

  // Where things are

  /** Rows of text of a line of the note: their top and bottom, in the text's coordinates. */
  fun lineRect(index: Int): Pair<Float, Float> {
    val layout = body.layout ?: return 0f to 0f
    val line = markdown.lines[index]
    val first = layout.getLineForOffset(minOf(line.range.from, text.length))
    val last = layout.getLineForOffset(minOf(line.range.to, text.length))
    return layout.getLineTop(first).toFloat() to layout.getLineBottom(last).toFloat()
  }

  /** Where the text of a line's first row stands. */
  fun baseline(index: Int): Float {
    val layout = body.layout ?: return 0f
    return layout.getLineBaseline(layout.getLineForOffset(minOf(markdown.lines[index].range.from, text.length))).toFloat()
  }

  fun caretHeight(): Pair<Float, Float>? {
    val layout = body.layout ?: return null
    if (markdown.text.length != text.length) return null
    val at = body.selectionEnd.coerceIn(0, text.length)
    val line = markdown.lines[markdown.lineIndex(at)]
    if ((line.kind as? Kind.Block)?.let { room(it.index) } != null) return null
    val face = styler.face(line)
    val base = layout.getLineBaseline(layout.getLineForOffset(at))
    return (base + face.ascent * 0.98f) to (base + face.descent.toFloat())
  }

  fun paint(canvas: android.graphics.Canvas) = painter.paint(canvas)

  /** The letter at a place, none beside the text. */
  private fun letter(x: Float, y: Float): Int? {
    val layout = body.layout ?: return null
    if (text.isEmpty() || y < 0 || y > layout.height) return null
    val row = layout.getLineForVertical(y.toInt())
    val near = 4 * styler.dp
    if (x < layout.getLineLeft(row) - near || x > layout.getLineRight(row) + near) return null
    val offset = layout.getOffsetForHorizontal(row, x)
    return (if (x < layout.getPrimaryHorizontal(offset)) offset - 1 else offset).coerceIn(layout.getLineStart(row), maxOf(layout.getLineStart(row), layout.getLineEnd(row) - 1))
  }

  fun hit(x: Float, y: Float): NoteText.Hit? {
    if (styler.display == Preferences.MarkdownDisplay.SOURCE || markdown.text.length != text.length) return null
    painter.check(x, y)?.let { line -> return NoteText.Hit(isLink = false) { toggleTask(line) } }
    val at = letter(x, y) ?: return null
    if (at >= markdown.text.length) return null
    val line = markdown.lines[markdown.lineIndex(at)]
    if (line.kind is Kind.Block) return null
    val span = MarkdownInline.spans(markdown.text, line.content).lastOrNull { at in it.content && LinkTarget.of(it.kind) != null } ?: return null
    // Being edited: the tap puts the caret in it.
    if (state.isEditing && span.markers.any { shown(it) > 0 }) return null
    val target = LinkTarget.of(span.kind) ?: return null
    return NoteText.Hit(isLink = true) {
      endEditing()
      app.open(target, note)
    }
  }

  fun toggleTask(line: Int) {
    val change = editing.toggleTask(line) ?: return
    haptic()
    painter.toggled(line)
    apply(change, keepsScroll = true)
  }

  fun haptic() {
    if (styler.look.haptics) body.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY)
  }

  fun scrollTo(offset: Int) {
    val y = body.top + lineRect(markdown.lineIndex(offset.coerceIn(0, markdown.text.length))).first - 12 * styler.dp
    if (styler.look.reducesMotion) scroll.scrollTo(0, y.toInt()) else scroll.smoothScrollTo(0, y.toInt())
  }

  // Finding

  fun find(query: String) {
    val matches = if (query.isEmpty()) emptyList() else buildList {
      var at = markdown.text.indexOf(query, ignoreCase = true)
      while (at >= 0) {
        add(at upTo at + query.length)
        at = markdown.text.indexOf(query, at + query.length, ignoreCase = true)
      }
    }
    state.find = Find(query, matches, 0)
    showMatch()
  }

  fun findNext(step: Int) {
    val find = state.find?.takeIf { it.matches.isNotEmpty() } ?: return
    state.find = find.copy(at = Math.floorMod(find.at + step, find.matches.size))
    showMatch()
  }

  fun endFind() {
    state.find = null
    body.invalidate()
  }

  private fun showMatch() {
    state.find?.let { find -> find.matches.getOrNull(find.at)?.let { scrollTo(it.from) } }
    body.invalidate()
  }

  /** The note left the screen for good. */
  fun close() {
    flush()
    items.forEach { it?.dispose() }
  }

  companion object {
    const val MARGIN = 22
    private const val FIRST_ID = 0x51 shl 8
    private const val REVEAL_NANOS = 180_000_000f
  }
}

/** The changes to take back, typing in pieces of about a word. */
private class UndoStack {
  class Edit(var start: Int, var removed: String, var inserted: String, val caret: Range, val isTyping: Boolean, var time: Long = System.nanoTime())

  private val done = ArrayDeque<Edit>()
  private val undone = ArrayDeque<Edit>()
  val canUndo get() = done.isNotEmpty()
  val canRedo get() = undone.isNotEmpty()

  fun clear() {
    done.clear()
    undone.clear()
  }

  fun add(edit: Edit) {
    undone.clear()
    val last = done.lastOrNull()
    if (last != null && last.isTyping && edit.isTyping && edit.time - last.time < 1_500_000_000L && '\n' !in edit.inserted) {
      val startsWord = edit.inserted.firstOrNull()?.isWhitespace() == false && last.inserted.lastOrNull()?.isWhitespace() == true
      if (edit.removed.isEmpty() && last.removed.isEmpty() && edit.start == last.start + last.inserted.length && !startsWord) {
        last.inserted += edit.inserted
        last.time = edit.time
        return
      }
      if (edit.inserted.isEmpty() && last.inserted.isEmpty() && edit.start + edit.removed.length == last.start) {
        last.removed = edit.removed + last.removed
        last.start = edit.start
        last.time = edit.time
        return
      }
    }
    done += edit
    if (done.size > 500) done.removeFirst()
  }

  fun undo(): EditorChange? = done.removeLastOrNull()?.let {
    undone += it
    EditorChange(it.start upTo it.start + it.inserted.length, it.removed, it.caret)
  }

  fun redo(): EditorChange? = undone.removeLastOrNull()?.let {
    done += it
    EditorChange(it.start upTo it.start + it.removed.length, it.inserted, Range.at(it.start + it.inserted.length))
  }
}
