package com.l12.quicknote

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import com.l12.quicknote.core.SyncClient
import com.l12.quicknote.core.SyncKeyStore
import com.l12.quicknote.core.SyncManager
import com.l12.quicknote.core.SyncStatus
import com.l12.quicknote.core.VaultList
import com.l12.quicknote.core.VaultStore
import com.l12.quicknote.settings.SettingsPage
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The whole way to the real sync server through the screens, when there is one (`QN_SYNC_SERVER_BIN`). */
@RunWith(RobolectricTestRunner::class)
class SyncScreenTest {
  @get:Rule(order = 0) val folder = TemporaryFolder()
  @get:Rule(order = 1) val rule = AppRule()
  private val app get() = rule.app
  private val key = "test-key-test-key-test-key-0123456789"
  private val port = Random.nextInt(20000, 50000)
  private val url = "http://127.0.0.1:$port"
  private var server: Process? = null

  @Before
  fun start() {
    val binary = System.getenv("QN_SYNC_SERVER_BIN")
    assumeNotNull(binary)
    server = ProcessBuilder(binary, "--data", File(folder.root, "server").path, "--port", "$port").redirectErrorStream(true)
      .redirectOutput(File("/dev/null")).apply { environment()["QUICKNOTE_SYNC_KEY"] = key }.start()
    val client = SyncClient(url, key)
    repeat(100) {
      if (runCatching { runBlocking { client.checkHealth() } }.isSuccess) return
      Thread.sleep(50)
    }
    throw AssertionError("The server didn’t start")
  }

  @After
  fun stop() {
    server?.destroyForcibly()?.waitFor(5, TimeUnit.SECONDS)
  }

  private fun tap(tag: String) {
    rule.compose.onNodeWithTag(tag).performScrollTo().performClick()
    rule.settle(400)
  }

  @Test
  fun aVaultGoesToTheServerAndBack() {
    rule.onMain { app.sheet = AppSheet.Settings(SettingsPage.SYNC) }
    rule.settle()
    rule.compose.onNodeWithTag("server-url").performTextInput(url)
    rule.compose.onNodeWithTag("server-key").performTextInput("wrong-key-wrong-key-wrong-key-000000")
    tap("connect")
    rule.settle()
    rule.picture("sync-wrong-key")
    assertTrue(app.syncSettings.url.isEmpty())

    rule.compose.onNodeWithTag("server-key").performClick()
    rule.onMain { app.sheet = null }
    rule.settle()
    rule.onMain { app.sheet = AppSheet.Settings(SettingsPage.SYNC) }
    rule.settle()
    rule.compose.onNodeWithTag("server-url").performTextInput(url)
    rule.compose.onNodeWithTag("server-key").performTextInput(key)
    tap("connect")
    rule.until { app.syncSettings.url.isNotEmpty() }
    rule.settle()
    tap("upload-vault")
    rule.until { app.status?.state == SyncStatus.State.Synced }
    rule.settle()
    rule.picture("sync-done")

    val client = SyncClient(url, key)
    val remote = runBlocking { client.vaults() }.single()
    assertEquals("Notes", remote.name)

    // As another device would: the same vault, new on this phone.
    val first = app.vaultState.open!!
    rule.onMain { app.attempt { app.deleteVault(first) } }
    rule.until { app.vaultState.vaults.none { it.id == first } }
    rule.settle()
    rule.onMain { app.sheet = null }
    rule.settle()
    rule.onMain { app.sheet = AppSheet.Settings(SettingsPage.SYNC) }
    rule.settle()
    rule.until { rule.compose.onNodeWithText("Download").run { runCatching { assertExists() }.isSuccess } }
    rule.compose.onNodeWithText("Download").performScrollTo().performClick()
    rule.until { app.vaultName == "Notes" && app.notes.size == 10 && app.status?.state == SyncStatus.State.Synced }
    assertTrue(app.note("demo-0")!!.isPinned)
  }

  /** Another phone, without its screens. */
  private inner class Other {
    val vaults = VaultList(File(folder.root, "Other/Vaults"), File(folder.root, "Other/vaults.json"))
    val vault = vaults.create("Notes")
    val sync = SyncManager(app.scope, File(folder.root, "Other/Sync"), "Tablet", object : SyncKeyStore {
      private var saved: String? = null
      override fun key() = saved
      override fun setKey(key: String?) {
        saved = key
      }
    }, vaults::folder)
    val store = VaultStore(app.scope, vault.id, vaults.folder(vault.id)!!)

    fun join() {
      var isIn = false
      rule.onMain {
        app.scope.launch {
          store.load()
          sync.attach(store)
          val found = sync.test(url, key)
          sync.connect(url, key)
          sync.link(vault.id, found.first())
          isIn = true
        }
      }
      rule.until { isIn && store.list.size == app.notes.size }
    }
  }

  @Test
  fun conflictsAndHeldDeletes() {
    var isIn = false
    rule.onMain {
      app.scope.launch {
        app.sync.connect(url, key)
        app.sync.link(app.store!!.id, app.sync.createRemoteVault("Notes"))
        isIn = true
      }
    }
    rule.until { isIn && app.status?.state == SyncStatus.State.Synced }
    val other = Other().also { it.join() }

    // Both change the same line while this phone is offline.
    val note = app.notes.first { it.title == "Guitar" }
    rule.onMain { app.scope.launch { app.sync.setEnabled(false) } }
    rule.onMain { other.store.setContent(note.id, note.content.replace("twenty", "ten")) }
    rule.settle(3000)
    rule.until { other.sync.statuses.value[other.vault.id]?.state == SyncStatus.State.Synced }
    rule.onMain { app.store!!.setContent(note.id, note.content.replace("twenty", "thirty")) }
    rule.settle(2000)
    rule.onMain { app.scope.launch { app.sync.setEnabled(true) } }
    rule.until { app.status?.conflicts?.size == 1 }
    rule.settle()
    rule.picture("attention")
    rule.onMain { app.sheet = AppSheet.Conflicts }
    rule.settle()
    rule.compose.onNodeWithTag("conflict-Guitar").performClick()
    rule.settle()
    rule.picture("conflict")
    rule.compose.onNodeWithTag("resolve").assertIsNotEnabled()
    rule.compose.onNodeWithTag("merged").performTextReplacement(note.content.replace("twenty", "forty"))
    rule.settle()
    rule.compose.onNodeWithTag("resolve").performClick()
    rule.until { app.status?.conflicts?.isEmpty() == true && app.note(note.id)!!.content.contains("forty minutes") }
    rule.until { other.store.note(note.id)!!.content.contains("forty minutes") }
    rule.onMain { app.sheet = null }
    rule.settle()

    // Every note gone at once, as when a folder is emptied by mistake: the other devices keep theirs.
    val files = app.vaultState.vaults.first { it.id == app.vaultState.open }.let { app.store!!.folder.root }
    files.listFiles()!!.filter { !it.name.startsWith(".") }.forEach { it.deleteRecursively() }
    rule.onMain { app.scope.launch { app.store!!.refresh() } }
    rule.until { app.notes.isEmpty() }
    rule.onMain { app.sync.syncNow() }
    rule.until { app.status?.held != null }
    assertEquals(10, other.store.list.size)
    rule.onMain { app.sheet = AppSheet.HeldDeletes }
    rule.settle()
    rule.picture("held")
    rule.compose.onNodeWithText("Bring Them Back").performClick()
    rule.until { app.notes.size == 10 && app.status?.held == null }
  }
}
