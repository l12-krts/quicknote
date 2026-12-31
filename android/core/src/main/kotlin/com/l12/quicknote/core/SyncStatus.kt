package com.l12.quicknote.core

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToLong
import kotlinx.serialization.Serializable

/**
 * Which server, and which vault of this device goes with which of its. The
 * access key is kept apart from the rest: the app puts it in the keystore.
 */
@Serializable
data class SyncSettings(
  val isEnabled: Boolean = false,
  val url: String = "",
  val device: SyncDevice,
  /** Server vaults by the id of the vault here. */
  val links: Map<String, RemoteVault> = emptyMap(),
)

/** Where the app keeps the access key. */
interface SyncKeyStore {
  /** Throws when it can't be read right now, which isn't the same as having none. */
  fun key(): String?
  fun setKey(key: String?)
}

/** How a vault's sync is doing, and that in words. */
data class SyncStatus(
  val state: State = State.Waiting,
  /** In milliseconds. */
  val syncedAt: Long? = null,
  val conflicts: List<SyncConflict> = emptyList(),
  val held: HeldDeletes? = null,
  val progress: SyncEngine.Progress? = null,
  /** Files that can't sync at all, and ones that will be tried again. */
  val skipped: List<SkippedFile> = emptyList(),
  val errors: List<SkippedFile> = emptyList(),
) {
  sealed interface State {
    data object Waiting : State
    data object Syncing : State
    data object Synced : State
    data object Offline : State
    data class Failed(val message: String) : State
  }

  enum class Tone { OK, BUSY, MUTED, WARNING, ERROR }

  data class Summary(val tone: Tone, val label: String, val detail: String = "")

  /** Something the user has to decide. */
  val needsAttention: Boolean get() = conflicts.isNotEmpty() || held != null

  fun summary(now: Long = System.currentTimeMillis()): Summary {
    val conflictText = if (conflicts.isEmpty()) "" else count(conflicts.size, "conflict")
    return when (state) {
      State.Syncing -> Summary(Tone.BUSY, if (progress == null) "Syncing…" else "Syncing ${progress.done} of ${progress.total}…", conflictText)
      State.Offline -> Summary(Tone.MUTED, "Offline", conflictText.ifEmpty { "Changes sync when the server is back" })
      is State.Failed -> Summary(Tone.ERROR, "Sync error", state.message)
      State.Synced -> {
        val ago = ago(syncedAt, now)
        when {
          held != null -> Summary(Tone.WARNING, "${count(held.count, "delete")} on hold", "Delete them on every device?")
          conflicts.isNotEmpty() -> Summary(Tone.WARNING, conflictText, "Synced $ago")
          errors.isNotEmpty() -> Summary(Tone.WARNING, "${count(errors.size, "file")} not synced", "Trying again soon")
          else -> Summary(Tone.OK, "Synced $ago", if (skipped.isEmpty()) "" else "${count(skipped.size, "file")} can’t sync")
        }
      }
      State.Waiting -> if (conflicts.isEmpty()) Summary(Tone.MUTED, "Waiting to sync") else Summary(Tone.WARNING, conflictText)
    }
  }

  companion object {
    private fun count(count: Int, one: String) = "$count $one${if (count == 1) "" else "s"}"

    internal fun ago(at: Long?, now: Long): String {
      if (at == null) return ""
      val seconds = maxOf(0.0, (now - at) / 1000.0)
      if (seconds < 45) return "just now"
      val minutes = (seconds / 60).roundToLong()
      if (minutes < 60) return "$minutes min ago"
      val hours = (minutes / 60.0).roundToLong()
      if (hours < 24) return "$hours h ago"
      return DateTimeFormatter.ofPattern("d MMM").withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(at))
    }
  }
}
