import QuicknoteKit
import SwiftUI
import UIKit

extension View {
  /// The menu and the preview of a note's row while it's held. A tap on the
  /// preview opens the note: SwiftUI's own context menu would only close it.
  func heldNote(_ note: Note, source: String, showsPreview: Bool = true) -> some View {
    modifier(HeldNoteMenu(note: note, source: source, showsPreview: showsPreview))
  }
}

private struct HeldNoteMenu: ViewModifier {
  let note: Note
  let source: String
  let showsPreview: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  func body(content: Content) -> some View {
    content.background { Anchor(held: HeldNote(note: note, source: source, showsPreview: showsPreview, app: app, look: look)).accessibilityHidden(true) }
  }

  /// Marks where the row is inside its cell, which is what answers to the finger.
  private struct Anchor: UIViewRepresentable {
    let held: HeldNote

    func makeUIView(context: Context) -> HeldNoteAnchor { HeldNoteAnchor(held) }
    func updateUIView(_ view: HeldNoteAnchor, context: Context) { view.held = held }
  }
}

private struct HeldNote {
  let note: Note
  let source: String
  let showsPreview: Bool
  let app: AppModel
  let look: Look

  func menu() -> UIMenu {
    func item(_ action: Preferences.NoteAction) -> UIAction {
      menuAction(action.title(for: note), action.symbol(for: note), action == .delete ? .destructive : []) {
        app.perform(action, on: app.store?.note(note.id) ?? note) { app.prompt = .renameNote($0) }
      }
    }
    return UIMenu(children: [
      UIMenu(options: .displayInline, children: Preferences.NoteAction.forRows.filter { $0 != .delete }.map(item)),
      UIMenu(options: .displayInline, children: [item(.delete)]),
    ])
  }

  func preview() -> UIViewController {
    let screen = UIHostingController(
      rootView: NotePreview(note: note)
        .environment(app)
        .environment(\.look, look)
        .tint(look.accent)
        .fontDesign(look.interfaceFont.design)
        .foregroundStyle(look.text))
    screen.overrideUserInterfaceStyle = look.theme.isDark ? .dark : .light
    screen.view.backgroundColor = UIColor(look.pageColor)
    screen.preferredContentSize = CGSize(width: 330, height: 420)
    return screen
  }
}

private final class HeldNoteAnchor: UIView {
  var held: HeldNote
  private weak var menu: HeldNoteInteraction?

  init(_ held: HeldNote) {
    self.held = held
    super.init(frame: .zero)
    isUserInteractionEnabled = false
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    menu?.keeper.forget(self)
    menu = nil
    guard window != nil, let cell = sequence(first: self as UIView, next: \.superview).first(where: { $0 is UICollectionViewCell }) ?? superview else { return }
    let menu = cell.interactions.lazy.compactMap { $0 as? HeldNoteInteraction }.first ?? HeldNoteInteraction()
    if menu.view == nil { cell.addInteraction(menu) }
    menu.keeper.anchors.add(self)
    self.menu = menu
  }
}

/// One for each cell: a cell of the gallery has two notes.
private final class HeldNoteInteraction: UIContextMenuInteraction {
  /// The interaction itself doesn't hold on to its delegate.
  let keeper: HeldNoteKeeper

  init() {
    let keeper = HeldNoteKeeper()
    self.keeper = keeper
    super.init(delegate: keeper)
    keeper.menu = self
  }
}

private final class HeldNoteKeeper: NSObject, UIContextMenuInteractionDelegate {
  let anchors = NSHashTable<HeldNoteAnchor>.weakObjects()
  weak var menu: HeldNoteInteraction?
  /// The one whose menu is open. Its row may be gone by the time it closes.
  private var open: (anchor: HeldNoteAnchor, held: HeldNote)?

  /// The cell will show something else.
  func forget(_ anchor: HeldNoteAnchor) {
    anchors.remove(anchor)
    tidy()
  }

  private func tidy() {
    if open == nil, anchors.allObjects.isEmpty, let menu { menu.view?.removeInteraction(menu) }
  }

  private func place(of anchor: HeldNoteAnchor, in view: UIView) -> CGRect? {
    anchor.window != nil && anchor.isDescendant(of: view) ? anchor.convert(anchor.bounds, to: view) : nil
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard let view = interaction.view, let anchor = anchors.allObjects.first(where: { place(of: $0, in: view)?.contains(location) == true }) else { return nil }
    let held = anchor.held
    open = (anchor, held)
    return UIContextMenuConfiguration(previewProvider: held.showsPreview ? { held.preview() } : nil, actionProvider: { _ in held.menu() })
  }

  /// The row alone, without the rest of its cell.
  private func target(_ interaction: UIContextMenuInteraction) -> UITargetedPreview? {
    guard let open, let view = interaction.view, view.window != nil, open.anchor.held.note.id == open.held.note.id, let place = place(of: open.anchor, in: view) else { return nil }
    let parameters = UIPreviewParameters()
    parameters.backgroundColor = .clear
    parameters.visiblePath = UIBezierPath(roundedRect: place, cornerRadius: open.held.look.cardCorner)
    return UITargetedPreview(view: view, parameters: parameters)
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? { target(interaction) }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, dismissalPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? { target(interaction) }

  /// The preview grows to the whole screen, with the note already under it.
  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, willPerformPreviewActionForMenuWith configuration: UIContextMenuConfiguration, animator: any UIContextMenuInteractionCommitAnimating
  ) {
    guard let held = open?.held else { return }
    animator.preferredCommitStyle = .pop
    animator.addAnimations { held.app.open(held.note.id, from: held.source, isAnimated: false) }
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
    func close() {
      open = nil
      tidy()
    }
    if let animator { animator.addCompletion(close) } else { close() }
  }
}

/// The top of a note.
private struct NotePreview: View {
  let note: Note
  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(note.title).font(look.font(.title2, .bold)).accessibilityIdentifier("note-preview")
      MarkdownView(text: String(note.content.prefix(1500)), note: note)
      Spacer(minLength: 0)
    }
    .padding(22)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(look.page)
  }
}
