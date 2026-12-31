package com.l12.quicknote.blocks

import android.annotation.SuppressLint
import android.net.Uri
import android.text.format.Formatter
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.Note
import com.l12.quicknote.core.PlainText
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.editor.Formula
import com.l12.quicknote.editor.open
import com.l12.quicknote.editor.openNote
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.openFile
import com.l12.quicknote.openWeb
import com.l12.quicknote.shared.FileKind
import com.l12.quicknote.shared.ImageLoader
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.tap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

@Composable
fun MathBlock(tex: String, edit: (() -> Unit)? = null) {
  val look = LocalLook.current
  val shown = tex.trim()
  if (shown.isEmpty()) return BlockHint(R.drawable.ic_function, "Empty formula", edit)
  val density = LocalDensity.current
  val size = with(density) { (look.fontSize * 1.1).sp.toPx() }
  val formula = remember(shown, look.theme, size) { Formula.display(shown, look, size) }
  val touch = if (edit == null) Modifier else Modifier.tap(onTap = edit)
  if (formula != null) BoxWithConstraints(touch.fillMaxWidth().semantics { contentDescription = shown }) {
    val width = with(density) { (formula.width + 2).toDp() }
    val height = with(density) { (formula.height + 2).toDp() }
    Row(Modifier.horizontalScroll(rememberScrollState()).widthIn(min = maxWidth), Arrangement.Center) {
      Canvas(Modifier.padding(vertical = 10.dp).size(width, height)) {
        drawIntoCanvas { formula.draw(it.nativeCanvas, 1f, 1 + formula.height - formula.descent) }
      }
    }
  } else Column(
    // Not something this can draw: the source, as it is.
    touch.fillMaxWidth().background(look.card, RoundedCornerShape(look.corner(12))).padding(12.dp), Arrangement.spacedBy(6.dp),
  ) {
    Text(shown, look.noteStyle((look.fontSize * 0.86).sp).copy(fontFamily = FontFamily.Monospace))
    Text("This formula can’t be drawn on the phone", look.font(TextSize.CAPTION, color = look.muted))
  }
}

@Composable
fun SpoilerBlock(title: String, text: String, note: Note?, isOpen: Boolean, edit: () -> Unit, toggle: () -> Unit) {
  val look = LocalLook.current
  val turn by animateFloatAsState(if (isOpen) 90f else 0f, look.spring(), label = "spoiler")
  Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(look.corner(16))).background(look.card)) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Row(
        Modifier.weight(1f).tap(onTap = toggle).semantics { stateDescription = if (isOpen) "Open" else "Closed" }.padding(start = 12.dp, top = 13.dp, bottom = 13.dp),
        Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
      ) {
        Symbol(R.drawable.ic_chevron_right, Modifier.graphicsLayer { rotationZ = turn }, look.accent, 22.dp)
        Text(title.ifEmpty { "Spoiler" }, look.font(TextSize.BODY, FontWeight.Medium), lines = 1)
      }
      if (isOpen) Text("Edit", look.font(TextSize.SUBHEADLINE, FontWeight.Medium, look.accent), Modifier.tap(onTap = edit).padding(horizontal = 16.dp, vertical = 13.dp))
    }
    if (isOpen) Box(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp)) { MarkdownView(text.ifEmpty { "*Nothing here yet*" }, note) }
  }
}

// Files

/** An image, or a card for any other file. */
@Composable
fun FileBlock(destination: String, name: String, width: Int?, note: Note?, isInteractive: Boolean = true, isLoaded: Boolean = false, load: () -> Unit = {}) {
  val app = LocalApp.current
  val look = LocalLook.current
  val context = LocalContext.current
  val title = name.ifEmpty { VaultPath.name(Uri.decode(destination)) }
  val kind = FileKind.of(destination)
  if (FileKind.isWeb(destination)) {
    val loads = isLoaded || app.preferences.loadsEmbeds
    when {
      kind == FileKind.IMAGE && loads -> WebImage(destination, title)
      kind == FileKind.YOUTUBE -> EmbedBlock(destination, loads, null, load)
      kind == FileKind.IMAGE -> FileCard(kind.icon, title, "Tap to load from ${Uri.parse(destination).host ?: "the web"}", isInteractive, load)
      else -> FileCard(kind.icon, title, destination, isInteractive) { app.openWeb(destination) }
    }
    return
  }
  // Reading the version follows files that sync brings.
  val file = app.version.let { app.store?.file(destination, note) }
  val ratio = remember(file, app.version) { if (kind == FileKind.IMAGE) file?.let(ImageLoader::ratio) else null }
  when {
    file == null -> FileCard(R.drawable.ic_folder_off, title, "Not in this vault", isInteractive = false) {}
    ratio != null -> VaultImage(file, ratio, width, title, isInteractive) { app.viewed = file }
    else -> FileCard(kind.icon, title, Formatter.formatShortFileSize(context, file.length()), isInteractive) { app.openFile(file) }
  }
}

@Composable
private fun FileCard(icon: Int, title: String, detail: String, isInteractive: Boolean, open: () -> Unit) {
  val look = LocalLook.current
  Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(look.corner(16))).background(look.card).tap(isInteractive, onTap = open).padding(12.dp),
    Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
  ) {
    Box(Modifier.size(44.dp).background(look.accent.copy(alpha = 0.14f), RoundedCornerShape(look.corner(11))), Alignment.Center) { Symbol(icon, tint = look.accent) }
    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
      Text(title, look.font(TextSize.BODY, FontWeight.Medium), lines = 1)
      Text(detail, look.font(TextSize.FOOTNOTE, color = look.muted), lines = 1)
    }
  }
}

/** Its own size at most, or the one it was given. */
@Composable
private fun VaultImage(file: File, ratio: Float, width: Int?, title: String, isInteractive: Boolean, open: () -> Unit) {
  val look = LocalLook.current
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    var shown = minOf(maxWidth, width?.dp ?: maxWidth)
    if (shown * ratio > 640.dp) shown = 640.dp / ratio
    val pixels = with(LocalDensity.current) { shown.roundToPx() }
    var image by remember(file, pixels) { mutableStateOf(ImageLoader.ready(file, pixels)) }
    val wasReady = remember(file, pixels) { image != null }
    val alpha by animateFloatAsState(if (image == null) 0f else 1f, tween(if (wasReady) 0 else 200), label = "picture")
    LaunchedEffect(file, pixels) { if (image == null) image = ImageLoader.image(file, pixels) }
    Box(
      Modifier.width(shown).aspectRatio(1 / ratio).clip(RoundedCornerShape(look.corner(14))).background(look.card).tap(isInteractive, "Image, $title", open),
    ) { image?.let { Image(it.asImageBitmap(), null, Modifier.matchParentSize().graphicsLayer { this.alpha = alpha }, contentScale = ContentScale.Fit) } }
  }
}

@Composable
private fun WebImage(address: String, title: String) {
  val look = LocalLook.current
  val app = LocalApp.current
  var hasFailed by remember(address) { mutableStateOf(false) }
  var file by remember(address) { mutableStateOf<File?>(null) }
  LaunchedEffect(address) { file = runCatching { download(address, app.context.cacheDir) }.getOrNull().also { hasFailed = it == null } }
  val ratio = remember(file) { file?.let(ImageLoader::ratio) }
  val found = file
  if (found != null && ratio != null) VaultImage(found, ratio, null, title, isInteractive = true) { app.viewed = found }
  else FileCard(R.drawable.ic_image, title, if (hasFailed || found != null) "Couldn’t be loaded" else "Loading…", isInteractive = true) { app.openWeb(address) }
}

private const val LARGEST = 30L shl 20

private suspend fun download(address: String, cache: File): File = withContext(Dispatchers.IO) {
  val folder = File(cache, "web").also { it.mkdirs() }
  val file = File(folder, address.hashCode().toUInt().toString(16) + "-" + address.length)
  if (file.exists()) return@withContext file
  val connection = URL(address).openConnection() as HttpURLConnection
  connection.connectTimeout = 15_000
  connection.readTimeout = 15_000
  try {
    check(connection.responseCode == 200 && connection.contentLengthLong <= LARGEST)
    val part = File.createTempFile("part", null, folder)
    connection.inputStream.use { from ->
      part.outputStream().use { to ->
        val buffer = ByteArray(1 shl 16)
        var count = 0L
        while (true) {
          val read = from.read(buffer)
          if (read < 0) break
          count += read
          check(count <= LARGEST)
          to.write(buffer, 0, read)
        }
      }
    }
    part.renameTo(file)
    file
  } finally {
    connection.disconnect()
  }
}

// Notes and pages

/** `![[Note]]`: the start of another note. */
@Composable
fun NoteEmbedBlock(target: String) {
  val app = LocalApp.current
  val look = LocalLook.current
  val note = app.version.let { app.store?.resolve(target) }
  Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(look.corner(16))).background(look.card).tap { app.openNote(target) }.padding(16.dp), Arrangement.spacedBy(8.dp),
  ) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
      Symbol(R.drawable.ic_description, tint = look.accent, size = 20.dp)
      Text(note?.title ?: target, look.font(TextSize.HEADLINE, color = look.accent), lines = 1)
    }
    if (note != null) Text(remember(note.content) { PlainText.preview(note.content, 280) }, look.font(TextSize.SUBHEADLINE, color = look.textSoft), lines = 5)
    else Text("There’s no note with this name yet", look.font(TextSize.SUBHEADLINE, color = look.muted))
  }
}

/** The page to show: https and http only. */
fun page(address: String): Uri? {
  val first = address.lines().firstOrNull { it.isNotEmpty() }?.trim() ?: ""
  if (first.isEmpty() || first == "https://" || first == "http://") return null
  val full = if (FileKind.isWeb(first)) first else if ("://" in first) return null else "https://$first"
  val uri = Uri.parse(full)
  if (uri.host.isNullOrEmpty()) return null
  return FileKind.youTubeID(full)?.let { Uri.parse("https://www.youtube-nocookie.com/embed/$it?playsinline=1") } ?: uri
}

/**
 * A web page in the note. It loads when asked to, unless the settings say
 * otherwise: until then its site doesn't hear from the phone.
 */
@Composable
fun EmbedBlock(address: String, isLoaded: Boolean, edit: (() -> Unit)?, load: () -> Unit) {
  val app = LocalApp.current
  val look = LocalLook.current
  val page = remember(address) { page(address) } ?: return BlockHint(R.drawable.ic_public, "Web page: tap to add an address", edit)
  val isVideo = FileKind.youTubeID(page.toString()) != null
  Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(look.corner(16))).background(look.card)) {
    Row(Modifier.padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
      Symbol(if (isVideo) R.drawable.ic_smart_display else R.drawable.ic_public, tint = look.accent, size = 20.dp)
      Text(page.host ?: "", look.font(TextSize.SUBHEADLINE, FontWeight.Medium), Modifier.weight(1f).padding(horizontal = 10.dp), lines = 1)
      if (edit != null) Box(Modifier.tap(label = "Edit address", onTap = edit).size(44.dp), Alignment.Center) { Symbol(R.drawable.ic_edit, tint = look.accent, size = 20.dp) }
      Box(Modifier.tap(label = "Open in browser") { app.openWeb(if (FileKind.isWeb(address)) address.trim() else page.toString()) }.size(44.dp), Alignment.Center) {
        Symbol(R.drawable.ic_open_in_new, tint = look.accent, size = 20.dp)
      }
    }
    if (isLoaded || app.preferences.loadsEmbeds) PageView(page.toString(), Modifier.fillMaxWidth().height(if (isVideo) 200.dp else 380.dp))
    else Row(
      Modifier.fillMaxWidth().height(92.dp).background(look.raised.copy(alpha = 0.5f)).tap(onTap = load), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
      Alignment.CenterVertically,
    ) {
      Symbol(if (isVideo) R.drawable.ic_play_arrow_fill else R.drawable.ic_download, tint = look.accent, size = 20.dp)
      Text("Tap to load", look.font(TextSize.SUBHEADLINE, FontWeight.Medium, look.accent))
    }
  }
}

@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
private fun PageView(address: String, modifier: Modifier) =
  AndroidView(
    { context ->
      WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        // Nothing of the phone is open to a page.
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setGeolocationEnabled(false)
        setBackgroundColor(0)
        webViewClient = object : WebViewClient() {
          override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest) = request.url.scheme !in setOf("https", "http")
        }
        // The page scrolls itself while the finger is on it.
        setOnTouchListener { view, event ->
          view.parent?.requestDisallowInterceptTouchEvent(event.actionMasked != android.view.MotionEvent.ACTION_UP)
          false
        }
        loadUrl(address)
      }
    },
    modifier, onRelease = { it.destroy() },
  )
