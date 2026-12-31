package com.l12.quicknote

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.annotation.DrawableRes
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.NoteIndex
import com.l12.quicknote.core.Preferences
import com.l12.quicknote.core.RemoteVault
import com.l12.quicknote.core.SyncManager
import com.l12.quicknote.core.SyncStatus
import com.l12.quicknote.core.Vault
import com.l12.quicknote.core.VaultFolder
import com.l12.quicknote.core.VaultList
import com.l12.quicknote.core.VaultStore
import com.l12.quicknote.editor.BlockEdit
import com.l12.quicknote.editor.Editor
import com.l12.quicknote.settings.SettingsPage
import java.io.File
import java.lang.ref.WeakReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

const val TAG = "Quicknote"

/** Where the app can go from the list. */
sealed interface Route {
  /** The row it was opened from, for the zoom. */
  val source: String? get() = null

  data class Note(val id: String, override val source: String?, val isNew: Boolean = false) : Route
  data class Folder(val path: String) : Route
  data class Tag(val name: String) : Route
  data object Tasks : Route
  data object Trash : Route
  data object Graph : Route
  data class LocalGraph(val noteID: String) : Route
}

sealed interface AppSheet {
  data class Settings(val page: SettingsPage? = null) : AppSheet
  data class Move(val noteID: String) : AppSheet
  data class MoveFolder(val path: String) : AppSheet
  data object Conflicts : AppSheet
  data object HeldDeletes : AppSheet
  data class OfNote(val editor: Editor, val page: NotePage) : AppSheet
  data class Block(val editor: Editor, val edit: BlockEdit) : AppSheet
}

/** What a note tells about itself, and all its formatting at once. */
enum class NotePage { OUTLINE, LINKS, INFO, FORMAT }

class Toast(val text: String, @DrawableRes val icon: Int, val action: String? = null, val run: (() -> Unit)? = null)

/** What has text that isn't in the store yet. */
fun interface Flushable {
  fun flush()
}

/** A flow of the core as state the interface follows. */
private fun <T> StateFlow<T>.followed(scope: CoroutineScope): State<T> {
  val state = mutableStateOf(value)
  scope.launch { collect { state.value = it } }
  return state
}

/**
 * Everything that's open: the vaults, the notes of one of them, sync, and how it
 * all looks. Lives as long as the process, on the main thread.
 */
class AppModel(val context: Context, root: File, private val support: File, val isDemo: Boolean = false) {
  val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  val vaults = VaultList(root.also { it.mkdirs() }, File(support.also { it.mkdirs() }, "vaults.json"))
  val sync = SyncManager(
    scope, File(support, "sync"), deviceName(context), if (isDemo) MemoryKeyStore() else DeviceKeyStore(support), vaults::folder,
  )

  // What the interface shows; reading one of these in a composable follows it.

  val vaultState by vaults.state.followed(scope)
  val syncSettings by sync.settings.followed(scope)
  val syncProblem by sync.problem.followed(scope)
  private val statuses by sync.statuses.followed(scope)

  /** An open store and what follows it. */
  private class Opened(val store: VaultStore, all: CoroutineScope) {
    val job: Job = SupervisorJob(all.coroutineContext[Job])
    private val scope = CoroutineScope(all.coroutineContext + job)
    val version by store.version.followed(scope)
    val isLoaded by store.isLoaded.followed(scope)
    val saveError by store.saveError.followed(scope)
    val index by store.index.followed(scope)
  }

  private var opened by mutableStateOf<Opened?>(null)
  val store: VaultStore? get() = opened?.store
  /** Goes up with every change to the notes. */
  val version: Int get() = opened?.version ?: 0
  val isLoaded: Boolean get() = opened?.isLoaded == true
  val saveError: String? get() = opened?.saveError
  val index: NoteIndex get() = opened?.index ?: NoteIndex()
  val notes: List<Note> get() = version.let { store?.list.orEmpty() }
  val folders: List<String> get() = version.let { store?.folders.orEmpty() }
  fun note(id: String): Note? = version.let { store?.note(id) }

  val vaultName: String get() = vaultState.vaults.firstOrNull { it.id == vaultState.open }?.name ?: "Notes"
  val status: SyncStatus? get() = store?.let { statuses[it.id] }
  fun status(vault: String): SyncStatus? = statuses[vault]

  var path by mutableStateOf(listOf<Route>())
  var sheet by mutableStateOf<AppSheet?>(null)
  var prompt by mutableStateOf<Prompt?>(null)
  /** A picture over everything. */
  var viewed by mutableStateOf<File?>(null)
  var toast by mutableStateOf<Toast?>(null)
    private set

  private val preferencesFile = File(support, "preferences.json")
  private var preferencesNow by mutableStateOf(runCatching { Preferences.read(preferencesFile.readText()) }.getOrElse { Preferences() })
  var preferences: Preferences
    get() = preferencesNow
    set(value) {
      if (value == preferencesNow) return
      preferencesNow = value
      savingPreferences?.cancel()
      savingPreferences = scope.launch {
        delay(400)
        savePreferences()
      }
    }

  private val starting: Job
  private var savingPreferences: Job? = null
  private var hidingToast: Job? = null
  private val editors = mutableListOf<WeakReference<Flushable>>()
  val rows = RowTexts()

  init {
    openStore()
    starting = scope.launch { sync.start() }
    val network = context.getSystemService(ConnectivityManager::class.java)
    network?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        scope.launch { sync.lookAgain() }
      }
    })
  }

  // Vaults

  private fun openStore() {
    sync.detach()
    rows.clear()
    opened?.job?.cancel()
    val id = vaults.openID
    val folder = id?.let(vaults::folder)
    if (id == null || folder == null) {
      opened = null
      return
    }
    val store = VaultStore(scope, id, folder)
    opened = Opened(store, scope)
    sync.attach(store) { flushEditors() }
    scope.launch {
      store.load()
      store.updateIndex()
    }
  }

  fun openVault(id: String) {
    if (id == vaults.openID) return
    leaveStore()
    vaults.open(id)
    openStore()
  }

  /** What's not saved yet goes to disk, and the interface back to the list. */
  private fun leaveStore() {
    flushEditors()
    path = emptyList()
    store?.let { scope.launch { it.flush() } }
  }

  fun createVault(name: String): Vault? =
    try {
      val vault = vaults.create(name)
      openVault(vault.id)
      if (store?.id != vault.id) openStore()
      vault
    } catch (error: Exception) {
      show(error)
      null
    }

  suspend fun renameVault(id: String, name: String) {
    val isOpen = store?.id == id
    if (isOpen) {
      leaveStore()
      store?.flush()
      store?.close()
    }
    try {
      sync.pausing { vaults.rename(id, name) }
    } catch (error: Exception) {
      if (error is CancellationException) throw error
      show(error)
    }
    if (isOpen) openStore()
  }

  suspend fun deleteVault(id: String) {
    val isOpen = store?.id == id
    if (isOpen) {
      path = emptyList()
      sync.detach()
      store?.close()
      opened?.job?.cancel()
      opened = null
    }
    sync.unlink(id)
    try {
      vaults.delete(id)
    } catch (error: Exception) {
      show(error)
    }
    if (isOpen) openStore()
  }

  /** A vault of the server, new on this phone. */
  suspend fun download(remote: RemoteVault) {
    val vault = createVault(remote.name) ?: return
    sync.link(vault.id, remote)
  }

  // Editors

  fun register(editor: Flushable) {
    editors.removeAll { it.get() == null }
    editors += WeakReference(editor)
  }

  fun flushEditors() = editors.toList().forEach { it.get()?.flush() }

  // In front and in the back

  fun cameToFront() {
    vaults.look()
    if (store == null || store?.id != vaults.openID) openStore()
    scope.launch { store?.refresh() }
    sync.lookAgain()
  }

  /** Until everything is on disk and with the server. */
  suspend fun wentToBackground() {
    flushEditors()
    savePreferences()
    store?.flush()
    sync.finish()
  }

  suspend fun syncInBackground() {
    starting.join()
    sync.lookAgain()
    sync.finish()
  }

  private fun savePreferences() {
    try {
      VaultFolder.writeDurably(preferences.encoded().toByteArray(), preferencesFile)
    } catch (error: Exception) {
      Log.e(TAG, "Couldn’t save the preferences", error)
    }
  }

  // Messages

  fun show(text: String, @DrawableRes icon: Int = R.drawable.ic_info, action: String? = null, run: (() -> Unit)? = null) {
    toast = Toast(text, icon, action, run)
    hidingToast?.cancel()
    hidingToast = scope.launch {
      delay(if (action == null) 3000 else 6000)
      toast = null
    }
  }

  fun show(error: Throwable) {
    Log.w(TAG, error)
    show(error.message ?: "Something went wrong", R.drawable.ic_warning)
  }

  fun hideToast() {
    toast = null
  }

  /** Runs what can fail, and says so when it does. */
  fun attempt(work: suspend () -> Unit) {
    scope.launch {
      try {
        work()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        show(error)
      }
    }
  }

  companion object {
    fun start(context: Context, isDemo: Boolean = false): AppModel {
      if (!isDemo) return AppModel(context, File(context.filesDir, "vaults"), File(context.filesDir, "support"))
      // The screenshots and interface tests start from the same notes each time.
      val folder = File(context.cacheDir, "demo")
      folder.deleteRecursively()
      val vaults = File(folder, "vaults")
      DemoVault.write(vaults)
      return AppModel(context, vaults, File(folder, "support"), isDemo = true)
    }

    private fun deviceName(context: Context): String =
      runCatching { Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) }.getOrNull()?.takeIf { it.isNotBlank() }
        ?: Build.MODEL ?: "Android phone"
  }
}
