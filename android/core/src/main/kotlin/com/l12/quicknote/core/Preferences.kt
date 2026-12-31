package com.l12.quicknote.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * How the app looks and what it shows where. Everything has a default, and a
 * value this version doesn't know (from a newer one, or a damaged file) falls
 * back to it alone, never the rest along with it.
 */
@Serializable
data class Preferences(
  // Look

  /** `system`, a built-in theme's id or `custom:<name>`. */
  val theme: String = "system",
  /** Over the theme's accent. */
  val accent: ThemeColor? = null,
  val customThemes: List<Theme> = emptyList(),
  val shape: Shape = Shape(),
  val interfaceFont: Font = Font.ALLO,
  val noteFont: Font = Font.ALLO,
  /** Allo’s round ɑ, without the curve over it, as in the desktop app. */
  val hasRoundA: Boolean = true,
  /** In sp: the system's text size scales it. */
  val fontSize: Double = 17.0,
  val lineSpacing: Double = 1.3,
  /** Bars and buttons in the accent's glass instead of clear. */
  val tintsGlass: Boolean = false,
  val reducesMotion: Boolean = false,
  val haptics: Boolean = true,

  // Editor

  val markdownDisplay: MarkdownDisplay = MarkdownDisplay.NEAR_CARET,
  /** What opens the block menu. */
  val blockTrigger: String = ":",
  val spellcheck: Boolean = true,
  val autocorrect: Boolean = true,
  /**
   * Load web embeds without being asked. Off: a site only hears from the phone
   * when its embed is tapped.
   */
  val loadsEmbeds: Boolean = false,
  val dailyFolder: String = "Journal",
  /** New notes go in the folder being looked at, not the vault's top. */
  val newNotesInFolder: Boolean = true,

  // Bars

  /** Beside the settings button, which always stays. */
  val homeTop: List<HomeAction> = emptyList(),
  /** Beside the search field. */
  val homeBar: List<HomeAction> = listOf(HomeAction.NEW_NOTE),
  val noteBarLeading: List<NoteAction> = listOf(NoteAction.CHECKLIST, NoteAction.ATTACH),
  val noteBarTrailing: List<NoteAction> = listOf(NoteAction.NEW_NOTE),
  /** Beside the ⋯ menu. */
  val noteTop: List<NoteAction> = emptyList(),
  val noteMenu: List<NoteAction> = listOf(
    NoteAction.PIN, NoteAction.MOVE, NoteAction.RENAME, NoteAction.DUPLICATE, NoteAction.FIND, NoteAction.OUTLINE, NoteAction.MENTIONS,
    NoteAction.GRAPH, NoteAction.MARKDOWN, NoteAction.COPY, NoteAction.INFO, NoteAction.DELETE,
  ),
  val formatBar: List<FormatAction> = listOf(
    FormatAction.BLOCK, FormatAction.HEADING, FormatAction.BOLD, FormatAction.ITALIC, FormatAction.STRIKETHROUGH, FormatAction.CHECKLIST,
    FormatAction.BULLETS, FormatAction.NUMBERS, FormatAction.OUTDENT, FormatAction.INDENT, FormatAction.NOTE_LINK, FormatAction.LINK,
    FormatAction.ATTACH, FormatAction.HIGHLIGHT, FormatAction.CODE, FormatAction.QUOTE, FormatAction.UNDO, FormatAction.REDO,
  ),

  val list: NoteList = NoteList(),

  // Home

  /** In order. `NOTES` (all of them) can move but always stays. */
  val home: List<HomeSection> = listOf(HomeSection.PINNED, HomeSection.FOLDERS, HomeSection.NOTES),
  /** How many rows the tasks and recent notes sections show. */
  val sectionRows: Int = 5,
) {
  @Serializable
  enum class Font {
    /** The desktop app’s font. */
    @SerialName("allo") ALLO,
    @SerialName("system") SYSTEM, @SerialName("rounded") ROUNDED, @SerialName("serif") SERIF, @SerialName("monospaced") MONOSPACED
  }

  @Serializable
  enum class MarkdownDisplay {
    /** Marks show around the caret. */
    @SerialName("nearCaret") NEAR_CARET,
    @SerialName("hidden") HIDDEN,
    /** Everything as written. */
    @SerialName("source") SOURCE,
  }

  /** What can be done with a note, from its bars, menu, rows and swipes. */
  @Serializable
  enum class NoteAction {
    @SerialName("checklist") CHECKLIST, @SerialName("attach") ATTACH, @SerialName("newNote") NEW_NOTE, @SerialName("format") FORMAT,
    @SerialName("table") TABLE, @SerialName("noteLink") NOTE_LINK, @SerialName("undo") UNDO, @SerialName("redo") REDO, @SerialName("find") FIND,
    @SerialName("pin") PIN, @SerialName("move") MOVE, @SerialName("rename") RENAME, @SerialName("duplicate") DUPLICATE,
    @SerialName("outline") OUTLINE, @SerialName("mentions") MENTIONS, @SerialName("graph") GRAPH, @SerialName("markdown") MARKDOWN,
    @SerialName("copy") COPY, @SerialName("info") INFO, @SerialName("dailyNote") DAILY_NOTE, @SerialName("delete") DELETE;

    companion object {
      /** What makes sense on a row in the list. */
      val forRows = listOf(PIN, MOVE, RENAME, DUPLICATE, COPY, DELETE)
    }
  }

  @Serializable
  enum class HomeAction {
    @SerialName("newNote") NEW_NOTE, @SerialName("dailyNote") DAILY_NOTE, @SerialName("newTask") NEW_TASK, @SerialName("newFolder") NEW_FOLDER,
    @SerialName("graph") GRAPH, @SerialName("viewOptions") VIEW_OPTIONS, @SerialName("syncNow") SYNC_NOW
  }

  @Serializable
  enum class FormatAction {
    @SerialName("block") BLOCK, @SerialName("heading") HEADING, @SerialName("bold") BOLD, @SerialName("italic") ITALIC,
    @SerialName("strikethrough") STRIKETHROUGH, @SerialName("highlight") HIGHLIGHT, @SerialName("code") CODE,
    @SerialName("checklist") CHECKLIST, @SerialName("bullets") BULLETS, @SerialName("numbers") NUMBERS, @SerialName("quote") QUOTE,
    @SerialName("outdent") OUTDENT, @SerialName("indent") INDENT, @SerialName("noteLink") NOTE_LINK, @SerialName("link") LINK,
    @SerialName("attach") ATTACH, @SerialName("table") TABLE, @SerialName("math") MATH, @SerialName("date") DATE, @SerialName("undo") UNDO,
    @SerialName("redo") REDO, @SerialName("hideKeyboard") HIDE_KEYBOARD
  }

  @Serializable
  enum class HomeSection {
    @SerialName("capture") CAPTURE, @SerialName("pinned") PINNED, @SerialName("folders") FOLDERS, @SerialName("tasks") TASKS,
    @SerialName("calendar") CALENDAR, @SerialName("recent") RECENT, @SerialName("tags") TAGS, @SerialName("notes") NOTES
  }

  @Serializable
  data class NoteList(
    val layout: Layout = Layout.LIST,
    val grouping: Grouping = Grouping.DATE,
    val sort: Sort = Sort.MODIFIED,
    val isReversed: Boolean = false,
    val previewLines: Int = 1,
    val showsDate: Boolean = true,
    val showsFolder: Boolean = true,
    val showsThumbnail: Boolean = true,
    val leadingSwipe: List<NoteAction> = listOf(NoteAction.PIN),
    val trailingSwipe: List<NoteAction> = listOf(NoteAction.DELETE, NoteAction.MOVE),
  ) {
    @Serializable
    enum class Layout { @SerialName("list") LIST, @SerialName("compact") COMPACT, @SerialName("gallery") GALLERY }

    @Serializable
    enum class Grouping { @SerialName("date") DATE, @SerialName("folder") FOLDER, @SerialName("none") NONE }

    @Serializable
    enum class Sort { @SerialName("modified") MODIFIED, @SerialName("created") CREATED, @SerialName("title") TITLE }
  }

  // Themes

  /** The theme to draw with. `system` follows the phone. */
  fun theme(systemIsDark: Boolean): Theme {
    val chosen = Theme.builtIn.firstOrNull { it.id == theme }?.theme
      ?: customThemes.firstOrNull { CUSTOM + it.name == theme }
      ?: if (systemIsDark) Theme.systemDark else Theme.systemLight
    return if (accent == null) chosen else chosen.setting(Theme.Key.ACCENT, accent).setting(Theme.Key.ACCENT_SOFT, accent)
  }

  /** With a theme added under a name of its own, and selected. */
  fun adding(theme: Theme, replacing: String? = null): Preferences {
    val others = customThemes.filter { it.name != replacing }
    val base = theme.name.trimmed().ifEmpty { "My theme" }
    var name = base
    var n = 2
    while (others.any { it.name == name }) name = "$base ${n++}"
    return copy(customThemes = others + theme.copy(name = name), theme = CUSTOM + name, shape = theme.shape ?: shape)
  }

  fun removingTheme(name: String): Preferences =
    copy(customThemes = customThemes.filter { it.name != name }, theme = if (theme == CUSTOM + name) "system" else theme)

  // Reading and writing

  fun encoded(): String = json.encodeToString(this)

  companion object {
    const val CUSTOM = "custom:"
    val fontSizes = 12.0..26.0
    val lineSpacings = 1.0..2.0
    val sectionRowCounts = 3..12
    val blockTriggers = listOf(":", "/")

    private val json = Json { encodeDefaults = true; ignoreUnknownKeys = true; explicitNulls = false }

    fun read(text: String): Preferences {
      val file = runCatching { json.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return Preferences()
      val read = lenient(serializer(), file, Preferences())
      return read.copy(
        shape = read.shape.limited,
        fontSize = read.fontSize.coerceIn(fontSizes),
        lineSpacing = read.lineSpacing.coerceIn(lineSpacings),
        blockTrigger = read.blockTrigger.takeIf { it in blockTriggers } ?: ":",
        home = if (HomeSection.NOTES in read.home) read.home else read.home + HomeSection.NOTES,
        sectionRows = read.sectionRows.coerceIn(sectionRowCounts),
        list = read.list.copy(previewLines = read.list.previewLines.coerceIn(0, 3)),
      )
    }

    /**
     * The fallback with every value of `file` that can be read in its place:
     * tried one at a time. Of a list, the items that can be read, each once.
     */
    private fun <T> lenient(serializer: KSerializer<T>, file: JsonObject, fallback: T): T {
      var known = json.encodeToJsonElement(serializer, fallback) as JsonObject
      fun tried(key: String, value: JsonElement): Boolean {
        val next = JsonObject(known + (key to value))
        val isRead = runCatching { json.decodeFromJsonElement(serializer, next) }.isSuccess
        if (isRead) known = next
        return isRead
      }
      for ((key, value) in file) {
        if (key == "list" && value is JsonObject && serializer.descriptor.serialName == serializer().descriptor.serialName) {
          tried(key, json.encodeToJsonElement(NoteList.serializer(), lenient(NoteList.serializer(), value, NoteList())))
        } else if (value is JsonArray) {
          val items = value.distinct().filter { item -> tried(key, JsonArray(listOf(item))) }
          tried(key, JsonArray(items))
        } else tried(key, value)
      }
      return json.decodeFromJsonElement(serializer, known)
    }
  }
}
