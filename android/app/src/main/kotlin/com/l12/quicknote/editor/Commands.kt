package com.l12.quicknote.editor

import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.annotation.DrawableRes
import androidx.annotation.RequiresApi
import com.l12.quicknote.AppModel
import com.l12.quicknote.AppSheet
import com.l12.quicknote.R
import com.l12.quicknote.copy
import com.l12.quicknote.core.CellPosition
import com.l12.quicknote.core.EditorChange
import com.l12.quicknote.core.FormulaEditing
import com.l12.quicknote.core.MarkdownEditing
import com.l12.quicknote.core.MarkdownTable
import com.l12.quicknote.core.MarkdownText.BlockKind
import com.l12.quicknote.core.MarkdownText.Kind
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.NoteLinks
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.core.Range
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.core.upTo
import com.l12.quicknote.open
import com.l12.quicknote.openFile
import com.l12.quicknote.openWeb
import com.l12.quicknote.shared.FileKind
import com.l12.quicknote.shared.LinkTarget
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/** A block of the block menu: what it's called and what it puts in the note. */
enum class BlockChoice(val label: String, @DrawableRes val icon: Int, private val words: String) {
  HEADING1("Heading 1", R.drawable.ic_format_size, "title h1"),
  HEADING2("Heading 2", R.drawable.ic_format_size, "subtitle h2"),
  HEADING3("Heading 3", R.drawable.ic_format_size, "h3"),
  BULLET("Bulleted list", R.drawable.ic_format_list_bulleted, "ul list"),
  ORDERED("Numbered list", R.drawable.ic_format_list_numbered, "ol ordered"),
  TASK("Checklist", R.drawable.ic_checklist, "todo task checkbox"),
  TABLE("Table", R.drawable.ic_table_chart, "grid spreadsheet formula"),
  FILE("Image or file", R.drawable.ic_image, "attach attachment photo picture pdf video document"),
  CALLOUT("Callout", R.drawable.ic_info, "note info warning tip"),
  QUOTE("Quote", R.drawable.ic_format_quote, "blockquote"),
  CODE("Code", R.drawable.ic_code, "snippet pre"),
  MATH("Math", R.drawable.ic_function, "latex tex equation formula"),
  PIE("Pie chart", R.drawable.ic_pie_chart, "donut data"),
  GRAPH("Function graph", R.drawable.ic_show_chart, "plot curve"),
  SPOILER("Spoiler", R.drawable.ic_visibility_off, "collapse toggle details hidden"),
  EMBED("Web page", R.drawable.ic_public, "iframe embed website"),
  DIVIDER("Divider", R.drawable.ic_horizontal_rule, "separator rule line"),
  LINK("Link", R.drawable.ic_link, "url"),
  NOTE_LINK("Link to a note", R.drawable.ic_description, "wiki reference");

  private fun rank(query: String): Int? {
    val name = label.lowercase()
    return when {
      name.startsWith(query) -> 0
      name.split(' ').any { it.startsWith(query) } -> 1
      words.split(' ').any { it.startsWith(query) } -> 2
      else -> null
    }
  }

  companion object {
    /** The ones a query means, names before other words. */
    fun matching(given: String): List<BlockChoice> {
      val query = given.lowercase()
      if (query.isEmpty()) return entries
      return entries.mapNotNull { choice -> choice.rank(query)?.let { choice to it } }.sortedBy { it.second }.map { it.first }
    }
  }
}

fun Editor.perform(action: FormatAction) {
  when (action) {
    FormatAction.BLOCK -> {
      // The same menu as typing the character gives.
      focus()
      insertTyped(app.preferences.blockTrigger)
    }
    FormatAction.HEADING -> apply(editing.setHeading(if (editing.headingLevel == 0) 1 else if (editing.headingLevel >= 3) 0 else editing.headingLevel + 1))
    FormatAction.BOLD -> apply(editing.toggle(MarkdownEditing.Wrap.BOLD))
    FormatAction.ITALIC -> apply(editing.toggle(MarkdownEditing.Wrap.ITALIC))
    FormatAction.STRIKETHROUGH -> apply(editing.toggle(MarkdownEditing.Wrap.STRIKETHROUGH))
    FormatAction.HIGHLIGHT -> apply(editing.toggle(MarkdownEditing.Wrap.HIGHLIGHT))
    FormatAction.CODE -> apply(editing.toggle(MarkdownEditing.Wrap.CODE))
    FormatAction.CHECKLIST -> toggle(MarkdownEditing.Prefix.TASK)
    FormatAction.BULLETS -> toggle(MarkdownEditing.Prefix.BULLET)
    FormatAction.NUMBERS -> toggle(MarkdownEditing.Prefix.ORDERED)
    FormatAction.QUOTE -> toggle(MarkdownEditing.Prefix.QUOTE)
    FormatAction.OUTDENT -> apply(editing.outdent())
    FormatAction.INDENT -> apply(editing.indent())
    FormatAction.NOTE_LINK -> {
      focus()
      apply(editing.noteLink(), isTyping = true)
    }
    FormatAction.LINK -> {
      focus()
      apply(editing.link())
    }
    FormatAction.ATTACH -> state.attach = AttachSource.PHOTOS
    FormatAction.TABLE -> insert(BlockChoice.TABLE)
    FormatAction.MATH -> insert(BlockChoice.MATH)
    FormatAction.DATE -> apply(editing.insert(LocalDate.now().toString()))
    FormatAction.UNDO -> undo()
    FormatAction.REDO -> redo()
    FormatAction.HIDE_KEYBOARD -> endEditing()
  }
}

private fun Editor.focus() {
  if (!body.isFocused) focusBody()
}

/** From the bars with the keyboard away: at the note's end. */
private fun Editor.goToEnd() = select(Range.at(markdown.text.length))

private fun Editor.toggle(prefix: MarkdownEditing.Prefix) {
  if (!state.isEditing) {
    goToEnd()
    focus()
    if (prefix == MarkdownEditing.Prefix.TASK && markdown.lines.last().kind != Kind.Blank) return apply(editing.insertBlock("- [ ] "))
  }
  apply(editing.toggle(prefix))
}

private fun Editor.insertTyped(text: String) {
  val at = selection.from
  val isAtStart = at == 0 || markdown.text[at - 1] in " \n" || markdown.lines[markdown.lineIndex(at)].marker.to == at
  apply(editing.insert((if (isAtStart) "" else " ") + text), isTyping = true)
}

// Suggestions

fun Editor.choose(suggestion: NoteLinks.Suggestion) = linkTo(suggestion.link)

/** Also to a note there isn't yet. */
fun Editor.linkTo(name: String) {
  val trigger = state.trigger as? MarkdownEditing.Trigger.NoteLink ?: return
  val text = "[[$name]]"
  apply(EditorChange(trigger.range, text, Range.at(trigger.range.from + text.length)))
  state.trigger = null
}

fun Editor.choose(block: BlockChoice) {
  (state.trigger as? MarkdownEditing.Trigger.Block)?.let { apply(EditorChange(it.range, "", Range.at(it.range.from))) }
  state.trigger = null
  insert(block)
}

// Blocks

fun Editor.insert(kind: BlockChoice) {
  if (!state.isEditing) goToEnd()
  when (kind) {
    BlockChoice.HEADING1 -> apply(editing.setHeading(1))
    BlockChoice.HEADING2 -> apply(editing.setHeading(2))
    BlockChoice.HEADING3 -> apply(editing.setHeading(3))
    BlockChoice.BULLET -> apply(editing.toggle(MarkdownEditing.Prefix.BULLET))
    BlockChoice.ORDERED -> apply(editing.toggle(MarkdownEditing.Prefix.ORDERED))
    BlockChoice.TASK -> apply(editing.toggle(MarkdownEditing.Prefix.TASK))
    BlockChoice.QUOTE -> apply(editing.toggle(MarkdownEditing.Prefix.QUOTE))
    BlockChoice.CALLOUT -> apply(editing.insertBlock("> [!note] Note\n> ", caret = 17))
    BlockChoice.CODE -> apply(editing.insertBlock("```\n\n```", caret = 4))
    BlockChoice.DIVIDER -> apply(editing.insertBlock("---", caret = 4))
    BlockChoice.LINK -> apply(editing.link())
    BlockChoice.NOTE_LINK -> apply(editing.noteLink(), isTyping = true)
    BlockChoice.FILE -> state.attach = AttachSource.PHOTOS
    BlockChoice.TABLE ->
      insertAndFind("| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |")?.let { item(it)?.table?.begin(CellPosition(0, 0), selectsAll = true) }
    BlockChoice.MATH -> edit(insertAndFind("$$\nx\n$$"), isNew = true)
    BlockChoice.EMBED -> edit(insertAndFind("```qn-embed\nhttps://\n```"), isNew = true)
    BlockChoice.PIE -> edit(insertAndFind("```qn-pie\nFirst: 50\nSecond: 30\nThird: 20\n```"), isNew = true)
    BlockChoice.GRAPH -> edit(insertAndFind("```qn-graph\nsin(x)\n```"), isNew = true)
    BlockChoice.SPOILER -> edit(insertAndFind("```qn-spoiler Spoiler\n\n```"), isNew = true)
  }
}

/** Puts a block in and says which one it is now. */
private fun Editor.insertAndFind(text: String): Int? {
  val change = editing.insertBlock(text)
  val caret = minOf(change.selection.from + 1, change.range.from + change.text.length)
  apply(change.copy(selection = Range.at(caret)))
  val start = change.range.from + if (change.text.startsWith("\n")) 1 else 0
  return markdown.blocks.indexOfFirst { it.range.from == start }.takeIf { it >= 0 }
}

/** Files that are in the vault now, by their names and paths. */
private fun Editor.insertFiles(files: List<Pair<String, String>>) {
  if (files.isEmpty()) return
  if (!state.isEditing && selection.to == 0) goToEnd()
  apply(editing.insertBlock(files.joinToString("\n") { (name, path) -> "![${name.filter { it !in "[]" }}](${VaultPath.markdownDestination(path)})" }))
}

/** Copies what was picked into the vault, and shows it in the note. Photos are named by the day. */
fun Editor.attach(addresses: List<Uri>, arePhotos: Boolean = false) {
  if (addresses.isEmpty()) return
  app.attempt {
    insertFiles(addresses.map { address ->
      var name = nameOf(address)
      val isVideo = context.contentResolver.getType(address)?.startsWith("video/") == true
      if (arePhotos) name = "${if (isVideo) "Video" else "Photo"} ${DateTimeFormatter.ofPattern("yyyy-MM-dd HH.mm").format(LocalDateTime.now())}.${name.substringAfterLast('.')}"
      var data = withContext(Dispatchers.IO) { context.contentResolver.openInputStream(address)?.use { it.readBytes() } } ?: error("“$name” can’t be read")
      // HEIC pictures don't show on the desktop.
      if (Build.VERSION.SDK_INT >= 28 && name.substringAfterLast('.').lowercase() in setOf("heic", "heif")) jpeg(data)?.let {
        data = it
        name = name.substringBeforeLast('.') + ".jpg"
      }
      name to store.attach(data, name)
    })
  }
}

@RequiresApi(28)
private suspend fun jpeg(data: ByteArray): ByteArray? = withContext(Dispatchers.IO) {
  runCatching {
    val picture = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data))) { decoder, _, _ -> decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE }
    ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
  }.getOrNull()
}

private suspend fun Editor.nameOf(address: Uri): String = withContext(Dispatchers.IO) {
  val shown = runCatching {
    context.contentResolver.query(address, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
  }.getOrNull()
  val name = shown ?: address.lastPathSegment?.substringAfterLast('/') ?: "File"
  if ('.' in name) name else {
    val type = context.contentResolver.getType(address)
    val ending = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: return@withContext name
    "${if (shown == null && type?.startsWith("image/") == true) "Image" else name}.$ending"
  }
}

// Editing a block in a sheet

fun Editor.edit(index: Int?, isNew: Boolean = false) {
  val block = index?.let(markdown.blocks::getOrNull) ?: return
  val body = markdown[block.body]
  val edit = when (val kind = block.kind) {
    BlockKind.Pie -> BlockEdit(BlockEdit.Kind.PIE, index, body = body)
    BlockKind.Graph -> BlockEdit(BlockEdit.Kind.GRAPH, index, body = body)
    BlockKind.Math -> BlockEdit(BlockEdit.Kind.MATH, index, body = body)
    BlockKind.Embed -> BlockEdit(BlockEdit.Kind.EMBED, index, body = body)
    is BlockKind.Spoiler -> BlockEdit(BlockEdit.Kind.SPOILER, index, kind.title, body)
    is BlockKind.File -> BlockEdit(BlockEdit.Kind.IMAGE, index, kind.name, kind.destination, kind.width)
    else -> return
  }
  editedItem = item(index)
  endEditing()
  app.sheet = AppSheet.Block(this, edit.copy(isNew = isNew))
}

fun Editor.save(edit: BlockEdit) {
  // A sync may have put lines above it, or taken it away.
  val index = editedItem.let { if (it == null) edit.index else index(it) }
  if (index == null) return app.show("That block isn’t in the note any more", R.drawable.ic_warning)
  val block = markdown.blocks.getOrNull(index) ?: return
  val source = markdown[block.range]

  /** In the fence it has, longer than any in the text. */
  fun fenced(info: String): String {
    var fence = source.takeWhile { it == '`' || it == '~' }
    if (fence.length < 3) fence = "```"
    while (fence in edit.body) fence += fence.first()
    return "$fence$info\n${edit.body}\n$fence"
  }

  val kind = block.kind
  val text = when {
    edit.kind == BlockEdit.Kind.PIE && kind == BlockKind.Pie -> fenced("qn-pie")
    edit.kind == BlockEdit.Kind.GRAPH && kind == BlockKind.Graph -> fenced("qn-graph")
    edit.kind == BlockEdit.Kind.EMBED && kind == BlockKind.Embed -> fenced("qn-embed")
    edit.kind == BlockEdit.Kind.SPOILER && kind is BlockKind.Spoiler -> fenced("qn-spoiler ${edit.title.lines().filter { it.isNotEmpty() }.joinToString(" ")}")
    edit.kind == BlockEdit.Kind.MATH && kind == BlockKind.Math -> if (source.startsWith("$$")) "$$\n${edit.body}\n$$" else fenced("math")
    edit.kind == BlockEdit.Kind.IMAGE && kind is BlockKind.File ->
      "![${edit.title.filter { it !in "[]|\n" }}${edit.width?.let { "|$it" } ?: ""}](${VaultPath.markdownDestination(edit.body)})"
    else -> return
  }
  replaceBlock(index, text)
}

fun Editor.copyBlock(item: BlockHost) {
  index(item)?.let { app.copy(markdown[markdown.blocks[it].range], "Markdown copied") }
}

// Pasting

private fun images(clip: ClipData): List<Uri> =
  if (NoteText.isImage(clip.description)) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else emptyList()

/** True when the paste is done here. */
fun Editor.paste(): Boolean {
  val clip = context.getSystemService(ClipboardManager::class.java).primaryClip?.takeIf { it.itemCount > 0 } ?: return false
  images(clip).takeIf { it.isNotEmpty() }?.let {
    attach(it)
    return true
  }
  val text = clip.getItemAt(0).coerceToText(context)?.toString()?.replace("\r\n", "\n")?.replace('\r', '\n') ?: return false
  if (styler.display == Preferences.MarkdownDisplay.SOURCE) {
    apply(editing.insert(text))
    return true
  }
  // An address over selected text makes it a link.
  val trimmed = text.trim()
  val selection = selection
  val grid = FormulaEditing.pastedGrid(text)
  when {
    !selection.isEmpty && FileKind.isWeb(trimmed) && trimmed.none { it.isWhitespace() } && '\n' !in markdown[selection] -> apply(editing.link(trimmed))
    grid != null && grid.size > 1 && grid.maxOf { it.size } > 1 -> apply(editing.insertBlock(MarkdownTable(grid).markdown))
    else -> apply(editing.insert(text))
  }
  return true
}

/** Pictures from the keyboard, or dropped on the note. */
fun Editor.receive(clip: ClipData): Boolean = images(clip).takeIf { it.isNotEmpty() }?.let { attach(it) } != null

// Links

fun AppModel.open(target: LinkTarget, from: Note?) {
  when (target) {
    is LinkTarget.Web -> openWeb(target.address)
    is LinkTarget.Note -> openNote(target.target)
    is LinkTarget.File -> {
      val path = Uri.decode(target.path)
      val file = store?.file(target.path, from)
      val note = store?.noteAt(path) ?: store?.noteAt("$path.md") ?: store?.noteAt(VaultPath.join(from?.folder ?: "", path))
      if (file != null) openFile(file) else if (note != null) open(note.id) else show("“${VaultPath.name(path)}” isn’t in this vault", R.drawable.ic_folder_off)
    }
  }
}

/** The note a `[[link]]` names, made when there is none. */
fun AppModel.openNote(name: String) {
  val store = store ?: return
  store.resolve(name)?.let { return open(it.id) }
  val place = NoteLinks.place(name) ?: return
  show("There’s no note called “${place.title}” yet", R.drawable.ic_note_add, "Create") {
    if (this.store === store) open(store.create(place.folder, place.title).id)
  }
}
