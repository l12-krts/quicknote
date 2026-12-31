import AVFoundation
import OSLog
import PhotosUI
import QuicknoteKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import VisionKit

struct AttachMenu: View {
  let state: EditorState

  var body: some View {
    Button("Photo Library", systemImage: "photo.on.rectangle") { state.attach = .photos }
    if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Take Photo", systemImage: "camera") { state.attach = .camera } }
    if VNDocumentCameraViewController.isSupported { Button("Scan Document", systemImage: "doc.viewfinder") { state.attach = .scan } }
    Button("Choose File", systemImage: "folder") { state.attach = .files }
  }
}

private struct AttachmentPickers: ViewModifier {
  let editor: EditorController
  @Bindable var state: EditorState
  @State private var picked: [PhotosPickerItem] = []

  private func isShown(_ source: AttachSource) -> Binding<Bool> {
    Binding(get: { state.attach == source }, set: { if !$0, state.attach == source { state.attach = nil } })
  }

  func body(content: Content) -> some View {
    content
      .photosPicker(isPresented: isShown(.photos), selection: $picked, maxSelectionCount: 20, matching: .any(of: [.images, .videos]))
      .onChange(of: picked) { _, items in
        guard !items.isEmpty else { return }
        picked = []
        Task { await add(items) }
      }
      .fileImporter(isPresented: isShown(.files), allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
        switch result {
        case .success(let urls): add(urls)
        case .failure(let error): editor.app.show(error)
        }
      }
      .fullScreenCover(isPresented: isShown(.camera)) {
        CameraPicker { image in
          state.attach = nil
          if let data = image?.jpegData(compressionQuality: 0.85) { editor.attach([(data, "Photo \(Self.stamp).jpg")]) }
        }
        .ignoresSafeArea()
      }
      .fullScreenCover(isPresented: isShown(.scan)) {
        ScanPicker { pages in
          state.attach = nil
          if !pages.isEmpty { editor.attach([(Self.pdf(pages), "Scan \(Self.stamp).pdf")]) }
        }
        .ignoresSafeArea()
      }
  }

  private static var stamp: String { Date().formatted(.verbatim("\(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits)", timeZone: .current, calendar: Calendar(identifier: .gregorian))) }

  private static func pdf(_ pages: [UIImage]) -> Data {
    UIGraphicsPDFRenderer(bounds: .zero).pdfData { context in
      for page in pages {
        let bounds = CGRect(origin: .zero, size: page.size)
        context.beginPage(withBounds: bounds, pageInfo: [:])
        page.draw(in: bounds)
      }
    }
  }

  private func add(_ items: [PhotosPickerItem]) async {
    var files: [(data: Data, name: String)] = []
    for item in items {
      do {
        guard let data = try await item.loadTransferable(type: Data.self) else { continue }
        let type = item.supportedContentTypes.first
        let isPhoto = type?.conforms(to: .image) ?? true
        // HEIC pictures don't show on the desktop.
        if isPhoto, type?.conforms(to: .heic) == true || type?.conforms(to: .heif) == true, let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.9) {
          files.append((jpeg, "Photo \(Self.stamp).jpg"))
        } else {
          files.append((data, "\(isPhoto ? "Photo" : "Video") \(Self.stamp).\(type?.preferredFilenameExtension ?? (isPhoto ? "jpg" : "mov"))"))
        }
      } catch {
        editor.app.show(error)
      }
    }
    editor.attach(files)
  }

  private func add(_ urls: [URL]) {
    var files: [(data: Data, name: String)] = []
    for url in urls {
      let isAllowed = url.startAccessingSecurityScopedResource()
      defer { if isAllowed { url.stopAccessingSecurityScopedResource() } }
      do { files.append((try Data(contentsOf: url), url.lastPathComponent)) } catch { editor.app.show(error) }
    }
    editor.attach(files)
  }
}

extension View {
  func attachments(editor: EditorController, state: EditorState) -> some View { modifier(AttachmentPickers(editor: editor, state: state)) }
}

private struct CameraPicker: UIViewControllerRepresentable {
  let done: (UIImage?) -> Void

  final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let done: (UIImage?) -> Void
    init(done: @escaping (UIImage?) -> Void) { self.done = done }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
      done(info[.originalImage] as? UIImage)
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
  }

  func makeCoordinator() -> Coordinator { Coordinator(done: done) }

  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
}

private struct ScanPicker: UIViewControllerRepresentable {
  let done: ([UIImage]) -> Void

  final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
    let done: ([UIImage]) -> Void
    init(done: @escaping ([UIImage]) -> Void) { self.done = done }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
      done((0..<scan.pageCount).map { scan.imageOfPage(at: $0) })
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { done([]) }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: any Error) {
      log.error("The scan failed: \(error.localizedDescription, privacy: .public)")
      done([])
    }
  }

  func makeCoordinator() -> Coordinator { Coordinator(done: done) }

  func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
    let controller = VNDocumentCameraViewController()
    controller.delegate = context.coordinator
    return controller
  }

  func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}
}
