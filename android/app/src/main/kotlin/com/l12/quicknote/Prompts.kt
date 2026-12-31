package com.l12.quicknote

import com.l12.quicknote.core.Note
import com.l12.quicknote.core.VaultPath

/** The small questions with one text field. */
sealed class Prompt(val title: String, val confirm: String, val message: String = "", val placeholder: String = "Name", val initial: String = "") {
  class RenameNote(val note: Note) : Prompt("Rename Note", "Rename", "Links to it are updated.", "Title", note.title)
  class RenameFolder(val folder: String) : Prompt("Rename Folder", "Rename", initial = VaultPath.name(folder))
  class NewFolder(val parent: String = "") : Prompt("New Folder", "Create")
  class NewVault : Prompt("New Vault", "Create", "A vault is a folder with notes of its own.")
  class RenameVault(val id: String, name: String) : Prompt("Rename Vault", "Rename", initial = name)
  class NewTask : Prompt("New Task", "Add", "It goes in today’s note.", "What needs doing?")

  /** Any other question. */
  class Ask(title: String, confirm: String, message: String = "", placeholder: String = "Name", initial: String = "", val then: (String) -> Unit) :
    Prompt(title, confirm, message, placeholder, initial)
}

fun AppModel.answer(prompt: Prompt, given: String) {
  val text = given.trim()
  if (text.isEmpty()) return
  when (prompt) {
    is Prompt.RenameNote -> attempt { store?.rename(prompt.note.id, text) }
    is Prompt.RenameFolder -> attempt {
      val new = store?.renameFolder(prompt.folder, text) ?: return@attempt
      folderMoved(prompt.folder, new)
    }
    is Prompt.NewFolder -> attempt { store?.createFolder(text, prompt.parent) }
    is Prompt.NewVault -> createVault(text)
    is Prompt.RenameVault -> attempt { renameVault(prompt.id, text) }
    is Prompt.NewTask -> capture(text, asTask = true)
    is Prompt.Ask -> prompt.then(text)
  }
}

/** The folder being looked at goes by its new name. */
fun AppModel.folderMoved(from: String, to: String) {
  path = path.map { if (it is Route.Folder && it.path == from) Route.Folder(to) else it }
}
