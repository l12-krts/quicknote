package com.l12.quicknote.core

import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.delay
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * The app without its screens against the real sync server (server/), when its
 * binary is given:
 *
 *     QN_SYNC_SERVER_BIN=…/quicknote-sync-server ./gradlew :core:test
 */
class AppSyncTest {
  @get:Rule val scratch = Scratch()
  private val binary = System.getenv("QN_SYNC_SERVER_BIN")
  private val key = "test-key-test-key-test-key-0123456789"
  private var server: Process? = null
  private lateinit var url: String

  @Before
  fun startServer() {
    assumeNotNull(binary)
    val port = Random.nextInt(20000, 50000)
    url = "http://127.0.0.1:$port"
    server = ProcessBuilder(binary, "--data", File(scratch.url, "server").path, "--port", "$port")
      .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).apply { environment()["QUICKNOTE_SYNC_KEY"] = key }.start()
    scratch.main {
      val client = SyncClient(url, key)
      repeat(100) {
        if (runCatching { client.checkHealth() }.isSuccess) return@main
        delay(50)
      }
      throw AssertionError("The server didn’t start")
    }
  }

  /** Gone at once, as when the power goes. */
  private fun stopServer() {
    server?.destroyForcibly()?.waitFor(5, TimeUnit.SECONDS)
  }

  @After fun cleanUp() = stopServer()

  private class Keys : SyncKeyStore {
    private var saved: String? = null
    override fun key() = saved
    override fun setKey(key: String?) {
      saved = key
    }
  }

  private inner class Phone(val name: String) {
    val folder = File(scratch.url, name)
    val vaults = VaultList(File(folder, "Vaults"), File(folder, "vaults.json"))
    val vault = vaults.create("Notes")
    val sync = SyncManager(
      scratch.scope, File(folder, "Sync"), name, Keys(), SyncTiming(afterChange = 100.milliseconds, deferred = 200.milliseconds, backoff = 200.milliseconds),
      vaults::folder)
    val store = VaultStore(scratch.scope, vault.id, vaults.folder(vault.id)!!)
    val status get() = sync.statuses.value[vault.id]

    suspend fun open() = apply {
      store.load()
      sync.attach(store)
    }

    suspend fun join(creating: Boolean) {
      val found = sync.test(url, key)
      sync.connect(url, key)
      sync.link(vault.id, if (creating) sync.createRemoteVault("Notes") else found.first())
    }
  }

  private suspend fun eventually(what: String, condition: () -> Boolean) {
    repeat(600) {
      if (condition()) return
      delay(25)
    }
    throw AssertionError("Didn’t happen: $what")
  }

  @Test
  fun twoPhonesStayInStep() = scratch.main {
    val a = Phone("A").open()
    val b = Phone("B").open()
    val plan = a.store.create("Work", "Plan", "one\ntwo\nthree")
    a.join(creating = true)
    b.join(creating = false)
    eventually("the note arrives") { b.store.noteAt("Work/Plan.md")?.content == "one\ntwo\nthree" }
    assertEquals(plan.id, b.store.noteAt("Work/Plan.md")?.id)

    // Both write at once, in different lines: both stay, on both.
    a.store.setContent(plan.id, "ONE\ntwo\nthree")
    b.store.setContent(plan.id, "one\ntwo\nTHREE")
    eventually("the edits merge") { listOf(a, b).all { it.store.note(plan.id)?.content == "ONE\ntwo\nTHREE" } }

    // A rename here shows there, the same note.
    a.store.rename(plan.id, "Big plan")
    eventually("the rename arrives") { b.store.note(plan.id)?.path == "Work/Big plan.md" }

    // Attachments and deletes too.
    val picture = b.store.attach(byteArrayOf(1, 2, 3), "pic.png")
    eventually("the picture arrives") { a.store.file(picture) != null }
    b.store.delete(plan.id)
    eventually("the delete arrives") { a.store.note(plan.id) == null }
    assertEquals(emptyList<Any>(), a.status?.conflicts)
    stopServer()
    eventually("it notices") { a.status?.state == SyncStatus.State.Offline }
  }

  @Test
  fun conflictsWaitForTheUser() = scratch.main {
    val a = Phone("A").open()
    val b = Phone("B").open()
    val note = a.store.create(title = "Note", content = "The meeting is on Monday")
    a.join(creating = true)
    b.join(creating = false)
    eventually("the note arrives") { b.store.note(note.id) != null }

    b.sync.setEnabled(false)
    assertTrue(b.sync.statuses.value.isEmpty())
    a.store.setContent(note.id, "The meeting is on Tuesday")
    delay(1500)
    b.store.setContent(note.id, "The meeting is on Friday")
    b.store.flush()
    b.sync.setEnabled(true)
    eventually("the conflict shows") { b.status?.conflicts?.size == 1 }
    assertEquals("The meeting is on Friday", b.store.note(note.id)?.content)
    val conflict = b.status!!.conflicts.first()
    assertEquals("A" to "Note", conflict.theirs.deviceName to conflict.title)

    // A writes on while B looks at the two versions: what B chose by is old.
    a.store.setContent(note.id, "The meeting is on Wednesday")
    eventually("the newer version shows") { b.status?.conflicts?.firstOrNull()?.let { it.theirs.hash != conflict.theirs.hash } == true }
    assertTrue(runCatching { b.sync.resolve(conflict, b.vault.id, SyncEngine.Choice.Text("The meeting is on Thursday")) }.isFailure)
    assertEquals("The meeting is on Friday", b.store.note(note.id)?.content)

    b.sync.resolve(b.status!!.conflicts.first(), b.vault.id, SyncEngine.Choice.Theirs)
    assertEquals("The meeting is on Wednesday", b.store.note(note.id)?.content)
    assertEquals(emptyList<Any>(), b.status?.conflicts)
  }

  @Test
  fun typingWhileChangesArrive() = scratch.main {
    val a = Phone("A").open()
    val b = Phone("B").open()
    val lines = (1..12).map { "line $it" }
    val note = a.store.create(title = "Shared", content = lines.joinToString("\n"))
    a.join(creating = true)
    b.join(creating = false)
    eventually("the note arrives") { b.store.note(note.id) != null }

    // Both keep typing in their own line for a while.
    for (step in 1..25) {
      for ((phone, line) in listOf(a to 1, b to 10)) {
        val now = phone.store.note(note.id)!!.content.split('\n').toMutableList()
        now[line] += " $step"
        phone.store.setContent(note.id, now.joinToString("\n"))
      }
      delay(60)
    }
    val typed = (1..25).joinToString("") { " $it" }
    val text = lines.mapIndexed { at, line -> if (at == 1 || at == 10) line + typed else line }.joinToString("\n")
    eventually("both have both") { listOf(a, b).all { it.store.note(note.id)?.content == text } }
    assertEquals(listOf(1, 1), listOf(a, b).map { it.store.list.size })
    assertTrue(listOf(a, b).all { it.status?.conflicts?.isEmpty() == true })
  }

  @Test
  fun aWrongKeyIsSaid() = scratch.main {
    val phone = Phone("A").open()
    assertFails<SyncError.Auth> { phone.sync.test(url, "wrong-key-wrong-key-wrong-key-000000") }
    assertFalse(phone.sync.settings.value.isEnabled)
    // The settings survive a restart, and the device keeps its id.
    phone.join(creating = true)
    val again = SyncManager(scratch.scope, File(phone.folder, "Sync"), "Other", Keys()) { null }
    assertEquals(phone.sync.settings.value, again.settings.value)
    assertNotNull(again.settings.value.links[phone.vault.id])
  }

  @Test
  fun aVaultMovesWhileItSyncs() = scratch.main {
    val phone = Phone("A").open()
    phone.store.create(title = "Kept", content = "text")
    phone.join(creating = true)
    eventually("it syncs") { phone.status?.state == SyncStatus.State.Synced }
    phone.sync.pausing { phone.vaults.rename(phone.vault.id, "Moved") }
    eventually("it goes on") { phone.status?.state == SyncStatus.State.Synced }
    assertTrue(File(phone.folder, "Vaults/Moved/Kept.md").exists())
  }
}

class ServerAddressTest {
  @Test
  fun addresses() {
    assertEquals("http://192.168.1.5:8787", ServerAddress.normalize(" 192.168.1.5:8787/ "))
    assertEquals("https://notes.example.org/sync", ServerAddress.normalize("Notes.Example.org/sync/?a=1#b"))
    assertEquals("http://pi.local", ServerAddress.normalize("pi.local"))
    for (wrong in listOf("", "ftp://a.b", "https://key@a.b", "https://")) {
      assertTrue(wrong, runCatching { ServerAddress.normalize(wrong) }.exceptionOrNull() is SyncError.BadRequest)
    }
    assertTrue(ServerAddress.isUnencrypted("http://notes.example.org"))
    assertFalse(ServerAddress.isUnencrypted("http://100.90.1.2:8787"))
    assertFalse(ServerAddress.isUnencrypted("https://notes.example.org"))
  }
}
