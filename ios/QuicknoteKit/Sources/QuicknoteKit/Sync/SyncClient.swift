import Foundation
#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// What went wrong with the server, as something the app can act on.
public enum SyncError: LocalizedError, Equatable, Sendable {
  /// Offline, or the server is down.
  case network(String)
  /// Wrong access key.
  case auth
  case rateLimited(retryAfter: Double)
  /// Someone else wrote first; the server's current record.
  case conflict(current: RemoteRecord?)
  case notFound(String)
  case tooLarge(String)
  case badRequest(String)
  case server(String)
  /// Not a Quicknote sync server, or one that answers nonsense.
  case protocolMismatch(String)

  public var message: String {
    switch self {
    case .network(let text), .notFound(let text), .tooLarge(let text), .badRequest(let text), .server(let text), .protocolMismatch(let text): text
    case .auth: "Wrong access key"
    case .rateLimited: "Too many wrong keys; the server is waiting a few minutes"
    case .conflict: "Someone else changed the file first"
    }
  }

  public var errorDescription: String? { message }

  /// Concerns the whole sync, not only one file.
  var stopsSync: Bool {
    switch self {
    case .network, .auth, .rateLimited, .server: true
    default: false
    }
  }

  static let unknownServer = SyncError.protocolMismatch("That doesn’t look like a Quicknote sync server")
}

public enum ServerAddress {
  static func isLocal(_ host: String) -> Bool {
    let host = host.lowercased()
    if host == "localhost" || host == "::1" || host == "[::1]" { return true }
    if host.hasSuffix(".local"), host.split(separator: ".").count == 2 { return true }
    let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
    guard parts.count == 4, let a = parts[0], let b = parts[1], parts[2] != nil, parts[3] != nil else { return false }
    return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) || (a == 100 && (64...127).contains(b))
  }

  /// The address as the user typed it → a clean base URL. Without a scheme:
  /// http for this device and private networks, else https.
  public static func normalize(_ input: String) throws(SyncError) -> String {
    var text = input.trimmed()
    if text.isEmpty { throw .badRequest("Enter the server’s address") }
    if text.range(of: "://") == nil {
      let host = String(text.prefix { $0 != "/" && $0 != ":" })
      text = (isLocal(host) ? "http" : "https") + "://" + text
    }
    guard var parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(), let host = parts.host, !host.isEmpty else {
      throw .badRequest("That isn’t a valid address")
    }
    if scheme != "http", scheme != "https" { throw .badRequest("The address must start with http:// or https://") }
    if parts.user != nil || parts.password != nil { throw .badRequest("Put the access key in its own field, not in the address") }
    parts.scheme = scheme
    parts.host = host.lowercased()
    parts.query = nil
    parts.fragment = nil
    guard var url = parts.string else { throw .badRequest("That isn’t a valid address") }
    while url.hasSuffix("/") { url.removeLast() }
    return url
  }

  /// Plain http to anywhere but this device or a private network.
  public static func isUnencrypted(_ url: String) -> Bool {
    guard let parts = URLComponents(string: url), parts.scheme?.lowercased() == "http", let host = parts.host else { return false }
    return !isLocal(host)
  }
}

public struct RemoteVault: Codable, Equatable, Sendable, Identifiable {
  public var id: String
  public var name: String

  public init(id: String, name: String) {
    self.id = id
    self.name = name
  }
}

struct ChangesPage: Decodable, Sendable {
  var seq: Int
  var epoch: String?
  var changes: [RemoteRecord]
  var more: Bool
  var reset: Bool
  var common: Int?

  private enum CodingKeys: String, CodingKey { case seq, epoch, changes, more, reset, common }

  /// A record this version can't read is left out, not the whole page.
  private struct Lenient: Decodable {
    var record: RemoteRecord?
    init(from decoder: any Decoder) throws { record = try? RemoteRecord(from: decoder) }
  }

  init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    seq = try values.decode(Int.self, forKey: .seq)
    epoch = try values.decodeIfPresent(String.self, forKey: .epoch)
    changes = (try values.decodeIfPresent([Lenient].self, forKey: .changes) ?? []).compactMap(\.record)
    more = try values.decodeIfPresent(Bool.self, forKey: .more) ?? false
    reset = try values.decodeIfPresent(Bool.self, forKey: .reset) ?? false
    common = try values.decodeIfPresent(Int.self, forKey: .common)
  }
}

struct FileVersion: Decodable, Sendable {
  var rev: Int
  var hash: String?
}

struct PutResult: Decodable, Sendable {
  var record: RemoteRecord
  /// The record of the path a rename left, from servers that know renames.
  var moved: RemoteRecord?

  private enum CodingKeys: String, CodingKey { case moved }

  init(from decoder: any Decoder) throws {
    record = try RemoteRecord(from: decoder)
    moved = try decoder.container(keyedBy: CodingKeys.self).decodeIfPresent(RemoteRecord.self, forKey: .moved)
  }
}

/// How requests reach the server; the tests put worse networks here.
public typealias SyncTransport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

/// The server's API (server/src/api.rs).
public struct SyncClient: Sendable {
  public struct Info: Decodable, Sendable {
    public var maxFileSize: Int?
  }

  static let longPollSeconds = 25
  private static let requestSeconds: Double = 30
  /// An upload may take as long as its size needs on a slow line.
  private static let slowestUpload: Double = 16_000

  public let url: String
  private let key: String
  private let transport: SyncTransport

  public init(url: String, key: String, transport: SyncTransport? = nil) throws(SyncError) {
    self.url = try ServerAddress.normalize(url)
    self.key = key
    self.transport = transport ?? Self.session
  }

  private static let session: SyncTransport = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.httpShouldSetCookies = false
    configuration.httpMaximumConnectionsPerHost = 6
    configuration.timeoutIntervalForResource = 3600
    let session = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    return { request in try await session.data(for: request) }
  }()

  // MARK: Requests

  private struct ErrorBody: Decodable {
    var error: String
    var message: String
    var current: RemoteRecord?
  }

  private func send(
    _ method: String = "GET", _ path: String, query: [(String, String)] = [], body: Data? = nil, json: Bool = false,
    timeout: Double = SyncClient.requestSeconds, authorized: Bool = true
  ) async throws -> Data {
    var address = url + path
    if !query.isEmpty { address += "?" + query.map { "\($0)=\(Self.escape($1))" }.joined(separator: "&") }
    guard let target = URL(string: address) else { throw SyncError.badRequest("That isn’t a valid address") }
    var request = URLRequest(url: target, timeoutInterval: timeout)
    request.httpMethod = method
    request.httpBody = body
    if authorized { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
    if json { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }

    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await transport(request)
    } catch let error as SyncError {
      throw error
    } catch {
      if Task.isCancelled || (error as? URLError)?.code == .cancelled { throw CancellationError() }
      throw SyncError.network(Self.reason((error as? URLError)?.code))
    }
    guard let answer = response as? HTTPURLResponse else { throw SyncError.unknownServer }
    if (200..<300).contains(answer.statusCode) { return data }
    throw Self.error(answer, data)
  }

  /// Why there was no answer, as far as it helps to do something about it.
  static func reason(_ code: URLError.Code?) -> String {
    switch code {
    case .timedOut: "The server took too long to answer"
    case .notConnectedToInternet: "This device is offline"
    case .cannotFindHost, .dnsLookupFailed: "Can’t find a server with that name"
    case .appTransportSecurityRequiresSecureConnection: "The system blocked the connection because it isn’t encrypted"
    case .secureConnectionFailed: "Can’t make a secure connection. Does the address start with http:// instead?"
    case .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid: "The server’s certificate isn’t trusted"
    default: "Can’t reach the server"
    }
  }

  private static func error(_ answer: HTTPURLResponse, _ data: Data) -> SyncError {
    let status = answer.statusCode
    // An answer the sync server didn't write comes from what's in front of it
    // (a tunnel whose server is down, a login page): nothing is said about the
    // vault or the key, so it's worth trying again.
    guard let body = try? JSONDecoder().decode(ErrorBody.self, from: data) else {
      let message = "The server answered \(status)"
      if [404, 408, 409, 429].contains(status) || status >= 500 { return .server(message) }
      return status == 401 ? .auth : .protocolMismatch(message)
    }
    switch status {
    case 400: return .badRequest(body.message)
    case 401: return .auth
    case 404: return .notFound(body.message)
    case 408: return .network(body.message)
    case 409: return .conflict(current: body.current)
    case 413: return .tooLarge(body.message)
    case 429: return .rateLimited(retryAfter: answer.value(forHTTPHeaderField: "Retry-After").flatMap(Double.init) ?? 60)
    default: return status >= 500 ? .server(body.message) : .protocolMismatch(body.message)
    }
  }

  private func decode<Value: Decodable>(_ type: Value.Type, _ data: Data) throws -> Value {
    do {
      return try JSONDecoder().decode(type, from: data)
    } catch {
      throw SyncError.unknownServer
    }
  }

  static func escape(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value
  }

  private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

  // MARK: The server

  /// Is there a Quicknote sync server there (no key needed)?
  public func checkHealth() async throws {
    struct Health: Decodable { var service: String }
    let health = try decode(Health.self, await send("/v1/health", authorized: false))
    if health.service != "quicknote-sync" { throw SyncError.unknownServer }
  }

  private func send(_ path: String, authorized: Bool = true) async throws -> Data {
    try await send("GET", path, authorized: authorized)
  }

  public func info() async throws -> Info {
    try decode(Info.self, await send("/v1/info"))
  }

  public func vaults() async throws -> [RemoteVault] {
    struct List: Decodable { var vaults: [RemoteVault] }
    return try decode(List.self, await send("/v1/vaults")).vaults
  }

  public func createVault(name: String) async throws -> RemoteVault {
    let body = try JSONEncoder().encode(["name": name])
    return try decode(RemoteVault.self, await send("POST", "/v1/vaults", body: body, json: true))
  }

  // MARK: One vault

  /// The API of one vault, as one device.
  func vault(_ id: String, device: SyncDevice) -> VaultAPI {
    VaultAPI(client: self, path: "/v1/vaults/" + Self.escape(id), device: device)
  }

  struct VaultAPI: Sendable {
    let client: SyncClient
    let path: String
    let device: SyncDevice

    private var who: [(String, String)] { [("device", device.id), ("name", device.name)] }

    /// What changed after `since` (in the history `epoch` names).
    func changes(since: Int, epoch: String?, wait: Int = 0) async throws -> ChangesPage {
      var query = [("since", String(since)), ("wait", String(wait))]
      if let epoch { query.append(("epoch", epoch)) }
      let data = try await client.send("GET", path + "/changes", query: query, timeout: SyncClient.requestSeconds + Double(wait))
      return try client.decode(ChangesPage.self, data)
    }

    /// A content, checked against its hash.
    func blob(_ hash: String) async throws -> Data {
      let data = try await client.send("GET", "/v1/blobs/" + SyncClient.escape(hash))
      if sha256Hex(data) != hash { throw SyncError.protocolMismatch("Downloaded content doesn’t match its hash") }
      return data
    }

    /// Write a file over the server's rev `base`. With `reuse`, no bytes are
    /// sent: the server already has this content. With `from`, that file is
    /// renamed: gone in the same step.
    func put(_ file: String, base: Int, data: Data, hash: String, reuse: Bool, from: (path: String, rev: Int)?) async throws -> PutResult {
      var query = [("path", file), ("base", String(base)), ("hash", hash), ("mtime", "0")]
      if reuse { query.append(("reuse", "1")) }
      if let from { query += [("from", from.path), ("fromBase", String(from.rev))] }
      let timeout = SyncClient.requestSeconds + (reuse ? 0 : Double(data.count) / SyncClient.slowestUpload)
      let answer = try await client.send("PUT", path + "/files", query: query + who, body: reuse ? Data() : data, timeout: timeout)
      return try client.decode(PutResult.self, answer)
    }

    func delete(_ file: String, base: Int) async throws -> RemoteRecord {
      let data = try await client.send("DELETE", path + "/files", query: [("path", file), ("base", String(base))] + who)
      return try client.decode(RemoteRecord.self, data)
    }

    /// What a path held after `since`, oldest first.
    func versions(_ file: String, since: Int) async throws -> [FileVersion] {
      struct List: Decodable { var versions: [FileVersion]? }
      let data = try await client.send("GET", path + "/versions", query: [("path", file), ("since", String(since))])
      return try client.decode(List.self, data).versions ?? []
    }
  }
}

public struct SyncDevice: Codable, Equatable, Sendable {
  public var id: String
  public var name: String

  public init(id: String, name: String) {
    self.id = id
    self.name = name
  }

  public static func newID() -> String {
    "d-" + (0..<12).map { _ in String(UInt8.random(in: 0...255), radix: 16).leftPadded(2) }.joined()
  }
}

extension String {
  func leftPadded(_ length: Int) -> String {
    String(repeating: "0", count: max(0, length - count)) + self
  }
}

/// The key must never follow a redirect to another host.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
