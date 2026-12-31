package com.l12.quicknote

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * The vaults in the system's Files app: the notes are plain files, and can be
 * copied out, added or edited there. A folder made at the top is a vault.
 */
class VaultsProvider : DocumentsProvider() {
  private val root: File by lazy { File(context!!.filesDir, "vaults").also { it.mkdirs() }.canonicalFile }

  override fun onCreate() = true

  private fun file(id: String): File {
    val file = if (id == TOP) root else File(root, id.removePrefix("$TOP/")).canonicalFile
    if (file != root && !file.path.startsWith(root.path + "/")) throw FileNotFoundException(id)
    if (!file.exists()) throw FileNotFoundException(id)
    return file
  }

  private fun id(file: File) = if (file == root) TOP else "$TOP/${file.relativeTo(root).path}"

  /** The open vault reads what another app changed. */
  private fun changed(folder: File) {
    context!!.contentResolver.notifyChange(DocumentsContract.buildChildDocumentsUri("${context!!.packageName}.vaults", id(folder)), null)
    Handler(Looper.getMainLooper()).post { context!!.quicknote.model().cameToFront() }
  }

  override fun queryRoots(projection: Array<out String>?): Cursor =
    MatrixCursor(projection ?: ROOT).apply {
      newRow().add(Root.COLUMN_ROOT_ID, TOP).add(Root.COLUMN_DOCUMENT_ID, TOP).add(Root.COLUMN_TITLE, "Quicknote").add(Root.COLUMN_ICON, R.mipmap.ic_launcher)
        .add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE or Root.FLAG_SUPPORTS_IS_CHILD)
    }

  override fun queryDocument(id: String, projection: Array<out String>?): Cursor = MatrixCursor(projection ?: DOCUMENT).apply { add(file(id)) }

  override fun queryChildDocuments(parent: String, projection: Array<out String>?, order: String?): Cursor {
    val folder = file(parent)
    return MatrixCursor(projection ?: DOCUMENT).apply {
      folder.listFiles().orEmpty().filter { !it.name.startsWith(".") }.forEach { add(it.canonicalFile) }
      setNotificationUri(context!!.contentResolver, DocumentsContract.buildChildDocumentsUri("${context!!.packageName}.vaults", parent))
    }
  }

  private fun MatrixCursor.add(file: File) {
    val canChange = Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME
    val flags = if (file.isDirectory) Document.FLAG_DIR_SUPPORTS_CREATE or (if (file == root) 0 else canChange) else canChange or Document.FLAG_SUPPORTS_WRITE
    newRow().add(Document.COLUMN_DOCUMENT_ID, id(file)).add(Document.COLUMN_DISPLAY_NAME, if (file == root) "Quicknote" else file.name)
      .add(Document.COLUMN_SIZE, if (file.isDirectory) null else file.length()).add(Document.COLUMN_MIME_TYPE, type(file))
      .add(Document.COLUMN_LAST_MODIFIED, file.lastModified()).add(Document.COLUMN_FLAGS, flags)
  }

  private fun type(file: File): String =
    if (file.isDirectory) Document.MIME_TYPE_DIR
    else if (file.extension.equals("md", ignoreCase = true)) "text/markdown"
    else MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"

  override fun getDocumentType(id: String): String = type(file(id))

  override fun isChildDocument(parent: String, id: String): Boolean = id.startsWith("$parent/")

  override fun openDocument(id: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor {
    val file = file(id)
    val how = ParcelFileDescriptor.parseMode(mode)
    if (how and ParcelFileDescriptor.MODE_WRITE_ONLY == 0 && how and ParcelFileDescriptor.MODE_READ_WRITE == 0) return ParcelFileDescriptor.open(file, how)
    return ParcelFileDescriptor.open(file, how, Handler(Looper.getMainLooper())) { file.parentFile?.let(::changed) }
  }

  override fun createDocument(parent: String, type: String, name: String): String {
    val folder = file(parent)
    val safe = name.replace('/', ' ').trim().trimStart('.').ifEmpty { "Untitled" }
    val stem = safe.substringBeforeLast('.', safe)
    val end = safe.drop(stem.length)
    val file = generateSequence(1) { it + 1 }.map { File(folder, if (it == 1) safe else "$stem $it$end") }.first { !it.exists() }
    val isMade = if (type == Document.MIME_TYPE_DIR) file.mkdir() else file.createNewFile()
    if (!isMade) throw FileNotFoundException(name)
    changed(folder)
    return id(file)
  }

  override fun renameDocument(id: String, name: String): String {
    val file = file(id)
    val target = File(file.parentFile, name.replace('/', ' ').trim().trimStart('.'))
    if (file == root || target.name.isEmpty() || target.exists() || !file.renameTo(target)) throw FileNotFoundException(name)
    changed(target.parentFile!!)
    return id(target)
  }

  override fun deleteDocument(id: String) {
    val file = file(id)
    if (file == root || !file.deleteRecursively()) throw FileNotFoundException(id)
    changed(file.parentFile!!)
  }

  private companion object {
    const val TOP = "vaults"
    val ROOT = arrayOf(Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_ICON, Root.COLUMN_FLAGS)
    val DOCUMENT = arrayOf(
      Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_SIZE, Document.COLUMN_MIME_TYPE, Document.COLUMN_LAST_MODIFIED,
      Document.COLUMN_FLAGS,
    )
  }
}
