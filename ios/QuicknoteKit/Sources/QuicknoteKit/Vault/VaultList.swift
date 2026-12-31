import Foundation
import Observation

/// The vaults on this device: folders side by side, each named after its vault.
@MainActor
@Observable
public final class VaultList {
  public struct Vault: Codable, Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
  }

  private struct Saved: Codable {
    var vaults: [Vault]
    var open: String?
  }

  public private(set) var vaults: [Vault] = []
  public private(set) var openID: String?
  @ObservationIgnored private let root: URL
  @ObservationIgnored private let file: URL

  /// `root`: where the vaults' folders are. `file`: where the list is kept.
  /// Folders that appear in `root` (through the Files app) are vaults too.
  public init(root: URL, file: URL) {
    self.root = root
    self.file = file
    let saved = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Saved.self, from: $0) }
    vaults = saved?.vaults ?? []
    openID = saved?.open
    look()
  }

  /// Folders added, renamed or removed in the Files app.
  public func look() {
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return }
    let folders = names.filter { name in
      var isFolder: ObjCBool = false
      return !name.hasPrefix(".") && FileManager.default.fileExists(atPath: root.appendingPathComponent(name).path, isDirectory: &isFolder)
        && isFolder.boolValue
    }
    var next = vaults.filter { vault in folders.contains(vault.name) }
    for name in folders.sorted() where !next.contains(where: { $0.name == name }) { next.append(Vault(id: Self.newID(), name: name)) }
    if !next.contains(where: { $0.id == openID }) { openID = next.first?.id }
    if next != vaults || !FileManager.default.fileExists(atPath: file.path) {
      vaults = next
      save()
    }
  }

  private static func newID() -> String { "v-" + (0..<8).map { _ in String(UInt8.random(in: 0...255), radix: 16).leftPadded(2) }.joined() }

  private func save() {
    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    if let data = try? JSONEncoder().encode(Saved(vaults: vaults, open: openID)) { try? VaultFolder.writeDurably(data, to: file) }
  }

  public func folder(_ id: String) -> VaultFolder? {
    vaults.first { $0.id == id }.map { VaultFolder(root: root.appendingPathComponent($0.name, isDirectory: true)) }
  }

  public func open(_ id: String) {
    openID = id
    save()
  }

  private func freeName(_ name: String, except id: String? = nil) -> String {
    let base = VaultPath.safeSegment(name, fallback: "Notes")
    let taken = Set(vaults.filter { $0.id != id }.map { VaultPath.key($0.name) })
    var candidate = base
    var n = 2
    while taken.contains(VaultPath.key(candidate)) {
      candidate = "\(base) \(n)"
      n += 1
    }
    return candidate
  }

  @discardableResult
  public func create(_ name: String) throws -> Vault {
    let vault = Vault(id: Self.newID(), name: freeName(name))
    try FileManager.default.createDirectory(at: root.appendingPathComponent(vault.name, isDirectory: true), withIntermediateDirectories: true)
    vaults.append(vault)
    save()
    return vault
  }

  public func rename(_ id: String, to name: String) throws {
    guard let index = vaults.firstIndex(where: { $0.id == id }) else { return }
    let new = freeName(name, except: id)
    guard new != vaults[index].name else { return }
    try FileManager.default.moveItem(at: root.appendingPathComponent(vaults[index].name), to: root.appendingPathComponent(new))
    vaults[index].name = new
    save()
  }

  /// Deletes the vault's folder from this device.
  public func delete(_ id: String) throws {
    guard let index = vaults.firstIndex(where: { $0.id == id }) else { return }
    try FileManager.default.removeItem(at: root.appendingPathComponent(vaults[index].name))
    vaults.remove(at: index)
    if openID == id { openID = vaults.first?.id }
    save()
  }
}
