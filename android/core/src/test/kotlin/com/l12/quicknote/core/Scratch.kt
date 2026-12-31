package com.l12.quicknote.core

import java.io.File
import java.nio.file.Files
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.rules.ExternalResource

/** A folder of its own, gone after the test, and a thread like the app's main one. */
class Scratch : ExternalResource() {
  private lateinit var root: File
  private val thread = Executors.newSingleThreadExecutor { Thread(it, "main").apply { isDaemon = true } }.asCoroutineDispatcher()
  val scope = CoroutineScope(SupervisorJob() + thread)
  val url: File get() = root
  val folder get() = VaultFolder(root)

  override fun before() {
    root = Files.createTempDirectory("qn").toFile()
  }

  override fun after() {
    scope.cancel()
    thread.close()
    root.deleteRecursively()
  }

  fun main(test: suspend CoroutineScope.() -> Unit) = runBlocking(thread, test)

  fun write(path: String, text: String) {
    folder.write(path, text.toByteArray())
  }

  fun read(path: String): String? = runCatching { folder.readText(path) }.getOrNull()
  fun content(path: String): String? = read(path)?.let { NoteFile.parse(it).content }

  /** As another app would: with another time. */
  fun change(path: String, text: String) {
    write(path, text)
    File(root, path).setLastModified(System.currentTimeMillis() + 5000)
  }

  val notes get() = folder.scan().filter { !it.isFolder }.map { it.path }
}

suspend inline fun <reified E : Throwable> assertFails(noinline work: suspend () -> Unit): E {
  try {
    work()
  } catch (error: Throwable) {
    if (error is E) return error
    throw error
  }
  throw AssertionError("Nothing was thrown")
}
