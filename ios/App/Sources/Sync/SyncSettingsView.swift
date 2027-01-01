import QuicknoteKit
import SwiftUI

/// The server, and which vault here goes with which vault there.
struct SyncSettingsView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var url = ""
  @State private var key = ""
  @State private var device = ""
  @State private var isEditing = false
  @State private var isConnecting = false
  @State private var connectError: String?
  @State private var remotes = Remotes.loading
  @FocusState private var focus: Field?

  private enum Field { case url, key, device }

  private enum Remotes: Equatable {
    case loading
    case failed(String)
    case found([RemoteVault])

    var vaults: [RemoteVault] { if case .found(let vaults) = self { vaults } else { [] } }
  }

  private var sync: SyncManager { app.sync }
  private var isConnected: Bool { !sync.settings.url.isEmpty && sync.hasKey }
  private var showsServer: Bool { isEditing || !isConnected }

  var body: some View {
    List {
      if showsServer { server } else { connected }
      if isConnected, !isEditing, sync.settings.isEnabled {
        if let vault = app.vaults.vaults.first(where: { $0.id == app.vaults.openID }) { openVault(vault) }
        others
        problems
      }
      if isConnected, !isEditing {
        Section {
          LabeledContent("This phone’s name") {
            TextField("Name", text: $device)
              .multilineTextAlignment(.trailing)
              .focused($focus, equals: .device)
              .submitLabel(.done)
              .onSubmit(saveDevice)
          }
        } footer: {
          Footnote("Other devices show it when a note was changed in two places.")
        }
        .listRowBackground(look.surface)
      }
    }
    .animation(look.soft, value: showsServer)
    .animation(look.soft, value: remotes)
    .onAppear {
      url = sync.settings.url
      device = sync.settings.device.name
    }
    .onChange(of: focus) { old, _ in if old == .device { saveDevice() } }
    .task(id: "\(sync.settings.url) \(sync.settings.isEnabled)") { await lookForVaults() }
    .refreshable {
      sync.syncNow()
      await lookForVaults()
    }
  }

  // MARK: The server

  private var server: some View {
    Section {
      TextField("https://notes.example.com", text: $url)
        .keyboardType(.URL)
        .textContentType(.URL)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .focused($focus, equals: .url)
        .submitLabel(.next)
        .onSubmit { focus = .key }
        .accessibilityIdentifier("server-url")
      SecureField("Access key", text: $key)
        .textContentType(.password)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .focused($focus, equals: .key)
        .submitLabel(.go)
        .onSubmit(connect)
        .accessibilityIdentifier("server-key")
      Button(action: connect) {
        HStack {
          Text("Connect").fontWeight(.semibold)
          Spacer()
          if isConnecting { ProgressView() }
        }
      }
      .buttonStyle(RowButtonStyle())
      .disabled(isConnecting || url.isEmpty || key.isEmpty)
      .accessibilityIdentifier("connect")
      if isEditing {
        Button("Cancel") {
          isEditing = false
          connectError = nil
          url = sync.settings.url
          key = ""
        }
        .buttonStyle(RowButtonStyle())
      }
    } header: {
      Text("Your server")
    } footer: {
      VStack(alignment: .leading, spacing: 8) {
        if let connectError { Label(connectError, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).accessibilityIdentifier("connect-error") }
        if let address = try? ServerAddress.normalize(url), ServerAddress.isUnencrypted(address) {
          Label("Plain http sends your notes and the key unencrypted. Use https, or a VPN like Tailscale.", systemImage: "lock.open.fill").foregroundStyle(.orange)
        }
        if isEditing { Footnote("With another server, the vaults here have to be linked again. No notes are deleted.") }
        Footnote("The same address and key as in the desktop app, under Settings → Sync. The key is kept in this phone’s keychain.")
      }
    }
    .listRowBackground(look.surface)
  }

  private var connected: some View {
    Section {
      Toggle(isOn: Binding(get: { sync.settings.isEnabled }, set: { isOn in Task { await sync.setEnabled(isOn) } })) {
        VStack(alignment: .leading, spacing: 2) {
          Text("Sync")
          Text(sync.settings.url).font(look.font(.footnote)).foregroundStyle(look.muted).lineLimit(1).truncationMode(.middle)
        }
      }
      .accessibilityIdentifier("sync-on")
      Button("Change Server or Key") {
        key = ""
        isEditing = true
      }
      .buttonStyle(RowButtonStyle())
    } footer: {
      if let problem = sync.problem { Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red) }
    }
    .listRowBackground(look.surface)
  }

  private func connect() {
    // A pasted key can bring a space or a line's end with it.
    let key = self.key.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !isConnecting, !url.isEmpty, !key.isEmpty else { return }
    focus = nil
    isConnecting = true
    connectError = nil
    Task {
      do {
        let found = try await sync.test(url: url, key: key)
        try await sync.connect(url: url, key: key)
        remotes = .found(found)
        url = sync.settings.url
        self.key = ""
        isEditing = false
      } catch {
        connectError = error.localizedDescription
      }
      isConnecting = false
    }
  }

  private func saveDevice() {
    let name = device
    Task {
      await sync.setDeviceName(name)
      device = sync.settings.device.name
    }
  }

  private func lookForVaults() async {
    guard isConnected, sync.settings.isEnabled else { return }
    do {
      remotes = .found(try await sync.remoteVaults())
    } catch is CancellationError {
      return
    } catch {
      if !Task.isCancelled { remotes = .failed(error.localizedDescription) }
    }
  }

  // MARK: Vaults

  @ViewBuilder private func openVault(_ vault: VaultList.Vault) -> some View {
    Section {
      if let remote = sync.settings.links[vault.id] {
        if let status = sync.statuses[vault.id] {
          let summary = status.summary()
          HStack(spacing: 12) {
            SyncBadge(tone: summary.tone).font(.body)
            VStack(alignment: .leading, spacing: 2) {
              Text(summary.label).contentTransition(.numericText())
              if !summary.detail.isEmpty { Text(summary.detail).font(look.font(.footnote)).foregroundStyle(look.muted) }
            }
            Spacer()
            Button("Sync Now", systemImage: "arrow.clockwise") { sync.syncNow(vault.id) }
              .labelStyle(.iconOnly)
              .buttonStyle(.plain)
              .foregroundStyle(look.accent)
              .disabled(status.state == .syncing)
          }
          .accessibilityIdentifier("sync-status")
          if !status.conflicts.isEmpty {
            Button("Sort Out \(status.conflicts.count == 1 ? "a Conflict" : "\(status.conflicts.count) Conflicts")", systemImage: "arrow.triangle.branch") { app.sheet = .conflicts }.buttonStyle(RowButtonStyle())
          }
          if status.held != nil { Button("Look at the Deletes on Hold", systemImage: "trash.slash") { app.sheet = .heldDeletes }.buttonStyle(RowButtonStyle()) }
        }
        LabeledContent("Syncs with") { Text(remote.name).foregroundStyle(look.muted) }
        Button("Stop Syncing This Vault", role: .destructive) { Task { await sync.unlink(vault.id) } }.buttonStyle(RowButtonStyle())
      } else {
        Button {
          app.attempt { [app] in
            let remote = try await app.sync.createRemoteVault(named: vault.name)
            await app.sync.link(vault.id, to: remote)
            await lookForVaults()
          }
        } label: {
          Label("Put “\(vault.name)” on the Server", systemImage: "icloud.and.arrow.up")
        }
        .buttonStyle(RowButtonStyle())
        .accessibilityIdentifier("upload-vault")
        if !unlinked.isEmpty {
          Menu {
            ForEach(unlinked, id: \.id) { remote in Button(remote.name) { Task { await sync.link(vault.id, to: remote) } } }
          } label: {
            Label("Join It with a Vault of the Server", systemImage: "arrow.triangle.merge").foregroundStyle(look.accent)
          }
        }
      }
    } header: {
      Text("“\(vault.name)”")
    } footer: {
      if sync.settings.links[vault.id] == nil { Footnote("Joining puts the notes of both together. It deletes nothing.") }
    }
    .listRowBackground(look.surface)
  }

  /// The server's vaults that aren't on this phone.
  private var unlinked: [RemoteVault] {
    let linked = Set(sync.settings.links.values.map(\.id))
    return remotes.vaults.filter { !linked.contains($0.id) }
  }

  private var others: some View {
    Section("On the server") {
      switch remotes {
      case .loading:
        HStack(spacing: 10) {
          ProgressView()
          Text("Looking…").foregroundStyle(look.muted)
        }
      case .failed(let message): Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(look.muted)
      case .found:
        if unlinked.isEmpty { Text("No other vaults").foregroundStyle(look.muted) }
        ForEach(unlinked, id: \.id) { remote in
          HStack {
            Text(remote.name)
            Spacer()
            Button("Download") { Task { await app.download(remote) } }.buttonStyle(.bordered).buttonBorderShape(.capsule)
          }
          .accessibilityIdentifier("remote-\(remote.name)")
        }
      }
    }
    .listRowBackground(look.surface)
  }

  @ViewBuilder private var problems: some View {
    if let status = app.status {
      files("Trying again soon", status.errors)
      files("Can’t sync", status.skipped)
    }
  }

  @ViewBuilder private func files(_ title: String, _ files: [SkippedFile]) -> some View {
    if !files.isEmpty {
      Section(title) {
        ForEach(files.prefix(50)) { file in
          VStack(alignment: .leading, spacing: 2) {
            Text(file.path)
            Text(file.reason).font(look.font(.footnote)).foregroundStyle(look.muted)
          }
        }
        if files.count > 50 { Text("and \(files.count - 50) more").foregroundStyle(look.muted) }
      }
      .listRowBackground(look.surface)
    }
  }
}
