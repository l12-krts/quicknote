package com.l12.quicknote.core

import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/**
 * Runs file work away from the caller's thread, to its end: cancelled halfway,
 * what was done to a file would be done without anyone knowing.
 */
internal suspend fun <T> onDisk(work: () -> T): T = withContext(NonCancellable) { withContext(Dispatchers.IO) { work() } }

/**
 * The vault as the engine sees it. Every change names the content it expects to
 * replace (its hash; null for "nothing there") and is refused otherwise.
 */
interface SyncFiles {
  suspend fun list(): List<VaultEntry>
  suspend fun read(path: String): ByteArray
  /** Hashes by path; a file that can't be read is left out. */
  suspend fun hashes(paths: List<String>): Map<String, String>
  suspend fun write(path: String, data: ByteArray, expect: String?): WriteOutcome
  /** A new file, without waiting for whoever has the vault open. */
  suspend fun create(path: String, data: ByteArray): WriteOutcome
  suspend fun remove(path: String, expect: String?): WriteOutcome
  suspend fun move(from: String, to: String, expect: String?): WriteOutcome
}

/** Where an engine keeps its state. */
interface SyncStateStore {
  /**
   * Null when nothing usable is saved. Throws when it can't be read right now:
   * that must not make sync start over.
   */
  suspend fun load(): SyncState?
  suspend fun save(state: SyncState)
}

/** A vault nobody has open, straight on disk. */
class VaultSyncFiles(private val folder: VaultFolder) : SyncFiles {
  override suspend fun list() = onDisk { folder.scan() }

  override suspend fun read(path: String) = onDisk {
    if (SyncPath.problem(path) != null) throw VaultError.InvalidPath(path)
    folder.read(path)
  }

  override suspend fun hashes(paths: List<String>) = onDisk {
    buildMap { for (path in paths) runCatching { folder.hash(path) }.getOrNull()?.let { put(path, it) } }
  }

  override suspend fun write(path: String, data: ByteArray, expect: String?) = onDisk { folder.write(path, data, expect) }
  override suspend fun create(path: String, data: ByteArray) = onDisk { folder.write(path, data, null) }
  override suspend fun remove(path: String, expect: String?) = onDisk { folder.remove(path, expect) }
  override suspend fun move(from: String, to: String, expect: String?) = onDisk { folder.move(from, to, expect) }
}

/** An engine's state as a JSON file, outside the vault. */
class SyncStateFile(private val file: File) : SyncStateStore {
  override suspend fun load(): SyncState? = onDisk {
    val text = try {
      Files.readAllBytes(file.toPath()).decodeToString()
    } catch (_: NoSuchFileException) {
      return@onDisk null
    } catch (_: FileNotFoundException) {
      return@onDisk null
    }
    // State that isn't readable as such is worth nothing: start from a union.
    runCatching { syncJson.decodeFromString(SyncState.serializer(), text) }.getOrNull()
  }

  override suspend fun save(state: SyncState) {
    // Read off here, on the engine's side: it changes the state between awaits.
    val data = syncJson.encodeToString(SyncState.serializer(), state).toByteArray()
    onDisk {
      file.absoluteFile.parentFile?.mkdirs()
      VaultFolder.writeDurably(data, file)
    }
  }

  fun remove() {
    file.delete()
  }
}

/**
 * An open vault, for sync: every write goes through its store, one at a time
 * with the store's own saves, and shows at once. Under a note with unsaved
 * edits the new text is written if the two merge cleanly; if not (or to delete
 * it) the write is refused as `Busy`: the edits are saved first, and that save
 * brings another sync.
 */
internal class OpenVaultSyncFiles(private val disk: VaultSyncFiles, private val store: () -> VaultStore?, private val main: kotlin.coroutines.CoroutineContext) :
  SyncFiles by disk {
  private suspend fun guarded(
    path: String, absorbs: (VaultStore, Note) -> Boolean = { _, _ -> false }, after: suspend (VaultStore, Double) -> Unit = { _, _ -> },
    operation: suspend () -> WriteOutcome,
  ): WriteOutcome = withContext(NonCancellable) {
    withContext(main) {
      val store = store()?.takeIf { it.isLoaded.value } ?: return@withContext operation()
      store.exclusive {
        val note = store.noteAt(path)
        if (note != null && store.hasUnsaved(note.id) && !absorbs(store, note)) return@exclusive WriteOutcome.Busy
        operation().also { if (it is WriteOutcome.Done) after(store, it.mtime) }
      }
    }
  }

  override suspend fun write(path: String, data: ByteArray, expect: String?): WriteOutcome {
    val text = if (VaultPath.isNote(path)) decodeUTF8(data) else null
    return guarded(
      path,
      absorbs = { store, note -> text != null && store.canAbsorb(note.id, text) },
      after = { store, mtime -> if (text != null) store.adoptDisk(path, text, mtime) },
    ) { disk.write(path, data, expect) }
  }

  override suspend fun remove(path: String, expect: String?) = guarded(path) { disk.remove(path, expect) }

  /** An open note stays open, unsaved edits included, under its new name. */
  override suspend fun move(from: String, to: String, expect: String?) =
    guarded(from, absorbs = { _, _ -> true }, after = { store, _ -> store.adoptMove(from, to) }) { disk.move(from, to, expect) }
}
