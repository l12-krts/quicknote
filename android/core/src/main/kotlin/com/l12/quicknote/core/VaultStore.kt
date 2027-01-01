package com.l12.quicknote.core

import java.io.File
import java.text.Collator
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield

/**
 * One open vault: its notes, all loaded, so search, links and the graph are
 * instant; its folders and attachments; and every change to them. Saves go one
 * at a time, a moment after typing stops; deletes go to the vault's trash. A
 * port of the desktop's vaultStore.js, with the same rules about whose text
 * wins when a file changes under an edit. Used on `scope`'s thread, the main
 * one.
 */
class VaultStore(private val scope: CoroutineScope, val id: String, val folder: VaultFolder) {
  /** A text that couldn't be merged with this device's. */
  class Collision(val path: String, val base: String, val theirs: String)

  /** What a delete took away, for an undo. */
  class Deleted internal constructor(val title: String, internal val notes: List<Note>, internal val folder: String?, internal val trashed: String?)

  private val versionNow = MutableStateFlow(0)
  /**
   * Goes up with every change the interface should show. While typing that's
   * only now and then: `note(id)` always has the latest text.
   */
  val version: StateFlow<Int> = versionNow.asStateFlow()
  private val loadedNow = MutableStateFlow(false)
  val isLoaded: StateFlow<Boolean> = loadedNow.asStateFlow()
  private val saveErrorNow = MutableStateFlow<String?>(null)
  val saveError: StateFlow<String?> = saveErrorNow.asStateFlow()
  private val indexNow = MutableStateFlow(NoteIndex())
  val index: StateFlow<NoteIndex> = indexNow.asStateFlow()

  private val notes = HashMap<String, Note>()
  private var folderPaths = setOf<String>()
  private var filePaths = mapOf<String, String>()
  /** The text of each note's file as last read or written, by path key. */
  private val written = HashMap<String, String>()
  private val dirty = LinkedHashSet<String>()

  private class Save(val job: Job, val first: TimeSource.Monotonic.ValueTimeMark)

  private val saves = HashMap<String, Save>()
  private var isClosed = false
  /** Notes nobody gave a title yet: they get one from their first line. */
  private val untitled = HashSet<String>()
  private var update: Job? = null
  private var cache = Cache()
  private val indexer = NoteIndexer()
  private var indexedVersion = -1
  val searcher = NoteSearcher()

  /** Called after every change this store made to the vault's files. */
  var onDiskChange: (() -> Unit)? = null
  /**
   * Takes a text that couldn't be merged; false when it can't. Without it, the
   * other version is kept as a note of its own.
   */
  var onCollision: (suspend (Collision) -> Boolean)? = null

  private class Cache {
    var list: List<Note>? = null
    var folders: List<String>? = null
    var resolver: LinkResolver? = null
    var paths: Map<String, String>? = null
  }

  // Reading

  /** Every note, the one edited last first. */
  val list: List<Note>
    get() = cache.list ?: notes.values.filter { !it.isDraft }.sortedWith(compareByDescending<Note> { it.modified }.thenBy { it.path }).also { cache.list = it }

  fun note(id: String): Note? = notes[id]

  /** All folders, the ones only notes make up included; not the attachments'. */
  val folders: List<String>
    get() = cache.folders ?: (folderPaths + notes.values.filter { !it.isDraft }.flatMapTo(HashSet()) { chain(it.folder) })
      .filter { VaultPath.key(it) != VaultPath.ATTACHMENTS && !VaultPath.isInside(it, VaultPath.ATTACHMENTS) }
      .sortedWith(::compareNaturally).also { cache.folders = it }

  fun subfolders(parent: String): List<String> = folders.filter { VaultPath.key(VaultPath.parent(it)) == VaultPath.key(parent) }

  /** The notes right in a folder, or anywhere below it too. */
  fun notesIn(folder: String, deep: Boolean = false): List<Note> {
    val key = VaultPath.key(folder)
    return list.filter { VaultPath.key(it.folder) == key || (deep && VaultPath.isInside(it.path, folder)) }
  }

  fun noteAt(path: String): Note? {
    val paths = cache.paths ?: notes.values.filter { !it.isDraft }.associate { VaultPath.key(it.path) to it.id }.also { cache.paths = it }
    return paths[VaultPath.key(path)]?.let { notes[it] }
  }

  private val resolver: LinkResolver get() = cache.resolver ?: LinkResolver(list).also { cache.resolver = it }

  /** The note a `[[link]]` points to. */
  fun resolve(target: String): Note? = resolver.resolve(target)?.let { notes[it] }

  /**
   * The file an image or a link in a note points to, if the vault has it.
   * Paths are from the vault's top; ones beside the note work too.
   */
  fun file(destination: String, from: Note? = null): File? {
    val path = VaultPath.percentDecoded(destination)
    val found = listOfNotNull(path, destination, from?.let { VaultPath.join(it.folder, path) }).firstNotNullOfOrNull { filePaths[VaultPath.key(it)] }
    return found?.let { runCatching { folder.file(it) }.getOrNull() }
  }

  suspend fun updateIndex() {
    val wanted = versionNow.value
    if (indexedVersion == wanted) return
    val made = indexer.index(list)
    indexedVersion = wanted
    indexNow.value = made
  }

  // Telling the interface

  private fun changed(keepingCache: Boolean = false) {
    update?.cancel()
    update = null
    if (!keepingCache) cache = Cache()
    versionNow.value++
  }

  private fun changedByTyping() {
    if (update != null) return
    update = scope.launch {
      delay(TYPING_UPDATES)
      changed(keepingCache = true)
    }
  }

  private fun touchedDisk() {
    onDiskChange?.invoke()
  }

  /**
   * `note` in place of the one with its id, where only its text or times
   * changed: when it's the newest, as the one being typed in is, the sorted
   * list and the links' lookup stay.
   */
  private fun replace(note: Note) {
    notes[note.id] = note
    val list = cache.list
    cache.list = if (list?.firstOrNull()?.id == note.id) listOf(note) + list.drop(1) else null
  }

  // One change at a time

  private val turn = Mutex()

  /** Runs `work` between two saves, to its end. */
  internal suspend fun <T> exclusive(work: suspend () -> T): T = withContext(NonCancellable) { turn.withLock { work() } }

  // Loading

  private class Contents(entries: List<VaultEntry>) {
    val folders = HashSet<String>()
    val files = HashMap<String, String>()
    val notes = mutableListOf<VaultEntry>()
    val isWhole = entries.none { it.isUnreadable }

    init {
      fun isAssets(path: String) = path.endsWith(".assets", ignoreCase = true)
      for (entry in entries) {
        if (entry.isFolder) {
          if (entry.path.isNotEmpty() && !isAssets(entry.path)) folders += entry.path
        } else if (VaultPath.isNote(entry.path) && !isAssets(VaultPath.parent(entry.path))) notes += entry
        else files[VaultPath.key(entry.path)] = entry.path
      }
    }
  }

  private class ReadNote(val entry: VaultEntry, val raw: String, val file: NoteFile)

  private suspend fun read(entries: List<VaultEntry>): List<ReadNote> = onDisk {
    entries.mapNotNull { entry ->
      runCatching { folder.readText(entry.path) }.getOrNull()?.let { ReadNote(entry, it.withUnixLineBreaks, NoteFile.parse(it)) }
    }
  }

  suspend fun load() {
    exclusive {
      if (loadedNow.value) return@exclusive
      val contents = onDisk {
        folder.emptyTrash(System.currentTimeMillis() - KEEPS_TRASH_FOR)
        Contents(folder.scan())
      }
      val read = read(contents.notes)
      folderPaths = contents.folders
      filePaths = contents.files
      val seen = HashSet<String>()
      for (item in read) adopt(item, seen)
      loadedNow.value = true
      changed()
    }
    for (id in dirty.toList()) scheduleSave(id, Duration.ZERO)
  }

  /** A note as its file has it. */
  private fun adopt(item: ReadNote, seen: MutableSet<String>): Note {
    val given = item.file.meta.id
    var id = given ?: ("p:" + VaultPath.key(item.entry.path))
    // A copied file carries the original's id.
    if (!seen.add(id)) {
      id = NoteFile.newID()
      seen += id
    }
    val note = Note(id, item.entry.path, item.file, item.entry.mtime)
    notes[id] = note
    written[VaultPath.key(note.path)] = item.raw
    if (given != null && given != id) dirty += id
    return note
  }

  /**
   * Pick up what changed outside the app (Files, sync): files whose time
   * changed are read again; under unsaved edits the change is merged in.
   */
  suspend fun refresh() {
    if (loadedNow.value) exclusive { readChanges() }
  }

  private suspend fun readChanges() {
    val contents = onDisk { Contents(folder.scan()) }
    // A folder that can't be listed right now says nothing about its notes.
    if (!contents.isWhole) return

    val byPath = notes.values.filter { !it.isDraft }.associateTo(HashMap()) { VaultPath.key(it.path) to it.id }
    val read = read(contents.notes.filter { entry -> byPath[VaultPath.key(entry.path)]?.let { notes[it] }?.mtime != entry.mtime })
    val present = contents.notes.mapTo(HashSet()) { VaultPath.key(it.path) }
    var isChanged = false

    // A note whose file is gone gives up its id: a file renamed or moved
    // outside the app comes back as the same note.
    fun isGone(note: Note) = !note.isDraft && VaultPath.key(note.path) !in present && note.id !in dirty

    for (item in read) {
      val key = VaultPath.key(item.entry.path)
      val existing = byPath[key]?.let { notes[it] }
      if (existing != null) {
        if (written[key] == item.raw) {
          notes[existing.id] = existing.copy(mtime = item.entry.mtime)
          continue
        }
        isChanged = true
        if (existing.id in dirty) {
          merge(existing.id, item.raw, item.entry.mtime)
          continue
        }
      }
      isChanged = true
      val seen = notes.values.filter { it.id != existing?.id && !isGone(it) }.mapTo(HashSet()) { it.id }
      val note = adopt(item, seen)
      if (existing != null && existing.id != note.id) notes -= existing.id
    }
    for ((key, id) in byPath) {
      if (key in present || id in dirty) continue
      // Unless it was read again at its new path just now.
      if (notes[id]?.let { VaultPath.key(it.path) } == key) notes -= id
      written -= key
      isChanged = true
    }
    if (contents.folders != folderPaths || contents.files != filePaths) {
      folderPaths = contents.folders
      filePaths = contents.files
      isChanged = true
    }
    cache = Cache()
    if (isChanged) changed()
    for (id in dirty.toList()) if (id !in saves) scheduleSave(id, Duration.ZERO)
  }

  // Merging

  /**
   * A file changed under a note with unsaved edits. Merged cleanly, the note
   * shows both; otherwise it keeps this device's text and the other version
   * goes to `onCollision`.
   */
  private suspend fun merge(id: String, raw: String, mtime: Double) {
    val note = notes[id] ?: return
    val key = VaultPath.key(note.path)
    val base = written[key] ?: ""
    val result = mergeNoteText(base, note.encoded, raw)
    written[key] = raw
    if (result.clean) {
      val merged = NoteFile.parse(result.text)
      replace(note.copy(content = merged.content, isPinned = merged.meta.pinned, updatedAt = merged.meta.updatedAt ?: note.updatedAt, mtime = mtime))
    } else {
      replace(note.copy(mtime = mtime))
      keep(Collision(note.path, base, raw))
    }
    scheduleSave(id, Duration.ZERO)
  }

  private suspend fun keep(collision: Collision) {
    if (onCollision?.invoke(collision) == true) return
    create(VaultPath.parent(collision.path), VaultPath.title(collision.path) + " (conflict)", NoteFile.parse(collision.theirs).content)
  }

  // For sync (inside `exclusive`)

  internal fun hasUnsaved(id: String): Boolean = id in dirty

  /** Would this text, written to the note's file, merge with the edits not saved yet? */
  internal fun canAbsorb(id: String, raw: String): Boolean {
    val note = notes[id] ?: return false
    return mergeNoteText(written[VaultPath.key(note.path)] ?: "", note.encoded, raw.withUnixLineBreaks).clean
  }

  /** Sync wrote `raw` to a file: its note follows at once. */
  internal suspend fun adoptDisk(path: String, raw: String, mtime: Double) {
    val existing = noteAt(path) ?: return
    val text = raw.withUnixLineBreaks
    if (hasUnsaved(existing.id)) merge(existing.id, text, mtime)
    else {
      val note = adopt(ReadNote(VaultEntry(existing.path, mtime = mtime), text, NoteFile.parse(text)), (notes.keys - existing.id).toHashSet())
      if (note.id != existing.id) notes -= existing.id
    }
    changed()
  }

  /** A file is somewhere else now: its note goes along, unsaved edits and all. */
  internal fun adoptMove(from: String, to: String) {
    val note = noteAt(from)
    val known = written.remove(VaultPath.key(from))
    if (note == null) return
    if (known != null) written[VaultPath.key(to)] = known
    notes[note.id] = note.copy(path = to)
    changed()
  }

  // Saving

  /**
   * The vault's folder goes away or gets another name: nothing is written to
   * where it was any more.
   */
  fun close() {
    isClosed = true
    saves.keys.toList().forEach(::cancelSave)
    dirty.clear()
  }

  private fun scheduleSave(id: String, wait: Duration = SAVE_DELAY) {
    if (isClosed || notes[id]?.isDraft != false) return
    dirty += id
    val first = saves[id]?.first ?: TimeSource.Monotonic.markNow()
    saveAfter(id, minOf(wait, LONGEST_SAVE_DELAY - first.elapsedNow()).coerceAtLeast(Duration.ZERO), first)
  }

  private fun saveAfter(id: String, wait: Duration, first: TimeSource.Monotonic.ValueTimeMark) {
    saves[id]?.job?.cancel()
    saves[id] = Save(scope.launch {
      delay(wait)
      // Even with nothing to wait for, not right away: whoever asked goes on first.
      if (wait == Duration.ZERO) yield()
      saves -= id
      exclusive { save(id) }
    }, first)
  }

  private suspend fun save(id: String) {
    val note = notes[id]
    val text = note?.encoded
    if (isClosed || note == null || text == null || note.isDraft || written[VaultPath.key(note.path)] == text) {
      dirty -= id
      return
    }
    val key = VaultPath.key(note.path)
    val known = written[key]
    try {
      when (val outcome = onDisk { folder.save(note.path, text, known) }) {
        is VaultFolder.SaveOutcome.Changed -> {
          merge(id, outcome.text.withUnixLineBreaks, note.mtime)
          changed()
        }
        is VaultFolder.SaveOutcome.Saved -> {
          written[key] = text
          val current = notes[id]
          if (current != null) replace(current.copy(mtime = outcome.mtime))
          if (current == null || current.encoded == text) dirty -= id
          saveErrorNow.value = null
          touchedDisk()
        }
      }
    } catch (error: Exception) {
      saveErrorNow.value = error.message ?: error.toString()
      // Again a little later; the edit stays in memory meanwhile.
      saveAfter(id, 3.seconds, TimeSource.Monotonic.markNow())
    }
  }

  /** Save everything now. */
  suspend fun flush() = withContext(NonCancellable) {
    // Again when a save found something to merge.
    repeat(3) {
      val pending = saves.keys.toList()
      pending.forEach(::cancelSave)
      exclusive { for (id in pending) save(id) }
      if (saves.isEmpty() || saveErrorNow.value != null) return@withContext
    }
  }

  private fun cancelSave(id: String) {
    saves.remove(id)?.job?.cancel()
  }

  private suspend fun flush(id: String) {
    if (id !in saves && id !in dirty) return
    cancelSave(id)
    exclusive { save(id) }
  }

  // Writing notes

  /**
   * A new, empty note. It isn't in the list and has no file until something is
   * written in it.
   */
  fun draft(folder: String = ""): Note {
    val now = Stamp.text()
    val note = Note(NoteFile.newID(), VaultPath.note(folder, ""), "", now, now, isDraft = true)
    notes[note.id] = note
    untitled += note.id
    return note
  }

  /** Whether the note's title is only a stand-in. */
  fun isUntitled(id: String): Boolean = id in untitled

  private fun keepDraft(id: String, title: String) {
    val note = notes[id]?.takeIf { it.isDraft } ?: return
    notes[id] = note.copy(path = freePath(note.folder, title), isDraft = false)
    addFolders(note.folder)
    changed()
  }

  fun setContent(id: String, content: String) {
    val note = notes[id] ?: return
    if (note.content == content) return
    if (note.isDraft) {
      if (content.trimmed().isEmpty()) return
      keepDraft(id, "Untitled")
    }
    notes[id]?.let { replace(it.edited(content, System.currentTimeMillis())) }
    changedByTyping()
    scheduleSave(id)
  }

  /**
   * An editor that started from `base` has `content` now. When the note was
   * changed since (a sync, or the same note open twice), both changes stay: in
   * one text, or as two notes where they can't be. Returns the note's text.
   */
  fun edit(id: String, base: String, content: String): String {
    val note = notes[id] ?: return content
    if (note.content == base || note.content == content || note.isDraft) {
      setContent(id, content)
      return content
    }
    val merged = mergeText(base, content, note.content)
    if (merged.clean) {
      setContent(id, merged.text)
      return merged.text
    }
    create(note.folder, note.title + " (conflict)", note.content)
    setContent(id, content)
    return content
  }

  /**
   * The note isn't open any more: one without a title gets it from its first
   * line, an empty one goes.
   */
  suspend fun settle(id: String) {
    val note = notes[id] ?: return
    if (!untitled.remove(id)) return
    val title = PlainText.title(note.content)
    if (note.isDraft) notes -= id
    else if (title == null) runCatching { delete(id) }
    else runCatching { relocate(mapOf(id to freePath(note.folder, title, except = id))) }
  }

  fun setPinned(id: String, isPinned: Boolean) {
    val note = notes[id] ?: return
    if (note.isPinned == isPinned) return
    notes[id] = note.copy(isPinned = isPinned)
    changed()
    scheduleSave(id, Duration.ZERO)
  }

  fun create(folder: String = "", title: String = "Untitled", content: String = ""): Note {
    val now = Stamp.text()
    val note = Note(NoteFile.newID(), freePath(folder, title), content, now, now, mtime = System.currentTimeMillis().toDouble())
    notes[note.id] = note
    addFolders(note.folder)
    changed()
    scheduleSave(note.id, Duration.ZERO)
    return note
  }

  fun duplicate(id: String): Note? = notes[id]?.let { create(it.folder, it.title + " copy", it.content) }

  private fun takenPaths(except: String? = null): Set<String> {
    val taken = notes.values.filter { !it.isDraft && it.id != except }.mapTo(HashSet()) { VaultPath.key(it.path) }
    folderPaths.mapTo(taken, VaultPath::key)
    return taken.apply { addAll(filePaths.keys) }
  }

  /** "Title", "Title 1", … in a folder. */
  private fun freePath(folder: String, title: String, except: String? = null): String {
    val taken = takenPaths(except)
    val base = VaultPath.safeSegment(title)
    return generateSequence(0) { it + 1 }.map { VaultPath.note(folder, if (it == 0) base else "$base $it") }.first { VaultPath.key(it) !in taken }
  }

  private fun addFolders(folder: String) {
    folderPaths = folderPaths + chain(folder)
  }

  suspend fun rename(id: String, title: String) {
    val clean = title.trimmed()
    val note = notes[id] ?: return
    if (clean.isEmpty()) return
    if (note.isDraft) {
      untitled -= id
      keepDraft(id, clean)
      scheduleSave(id, Duration.ZERO)
      return
    }
    if (clean != note.title) {
      val path = VaultPath.note(note.folder, clean)
      if (VaultPath.key(path) in takenPaths(except = id)) throw VaultError.Taken(clean)
      untitled -= id
      relocate(mapOf(id to path))
    } else untitled -= id
  }

  suspend fun move(id: String, folder: String) {
    val note = notes[id] ?: return
    if (note.folder == folder || note.isDraft) return
    val path = freePath(folder, note.title, except = id)
    addFolders(folder)
    relocate(mapOf(id to path))
  }

  /** Move notes, on disk and in the links to them. */
  private suspend fun relocate(moves: Map<String, String>) {
    val before = resolver
    try {
      for ((id, path) in moves) {
        flush(id)
        exclusive {
          val from = notes[id]?.path
          if (from == null || from == path) return@exclusive
          // One not saved yet has no file to move.
          if (VaultPath.key(from) in written) onDisk { folder.move(from, path) }
          moved(id, from, path)
          touchedDisk()
        }
      }
      cache = Cache()
      retargetLinks(moves.keys, before)
    } finally {
      changed()
    }
  }

  private fun moved(id: String, from: String, to: String) {
    written.remove(VaultPath.key(from))?.let { written[VaultPath.key(to)] = it }
    notes[id]?.let { notes[id] = it.copy(path = to) }
    cache = Cache()
  }

  /**
   * Links that pointed at a moved note and wouldn't find it any more get its
   * new name.
   */
  private fun retargetLinks(moved: Set<String>, before: LinkResolver) {
    val after = resolver
    val all = list
    for (note in all) {
      val content = WikiLink.retarget(note.content, before) { target ->
        val old = before.resolve(target)
        if (old == null || old !in moved || after.resolve(target) == old) null else notes[old]?.let { NoteLinks.target(it, all) }
      }
      if (content == note.content) continue
      notes[note.id]?.let { notes[note.id] = it.copy(content = content) }
      scheduleSave(note.id, Duration.ZERO)
    }
    cache = Cache()
  }

  // Deleting

  suspend fun delete(id: String): Deleted? {
    val note = notes[id] ?: return null
    cancelSave(id)
    dirty -= id
    notes -= id
    untitled -= id
    changed()
    if (note.isDraft) return null
    val trashed = exclusive {
      // Edits not saved yet go to the trash with it.
      val text = note.encoded
      val isSaved = written.remove(VaultPath.key(note.path)) == text
      onDisk {
        if (!isSaved) folder.write(note.path, text.toByteArray())
        folder.trash(note.path)
      }
    }
    touchedDisk()
    return Deleted(note.title, listOf(note), null, trashed)
  }

  /** A folder and everything in it, to the trash. */
  suspend fun deleteFolder(path: String): Deleted {
    val inside = notesIn(path, deep = true)
    for (note in inside) flush(note.id)
    val trashed = exclusive { onDisk { if (folder.exists(path)) folder.trash(path) else null } }
    for (note in inside) {
      cancelSave(note.id)
      dirty -= note.id
      notes -= note.id
      written -= VaultPath.key(note.path)
    }
    folderPaths = folderPaths.filterTo(HashSet()) { VaultPath.key(it) != VaultPath.key(path) && !VaultPath.isInside(it, path) }
    filePaths = filePaths.filterValues { !VaultPath.isInside(it, path) }
    changed()
    touchedDisk()
    return Deleted(VaultPath.name(path), inside, path, trashed)
  }

  suspend fun restore(deleted: Deleted) {
    val trashed = deleted.trashed ?: return
    bringBack(trashed, deleted.folder ?: deleted.notes.first().let { freePath(it.folder, it.title) })
  }

  /** The notes in the trash, the latest first. */
  suspend fun trashedNotes(): List<VaultFolder.TrashedFile> = onDisk { folder.trashedNotes() }

  suspend fun restore(file: VaultFolder.TrashedFile) = bringBack(file.id, freePath(VaultPath.parent(file.path), file.title))

  private suspend fun bringBack(trashed: String, target: String) {
    exclusive { onDisk { folder.move(trashed, target) } }
    refresh()
    touchedDisk()
  }

  // Folders

  suspend fun createFolder(name: String, parent: String = ""): String {
    val taken = takenPaths()
    val base = VaultPath.safeSegment(name, "New folder")
    val path = generateSequence(0) { it + 1 }.map { VaultPath.join(parent, if (it == 0) base else "$base $it") }.first { VaultPath.key(it) !in taken }
    onDisk { folder.createFolder(path) }
    addFolders(path)
    changed()
    return path
  }

  suspend fun renameFolder(path: String, name: String): String =
    moveFolder(path, VaultPath.join(VaultPath.parent(path), VaultPath.safeSegment(name, "Folder")))

  /** `target`: its full new path. */
  suspend fun moveFolder(path: String, target: String): String {
    if (path == target) return path
    if (VaultPath.isInside(target, path)) throw VaultError.FolderInItself()
    if (VaultPath.key(path) != VaultPath.key(target) && VaultPath.key(target) in takenPaths()) throw VaultError.Taken(VaultPath.name(target))
    val inside = notesIn(path, deep = true)
    for (note in inside) flush(note.id)
    val before = resolver
    fun rebased(inner: String) = target + inner.drop(path.length)
    exclusive {
      onDisk { if (folder.exists(path)) folder.move(path, target) else folder.createFolder(target) }
      for (note in inside) notes[note.id]?.path?.let { moved(note.id, it, rebased(it)) }
      touchedDisk()
    }
    folderPaths = folderPaths.mapTo(HashSet()) { if (VaultPath.key(it) == VaultPath.key(path) || VaultPath.isInside(it, path)) rebased(it) else it }
    addFolders(target)
    filePaths = filePaths.values.map { if (VaultPath.isInside(it, path)) rebased(it) else it }.associateBy(VaultPath::key)
    cache = Cache()
    retargetLinks(inside.mapTo(HashSet()) { it.id }, before)
    changed()
    return target
  }

  // Attachments

  /**
   * Saves a file in the attachments folder, numbered if its name is taken.
   * Returns its vault path.
   */
  suspend fun attach(data: ByteArray, name: String): String {
    val path = VaultPath.unique(VaultPath.ATTACHMENTS, VaultPath.safeSegment(name, "attachment"), takenPaths())
    val key = VaultPath.key(path)
    // Taken from here on, whoever attaches next.
    filePaths = filePaths + (key to path)
    try {
      exclusive { onDisk { folder.write(path, data) } }
    } catch (error: Exception) {
      filePaths = filePaths - key
      throw error
    }
    addFolders(VaultPath.ATTACHMENTS)
    changed()
    touchedDisk()
    return path
  }

  private companion object {
    val SAVE_DELAY = 450.milliseconds
    val LONGEST_SAVE_DELAY = 2.seconds
    val TYPING_UPDATES = 400.milliseconds
    const val KEEPS_TRASH_FOR = 30L * 24 * 3600 * 1000

    /** "a/b/c" → "a", "a/b", "a/b/c". */
    fun chain(folder: String): List<String> = if (folder.isEmpty()) emptyList() else folder.split('/').let { parts -> parts.indices.map { parts.take(it + 1).joinToString("/") } }
  }
}

/** As file managers sort names: letter case and accents aside, numbers by their value. */
fun compareNaturally(a: String, b: String): Int {
  val collator = Collator.getInstance()
  val left = numberOrText.findAll(a).map { it.value }.toList()
  val right = numberOrText.findAll(b).map { it.value }.toList()
  for ((x, y) in left.zip(right)) {
    val order = if (x[0].isAsciiDigit() && y[0].isAsciiDigit()) x.trimStart('0').let { m -> y.trimStart('0').let { n -> compareValuesBy(m, n, { it.length }, { it }) } }
    else collator.compare(x, y)
    if (order != 0) return order
  }
  return (left.size - right.size).let { if (it != 0) it else a.compareTo(b) }
}

private val numberOrText = Regex("[0-9]+|[^0-9]+")
