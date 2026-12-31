package com.l12.quicknote

import android.app.Activity
import android.provider.Settings
import android.view.Window
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.Look
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.look.glass
import com.l12.quicknote.settings.SettingsPage
import com.l12.quicknote.sheets.SheetHost
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.WideButton
import com.l12.quicknote.shared.haptics
import com.l12.quicknote.shared.pressable
import com.l12.quicknote.shared.tap
import kotlinx.coroutines.launch

val LocalApp = staticCompositionLocalOf<AppModel> { error("No app") }

@Composable
fun RootView(app: AppModel) {
  val context = LocalContext.current
  val stillWanted = remember { runCatching { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE) }.getOrDefault(1f) == 0f }
  val isDark = isSystemInDarkTheme()
  val look = remember(app.preferences, isDark) { Look(app.preferences, isDark, stillWanted) }
  CompositionLocalProvider(LocalApp provides app) {
    Appearance(look) {
      LocalActivity.current?.window?.let { BarIcons(it) }
      // Tests on a device find things by these names.
      Box(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }) {
        Crossfade(app.vaultState.vaults.isEmpty(), Modifier.fillMaxSize().background(look.background), look.soft(), "start") { isNew ->
          if (isNew) WelcomeView() else MainView()
        }
        ImageViewer()
        SheetHost()
        app.prompt?.let { PromptDialog(it) }
      }
    }
  }
}

/** The look, for a screen or a sheet. */
@Composable
fun Appearance(look: Look, content: @Composable () -> Unit) {
  val colors = if (look.isDark) darkColorScheme(
    primary = look.accent, onPrimary = look.onAccent, background = look.background, surface = look.surface, onSurface = look.text, onBackground = look.text,
    surfaceVariant = look.raised, onSurfaceVariant = look.muted, outline = look.muted, error = look.danger,
  ) else lightColorScheme(
    primary = look.accent, onPrimary = look.onAccent, background = look.background, surface = look.surface, onSurface = look.text, onBackground = look.text,
    surfaceVariant = look.raised, onSurfaceVariant = look.muted, outline = look.muted, error = look.danger,
  )
  MaterialTheme(colors) { CompositionLocalProvider(LocalLook provides look, LocalContentColor provides look.text, content = content) }
}

/** The status bar's icons, dark on a light theme. */
@Composable
fun BarIcons(window: Window) {
  val look = LocalLook.current
  val view = LocalView.current
  SideEffect {
    val bars = WindowCompat.getInsetsController(window, view)
    bars.isAppearanceLightStatusBars = !look.isDark
    bars.isAppearanceLightNavigationBars = !look.isDark
  }
}

@Composable
fun BoxScope.ToastView() {
  val app = LocalApp.current
  val look = LocalLook.current
  val haptics = haptics()
  var last by remember { mutableStateOf<Toast?>(null) }
  LaunchedEffect(app.toast) { app.toast?.let { haptics.step() } }
  app.toast?.let { last = it }
  val isStill = look.reducesMotion
  AnimatedVisibility(
    app.toast != null, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding().padding(horizontal = 24.dp).padding(bottom = 74.dp),
    enter = if (isStill) fadeIn() else slideInVertically(look.spring()) { it } + fadeIn() + scaleIn(look.spring(), 0.9f, TransformOrigin(0.5f, 1f)),
    exit = if (isStill) fadeOut() else slideOutVertically(tween(220)) { it } + fadeOut(tween(200)) + scaleOut(tween(220), 0.9f, TransformOrigin(0.5f, 1f)),
  ) {
    val toast = last ?: return@AnimatedVisibility
    Row(
      Modifier.tap { app.hideToast() }.glass(CircleShape).padding(horizontal = 18.dp, vertical = 13.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
    ) {
      Symbol(toast.icon, tint = look.accent, size = 21.dp)
      Text(toast.text, look.font(TextSize.SUBHEADLINE, FontWeight.Medium), Modifier.weight(1f, fill = false), lines = 3)
      if (toast.action != null) Text(
        toast.action, look.font(TextSize.SUBHEADLINE, FontWeight.SemiBold, look.accent),
        Modifier.pressable {
          toast.run?.invoke()
          app.hideToast()
        }.padding(horizontal = 6.dp, vertical = 2.dp),
      )
    }
  }
}

// Questions

/** A card in the middle of the screen, over everything. */
@Composable
fun CardDialog(close: () -> Unit, content: @Composable () -> Unit) {
  val look = LocalLook.current
  val shown = remember { Animatable(0f) }
  LaunchedEffect(Unit) { shown.animateTo(1f, if (look.reducesMotion) tween(150) else spring(0.8f, 600f)) }
  Dialog(close) {
    (LocalView.current.parent as? DialogWindowProvider)?.window?.let { BarIcons(it) }
    Column(
      Modifier.imePadding().widthIn(max = 340.dp).graphicsLayer {
        val by = if (look.reducesMotion) 1f else 1.1f - 0.1f * shown.value
        scaleX = by
        scaleY = by
        alpha = shown.value.coerceIn(0f, 1f)
      }.clip(RoundedCornerShape(look.corner(30))).background(if (look.isDark) look.surface else look.page).padding(20.dp),
    ) { content() }
  }
}

@Composable
private fun PromptDialog(prompt: Prompt) {
  val app = LocalApp.current
  val look = LocalLook.current
  var text by remember(prompt) { mutableStateOf(TextFieldValue(prompt.initial, TextRange(0, prompt.initial.length))) }
  val focus = remember { FocusRequester() }
  fun close() {
    if (app.prompt === prompt) app.prompt = null
  }
  fun confirm() {
    app.answer(prompt, text.text)
    close()
  }
  CardDialog(::close) {
    Text(prompt.title, look.font(TextSize.HEADLINE), Modifier.padding(horizontal = 4.dp))
    if (prompt.message.isNotEmpty()) Text(prompt.message, look.font(TextSize.SUBHEADLINE, color = look.muted), Modifier.padding(horizontal = 4.dp).padding(top = 4.dp))
    Spacer(Modifier.height(16.dp))
    androidx.compose.foundation.text.BasicTextField(
      text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus), textStyle = look.font(TextSize.BODY), singleLine = true,
      keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences, imeAction = ImeAction.Done), keyboardActions = KeyboardActions { confirm() },
      cursorBrush = androidx.compose.ui.graphics.SolidColor(look.accent),
      decorationBox = { field ->
        Box(Modifier.clip(RoundedCornerShape(look.corner(14))).background(look.raised.copy(alpha = 0.7f)).padding(horizontal = 14.dp, vertical = 12.dp)) {
          if (text.text.isEmpty()) Text(prompt.placeholder, look.font(TextSize.BODY, color = look.muted))
          field()
        }
      },
    )
    Spacer(Modifier.height(18.dp))
    DialogButtons(prompt.confirm, isEnabled = text.text.isNotBlank(), cancel = ::close, onConfirm = ::confirm)
    // In here: the dialog's window comes later than what's around it.
    LaunchedEffect(prompt) { focus.requestFocus() }
  }
}

@Composable
fun DialogButtons(confirm: String, isEnabled: Boolean = true, isDestructive: Boolean = false, cancel: () -> Unit, onConfirm: () -> Unit) {
  val look = LocalLook.current
  Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
    for (isConfirm in listOf(false, true)) {
      val fill = if (!isConfirm) look.raised else if (isDestructive) look.danger else look.accentFill
      val color = if (!isConfirm) look.text else androidx.compose.ui.graphics.Color.White
      Box(
        Modifier.weight(1f).pressable(!isConfirm || isEnabled, onTap = if (isConfirm) onConfirm else cancel).clip(CircleShape)
          .background(if (isConfirm && !isEnabled) fill.copy(alpha = 0.4f) else fill).padding(vertical = 12.dp),
        Alignment.Center,
      ) { Text(if (isConfirm) confirm else "Cancel", look.font(TextSize.CALLOUT, FontWeight.SemiBold, color), lines = 1) }
    }
  }
}

/** Asks before something that can't be taken back. */
@Composable
fun ConfirmDialog(title: String, message: String, confirm: String, close: () -> Unit, onConfirm: () -> Unit) {
  val look = LocalLook.current
  CardDialog(close) {
    Text(title, look.font(TextSize.HEADLINE), Modifier.padding(horizontal = 4.dp))
    if (message.isNotEmpty()) Text(message, look.font(TextSize.SUBHEADLINE, color = look.muted), Modifier.padding(horizontal = 4.dp).padding(top = 6.dp))
    Spacer(Modifier.height(20.dp))
    DialogButtons(confirm, isDestructive = true, cancel = close) {
      onConfirm()
      close()
    }
  }
}

// The first start

/** Before there is a vault: start one, or bring one over from the server. */
@Composable
private fun WelcomeView() {
  val app = LocalApp.current
  val look = LocalLook.current
  val shown = remember { Animatable(0f) }
  LaunchedEffect(Unit) { launch { shown.animateTo(1f, if (look.reducesMotion) tween(300) else spring(0.75f, 160f)) } }
  Column(
    Modifier.fillMaxSize().background(look.background).graphicsLayer { alpha = shown.value.coerceIn(0f, 1f) }.safeDrawingPadding().padding(horizontal = 28.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Spacer(Modifier.weight(1f))
    Image(
      painterResource(R.drawable.logo), null,
      Modifier.size(150.dp).graphicsLayer {
        val by = if (look.reducesMotion) 1f else 0.8f + 0.2f * shown.value
        scaleX = by
        scaleY = by
      },
      colorFilter = ColorFilter.tint(look.text),
    )
    Text("Quicknote", look.font(TextSize.LARGE_TITLE, FontWeight.Bold))
    Spacer(Modifier.height(8.dp))
    Text(
      "Your notes are plain Markdown files, on this phone and on your own server.", look.font(TextSize.BODY, color = look.muted).copy(textAlign = TextAlign.Center),
      Modifier.padding(horizontal = 12.dp),
    )
    Spacer(Modifier.weight(1f))
    WideButton("Start Writing", Modifier.fillMaxWidth(), isProminent = true) { app.createVault("Notes") }
    Spacer(Modifier.height(14.dp))
    WideButton("Connect to a Sync Server", Modifier.fillMaxWidth()) { app.sheet = AppSheet.Settings(SettingsPage.SYNC) }
    Spacer(Modifier.height(20.dp))
  }
}
