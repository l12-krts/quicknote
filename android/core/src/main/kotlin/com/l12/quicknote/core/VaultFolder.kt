package com.l12.quicknote.core

import java.io.File
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.DirectoryNotEmptyException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.StandardOpenOption.WRITE
import java.nio.file.attribute.BasicFileAttributes
import java.util.UUID
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import java.nio.ByteBuffer

sealed class VaultError(message: String) : Exception(message) {
  class Taken(name: String) : VaultError("“$name” already exists here")
  class FolderInItself : VaultError("A folder can’t go inside itself")
  class Missing(name: String) : VaultError("“$name” isn’t there anymore")
  class InvalidPath(path: String) : VaultError("“$path” isn’t a valid name")

  override val message: String get() = super.message!!
}

/**
 * A vault's folder on disk. Writes replace files atomically, deletes go to the
 * vault's `.trash`. Blocking: call it away from the main thread.
 */
class VaultFolder(val root: File) {
  /** The file at a path inside the vault. */
  fun file(path: String): File {
    val parts = path.split('/')
    if ('\u0000' in path || parts.any { it.isEmpty() || it == "." || it == ".." }) throw VaultError.InvalidPath(path)
    return File(root, path)
  }

  // Reading

  private sealed interface Kind {
    data class Regular(val size: Long, val mtime: Double) : Kind
    data object Folder : Kind
    data object Other : Kind
    data object Missing : Kind
    data object Unreadable : Kind
  }

  /** Links aren't followed: one could lead out of the vault. */
  private fun kind(file: File): Kind =
    try {
      val attributes = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS)
      if (attributes.isRegularFile) Kind.Regular(attributes.size(), attributes.lastModifiedTime().toMillis().toDouble())
      else if (attributes.isDirectory) Kind.Folder
      else Kind.Other
    } catch (_: NoSuchFileException) {
      Kind.Missing
    } catch (_: IOException) {
      Kind.Unreadable
    }

  /** Every file and folder, hidden ones left out. */
  fun scan(): List<VaultEntry> {
    val out = mutableListOf<VaultEntry>()
    fun walk(folder: File, prefix: String, depth: Int) {
      if (depth > 32) return
      val names = folder.list()
      if (names == null) {
        out += VaultEntry(prefix, isFolder = true, isUnreadable = true)
        return
      }
      for (name in names.sorted()) {
        if (name.startsWith(".") || name == "node_modules" || name.endsWith(".qn-tmp")) continue
        val path = if (prefix.isEmpty()) name else "$prefix/$name"
        val file = File(folder, name)
        when (val kind = kind(file)) {
          Kind.Folder -> {
            out += VaultEntry(path, isFolder = true)
            walk(file, path, depth + 1)
          }
          is Kind.Regular -> out += VaultEntry(path, size = kind.size, mtime = kind.mtime)
          Kind.Unreadable -> out += VaultEntry(path, isUnreadable = true)
          Kind.Other, Kind.Missing -> {}
        }
      }
    }
    walk(root, "", 0)
    return out
  }

  fun read(path: String): ByteArray = Files.readAllBytes(file(path).toPath())

  /** A note's text; bytes that aren't UTF-8 are replaced. */
  fun readText(path: String): String = String(read(path), Charsets.UTF_8)

  /** The hash of the file at `path`, null when there is none. */
  fun hash(path: String): String? =
    when (kind(file(path))) {
      is Kind.Regular -> sha256Hex(read(path))
      Kind.Missing, Kind.Other -> null
      Kind.Folder -> throw VaultError.Taken(VaultPath.name(path))
      Kind.Unreadable -> throw VaultError.Missing(path)
    }

  fun modified(path: String): Double = (kind(file(path)) as? Kind.Regular)?.mtime ?: 0.0

  fun exists(path: String): Boolean = kind(file(path)) != Kind.Missing

  // Writing

  internal sealed interface SaveOutcome {
    class Saved(val mtime: Double) : SaveOutcome
    /** Something else changed the file since it was read: its text now. */
    class Changed(val text: String) : SaveOutcome
  }

  /** Write a note, unless its file no longer holds `known` (null: there is none). */
  internal fun save(path: String, text: String, known: String?): SaveOutcome = lock.withLock {
    val disk = try {
      readText(path)
    } catch (_: IOException) {
      null
    }
    if (disk != null && disk.withUnixLineBreaks != known) SaveOutcome.Changed(disk) else SaveOutcome.Saved(replace(path, text.toByteArray()))
  }

  /** Returns the file's new modification time. */
  fun write(path: String, data: ByteArray): Double = lock.withLock { replace(path, data) }

  private fun replace(path: String, data: ByteArray): Double {
    val file = file(path)
    Files.createDirectories(file.parentFile!!.toPath())
    writeDurably(data, file)
    return modified(path)
  }

  fun createFolder(path: String) {
    Files.createDirectories(file(path).toPath())
  }

  fun move(from: String, to: String) = lock.withLock { relocate(from, to) }

  private fun relocate(from: String, to: String) {
    val source = file(from).toPath()
    val target = file(to).toPath()
    if (exists(to)) {
      // Another letter case of the same file is no other file.
      if (VaultPath.key(from) != VaultPath.key(to) || !Files.isSameFile(source, target)) throw VaultError.Taken(VaultPath.name(to))
    }
    Files.createDirectories(target.parent)
    Files.move(source, target, ATOMIC_MOVE)
  }

  /** To the vault's `.trash`. Returns where it went, for an undo. */
  fun trash(path: String): String = lock.withLock { discard(path) }

  private fun discard(path: String): String {
    val stamp = System.currentTimeMillis()
    val target = generateSequence(0) { it + 1 }.map { "${VaultPath.TRASH}/$stamp${if (it == 0) "" else "-$it"}/$path" }.first { !exists(it) }
    relocate(path, target)
    return target
  }

  /** Remove the folders above `path` that hold nothing any more. */
  private fun pruneFolders(path: String) {
    var folder = VaultPath.parent(path)
    while (folder.isNotEmpty()) {
      try {
        Files.delete(file(folder).toPath())
      } catch (_: DirectoryNotEmptyException) {
        return
      } catch (_: IOException) {
        return
      }
      folder = VaultPath.parent(folder)
    }
  }

  // Writing for sync. Every change names the content it expects to find (null:
  // nothing), and is refused if the file holds something else.

  private fun checkSynced(path: String) {
    if (SyncPath.problem(path) != null) throw VaultError.InvalidPath(path)
  }

  internal fun write(path: String, data: ByteArray, expect: String?): WriteOutcome {
    checkSynced(path)
    return lock.withLock { if (hash(path) != expect) WriteOutcome.Refused else WriteOutcome.Done(replace(path, data)) }
  }

  internal fun remove(path: String, expect: String?): WriteOutcome {
    checkSynced(path)
    return lock.withLock {
      val current = hash(path)
      if (current != null) {
        if (current != expect) return WriteOutcome.Refused
        discard(path)
        pruneFolders(path)
      }
      WriteOutcome.Done(0.0)
    }
  }

  internal fun move(from: String, to: String, expect: String?): WriteOutcome {
    checkSynced(from)
    checkSynced(to)
    return lock.withLock {
      if (hash(from) != expect) return WriteOutcome.Refused
      try {
        relocate(from, to)
      } catch (_: VaultError.Taken) {
        return WriteOutcome.Refused
      }
      pruneFolders(from)
      WriteOutcome.Done(modified(to))
    }
  }

  // Trash

  /** `id`: where it is now, in the trash. `path`: where it was. */
  data class TrashedFile(val id: String, val path: String, val deleted: Long) {
    val title: String get() = VaultPath.title(path)
  }

  private fun trashFolders(): List<Pair<File, Long>> =
    File(root, VaultPath.TRASH).listFiles().orEmpty().mapNotNull { file -> file.name.takeWhile { it.isAsciiDigit() }.toLongOrNull()?.let { file to it } }

  /** The notes in the trash, the latest first. */
  fun trashedNotes(): List<TrashedFile> =
    trashFolders().flatMap { (folder, stamp) ->
      folder.walkTopDown().filter { it.isFile && VaultPath.isNote(it.name) }.map { file ->
        val path = file.relativeTo(folder).invariantSeparatorsPath
        TrashedFile("${VaultPath.TRASH}/${folder.name}/$path", path, stamp)
      }
    }.sortedByDescending { it.deleted }

  /** Throw away what has been in the trash since before `time`, in milliseconds. */
  fun emptyTrash(time: Long) {
    for ((folder, stamp) in trashFolders()) if (stamp < time) folder.deleteRecursively()
  }

  companion object {
    /** Held while a file is checked and written, so nothing lands in between. */
    private val lock = ReentrantLock()

    /**
     * The old file or the new one, whatever happens: the content is on disk
     * before it takes the name.
     */
    fun writeDurably(data: ByteArray, file: File) {
      val temporary = File(file.absoluteFile.parentFile, ".${UUID.randomUUID()}.qn-tmp").toPath()
      try {
        FileChannel.open(temporary, WRITE, CREATE_NEW).use { channel ->
          val buffer = ByteBuffer.wrap(data)
          while (buffer.hasRemaining()) channel.write(buffer)
          channel.force(true)
        }
        Files.move(temporary, file.toPath(), ATOMIC_MOVE)
      } catch (error: Throwable) {
        runCatching { Files.deleteIfExists(temporary) }
        throw error
      }
    }
  }
}
