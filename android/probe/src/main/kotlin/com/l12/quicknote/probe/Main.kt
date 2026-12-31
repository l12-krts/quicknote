package com.l12.quicknote.probe

import com.l12.quicknote.core.SyncClient
import com.l12.quicknote.core.SyncConflict
import com.l12.quicknote.core.SyncDevice
import com.l12.quicknote.core.SyncEngine
import com.l12.quicknote.core.SyncError
import com.l12.quicknote.core.SyncFiles
import com.l12.quicknote.core.SyncStateFile
import com.l12.quicknote.core.VaultEntry
import com.l12.quicknote.core.VaultFolder
import com.l12.quicknote.core.VaultSyncFiles
import java.io.File
import kotlin.system.exitProcess
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// A device for the sync tests in tests/sync (see swiftDevice.mjs): one JSON
// command per line on stdin, one JSON answer per line on stdout. So the
// scenarios written for the desktop's engine run against this one too, and the
// two sync with each other.

@Serializable
private class Entry(val path: String, val dir: Boolean = false, val size: Long = 0, val mtime: Double = 0.0, val unreadable: Boolean = false)

@Serializable
private class Command(
  val `do`: String,
  val key: String = "",
  val choice: String = "",
  val text: String = "",
  val seconds: Int = 0,
  /** What the vault looks like, in place of what's on disk. */
  val entries: List<Entry>? = null,
)

@Serializable
private data class Skipped(val path: String, val message: String)

@Serializable
private data class Answer(
  val ok: Boolean = true,
  val kind: String? = null,
  val error: String? = null,
  val news: Boolean = false,
  val changed: List<String> = emptyList(),
  val conflicts: List<SyncConflict> = emptyList(),
  val skipped: List<Skipped> = emptyList(),
  val errors: List<Skipped> = emptyList(),
  val held: Map<String, Int>? = null,
  val deferred: Boolean = false,
)

/** The vault on disk, with a listing the test may replace. */
private class TestFiles(private val disk: VaultSyncFiles) : SyncFiles by disk {
  var entries: List<VaultEntry>? = null

  override suspend fun list() = entries ?: disk.list()
}

private fun kind(error: SyncError) =
  when (error) {
    is SyncError.Network -> "network"
    is SyncError.Auth -> "auth"
    is SyncError.RateLimited -> "rate_limited"
    is SyncError.Conflict -> "conflict"
    is SyncError.NotFound -> "not_found"
    is SyncError.TooLarge -> "too_large"
    is SyncError.BadRequest -> "bad_request"
    is SyncError.Server -> "server"
    is SyncError.Protocol -> "protocol"
  }

private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; encodeDefaults = true; explicitNulls = false }

private suspend fun perform(command: Command, engine: SyncEngine, files: TestFiles): Answer {
  when (command.`do`) {
    "resolve" -> engine.resolve(
      command.key,
      when (command.choice) {
        "theirs" -> SyncEngine.Choice.Theirs
        "both" -> SyncEngine.Choice.Both
        "text" -> SyncEngine.Choice.Text(command.text)
        else -> SyncEngine.Choice.Ours
      },
    )
    "settle" -> engine.settleDeletes(if (command.choice == "delete") SyncEngine.HeldChoice.DELETE else SyncEngine.HeldChoice.RESTORE)
    "wait" -> return Answer(news = engine.waitForChanges(command.seconds))
    else -> {
      files.entries = command.entries?.map { VaultEntry(it.path, it.dir, it.size, it.mtime, it.unreadable) }
      val report = engine.sync()
      return Answer(
        changed = report.changed.sorted(),
        skipped = report.skipped.map { Skipped(it.path, it.reason) },
        errors = report.errors.map { Skipped(it.path, it.reason) },
        held = report.held?.let { mapOf("count" to it.count, "total" to it.total) },
        deferred = report.isDeferred,
      )
    }
  }
  return Answer()
}

fun main(arguments: Array<String>) {
  if (arguments.size != 7) {
    System.err.println("Usage: sync-probe <url> <key> <vault> <device id> <device name> <folder> <state file>")
    exitProcess(2)
  }
  val (url, key, vault, id, name) = arguments
  val files = TestFiles(VaultSyncFiles(VaultFolder(File(arguments[5]))))
  val engine = SyncEngine(SyncClient(url, key), vault, SyncDevice(id, name), files, SyncStateFile(File(arguments[6])))
  val input = System.`in`.bufferedReader(Charsets.UTF_8)
  runBlocking {
    while (true) {
      val line = input.readLine() ?: break
      val answer = try {
        perform(json.decodeFromString(line), engine, files)
      } catch (error: Exception) {
        Answer(ok = false, kind = (error as? SyncError)?.let(::kind), error = error.message ?: error.toString())
      }
      val conflicts = runCatching { engine.conflicts() }.getOrDefault(emptyList())
      System.out.write((json.encodeToString(answer.copy(conflicts = conflicts)) + "\n").toByteArray())
      System.out.flush()
    }
  }
  exitProcess(0)
}
