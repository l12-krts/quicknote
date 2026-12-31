package com.l12.quicknote.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.l12.quicknote.AppSheet
import com.l12.quicknote.LocalApp
import com.l12.quicknote.R
import com.l12.quicknote.core.RemoteVault
import com.l12.quicknote.core.ServerAddress
import com.l12.quicknote.core.SkippedFile
import com.l12.quicknote.core.SyncStatus
import com.l12.quicknote.core.Vault
import com.l12.quicknote.home.SyncBadge
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.Field
import com.l12.quicknote.shared.LocalMenus
import com.l12.quicknote.shared.MenuItem
import com.l12.quicknote.shared.SmallButton
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.rememberAnchor
import com.l12.quicknote.shared.tap
import com.l12.quicknote.sheets.ButtonRow
import com.l12.quicknote.sheets.FieldRow
import com.l12.quicknote.sheets.Form
import com.l12.quicknote.sheets.FormRow
import com.l12.quicknote.sheets.Section
import com.l12.quicknote.sheets.Spinner
import com.l12.quicknote.sheets.ToggleRow
import com.l12.quicknote.sheets.ValueRow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private sealed interface Remotes {
  data object Loading : Remotes
  data class Failed(val message: String) : Remotes
  data class Found(val vaults: List<RemoteVault>) : Remotes
}

/** The server, and which vault here goes with which vault there. */
@Composable
fun SyncSettingsView() {
  val app = LocalApp.current
  val sync = app.sync
  val settings = app.syncSettings
  val isConnected = settings.url.isNotEmpty() && sync.hasKey
  var isEditing by rememberSaveable { mutableStateOf(false) }
  var remotes by remember { mutableStateOf<Remotes>(Remotes.Loading) }

  suspend fun lookForVaults() {
    if (!sync.hasKey || !sync.settings.value.isEnabled) return
    remotes = try {
      Remotes.Found(sync.remoteVaults())
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Remotes.Failed(error.message ?: "The server doesn’t answer")
    }
  }
  LaunchedEffect(settings.url, settings.isEnabled, isConnected) { if (isConnected) lookForVaults() }

  Form {
    if (isEditing || !isConnected) Server(isEditing) { found ->
      if (found != null) remotes = Remotes.Found(found)
      isEditing = false
    } else {
      Connected { isEditing = true }
      if (settings.isEnabled) {
        val linked = settings.links.values.map { it.id }.toSet()
        // The server's vaults that aren't on this phone.
        val unlinked = (remotes as? Remotes.Found)?.vaults.orEmpty().filter { it.id !in linked }
        app.vaultState.vaults.firstOrNull { it.id == app.vaultState.open }?.let { OpenVault(it, unlinked, ::lookForVaults) }
        Others(remotes, unlinked)
        app.status?.let {
          Files("Trying again soon", it.errors)
          Files("Can’t sync", it.skipped)
        }
      }
      DeviceName()
    }
  }
}

@Composable
private fun Warning(text: String, color: Color, icon: Int = R.drawable.ic_warning) {
  Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp), Arrangement.spacedBy(8.dp)) {
    Symbol(icon, tint = color, size = 18.dp)
    Text(text, LocalLook.current.font(TextSize.FOOTNOTE, color = color))
  }
}

@Composable
private fun Server(isEditing: Boolean, done: (List<RemoteVault>?) -> Unit) {
  val app = LocalApp.current
  val look = LocalLook.current
  val focus = LocalFocusManager.current
  val keyFocus = remember { FocusRequester() }
  var url by rememberSaveable { mutableStateOf(app.syncSettings.url) }
  var key by remember { mutableStateOf("") }
  var isConnecting by remember { mutableStateOf(false) }
  var problem by remember { mutableStateOf<String?>(null) }

  fun connect() {
    if (isConnecting || url.isBlank() || key.isBlank()) return
    focus.clearFocus()
    isConnecting = true
    problem = null
    app.scope.launch {
      try {
        val found = app.sync.test(url, key.trim())
        app.sync.connect(url, key.trim())
        key = ""
        done(found)
      } catch (error: Exception) {
        problem = error.message ?: "The server doesn’t answer"
      }
      isConnecting = false
    }
  }

  fun keyboard(type: KeyboardType, action: ImeAction) = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = type, imeAction = action)
  Section("Your server") {
    row {
      FieldRow(
        url, "https://notes.example.com", { url = it }, Modifier.testTag("server-url"), keyboard = keyboard(KeyboardType.Uri, ImeAction.Next),
        actions = KeyboardActions { keyFocus.requestFocus() },
      )
    }
    row {
      FieldRow(
        key, "Access key", { key = it }, Modifier.testTag("server-key").focusRequester(keyFocus), keyboard = keyboard(KeyboardType.Password, ImeAction.Go),
        actions = KeyboardActions { connect() }, transformation = PasswordVisualTransformation(),
      )
    }
    row { ButtonRow("Connect", modifier = Modifier.testTag("connect"), isEnabled = !isConnecting && url.isNotBlank() && key.isNotBlank(), isBusy = isConnecting, onTap = ::connect) }
    if (isEditing) row { ButtonRow("Cancel") { done(null) } }
  }
  problem?.let { Warning(it, look.danger) }
  if (runCatching { ServerAddress.isUnencrypted(ServerAddress.normalize(url)) }.getOrDefault(false))
    Warning("Plain http sends your notes and the key unencrypted. Use https, or a VPN like Tailscale.", look.warning)
  if (isEditing) Hint("With another server, the vaults here have to be linked again. No notes are deleted.")
  Hint("The same address and key as in the desktop app, under Settings → Sync. The key is kept encrypted on this phone.")
}

@Composable
private fun Hint(text: String) {
  val look = LocalLook.current
  Text(text, look.font(TextSize.FOOTNOTE, color = look.muted), Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp))
}

@Composable
private fun Connected(change: () -> Unit) {
  val app = LocalApp.current
  Section {
    row { ToggleRow("Sync", app.syncSettings.isEnabled, app.syncSettings.url) { isOn -> app.attempt { app.sync.setEnabled(isOn) } } }
    row { ButtonRow("Change Server or Key", onTap = change) }
  }
  app.syncProblem?.let { Warning(it, LocalLook.current.danger) }
}

@Composable
private fun OpenVault(vault: Vault, unlinked: List<RemoteVault>, look: suspend () -> Unit) {
  val app = LocalApp.current
  val sync = app.sync
  val style = LocalLook.current
  val menus = LocalMenus.current
  val remote = app.syncSettings.links[vault.id]
  val status = app.status(vault.id)
  val anchor = rememberAnchor()
  Section("“${vault.name}”", if (remote == null) "Joining puts the notes of both together. It deletes nothing." else null) {
    if (remote == null) {
      row {
        ButtonRow("Put “${vault.name}” on the Server", R.drawable.ic_upload_file, Modifier.testTag("upload-vault")) {
          app.attempt {
            sync.link(vault.id, sync.createRemoteVault(vault.name))
            look()
          }
        }
      }
      if (unlinked.isNotEmpty()) row {
        Box(anchor.modifier) {
          ButtonRow("Join It with a Vault of the Server", R.drawable.ic_link) {
            menus.show(anchor.bounds) { unlinked.map { remote -> MenuItem.Action(remote.name, R.drawable.ic_cloud) { app.attempt { sync.link(vault.id, remote) } } } }
          }
        }
      }
      return@Section
    }
    if (status != null) {
      val summary = status.summary()
      row {
        FormRow(Modifier.testTag("sync-status")) {
          SyncBadge(summary.tone)
          Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(summary.label, style.font(TextSize.BODY))
            if (summary.detail.isNotEmpty()) Text(summary.detail, style.font(TextSize.FOOTNOTE, color = style.muted))
          }
          val isBusy = status.state == SyncStatus.State.Syncing
          Box(Modifier.tap(!isBusy, "Sync now") { sync.syncNow(vault.id) }.size(40.dp), Alignment.Center) {
            Symbol(R.drawable.ic_sync, tint = if (isBusy) style.muted else style.accent, size = 23.dp)
          }
        }
      }
      if (status.conflicts.isNotEmpty()) row {
        ButtonRow("Sort Out ${if (status.conflicts.size == 1) "a Conflict" else "${status.conflicts.size} Conflicts"}", R.drawable.ic_error) { app.sheet = AppSheet.Conflicts }
      }
      if (status.held != null) row { ButtonRow("Look at the Deletes on Hold", R.drawable.ic_restore_from_trash) { app.sheet = AppSheet.HeldDeletes } }
    }
    row { ValueRow("Syncs with", remote.name) }
    row { ButtonRow("Stop Syncing This Vault", isDestructive = true) { app.attempt { sync.unlink(vault.id) } } }
  }
}

@Composable
private fun Others(remotes: Remotes, unlinked: List<RemoteVault>) {
  val app = LocalApp.current
  val look = LocalLook.current
  @Composable
  fun Muted(text: String) = Text(text, look.font(TextSize.BODY, color = look.muted))
  Section("On the server") {
    when (remotes) {
      Remotes.Loading -> row {
        FormRow {
          Spinner()
          Muted("Looking…")
        }
      }
      is Remotes.Failed -> row {
        FormRow {
          Symbol(R.drawable.ic_warning, tint = look.muted, size = 20.dp)
          Muted(remotes.message)
        }
      }
      is Remotes.Found -> {
        if (unlinked.isEmpty()) row { FormRow { Muted("No other vaults") } }
        for (remote in unlinked) row {
          FormRow(Modifier.testTag("remote-${remote.name}")) {
            Text(remote.name, look.font(TextSize.BODY), Modifier.weight(1f), lines = 1)
            SmallButton("Download") { app.attempt { app.download(remote) } }
          }
        }
      }
    }
  }
}

@Composable
private fun Files(title: String, files: List<SkippedFile>) {
  val look = LocalLook.current
  if (files.isNotEmpty()) Section(title) {
    for (file in files.take(50)) row {
      FormRow {
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
          Text(file.path, look.font(TextSize.BODY))
          Text(file.reason, look.font(TextSize.FOOTNOTE, color = look.muted))
        }
      }
    }
    if (files.size > 50) row { FormRow { Text("and ${files.size - 50} more", look.font(TextSize.BODY, color = look.muted)) } }
  }
}

@Composable
private fun DeviceName() {
  val app = LocalApp.current
  val look = LocalLook.current
  val focus = LocalFocusManager.current
  var name by remember { mutableStateOf(app.syncSettings.device.name) }
  var isFocused by remember { mutableStateOf(false) }
  Section(footer = "Other devices show it when a note was changed in two places.") {
    row {
      FormRow {
        Text("This phone’s name", look.font(TextSize.BODY))
        Field(
          name, { name = it }, "Name",
          Modifier.weight(1f).onFocusChanged {
            if (isFocused && !it.isFocused) app.attempt {
              app.sync.setDeviceName(name)
              name = app.sync.settings.value.device.name
            }
            isFocused = it.isFocused
          },
          look.font(TextSize.BODY, FontWeight.Normal, look.muted).copy(textAlign = TextAlign.End), keyboard = KeyboardOptions(imeAction = ImeAction.Done),
          actions = KeyboardActions { focus.clearFocus() },
        )
      }
    }
  }
}
