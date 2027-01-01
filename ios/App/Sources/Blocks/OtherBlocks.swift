import QuicknoteKit
import SwiftUI
import UIKit
import WebKit

struct SpoilerBlock: View {
  let title: String
  let text: String
  let note: Note?
  let isOpen: Bool
  let edit: () -> Void
  let toggle: () -> Void
  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 10) {
        Button(action: toggle) {
          HStack(spacing: 10) {
            Image(systemName: "chevron.right")
              .font(.footnote.weight(.bold))
              .foregroundStyle(look.accent)
              .rotationEffect(.degrees(isOpen ? 90 : 0))
            Text(title.isEmpty ? "Spoiler" : title).font(look.font(.body, .medium)).lineLimit(1)
            Spacer(minLength: 0)
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint(isOpen ? "Closes it" : "Shows what’s inside")
        if isOpen {
          Button("Edit", action: edit).font(look.font(.subheadline, .medium)).buttonStyle(.plain).foregroundStyle(look.accent)
        }
      }
      .padding(.vertical, 13)
      if isOpen {
        MarkdownView(text: text.isEmpty ? "*Nothing here yet*" : text, note: note).padding(.bottom, 14)
      }
    }
    .padding(.horizontal, 16)
    .background(look.card, in: .rect(cornerRadius: look.corner(16), style: .continuous))
  }
}

/// An image, or a card for any other file.
struct FileBlock: View {
  let destination: String
  let name: String
  let width: Int?
  let note: Note?
  var isInteractive = true
  var isLoaded = false
  var load: (() -> Void)?
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  private var title: String { name.isEmpty ? VaultPath.name(destination.removingPercentEncoding ?? destination) : name }

  var body: some View {
    if FileKind.isWeb(destination) {
      web
    } else if let url = app.store?.file(destination, from: note) {
      if FileKind(destination) == .image, let size = ImageLoader.size(url) {
        VaultImage(url: url, size: size, width: width, corner: look.corner(14), label: title)
          .contentShape(.rect)
          .onTapGesture { if isInteractive { app.quickLook = url } }
          .accessibilityAddTraits(.isButton)
      } else {
        card(icon: FileKind(destination).icon, detail: Self.size(of: url)) { app.quickLook = url }
      }
    } else {
      card(icon: "questionmark.folder", detail: "Not in this vault") {}
    }
  }

  private static func size(of url: URL) -> String {
    let bytes = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
    return Int64(bytes).formatted(.byteCount(style: .file))
  }

  private func card(icon: String, detail: String, open: @escaping () -> Void) -> some View {
    Button(action: open) {
      HStack(spacing: 14) {
        Image(systemName: icon)
          .font(.title2)
          .foregroundStyle(look.accent)
          .frame(width: 44, height: 44)
          .background(look.accent.opacity(0.14), in: .rect(cornerRadius: look.corner(11), style: .continuous))
        VStack(alignment: .leading, spacing: 2) {
          Text(title).font(look.font(.body, .medium)).lineLimit(1).truncationMode(.middle)
          Text(detail).font(look.font(.footnote)).foregroundStyle(look.muted)
        }
        Spacer(minLength: 0)
      }
      .padding(12)
      .background(look.card, in: .rect(cornerRadius: look.corner(16), style: .continuous))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .disabled(!isInteractive)
  }

  @ViewBuilder
  private var web: some View {
    let kind = FileKind(destination)
    if kind == .image, isLoaded || app.preferences.loadsEmbeds, let url = URL(string: destination) {
      AsyncImage(url: url) { image in
        image.resizable().scaledToFit()
      } placeholder: {
        ProgressView()
      }
      .frame(maxWidth: .infinity)
      .frame(height: 220)
      .clipShape(.rect(cornerRadius: look.corner(14), style: .continuous))
      .accessibilityLabel(title)
    } else if kind == .youTube {
      EmbedBlock(address: destination, isLoaded: isLoaded || app.preferences.loadsEmbeds, edit: {}, load: { load?() })
    } else {
      card(icon: kind.icon, detail: kind == .image ? "Tap to load from \(URL(string: destination)?.host() ?? "the web")" : destination) {
        if kind == .image { load?() } else { app.open(.web(destination), from: note) }
      }
    }
  }
}

private struct VaultImage: View {
  let url: URL
  let size: CGSize
  let width: Int?
  let corner: CGFloat
  let label: String
  @Environment(\.look) private var look
  @State private var image: UIImage?
  private static let highest: CGFloat = 640

  var body: some View {
    // Its own size at most, or the one it was given.
    let widest = width.map { CGFloat($0) } ?? max(120, size.width)
    ZStack {
      RoundedRectangle(cornerRadius: corner, style: .continuous).fill(look.card)
      if let image { Image(uiImage: image).resizable().scaledToFit().transition(.opacity) }
    }
    .aspectRatio(size, contentMode: .fit)
    .frame(maxWidth: min(widest, Self.highest * size.width / size.height))
    .clipShape(.rect(cornerRadius: corner, style: .continuous))
    .frame(maxWidth: widest)
    .frame(maxWidth: .infinity, alignment: .leading)
    .task(id: url) {
      let loaded = await ImageLoader.shared.image(url, width: min(430, size.width))
      withAnimation(.easeOut(duration: 0.2)) { image = loaded }
    }
    .accessibilityElement()
    .accessibilityLabel("Image, \(label)")
  }
}

/// `![[Note]]`: the start of another note.
struct NoteEmbedBlock: View {
  let target: String
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    let note = app.store?.resolve(target)
    Button { app.openNote(named: target) } label: {
      VStack(alignment: .leading, spacing: 8) {
        Label(note?.title ?? target, systemImage: "doc.text").font(look.font(.headline)).foregroundStyle(look.accent)
        if let note {
          Text(PlainText.preview(note.content, limit: 280)).font(look.font(.subheadline)).foregroundStyle(look.textSoft).lineLimit(5).multilineTextAlignment(.leading)
        } else {
          Text("There’s no note with this name yet").font(look.font(.subheadline)).foregroundStyle(look.muted)
        }
      }
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(look.card, in: .rect(cornerRadius: look.corner(16), style: .continuous))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// A web page in the note. It loads when asked to, unless the settings say
/// otherwise: until then its site doesn't hear from the phone.
struct EmbedBlock: View {
  let address: String
  let isLoaded: Bool
  let edit: () -> Void
  let load: () -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  /// The page to show: https and http only.
  static func url(_ address: String) -> URL? {
    let first = address.split(whereSeparator: \.isNewline).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
    if first.isEmpty || first == "https://" || first == "http://" { return nil }
    let full = FileKind.isWeb(first) ? first : first.contains("://") ? "" : "https://\(first)"
    guard let url = URL(string: full), url.host()?.isEmpty == false else { return nil }
    if let id = FileKind.youTubeID(full) { return URL(string: "https://www.youtube-nocookie.com/embed/\(id)?playsinline=1") }
    return url
  }

  var body: some View {
    if let url = Self.url(address) {
      let isVideo = FileKind.youTubeID(url.absoluteString) != nil
      VStack(spacing: 0) {
        HStack(spacing: 10) {
          Image(systemName: isVideo ? "play.rectangle.fill" : "globe").foregroundStyle(look.accent)
          Text(url.host() ?? "").font(look.font(.subheadline, .medium)).lineLimit(1)
          Spacer(minLength: 8)
          Button("Edit address", systemImage: "pencil", action: edit)
          Button("Open in browser", systemImage: "arrow.up.right.square") { app.open(.web(FileKind.isWeb(address) ? address.trimmingCharacters(in: .whitespacesAndNewlines) : url.absoluteString), from: nil) }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        if isLoaded {
          PageView(url: url)
            .frame(height: isVideo ? 200 : 380)
        } else {
          Button(action: load) {
            Label("Tap to load", systemImage: isVideo ? "play.fill" : "arrow.down.circle")
              .font(look.font(.subheadline, .medium))
              .frame(maxWidth: .infinity)
              .frame(height: 92)
              .background(look.raised.opacity(0.5))
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .foregroundStyle(look.accent)
        }
      }
      .background(look.card)
      .clipShape(.rect(cornerRadius: look.corner(16), style: .continuous))
    } else {
      Button(action: edit) { BlockHint(icon: "globe", text: "Web page: tap to add an address") }.buttonStyle(.plain)
    }
  }
}

private struct PageView: UIViewRepresentable {
  let url: URL

  func makeUIView(context: Context) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    // Nothing a page stores stays, and it doesn't share with other apps.
    configuration.websiteDataStore = .nonPersistent()
    configuration.allowsInlineMediaPlayback = true
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.allowsBackForwardNavigationGestures = false
    // The page stays as it is while the note takes it under the bars.
    view.scrollView.contentInsetAdjustmentBehavior = .never
    view.load(URLRequest(url: url))
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {}
}
