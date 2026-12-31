import QuicknoteKit
import SwiftUI

/// Notes changed in two places where the changes touch the same lines.
struct ConflictsView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss

  private var conflicts: [SyncConflict] { app.status?.conflicts ?? [] }

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach(conflicts) { conflict in
            NavigationLink(value: conflict.key) {
              VStack(alignment: .leading, spacing: 3) {
                Text(conflict.title).font(look.font(.body, .semibold))
                Text(ConflictView.other(conflict)).font(look.font(.footnote)).foregroundStyle(look.muted)
              }
            }
          }
        } footer: {
          if !conflicts.isEmpty { Footnote("The notes here keep this phone’s version until you choose.") }
        }
        .listRowBackground(look.surface)
      }
      .settingsStyle(look)
      .overlay {
        if conflicts.isEmpty { ContentUnavailableView("All sorted out", systemImage: "checkmark.circle", description: Text("No note is waiting for you.")) }
      }
      .animation(look.soft, value: conflicts.map(\.key))
      .navigationTitle("Conflicts")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark", role: .close) { dismiss() } } }
      .navigationDestination(for: String.self) { key in
        if let conflict = conflicts.first(where: { $0.key == key }), let store = app.store {
          ConflictView(conflict: conflict, store: store)
        } else {
          ContentUnavailableView("All sorted out", systemImage: "checkmark.circle")
        }
      }
    }
  }
}

private struct ConflictView: View {
  let conflict: SyncConflict
  let store: VaultStore
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss
  @State private var side = Side.merged
  @State private var ours: String?
  @State private var merged = ""
  /// The merge before anything was changed in it.
  @State private var started = ""
  /// The merge's own dates, id and pin.
  @State private var frame = NoteFile(parsing: "")
  /// The conflict as it's shown: the other device may change the note again meanwhile.
  @State private var seen: SyncConflict?
  @State private var isBusy = false

  private enum Side: String, CaseIterable { case merged = "Together", ours = "This phone", theirs = "The other" }

  static func other(_ conflict: SyncConflict) -> String {
    let who = conflict.theirs.local ? "another app on this phone" : conflict.theirs.deviceName ?? "another device"
    guard let updated = conflict.theirs.updated else { return "Also changed by \(who)" }
    return "Also changed by \(who), \(Date(timeIntervalSince1970: updated / 1000).formatted(.relative(presentation: .named)))"
  }

  var body: some View {
    VStack(spacing: 0) {
      Picker("Version", selection: $side) { ForEach(Side.allCases, id: \.self) { Text($0.rawValue) } }
        .pickerStyle(.segmented)
        .padding(.horizontal)
        .padding(.vertical, 10)
      switch side {
      case .merged:
        TextEditor(text: $merged)
          .font(.system(size: look.textSize - 1, design: .monospaced))
          .scrollContentBackground(.hidden)
          .autocorrectionDisabled()
          .padding(.horizontal, 12)
      case .ours: DiffText(text: NoteFile(parsing: ours ?? "").content, against: theirsText)
      case .theirs: DiffText(text: theirsText, against: NoteFile(parsing: ours ?? "").content)
      }
    }
    .background(look.page)
    .safeAreaBar(edge: .bottom) {
      VStack(spacing: 8) {
        if side == .merged, hasConflictMarkers(merged) {
          Text("Keep what you want between the <<<<<<< and >>>>>>> lines, and remove those lines.")
            .font(look.font(.footnote)).foregroundStyle(look.muted).multilineTextAlignment(.center)
        }
        HStack(spacing: 10) {
          Button { choose(choice) } label: { Text(confirm).font(look.font(.headline)).frame(maxWidth: .infinity).padding(.vertical, 5) }
            .buttonStyle(.glassProminent)
            .tint(look.accentFill)
            .disabled(ours == nil || isBusy || (side == .merged && hasConflictMarkers(merged)))
          Menu("More", systemImage: "ellipsis") {
            Button("Keep both as two notes", systemImage: "doc.on.doc") { choose(.both) }
            Button("Start the merge over", systemImage: "arrow.counterclockwise") { merge() }
          }
          .labelStyle(.iconOnly)
          .font(.title3)
          .padding(12)
          .glassEffect(look.glass.interactive(), in: .circle)
        }
      }
      .padding(.horizontal)
      .padding(.bottom, 8)
    }
    .navigationTitle(conflict.title)
    .navigationSubtitle(Self.other(conflict))
    .navigationBarTitleDisplayMode(.inline)
    .task(id: conflict.theirs.hash) {
      app.flushEditors()
      await store.flush()
      ours = (try? store.folder.readText(conflict.path)) ?? ""
      if let seen, merged != started {
        // What was written here so far stays, with the other's new changes in it.
        show(mergeNoteText(base: seen.theirs.text, ours: mergedText, theirs: conflict.theirs.text).text)
      } else {
        merge()
      }
      seen = conflict
    }
  }

  private var theirsText: String { NoteFile(parsing: (seen ?? conflict).theirs.text).content }

  private var confirm: String {
    switch side {
    case .merged: "Use This"
    case .ours: "Keep This Phone’s"
    case .theirs: "Keep the Other"
    }
  }

  private var choice: SyncEngine.Choice {
    switch side {
    case .ours: return .ours
    case .theirs: return .theirs
    case .merged: return .text(mergedText)
    }
  }

  private var mergedText: String {
    var file = frame
    file.content = merged
    return file.hasHeader ? file.encoded() : merged
  }

  private func merge() {
    guard let ours else { return }
    show(mergeNoteText(base: conflict.base.text, ours: ours, theirs: conflict.theirs.text).text)
    started = merged
  }

  private func show(_ text: String) {
    frame = NoteFile(parsing: text)
    merged = frame.content
  }

  private func choose(_ choice: SyncEngine.Choice) {
    isBusy = true
    Task {
      do {
        try await app.sync.resolve(seen ?? conflict, in: store.id, choice)
        dismiss()
      } catch {
        app.show(error)
      }
      isBusy = false
    }
  }
}

/// A version of a note, with the lines the other doesn't have marked.
private struct DiffText: View {
  let lines: [String]
  let changed: Set<Int>
  @Environment(\.look) private var look

  init(text: String, against other: String) {
    let lines = text.components(separatedBy: "\n")
    self.lines = lines
    var changed: Set<Int> = []
    for case .insert(let offset, _, _) in lines.difference(from: other.components(separatedBy: "\n")) { changed.insert(offset) }
    self.changed = changed
  }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(lines.indices, id: \.self) { index in
          Text(lines[index].isEmpty ? " " : lines[index])
            .font(.system(size: look.textSize - 1, design: .monospaced))
            .padding(.vertical, 2)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(changed.contains(index) ? look.accent.opacity(0.16) : .clear)
        }
      }
      .textSelection(.enabled)
      .padding(.vertical, 8)
    }
  }
}

/// A lot of notes went away here at once: is that meant for every device?
struct HeldDeletesView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss
  @State private var isBusy = false

  var body: some View {
    let held = app.status?.held
    VStack(spacing: 18) {
      Image(systemName: "trash.slash.fill").font(.system(size: 44)).foregroundStyle(.orange).padding(.top, 34)
      Text("Delete \(held?.count ?? 0) of \(held?.total ?? 0) files everywhere?").font(look.font(.title2, .bold)).multilineTextAlignment(.center)
      Text("They’re gone from this phone. Because it’s so many, they’re still on the server and on your other devices.")
        .foregroundStyle(look.muted)
        .multilineTextAlignment(.center)
      Spacer(minLength: 0)
      VStack(spacing: 12) {
        Button { settle(.restore) } label: { Text("Bring Them Back").font(look.font(.headline)).frame(maxWidth: .infinity).padding(.vertical, 6) }
          .buttonStyle(.glassProminent)
          .tint(look.accentFill)
        Button(role: .destructive) { settle(.delete) } label: { Text("Delete Everywhere").font(look.font(.headline)).frame(maxWidth: .infinity).padding(.vertical, 6) }
          .buttonStyle(.glass)
      }
      .disabled(isBusy || held == nil)
    }
    .padding(24)
    .presentationDetents([.medium])
  }

  private func settle(_ choice: SyncEngine.HeldChoice) {
    guard let id = app.store?.id else { return }
    isBusy = true
    Task {
      do {
        try await app.sync.settleDeletes(in: id, choice)
        dismiss()
      } catch {
        app.show(error)
      }
      isBusy = false
    }
  }
}
