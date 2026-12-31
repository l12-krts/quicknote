package com.l12.quicknote.core

import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class Vault(val id: String, val name: String)

/**
 * The vaults on this device: folders side by side, each named after its vault.
 * `root`: where the vaults' folders are. `file`: where the list is kept.
 * Folders that appear in `root` (through the system's Files app) are vaults too.
 */
class VaultList(private val root: File, private val file: File) {
  @Serializable
  data class State(val vaults: List<Vault> = emptyList(), val open: String? = null)

  private val now = MutableStateFlow(runCatching { json.decodeFromString(State.serializer(), file.readText()) }.getOrDefault(State()))
  val state: StateFlow<State> = now.asStateFlow()
  val vaults: List<Vault> get() = now.value.vaults
  val openID: String? get() = now.value.open

  init {
    look()
  }

  /** Folders added, renamed or removed in the Files app. */
  fun look() {
    root.mkdirs()
    val folders = root.listFiles { file -> file.isDirectory && !file.name.startsWith(".") }?.map { it.name }?.sorted() ?: return
    val known = vaults.filter { it.name in folders }
    val next = known + folders.filter { name -> known.none { it.name == name } }.map { Vault(newID(), it) }
    change(next, openID, evenIfSame = !file.exists())
  }

  private fun change(vaults: List<Vault>, open: String?, evenIfSame: Boolean = false) {
    val next = State(vaults, if (vaults.any { it.id == open }) open else vaults.firstOrNull()?.id)
    if (next == now.value && !evenIfSame) return
    now.value = next
    runCatching {
      file.absoluteFile.parentFile?.mkdirs()
      VaultFolder.writeDurably(json.encodeToString(State.serializer(), next).toByteArray(), file)
    }
  }

  private fun newID() = "v-" + randomHex(8)

  fun folder(id: String): VaultFolder? = vaults.firstOrNull { it.id == id }?.let { VaultFolder(File(root, it.name)) }

  fun open(id: String) = change(vaults, id)

  private fun freeName(name: String, except: String? = null): String {
    val base = VaultPath.safeSegment(name, "Notes")
    val taken = vaults.filter { it.id != except }.mapTo(HashSet()) { VaultPath.key(it.name) }
    return generateSequence(1) { it + 1 }.map { if (it == 1) base else "$base $it" }.first { VaultPath.key(it) !in taken }
  }

  fun create(name: String): Vault {
    val vault = Vault(newID(), freeName(name))
    Files.createDirectories(File(root, vault.name).toPath())
    change(vaults + vault, openID)
    return vault
  }

  fun rename(id: String, name: String) {
    val vault = vaults.firstOrNull { it.id == id } ?: return
    val renamed = vault.copy(name = freeName(name, except = id))
    if (renamed == vault) return
    Files.move(File(root, vault.name).toPath(), File(root, renamed.name).toPath())
    change(vaults.map { if (it.id == id) renamed else it }, openID)
  }

  /** Deletes the vault's folder from this device. */
  fun delete(id: String) {
    val vault = vaults.firstOrNull { it.id == id } ?: return
    if (!File(root, vault.name).deleteRecursively()) throw VaultError.Missing(vault.name)
    change(vaults - vault, openID)
  }

  private companion object {
    val json = Json { ignoreUnknownKeys = true }
  }
}
