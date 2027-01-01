import QuicknoteKit
import SwiftUI
import UIKit

/// The view of a block, over the lines it comes from.
final class BlockHost: UIView {
  private weak var controller: EditorController?
  private(set) var block: MarkdownText.Block?
  private var body = ""
  private var source = ""
  private var hosted: (any UIView & UIContentView)?
  private(set) var table: TableBlockView?
  /// An open spoiler, a loaded page.
  private var isOpen = false
  private var stored: String?
  var contentHeight: CGFloat = 0

  var isSelected = false {
    didSet { if isSelected != oldValue { drawSelection() } }
  }

  init(controller: EditorController) {
    self.controller = controller
    super.init(frame: .zero)
    addInteraction(UIContextMenuInteraction(delegate: self))
    layer.cornerCurve = .continuous
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private var look: Look { controller?.styler.look ?? .standard }

  static func isAlike(_ a: MarkdownText.Block.Kind, _ b: MarkdownText.Block.Kind) -> Bool {
    switch (a, b) {
    case (.table, .table), (.math, .math), (.pie, .pie), (.graph, .graph), (.embed, .embed), (.spoiler, .spoiler), (.file, .file), (.note, .note): true
    default: false
    }
  }

  func show(_ block: MarkdownText.Block, body: String, source: String) {
    let isSame = self.block?.kind == block.kind && self.source == source
    self.block = block
    guard !isSame else { return }
    if case .embed = block.kind, body != self.body { isOpen = false }
    (self.body, self.source) = (body, source)
    refresh()
  }

  func restyle() { refresh() }

  /// Shows a file or another note as the vault has it now. False when the block
  /// has nothing to do with either, or nothing changed.
  func followsStore() -> Bool {
    guard let block, let controller else { return false }
    let now: String
    switch block.kind {
    case .file(let destination, _, _): now = controller.store.file(destination, from: controller.note)?.path ?? ""
    case .note(let target): now = controller.store.resolve(target).map { "\($0.title)\n\($0.content.prefix(600))" } ?? ""
    default: return false
    }
    defer { stored = now }
    guard let stored, stored != now else { return false }
    refresh()
    return true
  }

  private func refresh() {
    guard let block, let controller else { return }
    if case .table = block.kind {
      if let table {
        table.show(source, look: look)
      } else {
        let view = TableBlockView(host: self, controller: controller, source: source, look: look)
        view.frame = bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(view)
        table = view
      }
      return
    }
    let configuration = UIHostingConfiguration {
      content(block, controller)
        .environment(controller.app)
        .environment(\.look, look)
        .environment(\.openURL, OpenURLAction { [weak controller] url in
          controller?.app.open(LinkTarget(url: url), from: controller?.note)
          return .handled
        })
        .tint(look.accent)
        .foregroundStyle(look.text)
    }
    .margins(.all, 0)
    if let hosted {
      hosted.configuration = configuration
    } else {
      let view = configuration.makeContentView()
      view.backgroundColor = .clear
      view.frame = bounds
      view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      addSubview(view)
      hosted = view
    }
  }

  @ViewBuilder
  private func content(_ block: MarkdownText.Block, _ controller: EditorController) -> some View {
    let edit = { [weak self, weak controller] in if let self, let index = controller?.index(of: self) { controller?.edit(index) } }
    switch block.kind {
    case .math: Button(action: edit) { MathBlock(tex: body) }.buttonStyle(.plain)
    case .pie: Button(action: edit) { PieBlock(chart: PieChart(body)) }.buttonStyle(.plain)
    case .graph: GraphBlock(body: body, edit: edit)
    case .embed: EmbedBlock(address: body, isLoaded: isOpen || controller.app.preferences.loadsEmbeds, edit: edit) { [weak self] in self?.open(true) }
    case .spoiler(let title):
      SpoilerBlock(title: title, text: body, note: controller.note, isOpen: isOpen, edit: edit) { [weak self] in self.map { $0.open(!$0.isOpen) } }
    case .file(let destination, let name, let width): FileBlock(destination: destination, name: name, width: width, note: controller.note, isLoaded: isOpen) { [weak self] in self?.open(true) }
    case .note(let target): NoteEmbedBlock(target: target)
    default: EmptyView()
    }
  }

  private func open(_ isOpen: Bool) {
    self.isOpen = isOpen
    refresh()
    controller?.sizeChanged(self)
  }

  func height(for width: CGFloat) -> CGFloat {
    if let table { return table.height(for: width) }
    guard let hosted else { return 44 }
    let fitting = CGSize(width: width, height: UIView.layoutFittingCompressedSize.height)
    return max(24, hosted.systemLayoutSizeFitting(fitting, withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height)
  }

  private func drawSelection() {
    layer.cornerRadius = look.corner(14)
    layer.borderWidth = isSelected ? 2 : 0
    layer.borderColor = look.uiColor(.accent).cgColor
  }

  /// The text under this view doesn't get its taps.
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    if recognizer.view is NoteTextView, !(recognizer is UIPanGestureRecognizer) { return false }
    return super.gestureRecognizerShouldBegin(recognizer)
  }
}

/// An item of the blocks' menus.
func menuAction(_ title: String, _ icon: String, _ attributes: UIMenuElement.Attributes = [], _ run: @escaping () -> Void) -> UIAction {
  UIAction(title: title, image: UIImage(systemName: icon), attributes: attributes) { _ in run() }
}

extension BlockHost: UIContextMenuInteractionDelegate {
  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard let controller, let block else { return nil }
    let cell = table?.cell(at: convert(location, to: table))
    return UIContextMenuConfiguration(actionProvider: { [weak self, weak controller] _ in
      guard let self, let controller else { return nil }
      var groups: [UIMenuElement] = []
      if let table, let cell { groups += table.menu(for: cell) }
      switch block.kind {
      case .table, .note: break
      default: groups.append(menuAction("Edit", "slider.horizontal.3") { controller.edit(controller.index(of: self)) })
      }
      groups.append(UIMenu(options: .displayInline, children: [
        menuAction("Copy Markdown", "doc.on.doc") { controller.copyBlock(self) },
        menuAction("Add line above", "arrow.up.to.line") { controller.addLine(beside: self, isAbove: true) },
        menuAction("Add line below", "arrow.down.to.line") { controller.addLine(beside: self, isAbove: false) },
      ]))
      groups.append(UIMenu(options: .displayInline, children: [menuAction("Delete", "trash", .destructive) { controller.deleteBlock(self) }]))
      return UIMenu(children: groups)
    })
  }
}
