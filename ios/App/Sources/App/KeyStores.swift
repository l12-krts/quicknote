import Foundation
import QuicknoteKit
import Security

/// The access key in the keychain. Some ways of installing an app outside the
/// App Store leave it without one; then the key is in a file only this app can
/// read, encrypted while the phone is locked.
final class KeychainKeyStore: SyncKeyStore {
  private struct Failure: LocalizedError {
    var status: OSStatus
    var errorDescription: String? { SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)" }
  }

  private let file: URL
  private let query: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword,
    kSecAttrService: "com.l12.quicknote.sync",
    kSecAttrAccount: "access-key",
  ]

  init(folder: URL) { file = folder.appendingPathComponent("access-key") }

  func key() throws -> String? {
    var asked = query
    asked[kSecReturnData] = true
    asked[kSecMatchLimit] = kSecMatchLimitOne
    var found: CFTypeRef?
    let status = SecItemCopyMatching(asked as CFDictionary, &found)
    switch status {
    case errSecSuccess: return (found as? Data).flatMap { String(data: $0, encoding: .utf8) }
    case errSecItemNotFound, errSecMissingEntitlement:
      guard FileManager.default.fileExists(atPath: file.path) else { return nil }
      return String(data: try Data(contentsOf: file), encoding: .utf8)
    default: throw Failure(status: status)
    }
  }

  func setKey(_ key: String?) throws {
    let removed = SecItemDelete(query as CFDictionary)
    try? FileManager.default.removeItem(at: file)
    guard let key else {
      if removed == errSecSuccess || removed == errSecItemNotFound || removed == errSecMissingEntitlement { return }
      throw Failure(status: removed)
    }
    var added = query
    added[kSecValueData] = Data(key.utf8)
    // Sync also runs in the background, after the first unlock.
    added[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(added as CFDictionary, nil)
    if status == errSecSuccess { return }
    guard status == errSecMissingEntitlement else { throw Failure(status: status) }
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(key.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var file = file
    try file.setResourceValues(values)
  }
}

/// For the demo notes.
final class MemoryKeyStore: SyncKeyStore {
  private var saved: String?
  func key() throws -> String? { saved }
  func setKey(_ key: String?) throws { saved = key }
}
