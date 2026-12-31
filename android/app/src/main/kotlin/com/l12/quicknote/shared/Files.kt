package com.l12.quicknote.shared

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.util.LruCache
import com.l12.quicknote.R
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What a file or an address in a note is shown as. */
enum class FileKind(val icon: Int) {
  IMAGE(R.drawable.ic_image), VIDEO(R.drawable.ic_smart_display), AUDIO(R.drawable.ic_graphic_eq), PDF(R.drawable.ic_picture_as_pdf),
  YOUTUBE(R.drawable.ic_smart_display), OTHER(R.drawable.ic_draft);

  companion object {
    fun of(destination: String): FileKind {
      if (youTubeID(destination) != null) return YOUTUBE
      val name = destination.substringBefore('?').substringBefore('#').substringAfterLast('/')
      return when (name.substringAfterLast('.', "").lowercase()) {
        "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "heic" -> IMAGE
        "mp4", "webm", "mov", "m4v", "ogv" -> VIDEO
        "mp3", "wav", "m4a", "ogg", "oga", "flac", "aac", "opus" -> AUDIO
        "pdf" -> PDF
        else -> OTHER
      }
    }

    fun isWeb(destination: String) = destination.startsWith("https://", ignoreCase = true) || destination.startsWith("http://", ignoreCase = true)

    fun youTubeID(address: String): String? {
      if (!isWeb(address)) return null
      val uri = Uri.parse(address)
      var host = uri.host?.lowercase() ?: return null
      for (prefix in listOf("www.", "m.", "music.")) host = host.removePrefix(prefix)
      val path = uri.pathSegments
      val id = when (host) {
        "youtu.be" -> path.firstOrNull()
        "youtube.com", "youtube-nocookie.com" -> when (path.firstOrNull()) {
          "watch" -> uri.getQueryParameter("v")
          "embed", "shorts", "live" -> path.getOrNull(1)
          else -> null
        }
        else -> null
      }
      return id?.takeIf { it.length == 11 && it.all { char -> char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char == '-' || char == '_' } }
    }
  }
}

/** Pictures at the size they are shown, decoded off the main thread. */
object ImageLoader {
  private val cache = object : LruCache<String, Bitmap>((Runtime.getRuntime().maxMemory() / 5).coerceAtMost(96L shl 20).toInt()) {
    override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
  }

  private fun key(file: File, width: Int) = "${file.path}|${file.lastModified()}|$width"

  /** What's there without waiting. */
  fun ready(file: File, width: Int): Bitmap? = cache[key(file, width)]

  /** `width` in pixels. */
  suspend fun image(file: File, width: Int): Bitmap? = withContext(Dispatchers.IO) {
    val key = key(file, width)
    cache[key] ?: runCatching { decode(file, width.coerceAtLeast(1)) }.getOrNull()?.also { cache.put(key, it) }
  }

  private fun decode(file: File, width: Int): Bitmap? {
    if (Build.VERSION.SDK_INT >= 28) {
      return ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
        val scale = width.toFloat() / info.size.width
        if (scale < 1) decoder.setTargetSize(width, (info.size.height * scale).toInt().coerceAtLeast(1))
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      }
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, options)
    options.inSampleSize = Integer.highestOneBit((options.outWidth / width).coerceAtLeast(1))
    options.inJustDecodeBounds = false
    val bitmap = BitmapFactory.decodeFile(file.path, options) ?: return null
    val turn = turn(file)
    return if (turn == 0) bitmap else Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, Matrix().apply { postRotate(turn.toFloat()) }, true)
  }

  private fun turn(file: File): Int =
    when (runCatching { ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 0) }.getOrDefault(0)) {
      ExifInterface.ORIENTATION_ROTATE_90 -> 90
      ExifInterface.ORIENTATION_ROTATE_180 -> 180
      ExifInterface.ORIENTATION_ROTATE_270 -> 270
      else -> 0
    }

  /** A picture's height for each unit of its width, without decoding it. */
  fun ratio(file: File): Float? {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, options)
    if (options.outWidth <= 0 || options.outHeight <= 0) return null
    val ratio = options.outHeight.toFloat() / options.outWidth
    return if (turn(file) % 180 == 0) ratio else 1 / ratio
  }
}
