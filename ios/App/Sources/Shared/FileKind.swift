import QuicknoteKit
import SwiftUI

/// What a file or an address in a note is shown as.
enum FileKind {
  case image, video, audio, pdf, youTube, other

  init(_ destination: String) {
    if Self.youTubeID(destination) != nil {
      self = .youTube
      return
    }
    let path = destination.prefix { $0 != "?" && $0 != "#" }
    let name = path.split(separator: "/").last ?? path[...]
    let end = name.lastIndex(of: ".").map { name[name.index(after: $0)...].lowercased() } ?? ""
    self =
      switch end {
      case "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "heic": .image
      case "mp4", "webm", "mov", "m4v", "ogv": .video
      case "mp3", "wav", "m4a", "ogg", "oga", "flac", "aac", "opus": .audio
      case "pdf": .pdf
      default: .other
      }
  }

  var icon: String {
    switch self {
    case .image: "photo"
    case .video, .youTube: "play.rectangle"
    case .audio: "waveform"
    case .pdf: "doc.richtext"
    case .other: "doc"
    }
  }

  static func isWeb(_ destination: String) -> Bool {
    let lowered = destination.prefix(8).lowercased()
    return lowered.hasPrefix("https://") || lowered.hasPrefix("http://")
  }

  static func youTubeID(_ address: String) -> String? {
    guard isWeb(address), let parts = URLComponents(string: address), var host = parts.host?.lowercased() else { return nil }
    for prefix in ["www.", "m.", "music."] where host.hasPrefix(prefix) { host.removeFirst(prefix.count) }
    let path = parts.path.split(separator: "/").map(String.init)
    let id: String? =
      switch host {
      case "youtu.be": path.first
      case "youtube.com", "youtube-nocookie.com":
        if path.first == "watch" { parts.queryItems?.first { $0.name == "v" }?.value } else if let first = path.first, ["embed", "shorts", "live"].contains(first) { path.dropFirst().first } else { nil }
      default: nil
      }
    guard let id, id.count == 11, id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
    return id
  }
}
