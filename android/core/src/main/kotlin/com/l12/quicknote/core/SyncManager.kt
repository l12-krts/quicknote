package com.l12.quicknote.core

import java.io.File
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

/**
 * Sync in the app: the settings, one runner per linked vault (open or not),
 * and what the interface shows of it. Used on `scope`'s thread, the main one.
 *
 * `folder`: where settings and states are kept, outside every vault.
 * `vaultFolder`: a vault's folder by its id.
 */
class SyncManager internal constructor(
  private val scope: CoroutineScope, private val folder: File, deviceName: String, private val keys: SyncKeyStore, private val timing: SyncTiming,
  private val vaultFolder: (String) -> VaultFolder?,
) {
  constructor(scope: CoroutineScope, folder: File, deviceName: String, keys: SyncKeyStore, vaultFolder: (String) -> VaultFolder?) :
    this(scope, folder, deviceName, keys, SyncTiming(), vaultFolder)

  private val settingsNow: MutableStateFlow<SyncSettings>
  val settings: StateFlow<SyncSettings>
  private val statusesNow = MutableStateFlow<Map<String, SyncStatus>>(emptyMap())
  /** By vault id; only the ones that sync. */
  val statuses: StateFlow<Map<String, SyncStatus>> = statusesNow.asStateFlow()
  private val problemNow = MutableStateFlow<String?>(null)
  /** Set when the settings or the key couldn't be read or saved. */
  val problem: StateFlow<String?> = problemNow.asStateFlow()

  private val runners = LinkedHashMap<String, SyncRunner>()
  private var openStore: VaultStore? = null
  private var flushEditor: () -> Unit = {}
  /**
   * Runners start one lot after the other, and only when the ones before have
   * ended: two on one vault would overwrite each other's state.
   */
  private val turn = Mutex()
  private val file = File(folder, "sync.json")
  private val main get() = scope.coroutineContext[ContinuationInterceptor]!!

  init {
    val saved = runCatching { json.decodeFromString(SyncSettings.serializer(), file.readText()) }.getOrNull()
    settingsNow = MutableStateFlow(saved ?: SyncSettings(device = SyncDevice(SyncDevice.newID(), deviceName)))
    settings = settingsNow.asStateFlow()
    // The device's id must stay the same from the first start on.
    if (saved == null && !file.exists()) save()
  }

  private fun stateFile(vault: String) = SyncStateFile(File(folder, "vault-$vault.json"))

  private fun change(settings: SyncSettings) {
    settingsNow.value = settings
    save()
  }

  private fun save() {
    problemNow.value = try {
      folder.mkdirs()
      VaultFolder.writeDurably(json.encodeToString(SyncSettings.serializer(), settingsNow.value).toByteArray(), file)
      null
    } catch (error: Exception) {
      "Couldn’t save the sync settings: ${error.message}"
    }
  }

  // Running

  suspend fun start() = restart {}

  /** Stops every runner, does `work` while nothing syncs, and starts again. */
  private suspend fun <T> restart(work: suspend () -> T): T = withContext(NonCancellable) {
    turn.withLock {
      for (vault in runners.keys.toList()) drop(vault)
      try {
        work()
      } finally {
        startRunners()
      }
    }
  }

  /** Runs `work` while nothing syncs: for moving a vault's folder. */
  suspend fun <T> pausing(work: suspend () -> T): T = restart(work)

  private fun startRunners() {
    val settings = settingsNow.value
    if (!settings.isEnabled || settings.url.isEmpty()) return
    val key = try {
      keys.key().also { if (problemNow.value?.startsWith(KEY_PROBLEM) == true) problemNow.value = null }
    } catch (error: Exception) {
      problemNow.value = "$KEY_PROBLEM: ${error.message}"
      return
    }
    if (key.isNullOrEmpty()) return
    for ((vault, remote) in settings.links) run(vault, remote, key)
  }

  private fun run(vault: String, remote: RemoteVault, key: String) {
    val folder = vaultFolder(vault) ?: return
    val client = try {
      SyncClient(settingsNow.value.url, key)
    } catch (_: SyncError) {
      return
    }
    val store = { openStore?.takeIf { it.id == vault } }
    val files = OpenVaultSyncFiles(VaultSyncFiles(folder), store, main)
    val engine = SyncEngine(client, remote.id, settingsNow.value.device, files, stateFile(vault)) { progress ->
      scope.launch { runners[vault]?.setProgress(progress) }
    }
    val runner = SyncRunner(scope, client, engine, timing)
    runner.store = store
    runner.onStatus = { status -> if (runners[vault] === runner) statusesNow.value += vault to status }
    runner.mayLongPoll = { mayLongPoll(vault) }
    runner.flush = {
      store()?.let {
        flushEditor()
        it.flush()
      }
    }
    runners[vault] = runner
    statusesNow.value += vault to runner.status
    runner.start()
  }

  private suspend fun drop(vault: String) {
    runners[vault]?.stop()
    runners -= vault
    statusesNow.value -= vault
  }

  /** The open vault comes first. */
  private fun mayLongPoll(vault: String): Boolean =
    vault in runners.keys.sortedWith(compareByDescending<String> { it == openStore?.id }.thenBy { it }).take(LONG_POLLS)

  fun syncNow(vault: String? = null) {
    for ((id, runner) in runners) if (vault == null || id == vault) runner.retry()
  }

  /** The app is in front again, or the network is back. */
  fun lookAgain() = runners.values.forEach { it.lookAgain() }

  /** Before the app goes to the background: send what's not sent yet. */
  suspend fun finish() = runners.values.toList().forEach { it.finish() }

  // The open vault

  /** `flushEditor` hands the store what an editor still holds. */
  fun attach(store: VaultStore, flushEditor: () -> Unit = {}) {
    detach()
    openStore = store
    this.flushEditor = flushEditor
    val vault = store.id
    store.onDiskChange = { runners[vault]?.changedHere() }
    store.onCollision = { collision ->
      val runner = runners[vault]
      try {
        runner?.engine?.registerConflict(collision.path, collision.base, collision.theirs)
        runner?.updateConflicts()
        runner != null
      } catch (_: Exception) {
        false
      }
    }
    // A sync that ran before the store was here wrote around it.
    runners[vault]?.let { runner ->
      scope.launch {
        store.refresh()
        runner.request()
      }
    }
  }

  /** Saves on the store's way out still count: `onDiskChange` stays. */
  fun detach() {
    openStore?.onCollision = null
    openStore = null
    flushEditor = {}
  }

  // The server

  /** Is there a sync server at `url`, and does `key` open it? Its vaults, if so. */
  suspend fun test(url: String, key: String): List<RemoteVault> {
    val client = SyncClient(url, key)
    client.checkHealth()
    return client.vaults()
  }

  private fun client() = SyncClient(settingsNow.value.url, keys.key() ?: "")

  suspend fun remoteVaults(): List<RemoteVault> = client().vaults()

  suspend fun createRemoteVault(name: String): RemoteVault = client().createVault(name)

  val hasKey: Boolean get() = runCatching { keys.key() }.getOrNull()?.isNotEmpty() == true

  /** Use this server. Links to vaults of another server are dropped with it. */
  suspend fun connect(url: String, key: String) {
    val address = ServerAddress.normalize(url)
    restart {
      keys.setKey(key)
      val settings = settingsNow.value
      if (address != settings.url) for (vault in settings.links.keys) stateFile(vault).remove()
      change(settings.copy(isEnabled = true, url = address, links = if (address == settings.url) settings.links else emptyMap()))
    }
  }

  suspend fun setEnabled(isEnabled: Boolean) = restart { change(settingsNow.value.copy(isEnabled = isEnabled)) }

  suspend fun setDeviceName(name: String) {
    val device = settingsNow.value.device
    val given = name.trimmed()
    if (given.isNotEmpty() && given != device.name) restart { change(settingsNow.value.copy(device = device.copy(name = given))) }
  }

  /**
   * Link a vault of this device to a server vault. Starts from nothing agreed:
   * the first sync is a union of both, and deletes nothing.
   */
  suspend fun link(vault: String, remote: RemoteVault) = restart {
    stateFile(vault).remove()
    change(settingsNow.value.run { copy(links = links + (vault to remote)) })
  }

  /** The notes stay on this device and on the server. */
  suspend fun unlink(vault: String) = restart {
    change(settingsNow.value.run { copy(links = links - vault) })
    stateFile(vault).remove()
  }

  // The user's decisions

  suspend fun resolve(conflict: SyncConflict, vault: String, choice: SyncEngine.Choice) {
    val runner = runners[vault] ?: return
    runner.flush()
    runner.engine.resolve(conflict.key, choice, conflict.theirs.hash)
    openStore?.let { if (it.id == vault) it.refresh() }
    runner.updateConflicts()
    runner.request()
  }

  /**
   * The deletes on hold: go through with them on every device, or bring the
   * files back here.
   */
  suspend fun settleDeletes(vault: String, choice: SyncEngine.HeldChoice) {
    val runner = runners[vault] ?: return
    runner.engine.settleDeletes(choice)
    runner.clearHeld()
    runner.request()
  }

  private companion object {
    const val LONG_POLLS = 2
    const val KEY_PROBLEM = "Couldn’t read the access key"
    val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; encodeDefaults = true; prettyPrint = true }
  }
}
