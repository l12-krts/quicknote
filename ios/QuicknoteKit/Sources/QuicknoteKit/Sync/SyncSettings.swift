import Foundation

/// Which server, and which vault of this device goes with which of its.
/// The access key is kept apart from the rest: the app puts it in the keychain.
public struct SyncSettings: Codable, Equatable, Sendable {
  public var isEnabled = false
  public var url = ""
  public var device: SyncDevice
  /// Server vaults by the id of the vault here.
  public var links: [String: RemoteVault] = [:]

  public init(device: SyncDevice) { self.device = device }

  public init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    isEnabled = (try? values.decode(Bool.self, forKey: .isEnabled)) ?? false
    url = (try? values.decode(String.self, forKey: .url)) ?? ""
    device = try values.decode(SyncDevice.self, forKey: .device)
    links = (try? values.decode([String: RemoteVault].self, forKey: .links)) ?? [:]
  }
}

/// Where the app keeps the access key.
@MainActor
public protocol SyncKeyStore: AnyObject {
  /// Throws when it can't be read right now (the phone is locked), which isn't
  /// the same as having none.
  func key() throws -> String?
  func setKey(_ key: String?) throws
}
