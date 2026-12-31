package com.l12.quicknote.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The server's and the state files' JSON. */
internal val syncJson = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true; encodeDefaults = true }

/** A file as the server records it. */
@Serializable
data class RemoteRecord(
  val path: String,
  val hash: String? = null,
  val rev: Long,
  val deleted: Boolean = false,
  val size: Long? = null,
  val device: String? = null,
  val deviceName: String? = null,
  /** Milliseconds since 1970. */
  val updated: Double? = null,
) {
  /** What the file holds there: null when it's deleted. */
  internal val content: String? get() = if (deleted) null else hash
}

/**
 * What this device and the server last agreed a file holds (`hash` null:
 * agreed it's deleted).
 */
@Serializable
internal data class BaseEntry(val path: String, val hash: String? = null, val rev: Long)

/** A file on this device now. */
internal data class LocalFile(val path: String, val hash: String, val size: Long = 0, val mtime: Double = 0.0)

@Serializable
internal data class CachedHash(val path: String, val size: Long, val mtime: Double, val hash: String)

/**
 * Two edits that couldn't be merged. This device's text stays in the file; the
 * other one is kept here until the user chooses.
 */
@Serializable
data class SyncConflict(
  val key: String,
  val path: String,
  val at: String,
  val base: Base,
  val theirs: Theirs,
  /** A copy of `theirs` was already saved beside the file. */
  internal val copied: Boolean = false,
) {
  @Serializable
  data class Base(val hash: String? = null, val text: String)

  @Serializable
  data class Theirs(
    val hash: String,
    val rev: Long,
    val text: String,
    val device: String? = null,
    val deviceName: String? = null,
    val updated: Double? = null,
    /** It never was on the server: another app wrote it on this device. */
    val local: Boolean = false,
  )

  val title: String get() = VaultPath.title(path)
}

/**
 * What an engine remembers between runs, one file per vault, never in the
 * vault itself.
 */
@Serializable
class SyncState internal constructor(
  internal val version: Int = CURRENT,
  /** The server vault this was agreed with. */
  internal var vault: String? = null,
  /** How much of the server's history this device has seen, and under which epoch. */
  internal var cursor: Long = 0,
  internal var epoch: String? = null,
  internal var epochs: List<PastEpoch> = emptyList(),
  internal var remote: MutableMap<String, RemoteRecord> = HashMap(),
  internal val base: MutableMap<String, BaseEntry> = HashMap(),
  internal var cache: Map<String, CachedHash> = emptyMap(),
  internal val conflicts: MutableMap<String, SyncConflict> = HashMap(),
  /** Per file, the hashes of the latest uploads whose answer isn't known. */
  internal val sent: MutableMap<String, List<String>> = HashMap(),
) {
  @Serializable
  internal data class PastEpoch(val epoch: String, val cursor: Long)

  internal companion object {
    const val CURRENT = 1
  }
}

/** A file or folder of a vault, as a scan finds it. */
data class VaultEntry(
  val path: String,
  val isFolder: Boolean = false,
  val size: Long = 0,
  val mtime: Double = 0.0,
  /** It's there, but can't be read now: never taken for deleted. */
  val isUnreadable: Boolean = false,
)

sealed interface WriteOutcome {
  data class Done(val mtime: Double) : WriteOutcome
  /** The file no longer holds what the caller expected. */
  data object Refused : WriteOutcome
  /** The note has edits not saved yet; saving them brings another sync. */
  data object Busy : WriteOutcome
}

data class SkippedFile(val path: String, val reason: String)

data class HeldDeletes(val count: Int, val total: Int, internal val keys: List<String>)

data class SyncReport(
  /** Paths written, moved or deleted on this device. */
  val changed: Set<String> = emptySet(),
  /** Files that can't sync at all. */
  val skipped: List<SkippedFile> = emptyList(),
  /** Files that couldn't be synced this time. */
  val errors: List<SkippedFile> = emptyList(),
  /** Something was left for later. */
  val isDeferred: Boolean = false,
  val held: HeldDeletes? = null,
)
