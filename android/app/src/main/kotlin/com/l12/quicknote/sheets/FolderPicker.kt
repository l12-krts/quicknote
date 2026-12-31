package com.l12.quicknote.sheets

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.l12.quicknote.LocalApp
import com.l12.quicknote.Prompt
import com.l12.quicknote.R
import com.l12.quicknote.core.VaultPath
import com.l12.quicknote.folderMoved
import com.l12.quicknote.look.LocalLook
import com.l12.quicknote.look.TextSize
import com.l12.quicknote.shared.Symbol
import com.l12.quicknote.shared.Text
import com.l12.quicknote.shared.pressable

@Composable
fun MoveNoteSheet(noteID: String, close: () -> Unit) {
  val app = LocalApp.current
  val note = app.note(noteID)
  FolderPicker(note?.title ?: "", note?.folder ?: "", app.folders, close) { folder -> app.store?.move(noteID, folder) }
}

@Composable
fun MoveFolderSheet(path: String, close: () -> Unit) {
  val app = LocalApp.current
  // Not into itself.
  FolderPicker(VaultPath.name(path), VaultPath.parent(path), app.folders.filter { it != path && !VaultPath.isInside(it, path) }, close) { folder ->
    val new = app.store?.moveFolder(path, VaultPath.join(folder, VaultPath.name(path))) ?: return@FolderPicker
    app.folderMoved(path, new)
  }
}

@Composable
private fun FolderPicker(name: String, current: String, folders: List<String>, close: () -> Unit, move: suspend (String) -> Unit) {
  val app = LocalApp.current
  fun pick(folder: String) {
    app.attempt { move(folder) }
    close()
  }
  SheetBar("Move “$name”", close = close)
  Form {
    Section {
      row { Place(app.vaultName, 0, isRoot = true, isCurrent = current.isEmpty()) { pick("") } }
      for (folder in folders) row {
        Place(VaultPath.name(folder), folder.count { it == '/' } + 1, isRoot = false, isCurrent = folder == current) { pick(folder) }
      }
    }
    Section {
      row {
        ButtonRow("New Folder", R.drawable.ic_create_new_folder) {
          app.prompt = Prompt.Ask("New Folder", "Create and Move") { given ->
            app.attempt { move(app.store?.createFolder(given) ?: return@attempt) }
            close()
          }
        }
      }
    }
  }
}

@Composable
private fun Place(name: String, depth: Int, isRoot: Boolean, isCurrent: Boolean, onTap: () -> Unit) {
  val look = LocalLook.current
  FormRow(Modifier.testTag("move-$name").pressable(!isCurrent, scale = 1f, onTap = onTap)) {
    Symbol(if (isRoot) R.drawable.ic_home else R.drawable.ic_folder, Modifier.padding(start = (depth.coerceAtMost(6) * 16).dp), if (isCurrent) look.muted else look.accent, 22.dp)
    Text(name, look.font(TextSize.BODY, color = if (isCurrent) look.muted else look.text), Modifier.weight(1f), lines = 1)
    if (isCurrent) Symbol(R.drawable.ic_check, tint = look.muted, size = 20.dp)
  }
}
