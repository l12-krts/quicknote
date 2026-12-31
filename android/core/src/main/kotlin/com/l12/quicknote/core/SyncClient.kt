package com.l12.quicknote.core

import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URI
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/** What went wrong with the server, as something the app can act on. */
sealed class SyncError(message: String) : Exception(message) {
  /** Offline, or the server is down. */
  class Network(message: String) : SyncError(message)
  /** Wrong access key. */
  class Auth : SyncError("Wrong access key")
  class RateLimited(val seconds: Double) : SyncError("Too many wrong keys; the server is waiting a few minutes")
  /** Someone else wrote first; the server's current record. */
  class Conflict(val current: RemoteRecord?) : SyncError("Someone else changed the file first")
  class NotFound(message: String) : SyncError(message)
  class TooLarge(message: String) : SyncError(message)
  class BadRequest(message: String) : SyncError(message)
  class Server(message: String) : SyncError(message)
  /** Not a Quicknote sync server, or one that answers nonsense. */
  class Protocol(message: String) : SyncError(message)

  override val message: String get() = super.message!!

  /** Concerns the whole sync, not only one file. */
  internal val stopsSync: Boolean get() = this is Network || this is Auth || this is RateLimited || this is Server

  internal companion object {
    fun unknownServer() = Protocol("That doesn’t look like a Quicknote sync server")
  }
}

object ServerAddress {
  internal fun isLocal(given: String): Boolean {
    val host = given.lower()
    if (host == "localhost" || host == "::1" || host == "[::1]") return true
    if (host.endsWith(".local") && host.count { it == '.' } == 1) return true
    val parts = host.split('.').map { it.toIntOrNull() ?: return false }
    if (parts.size != 4) return false
    val (a, b) = parts
    return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 100 && b in 64..127)
  }

  /**
   * The address as the user typed it → a clean base URL. Without a scheme:
   * http for this device and private networks, else https.
   */
  fun normalize(input: String): String {
    var text = input.trimmed()
    if (text.isEmpty()) throw SyncError.BadRequest("Enter the server’s address")
    if ("://" !in text) text = (if (isLocal(text.takeWhile { it != '/' && it != ':' })) "http" else "https") + "://" + text
    val scheme = text.substringBefore("://").lower()
    if (scheme != "http" && scheme != "https") throw SyncError.BadRequest("The address must start with http:// or https://")
    val url = text.toHttpUrlOrNull() ?: throw SyncError.BadRequest("That isn’t a valid address")
    if (url.username.isNotEmpty() || url.password.isNotEmpty()) throw SyncError.BadRequest("Put the access key in its own field, not in the address")
    return url.newBuilder().query(null).fragment(null).build().toString().trimEnd('/')
  }

  /** Plain http to anywhere but this device or a private network. */
  fun isUnencrypted(url: String): Boolean {
    val parts = runCatching { URI(url) }.getOrNull() ?: return false
    return parts.scheme?.lower() == "http" && parts.host != null && !isLocal(parts.host)
  }
}

@Serializable
data class RemoteVault(val id: String, val name: String)

@Serializable
data class SyncDevice(val id: String, val name: String) {
  companion object {
    fun newID(): String = "d-" + randomHex(12)
  }
}

internal fun randomHex(bytes: Int): String = ByteArray(bytes).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

internal class ChangesPage(val seq: Long, val epoch: String?, val changes: List<RemoteRecord>, val more: Boolean, val reset: Boolean, val common: Long?)

@Serializable
internal class FileVersion(val rev: Long, val hash: String? = null)

/** `moved`: the record of the path a rename left, from servers that know renames. */
internal class PutResult(val record: RemoteRecord, val moved: RemoteRecord?)

class SyncRequest(val method: String, val url: String, val headers: Map<String, String>, val body: ByteArray?, val timeoutSeconds: Double)

class SyncAnswer(val status: Int, val body: ByteArray, val retryAfter: String? = null)

/** How requests reach the server; the tests put worse networks here. */
fun interface SyncTransport {
  suspend fun send(request: SyncRequest): SyncAnswer
}

/** The server's API (server/src/api.rs). */
class SyncClient(url: String, private val key: String, private val transport: SyncTransport = Network) {
  val url = ServerAddress.normalize(url)

  // Requests

  @Serializable
  private class ErrorBody(val error: String, val message: String, val current: RemoteRecord? = null)

  internal suspend fun send(
    method: String, path: String, query: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, json: Boolean = false,
    timeout: Double = REQUEST_SECONDS, authorized: Boolean = true,
  ): ByteArray {
    val address = url + path + if (query.isEmpty()) "" else query.joinToString("&", "?") { (name, value) -> "$name=${escape(value)}" }
    val headers = buildMap {
      if (authorized) put("Authorization", "Bearer $key")
      if (json) put("Content-Type", "application/json")
    }
    val answer =
      try {
        transport.send(SyncRequest(method, address, headers, body, timeout))
      } catch (error: IOException) {
        throw SyncError.Network(if (error is SocketTimeoutException) "The server took too long to answer" else "Can’t reach the server")
      }
    if (answer.status in 200..299) return answer.body
    throw error(answer)
  }

  private fun error(answer: SyncAnswer): SyncError {
    val status = answer.status
    // An answer the sync server didn't write comes from what's in front of it
    // (a tunnel whose server is down, a login page): nothing is said about the
    // vault or the key, so it's worth trying again.
    val body = runCatching { syncJson.decodeFromString(ErrorBody.serializer(), answer.body.decodeToString()) }.getOrNull()
    if (body == null) {
      val message = "The server answered $status"
      if (status in listOf(404, 408, 409, 429) || status >= 500) return SyncError.Server(message)
      return if (status == 401) SyncError.Auth() else SyncError.Protocol(message)
    }
    return when (status) {
      400 -> SyncError.BadRequest(body.message)
      401 -> SyncError.Auth()
      404 -> SyncError.NotFound(body.message)
      408 -> SyncError.Network(body.message)
      409 -> SyncError.Conflict(body.current)
      413 -> SyncError.TooLarge(body.message)
      429 -> SyncError.RateLimited(answer.retryAfter?.toDoubleOrNull() ?: 60.0)
      else -> if (status >= 500) SyncError.Server(body.message) else SyncError.Protocol(body.message)
    }
  }

  internal fun <T> decode(serializer: KSerializer<T>, data: ByteArray): T =
    try {
      syncJson.decodeFromString(serializer, data.decodeToString())
    } catch (_: IllegalArgumentException) {
      throw SyncError.unknownServer()
    }

  // The server

  @Serializable
  private class Health(val service: String)

  @Serializable
  private class Info(val maxFileSize: Long? = null)

  @Serializable
  private class Vaults(val vaults: List<RemoteVault>)

  /** Is there a Quicknote sync server there (no key needed)? */
  suspend fun checkHealth() {
    if (decode(Health.serializer(), send("GET", "/v1/health", authorized = false)).service != "quicknote-sync") throw SyncError.unknownServer()
  }

  suspend fun maxFileSize(): Long? = decode(Info.serializer(), send("GET", "/v1/info")).maxFileSize?.takeIf { it > 0 }

  suspend fun vaults(): List<RemoteVault> = decode(Vaults.serializer(), send("GET", "/v1/vaults")).vaults

  suspend fun createVault(name: String): RemoteVault {
    val body = buildJsonObject { put("name", name) }.toString().toByteArray()
    return decode(RemoteVault.serializer(), send("POST", "/v1/vaults", body = body, json = true))
  }

  /** The API of one vault, as one device. */
  internal inner class VaultAPI(id: String, device: SyncDevice) {
    private val path = "/v1/vaults/" + escape(id)
    private val who = listOf("device" to device.id, "name" to device.name)

    /** What changed after `since` (in the history `epoch` names). */
    suspend fun changes(since: Long, epoch: String?, wait: Int = 0): ChangesPage {
      val query = listOfNotNull("since" to "$since", "wait" to "$wait", epoch?.let { "epoch" to it })
      val page = decode(Page.serializer(), send("GET", "$path/changes", query, timeout = REQUEST_SECONDS + wait))
      // A record this version can't read is left out, not the whole page.
      val changes = page.changes.mapNotNull { runCatching { syncJson.decodeFromJsonElement(RemoteRecord.serializer(), it) }.getOrNull() }
      return ChangesPage(page.seq, page.epoch, changes, page.more, page.reset, page.common)
    }

    /** A content, checked against its hash. */
    suspend fun blob(hash: String): ByteArray {
      val data = send("GET", "/v1/blobs/" + escape(hash))
      if (sha256Hex(data) != hash) throw SyncError.Protocol("Downloaded content doesn’t match its hash")
      return data
    }

    /**
     * Write a file over the server's rev `base`. With `reuse`, no bytes are
     * sent: the server already has this content. With `from`, that file is
     * renamed: gone in the same step.
     */
    suspend fun put(file: String, base: Long, data: ByteArray, hash: String, reuse: Boolean, from: Pair<String, Long>?): PutResult {
      val query = buildList {
        addAll(listOf("path" to file, "base" to "$base", "hash" to hash, "mtime" to "0"))
        if (reuse) add("reuse" to "1")
        if (from != null) addAll(listOf("from" to from.first, "fromBase" to "${from.second}"))
        addAll(who)
      }
      val timeout = REQUEST_SECONDS + if (reuse) 0.0 else data.size / SLOWEST_UPLOAD
      val answer = send("PUT", "$path/files", query, if (reuse) ByteArray(0) else data, timeout = timeout)
      return PutResult(decode(RemoteRecord.serializer(), answer), decode(Moved.serializer(), answer).moved)
    }

    suspend fun delete(file: String, base: Long): RemoteRecord =
      decode(RemoteRecord.serializer(), send("DELETE", "$path/files", listOf("path" to file, "base" to "$base") + who))

    /** What a path held after `since`, oldest first. */
    suspend fun versions(file: String, since: Long): List<FileVersion> =
      decode(Versions.serializer(), send("GET", "$path/versions", listOf("path" to file, "since" to "$since"))).versions
  }

  @Serializable
  private class Page(
    val seq: Long, val epoch: String? = null, val changes: List<JsonElement> = emptyList(), val more: Boolean = false, val reset: Boolean = false,
    val common: Long? = null,
  )

  @Serializable
  private class Moved(val moved: RemoteRecord? = null)

  @Serializable
  private class Versions(val versions: List<FileVersion> = emptyList())

  internal companion object {
    const val REQUEST_SECONDS = 30.0
    /** An upload may take as long as its size needs on a slow line, in bytes a second. */
    const val SLOWEST_UPLOAD = 16_000.0

    fun escape(value: String): String = buildString {
      for (byte in value.toByteArray()) {
        val char = (byte.toInt() and 0xFF).toChar()
        if (char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char in "-._~") append(char) else append("%%%02X".format(byte))
      }
    }
  }

  /** The network itself. The key must never follow a redirect to another host. */
  private object Network : SyncTransport {
    private val http = OkHttpClient.Builder()
      .followRedirects(false)
      .followSslRedirects(false)
      // A write must not go out twice by itself: the engine decides.
      .retryOnConnectionFailure(false)
      .connectTimeout(15, TimeUnit.SECONDS)
      .callTimeout(1, TimeUnit.HOURS)
      .dispatcher(Dispatcher().apply { maxRequestsPerHost = 16 })
      .build()

    override suspend fun send(request: SyncRequest): SyncAnswer {
      val millis = (request.timeoutSeconds * 1000).toLong()
      val client = http.newBuilder().readTimeout(millis, TimeUnit.MILLISECONDS).writeTimeout(millis, TimeUnit.MILLISECONDS).build()
      val call = client.newCall(
        Request.Builder().url(request.url).method(request.method, request.body?.toRequestBody(request.headers["Content-Type"]?.toMediaType()))
          .apply { for ((name, value) in request.headers) header(name, value) }
          .build())
      return suspendCancellableCoroutine { waiting ->
        waiting.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
          override fun onFailure(call: Call, e: IOException) = waiting.resumeWithException(e)

          override fun onResponse(call: Call, response: Response) {
            try {
              waiting.resume(response.use { SyncAnswer(it.code, it.body.bytes(), it.header("Retry-After")) })
            } catch (e: IOException) {
              waiting.resumeWithException(e)
            }
          }
        })
      }
    }
  }
}
