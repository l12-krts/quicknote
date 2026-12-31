import QuicknoteKit
import SwiftUI

/// The small questions with one text field.
enum Prompt: Equatable {
  case renameNote(Note)
  case renameFolder(String)
  case newFolder(parent: String)
  case newVault
  case renameVault(id: String, name: String)
  case newTask

  var title: String {
    switch self {
    case .renameNote: "Rename Note"
    case .renameFolder: "Rename Folder"
    case .newFolder: "New Folder"
    case .newVault: "New Vault"
    case .renameVault: "Rename Vault"
    case .newTask: "New Task"
    }
  }

  var message: String {
    switch self {
    case .renameNote: "Links to it are updated."
    case .newVault: "A vault is a folder with notes of its own."
    case .newTask: "It goes in today’s note."
    default: ""
    }
  }

  var placeholder: String {
    switch self {
    case .renameNote: "Title"
    case .newTask: "What needs doing?"
    default: "Name"
    }
  }

  var initial: String {
    switch self {
    case .renameNote(let note): note.title
    case .renameFolder(let folder): VaultPath.name(folder)
    case .renameVault(_, let name): name
    default: ""
    }
  }

  var confirm: String {
    switch self {
    case .renameNote, .renameFolder, .renameVault: "Rename"
    case .newFolder, .newVault: "Create"
    case .newTask: "Add"
    }
  }
}

extension AppModel {
  func answer(_ prompt: Prompt, _ text: String) {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    switch prompt {
    case .renameNote(let note): attempt { [self] in try await store?.rename(note.id, to: text) }
    case .renameFolder(let folder):
      attempt { [self] in
        guard let new = try await store?.renameFolder(folder, to: text) else { return }
        // The folder being looked at goes by its new name.
        path = path.map { if case .folder(let open) = $0, open == folder { .folder(new) } else { $0 } }
      }
    case .newFolder(let parent): attempt { [self] in _ = try await store?.createFolder(text, in: parent) }
    case .newVault: createVault(named: text)
    case .renameVault(let id, _): Task { await renameVault(id, to: text) }
    case .newTask: capture(text, asTask: true)
    }
  }
}

private struct PromptAlerts: ViewModifier {
  let isInSheet: Bool
  @Environment(AppModel.self) private var app
  @State private var text = ""
  @State private var shown: Prompt?

  func body(content: Content) -> some View {
    content
      .alert(shown?.title ?? "", isPresented: Binding(get: { app.prompt != nil && (app.sheet != nil) == isInSheet }, set: { if !$0 { app.prompt = nil } })) {
        TextField(shown?.placeholder ?? "", text: $text)
        Button("Cancel", role: .cancel) {}
        Button(shown?.confirm ?? "OK") { if let shown { app.answer(shown, text) } }
      } message: {
        if let message = shown?.message, !message.isEmpty { Text(message) }
      }
      .onChange(of: app.prompt) { _, prompt in
        guard let prompt else { return }
        shown = prompt
        text = prompt.initial
      }
  }
}

extension View {
  func prompts(inSheet: Bool = false) -> some View { modifier(PromptAlerts(isInSheet: inSheet)) }
}
