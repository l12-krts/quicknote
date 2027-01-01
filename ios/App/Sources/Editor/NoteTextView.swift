import QuicknoteKit
import UIKit
import UniformTypeIdentifiers

/// The note's text, over TextKit 1: its layout manager can draw behind the text
/// and tells where everything is.
final class NoteTextView: UITextView {
  private let storage: NSTextStorage
  weak var controller: EditorController?
  let titleField = TitleField()
  private var laidOutWidth: CGFloat = 0

  init() {
    let storage = NSTextStorage()
    let layout = EditorLayoutManager()
    let container = NSTextContainer(size: CGSize(width: 320, height: CGFloat.greatestFiniteMagnitude))
    container.widthTracksTextView = true
    container.lineFragmentPadding = 0
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
    self.storage = storage
    super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 480), textContainer: container)
    addSubview(titleField)
    backgroundColor = .clear
    alwaysBounceVertical = true
    keyboardDismissMode = .interactive
    contentInsetAdjustmentBehavior = .never
    // Otherwise the lines above are only guessed at until they're scrolled to,
    // and everything below them moves when they turn out higher or lower.
    layout.allowsNonContiguousLayout = false
    allowsEditingTextAttributes = false
    dataDetectorTypes = []
    smartDashesType = .no
    smartQuotesType = .no
    smartInsertDeleteType = .no
    // The system puts its guess into the text itself, where it would be read
    // and saved as if it had been typed.
    inlinePredictionType = .no
    isFindInteractionEnabled = true
    linkTextAttributes = [:]
    accessibilityIdentifier = "note-text"
    // The blocks' texts follow the system's text size.
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: NoteTextView, _: UITraitCollection) in
      view.controller?.widthChanged()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.width > 0, bounds.width != laidOutWidth {
      laidOutWidth = bounds.width
      controller?.widthChanged()
    }
    controller?.placeOverlays()
  }

  override func caretRect(for position: UITextPosition) -> CGRect {
    let rect = super.caretRect(for: position)
    return controller?.caretRect(at: offset(from: beginningOfDocument, to: position), from: rect) ?? rect
  }

  /// A tap on a block, a checkbox or a link isn't the text's. It's also asked
  /// about what belongs to the views around it, like the swipe that goes back.
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    if recognizer.view === self, let controller, !controller.mayBegin(recognizer) { return false }
    return super.gestureRecognizerShouldBegin(recognizer)
  }

  // MARK: Keys

  override var keyCommands: [UIKeyCommand]? {
    func command(_ title: String, _ input: String, _ flags: UIKeyModifierFlags, _ action: Preferences.FormatAction) -> UIKeyCommand {
      let command = UIKeyCommand(title: title, action: #selector(runCommand), input: input, modifierFlags: flags, propertyList: action.rawValue)
      command.wantsPriorityOverSystemBehavior = true
      return command
    }
    return [
      command("Bold", "b", .command, .bold), command("Italic", "i", .command, .italic), command("Link", "k", .command, .link),
      command("Strikethrough", "x", [.command, .shift], .strikethrough), command("Highlight", "h", [.command, .shift], .highlight),
      command("Checklist", "l", [.command, .shift], .checklist), command("Indent", "\t", [], .indent), command("Outdent", "\t", .shift, .outdent),
    ]
  }

  @objc private func runCommand(_ command: UIKeyCommand) {
    guard let name = command.propertyList as? String, let action = Preferences.FormatAction(rawValue: name) else { return }
    controller?.perform(action)
  }

  // MARK: Pasting

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)), isFirstResponder { return UIPasteboard.general.hasStrings || UIPasteboard.general.hasImages || UIPasteboard.general.hasURLs }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    if controller?.paste(UIPasteboard.general) == true { return }
    super.paste(sender)
  }
}

/// The note's title, at the top of the text and scrolling with it.
final class TitleField: UITextView {
  private let placeholder = UILabel()

  init() {
    super.init(frame: .zero, textContainer: nil)
    isScrollEnabled = false
    contentInsetAdjustmentBehavior = .never
    backgroundColor = .clear
    textContainerInset = .zero
    textContainer.lineFragmentPadding = 0
    returnKeyType = .next
    smartDashesType = .no
    smartQuotesType = .no
    accessibilityIdentifier = "note-title"
    accessibilityLabel = "Title"
    placeholder.text = "Title"
    addSubview(placeholder)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func style(_ look: Look) {
    font = look.noteFont((look.textSize * 1.72).rounded(), weight: .bold)
    textColor = look.uiColor(.text)
    placeholder.font = font
    placeholder.textColor = look.uiColor(.muted).withAlphaComponent(0.6)
    updatePlaceholder()
  }

  func updatePlaceholder() {
    placeholder.isHidden = !text.isEmpty
    placeholder.sizeToFit()
    placeholder.frame.origin = .zero
  }

  func height(for width: CGFloat) -> CGFloat { max(font?.lineHeight ?? 30, sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height) }
}
