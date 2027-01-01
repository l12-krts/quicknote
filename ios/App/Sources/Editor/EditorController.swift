import QuicknoteKit
import SwiftUI
import UIKit

/// The editor of one note: the text is the note's Markdown, character by
/// character, styled as it reads; blocks like tables and charts stand as views
/// over the lines they come from.
final class EditorController: NSObject {
  let app: AppModel
  let store: VaultStore
  let noteID: String
  let textView = NoteTextView()
  let state = EditorState()
  let styler: LineStyler
  private(set) var markdown = MarkdownText("")
  private(set) lazy var accessory = AccessoryBar(controller: self)

  /// The views of the blocks drawn as one thing, by the block's index.
  private(set) var items: [BlockHost?] = []
  /// The one open in a sheet.
  var editedItem: BlockHost?
  private var checks: [Int: CheckButton] = [:]
  private var reveals: [Range<Int>: Reveal] = [:]
  private var link: CADisplayLink?
  private var isReady = false
  private var isApplying = false
  private var isSelecting = false
  private var lastSelection = NSRange(location: 0, length: 0)
  /// The text as this editor and the store last agreed on it, and the title it
  /// was given to show. What differs from them was written here.
  private var agreed = ""
  private var shownTitle = ""
  /// Where characters were replaced since the text was last read: they may
  /// read the same as before and still have lost their look.
  private var edited: Range<Int>?
  private var toggledLine: Int?
  private weak var selectedBlock: BlockHost?
  private let linkTap = UITapGestureRecognizer()
  private var insets = UIEdgeInsets.zero
  /// The note was moved from where it opened.
  private var isScrolled = false

  private struct Reveal {
    var from: CGFloat
    var to: CGFloat
    var start: CFTimeInterval
    var value: CGFloat
  }

  private static let revealTime: CFTimeInterval = 0.18
  static let margin: CGFloat = 22
  private static let blockSpace: CGFloat = 8

  init(app: AppModel, store: VaultStore, noteID: String, look: Look) {
    self.app = app
    self.store = store
    self.noteID = noteID
    styler = LineStyler(look: look, display: app.preferences.markdownDisplay)
    super.init()
    textView.controller = self
    (textView.layoutManager as? EditorLayoutManager)?.controller = self
    textView.delegate = self
    textView.titleField.delegate = self
    textView.textStorage.delegate = self
    linkTap.addTarget(self, action: #selector(tappedLink))
    linkTap.delegate = self
    textView.addGestureRecognizer(linkTap)
    textView.inputAccessoryView = accessory
    applyPreferences()
    let note = store.note(noteID)
    show(note?.content ?? "")
    showTitle(note)
    app.register(self)
  }

  var note: Note? { store.note(noteID) }

  func font() -> UIFont { styler.body }

  // MARK: The store

  private func showTitle(_ note: Note?) {
    guard !state.isEditingTitle else { return }
    let title = note.map { store.isUntitled($0.id) ? "" : $0.title } ?? ""
    if textView.titleField.text != title {
      textView.titleField.text = title
      textView.titleField.updatePlaceholder()
      placeTitle()
    }
    shownTitle = title
    state.title = title
  }

  /// The text as the store has it: a sync may have changed it.
  func storeChanged() {
    refreshItems()
    guard textView.markedTextRange == nil else { return }
    write()
    guard let note else { return }
    showTitle(note)
    showStored(note)
  }

  private func showStored(_ note: Note) {
    let shown = currentText
    agreed = note.content
    guard !identical(shown, note.content) else { return }
    let offset = textView.contentOffset
    var selection = textView.selectedRange
    let edits = textEdits(from: shown, to: note.content)
    let storage = textView.textStorage
    isApplying = true
    storage.beginEditing()
    for edit in edits.reversed() {
      storage.replaceCharacters(in: NSRange(edit.range), with: NSAttributedString(string: edit.insert, attributes: styler.plain))
      let grown = edit.insert.utf16.count - edit.range.count
      if edit.range.upperBound <= selection.location {
        selection.location += grown
      } else if edit.range.lowerBound < selection.location {
        selection.location = edit.range.lowerBound + min(edit.insert.utf16.count, selection.location - edit.range.lowerBound)
        selection.length = 0
      } else if edit.range.lowerBound < NSMaxRange(selection) {
        selection.length = max(0, edit.range.lowerBound - selection.location)
      }
    }
    storage.endEditing()
    isApplying = false
    // What undo would put back isn't there any more.
    textView.undoManager?.removeAllActions(withTarget: textView)
    textView.undoManager?.removeAllActions()
    textChanged(isTyping: false, isFromStore: true)
    textView.selectedRange = NSRange(location: min(selection.location, storage.length), length: min(selection.length, max(0, storage.length - selection.location)))
    textView.contentOffset = offset
  }

  private var currentText: String { textView.textStorage.string }

  /// What was written here goes to the store. A sync may have changed the note
  /// since: then both stay. Returns whether the store has something else now.
  @discardableResult
  private func write() -> Bool {
    let text = currentText
    guard !identical(text, agreed) else { return false }
    let kept = store.edit(noteID, from: agreed, to: text)
    agreed = text
    return !identical(kept, text)
  }

  /// Everything the editor still holds goes to the store. It may hold nothing,
  /// and an older text than the store: a note can be open twice, or under
  /// another one.
  func flush() {
    state.table?.view?.commit()
    write()
    commitTitle()
  }

  /// For a new note, unless someone already tapped into its text.
  func startTitle() {
    if !textView.isFirstResponder { focusTitle() }
  }

  func focusTitle() {
    if textView.contentOffset.y > 0 { textView.setContentOffset(CGPoint(x: 0, y: -insets.top), animated: true) }
    textView.titleField.becomeFirstResponder()
  }

  private var savingTitle: Task<Void, Never>?
  private var titlesSaving = 0

  func titleSaved() async { await savingTitle?.value }

  func commitTitle() {
    let title = (textView.titleField.text ?? "").split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
    guard let note, !title.isEmpty, title != shownTitle, title != note.title || store.isUntitled(noteID) else { return }
    shownTitle = title
    let before = savingTitle
    titlesSaving += 1
    savingTitle = Task {
      defer { titlesSaving -= 1 }
      await before?.value
      do {
        try await store.rename(noteID, to: title)
      } catch {
        app.show(error)
      }
      if !state.isEditingTitle { showTitle(self.note) }
    }
  }

  // MARK: Text in, text out

  private func units() -> [UInt16] {
    let storage = textView.textStorage
    var units = [UInt16](repeating: 0, count: storage.length)
    if !units.isEmpty { storage.mutableString.getCharacters(&units, range: NSRange(location: 0, length: units.count)) }
    return units
  }

  private func show(_ text: String) {
    textView.textStorage.setAttributedString(NSAttributedString(string: text, attributes: styler.plain))
    textView.typingAttributes = styler.plain
    markdown = MarkdownText(units: units())
    items = markdown.blocks.map { _ in nil }
    edited = nil
    agreed = text
  }

  /// Read the text again and restyle the lines that aren't what they were.
  private func textChanged(isTyping: Bool, isFromStore: Bool = false) {
    let old = markdown
    markdown = MarkdownText(units: units())
    let replaced = edited
    edited = nil
    guard isReady else {
      // The first layout makes the blocks' views.
      items = markdown.blocks.map { _ in nil }
      if !isFromStore { write() }
      return
    }
    let (head, tail) = Self.same(old.units, markdown.units)
    deselectBlock()
    var dirty = dirtyLines(old, head: head, tail: tail)
    if let replaced { dirty.insert(integersIn: markdown.lineIndex(at: replaced.lowerBound)...markdown.lineIndex(at: replaced.upperBound)) }
    // Marks that were out may be on a line the edit didn't touch.
    for mark in reveals.keys {
      let index = old.lineIndex(at: mark.lowerBound)
      for line in [index, index + markdown.lines.count - old.lines.count] where markdown.lines.indices.contains(line) { dirty.insert(line) }
    }
    stopReveals()
    dirty.formUnion(updateItems(old, head: head, tail: tail))
    dirty.formUnion(setReveals(animated: false))
    restyle(dirty)
    updateTyping()
    let isOther = !isFromStore && write()
    updateState()
    textView.setNeedsLayout()
    if isTyping { updateTrigger() }
    // Not in the middle of this change.
    if isOther { Task { storeChanged() } }
  }

  /// How much two texts have in common at the start and at the end.
  private static func same(_ a: [UInt16], _ b: [UInt16]) -> (head: Int, tail: Int) {
    let count = min(a.count, b.count)
    var head = 0
    while head < count, a[head] == b[head] { head += 1 }
    var tail = 0
    while tail < count - head, a[a.count - 1 - tail] == b[b.count - 1 - tail] { tail += 1 }
    return (head, tail)
  }

  private func dirtyLines(_ old: MarkdownText, head: Int, tail: Int) -> IndexSet {
    let (before, after) = (old.lines, markdown.lines)
    func isSame(_ a: MarkdownText.Line, _ b: MarkdownText.Line, shift: Int) -> Bool {
      guard a.range.count == b.range.count, a.range.lowerBound + shift == b.range.lowerBound, a.depth == b.depth, a.quote == b.quote, a.marker.count == b.marker.count,
        a.callout?.type == b.callout?.type, a.callout?.isTitle == b.callout?.isTitle
      else { return false }
      if case .block(let x) = a.kind, case .block(let y) = b.kind {
        let (x, y) = (old.blocks[x], markdown.blocks[y])
        return x.kind == y.kind && x.isClosed == y.isClosed && x.lines.count == y.lines.count && x.range.lowerBound + shift == y.range.lowerBound
      }
      return a.kind == b.kind
    }
    var first = 0
    while first < min(before.count, after.count), after[first].range.upperBound < head, isSame(before[first], after[first], shift: 0) { first += 1 }
    var last = after.count - 1
    let shift = markdown.units.count - old.units.count
    let untouched = markdown.units.count - tail
    while last > first, last - after.count + before.count >= first, after[last].range.lowerBound > untouched,
      isSame(before[last - after.count + before.count], after[last], shift: shift)
    { last -= 1 }
    return IndexSet(integersIn: first...max(first, last))
  }

  private func restyle(_ lines: IndexSet) {
    guard isReady, !lines.isEmpty else { return }
    let storage = textView.textStorage
    let length = storage.length
    storage.beginEditing()
    for index in lines where index < markdown.lines.count {
      for run in styler.runs(index, in: markdown, shown: { shown($0) }, room: { room(for: $0) }) where NSMaxRange(run.range) <= length {
        if run.attributes[.font] == nil { storage.addAttributes(run.attributes, range: run.range) } else { storage.setAttributes(run.attributes, range: run.range) }
      }
    }
    storage.endEditing()
    // What's drawn behind the text reaches over the lines next to it.
    let visible = textView.layoutManager.glyphRange(forBoundingRect: visibleText, in: textView.textContainer)
    textView.layoutManager.invalidateDisplay(forGlyphRange: visible)
  }

  private func restyleAll() { restyle(IndexSet(integersIn: 0..<markdown.lines.count)) }

  private var visibleText: CGRect {
    CGRect(origin: textView.contentOffset, size: textView.bounds.size).offsetBy(dx: -textView.textContainerInset.left, dy: -textView.textContainerInset.top)
  }

  /// New text looks like the line it's typed in.
  private func updateTyping() {
    guard !markdown.lines.isEmpty, textView.markedTextRange == nil else { return }
    let line = markdown.lines[markdown.lineIndex(at: min(textView.selectedRange.location, markdown.units.count))]
    var typing = styler.plain
    typing[.font] = styler.font(of: line)
    let at = line.range.lowerBound
    if at < textView.textStorage.length, let style = textView.textStorage.attribute(.paragraphStyle, at: at, effectiveRange: nil) { typing[.paragraphStyle] = style }
    textView.typingAttributes = typing
  }

  // MARK: Look

  func applyPreferences() {
    let preferences = app.preferences
    textView.spellCheckingType = preferences.spellcheck ? .yes : .no
    textView.autocorrectionType = preferences.autocorrect ? .yes : .no
    if styler.display != preferences.markdownDisplay {
      styler.display = preferences.markdownDisplay
      if isReady { widthChanged() }
    }
  }

  func apply(_ look: Look) {
    guard styler.look != look || textView.tintColor != look.uiColor(.accent) else { return }
    styler.look = look
    textView.tintColor = look.uiColor(.accent)
    textView.titleField.tintColor = look.uiColor(.accent)
    textView.indicatorStyle = look.theme.isDark ? .white : .black
    textView.titleField.style(look)
    accessory.update()
    for item in items { item?.restyle() }
    for check in checks.values { check.style(look) }
    if isReady { widthChanged() }
  }

  func setInsets(_ new: UIEdgeInsets) {
    guard new != insets else { return }
    let offset = textView.contentOffset.y + insets.top
    insets = new
    textView.contentInset = new
    textView.verticalScrollIndicatorInsets = new
    // While it opens, the bars come in one after the other: the note stays at
    // its top until someone scrolls it.
    if textView.isTracking || textView.isDecelerating { isScrolled = true }
    if offset <= 0 || !isScrolled { textView.contentOffset.y = -new.top }
    if state.isEditing { keepCaretVisible() } else { state.table?.view?.keepVisible() }
  }

  func keepCaretVisible() {
    guard let end = textView.selectedTextRange?.end else { return }
    let caret = textView.caretRect(for: end).insetBy(dx: 0, dy: -24)
    if caret.minY.isFinite { reveal(caret) }
  }

  /// Brings a place in the text into view.
  func reveal(_ rect: CGRect) {
    let visible = textView.bounds.inset(by: insets)
    var y = textView.contentOffset.y
    if rect.maxY > visible.maxY { y += rect.maxY - visible.maxY } else if rect.minY < visible.minY { y -= visible.minY - rect.minY } else { return }
    isScrolled = true
    textView.setContentOffset(CGPoint(x: 0, y: max(-insets.top, y)), animated: !styler.look.reducesMotion)
  }

  func tableView(_ index: Int) -> TableBlockView? { items.indices.contains(index) ? items[index]?.table : nil }

  private var contentWidth: CGFloat { max(40, textView.bounds.width - 2 * Self.margin) }

  private func placeTitle() {
    let field = textView.titleField
    let height = field.height(for: contentWidth)
    let frame = CGRect(x: Self.margin, y: 8, width: contentWidth, height: height)
    if field.frame != frame { field.frame = frame }
    let inset = UIEdgeInsets(top: frame.maxY + styler.size * 0.7, left: Self.margin, bottom: 120, right: Self.margin)
    if textView.textContainerInset != inset { textView.textContainerInset = inset }
  }

  /// Also the first layout: before it, there is no width to lay blocks out in.
  func widthChanged() {
    textView.titleField.style(styler.look)
    placeTitle()
    isReady = true
    for index in markdown.blocks.indices {
      if !isWidget(markdown.blocks[index]) {
        items[index]?.removeFromSuperview()
        items[index] = nil
      } else if let item = items[index] {
        _ = measure(item)
      } else {
        items[index] = makeItem(index)
      }
    }
    setReveals(animated: false)
    restyleAll()
    updateTyping()
    textView.setNeedsLayout()
  }

  // MARK: Blocks

  private func isWidget(_ block: MarkdownText.Block) -> Bool {
    guard styler.display != .source, block.isClosed else { return false }
    switch block.kind {
    case .code, .frontMatter: return false
    default: return true
    }
  }

  /// The height kept free for a block's view, nil when it's shown as text.
  func room(for block: Int) -> CGFloat? {
    guard items.indices.contains(block), let item = items[block] else { return nil }
    return item.contentHeight + 2 * Self.blockSpace
  }

  private func makeItem(_ index: Int) -> BlockHost {
    let block = markdown.blocks[index]
    let item = BlockHost(controller: self)
    item.show(block, body: markdown[block.body], source: markdown[block.range])
    textView.addSubview(item)
    _ = measure(item)
    return item
  }

  private func measure(_ item: BlockHost) -> Bool {
    let height = item.height(for: contentWidth).rounded(.up)
    defer { item.contentHeight = height }
    return item.contentHeight != height
  }

  /// The blocks after an edit keep the views they had. Returns the lines whose
  /// room changed.
  private func updateItems(_ old: MarkdownText, head: Int, tail: Int) -> IndexSet {
    let (before, after) = (old.blocks, markdown.blocks)
    var next = [BlockHost?](repeating: nil, count: after.count)
    var used = Set<ObjectIdentifier>()
    var changed = IndexSet()
    func take(_ from: Int, _ to: Int) {
      guard let item = items[from], isWidget(after[to]) else { return }
      next[to] = item
      used.insert(ObjectIdentifier(item))
    }
    var first = 0
    while first < min(before.count, after.count), after[first].range.upperBound <= head, before[first].kind == after[first].kind, before[first].lines == after[first].lines {
      take(first, first)
      first += 1
    }
    var last = 0
    while last < min(before.count, after.count) - first {
      let (a, b) = (before.count - 1 - last, after.count - 1 - last)
      guard after[b].range.lowerBound >= markdown.units.count - tail, before[a].kind == after[b].kind, before[a].range.count == after[b].range.count else { break }
      take(a, b)
      last += 1
    }
    let (oldMiddle, newMiddle) = (first..<before.count - last, first..<after.count - last)
    var at = oldMiddle.lowerBound
    for index in newMiddle {
      guard isWidget(after[index]) else { continue }
      if let match = (at..<max(at, oldMiddle.upperBound)).first(where: { items[$0] != nil && BlockHost.isAlike(before[$0].kind, after[index].kind) }) {
        take(match, index)
        at = match + 1
        next[index]?.show(after[index], body: markdown[after[index].body], source: markdown[after[index].range])
      }
    }
    for item in items { if let item, !used.contains(ObjectIdentifier(item)) { item.removeFromSuperview() } }
    items = next
    for index in after.indices where isWidget(after[index]) {
      if let item = items[index] {
        if newMiddle.contains(index), measure(item) { changed.insert(integersIn: after[index].lines) }
      } else {
        items[index] = makeItem(index)
        changed.insert(integersIn: after[index].lines)
      }
    }
    return changed
  }

  func index(of item: BlockHost) -> Int? { items.firstIndex { $0 === item } }

  /// A file a block shows came in, or the note it shows was changed.
  private func refreshItems() {
    guard isReady else { return }
    for item in items { if let item, item.followsStore() { sizeChanged(item, isAnimated: false) } }
  }

  /// A picture came in, a spoiler opened: more or less room.
  func sizeChanged(_ item: BlockHost, isAnimated: Bool = true) {
    guard isReady, let index = index(of: item), measure(item) else { return }
    let change = { [self] in
      restyle(IndexSet(integersIn: markdown.blocks[index].lines))
      textView.layoutIfNeeded()
      placeOverlays()
    }
    if isAnimated, !styler.look.reducesMotion { UIView.animate(springDuration: 0.35, bounce: 0) { change() } } else { change() }
  }

  /// Puts the blocks' views and the checkboxes where the text is.
  func placeOverlays() {
    guard isReady, markdown.units.count == textView.textStorage.length else { return }
    placeTitle()
    if textView.isTracking { isScrolled = true }
    let hidden = textView.contentOffset.y > textView.titleField.frame.maxY - insets.top - 6
    if state.isTitleHidden != hidden { withAnimation(.easeOut(duration: 0.2)) { state.isTitleHidden = hidden } }
    let inset = textView.textContainerInset
    let near = visibleText.insetBy(dx: 0, dy: -textView.bounds.height)
    for (index, item) in items.enumerated() {
      guard let item else { continue }
      let rect = lineRect(markdown.blocks[index].lines.lowerBound)
      let frame = CGRect(x: inset.left, y: inset.top + rect.minY + Self.blockSpace, width: contentWidth, height: item.contentHeight)
      if item.frame != frame { item.frame = frame }
      item.isHidden = !near.intersects(rect)
    }
    placeChecks(inset)
  }

  private func placeChecks(_ inset: UIEdgeInsets) {
    var seen = Set<Int>()
    if styler.display != .source {
      let layout = textView.layoutManager
      let glyphs = layout.glyphRange(forBoundingRect: visibleText.insetBy(dx: 0, dy: -200), in: textView.textContainer)
      for index in lines(in: glyphs) {
        guard case .task(let isDone) = markdown.lines[index].kind else { continue }
        seen.insert(index)
        let check: CheckButton
        if let existing = checks[index] {
          check = existing
        } else {
          check = CheckButton()
          check.style(styler.look)
          check.pressed = { [weak self, weak check] in if let check { self?.toggleTask(check) } }
          textView.addSubview(check)
          checks[index] = check
        }
        check.line = index
        check.set(isDone, size: styler.size, isAnimated: index == toggledLine)
        let line = markdown.lines[index]
        let quote = CGFloat(line.quote) * 16
        let center = CGPoint(
          x: inset.left + quote + styler.gutter * (CGFloat(line.depth) * 0.8) + styler.size * 0.62,
          y: inset.top + baseline(index) - styler.body.capHeight / 2)
        let side = max(34, styler.body.lineHeight + 8)
        let frame = CGRect(x: center.x - side / 2, y: center.y - side / 2, width: side, height: side)
        if check.frame != frame { check.frame = frame }
      }
    }
    for (index, check) in checks where !seen.contains(index) {
      check.removeFromSuperview()
      checks[index] = nil
    }
    toggledLine = nil
  }

  private func toggleTask(_ check: CheckButton) {
    guard let change = MarkdownEditing(markdown, selection: selection).toggleTask(line: check.line) else { return }
    if app.preferences.haptics { UIImpactFeedbackGenerator(style: .light, view: check).impactOccurred() }
    toggledLine = check.line
    apply(change, keepsScroll: true)
  }

  // MARK: Marks near the caret

  private func shown(_ mark: Range<Int>) -> CGFloat {
    switch styler.display {
    case .source: 1
    case .hidden: 0
    case .nearCaret: reveals[mark]?.value ?? 0
    }
  }

  /// The marks that should be out where the caret is now.
  private var wanted: Set<Range<Int>> {
    guard styler.display == .nearCaret, state.isEditing, !markdown.lines.isEmpty else { return [] }
    let selection = selection
    let index = markdown.lineIndex(at: selection.lowerBound)
    guard selection.upperBound <= markdown.lines[index].range.upperBound else { return [] }
    return Set(styler.marks(index, in: markdown).filter { $0.near.lowerBound <= selection.upperBound && $0.near.upperBound >= selection.lowerBound }.map(\.range))
  }

  /// Returns the lines to style again; when animated, the frames do that.
  @discardableResult
  private func setReveals(animated: Bool) -> IndexSet {
    let wanted = wanted
    let isAnimated = animated && !styler.look.reducesMotion
    let now = CACurrentMediaTime()
    var touched = IndexSet()
    for mark in Set(reveals.keys).union(wanted) {
      let target: CGFloat = wanted.contains(mark) ? 1 : 0
      let current = reveals[mark]
      if current?.to ?? 0 == target { continue }
      touched.insert(markdown.lineIndex(at: mark.lowerBound))
      if isAnimated {
        reveals[mark] = Reveal(from: current?.value ?? 0, to: target, start: now, value: current?.value ?? 0)
      } else {
        reveals[mark] = target == 1 ? Reveal(from: 1, to: 1, start: now, value: 1) : nil
      }
    }
    if touched.isEmpty || !isAnimated { return touched }
    startReveals()
    return []
  }

  private func startReveals() {
    guard link == nil else { return }
    let link = CADisplayLink(target: self, selector: #selector(stepReveals))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  private func stopReveals() {
    link?.invalidate()
    link = nil
    reveals = [:]
  }

  @objc private func stepReveals(_ link: CADisplayLink) {
    var touched = IndexSet()
    var isRunning = false
    for (mark, reveal) in reveals where reveal.value != reveal.to {
      let time = min(1, max(0, (link.targetTimestamp - reveal.start) / Self.revealTime))
      let eased = 1 - pow(1 - time, 3)
      let value = time >= 1 ? reveal.to : reveal.from + (reveal.to - reveal.from) * eased
      touched.insert(markdown.lineIndex(at: mark.lowerBound))
      if value == 0, reveal.to == 0 { reveals[mark] = nil } else { reveals[mark]?.value = value }
      if time < 1 { isRunning = true }
    }
    restyle(touched)
    textView.setNeedsLayout()
    if !isRunning {
      link.invalidate()
      self.link = nil
    }
  }

  // MARK: Changing the text

  var selection: Range<Int> {
    let range = textView.selectedRange
    let count = markdown.units.count
    return min(count, range.location)..<min(count, NSMaxRange(range))
  }

  var editing: MarkdownEditing { MarkdownEditing(markdown, selection: selection) }

  private func textRange(_ range: Range<Int>) -> UITextRange? {
    guard let from = textView.position(from: textView.beginningOfDocument, offset: range.lowerBound), let to = textView.position(from: from, offset: range.count) else { return nil }
    return textView.textRange(from: from, to: to)
  }

  /// A change as if it were typed: undo takes it back.
  func apply(_ change: EditorChange, isTyping: Bool = false, keepsScroll: Bool = false) {
    guard let range = textRange(change.range) else { return }
    let offset = textView.contentOffset
    isApplying = true
    textView.replace(range, withText: change.text)
    isApplying = false
    textChanged(isTyping: isTyping)
    let length = textView.textStorage.length
    let from = min(change.selection.lowerBound, length)
    textView.selectedRange = NSRange(location: from, length: min(change.selection.count, length - from))
    selectionChanged(isAnimated: false)
    if keepsScroll { textView.contentOffset = offset } else if state.isEditing { keepCaretVisible() }
  }

  /// Other text for a block, from its view or its sheet.
  func replaceBlock(_ item: BlockHost, with text: String) {
    guard let index = index(of: item) else { return }
    replaceBlock(index, with: text)
  }

  func replaceBlock(_ index: Int, with text: String) {
    guard markdown.blocks.indices.contains(index) else { return }
    let range = markdown.blocks[index].range
    guard markdown[range] != text else { return }
    var caret = selection
    if caret.lowerBound >= range.upperBound {
      let grown = text.utf16.count - range.count
      caret = caret.lowerBound + grown..<caret.upperBound + grown
    }
    apply(EditorChange(range: range, text: text, selection: caret), keepsScroll: true)
  }

  func deleteBlock(_ item: BlockHost) {
    guard let index = index(of: item) else { return }
    let block = markdown.blocks[index]
    // With its line break; the last line of a note stays.
    let end = min(block.range.upperBound + 1, markdown.units.count)
    let start = end == block.range.upperBound && block.range.lowerBound > 0 ? block.range.lowerBound - 1 : block.range.lowerBound
    apply(EditorChange(range: start..<end, text: "", selection: start..<start), keepsScroll: true)
  }

  func addLine(beside item: BlockHost, isAbove: Bool) {
    guard let index = index(of: item) else { return }
    let range = markdown.blocks[index].range
    let at = isAbove ? range.lowerBound : range.upperBound
    let caret = isAbove ? at : at + 1
    textView.becomeFirstResponder()
    apply(EditorChange(range: at..<at, text: "\n", selection: caret..<caret))
  }

  private func deselectBlock() {
    selectedBlock?.isSelected = false
    selectedBlock = nil
  }

  // MARK: Selection

  private func selectionChanged(isAnimated: Bool) {
    guard markdown.units.count == textView.textStorage.length, !isSelecting else { return }
    if let better = snapped(textView.selectedRange) {
      isSelecting = true
      textView.selectedRange = better
      isSelecting = false
    }
    if textView.selectedRange != lastSelection { deselectBlock() }
    lastSelection = textView.selectedRange
    restyle(setReveals(animated: isAnimated))
    updateTyping()
    updateState()
  }

  /// A caret in front of a list item's text or inside a block's source goes to
  /// the next place where text can be typed.
  private func snapped(_ range: NSRange) -> NSRange? {
    guard range.length == 0, styler.display != .source, !markdown.lines.isEmpty else { return nil }
    let at = min(range.location, markdown.units.count)
    let isUp = at < lastSelection.location
    var index = markdown.lineIndex(at: at)
    if case .block(let block) = markdown.lines[index].kind, room(for: block) != nil {
      func isBlock(_ line: Int) -> Bool { if case .block(let block) = markdown.lines[line].kind { room(for: block) != nil } else { false } }
      var up = index
      while up >= 0, isBlock(up) { up -= 1 }
      var down = index
      while down < markdown.lines.count, isBlock(down) { down += 1 }
      if isUp, up >= 0 { return NSRange(location: markdown.lines[up].range.upperBound, length: 0) }
      if down < markdown.lines.count {
        index = down
        return NSRange(location: max(markdown.lines[down].range.lowerBound, markdown.lines[down].isListItem ? markdown.lines[down].marker.upperBound : 0), length: 0)
      }
      return up >= 0 ? NSRange(location: markdown.lines[up].range.upperBound, length: 0) : nil
    }
    let line = markdown.lines[index]
    let start = line.isListItem ? line.marker.upperBound : line.quoteMarker.upperBound
    guard at < start else { return nil }
    if isUp, lastSelection.location == start, index > 0 { return NSRange(location: markdown.lines[index - 1].range.upperBound, length: 0) }
    return NSRange(location: start, length: 0)
  }

  /// A note that ends in a block gets a line to go on writing on.
  private func ensureLastLine() {
    guard let last = markdown.lines.last, case .block(let block) = last.kind, room(for: block) != nil, styler.display != .source else { return }
    let end = markdown.units.count
    apply(EditorChange(range: end..<end, text: "\n", selection: end + 1..<end + 1))
  }

  private func updateState() {
    guard !markdown.lines.isEmpty else { return }
    let editing = editing
    let wraps = Set([MarkdownEditing.Wrap.bold, .italic, .strikethrough, .highlight, .code].filter { editing.isWrapped(in: $0) }.map(\.rawValue))
    let line = markdown.lines[markdown.lineIndex(at: selection.lowerBound)]
    if state.wraps != wraps { state.wraps = wraps }
    if state.headingLevel != editing.headingLevel { state.headingLevel = editing.headingLevel }
    if state.line != line.kind { state.line = line.kind }
    if state.isQuote != (line.quote > 0) { state.isQuote = line.quote > 0 }
    let (canUndo, canRedo) = (textView.undoManager?.canUndo ?? false, textView.undoManager?.canRedo ?? false)
    if state.canUndo != canUndo { state.canUndo = canUndo }
    if state.canRedo != canRedo { state.canRedo = canRedo }
  }

  private func updateTrigger() {
    let trigger = state.isEditing && styler.display != .source ? editing.trigger(blockTrigger: app.preferences.blockTrigger) : nil
    if state.trigger != trigger { withAnimation(.snappy(duration: 0.2)) { state.trigger = trigger } }
  }

  // MARK: Links

  private func linkTarget(at point: CGPoint) -> LinkTarget? {
    guard styler.display != .source, markdown.units.count == textView.textStorage.length, markdown.units.count > 0 else { return nil }
    let place = CGPoint(x: point.x - textView.textContainerInset.left, y: point.y - textView.textContainerInset.top)
    let layout = textView.layoutManager
    let glyph = layout.glyphIndex(for: place, in: textView.textContainer)
    let box = layout.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: textView.textContainer).insetBy(dx: -4, dy: -3)
    guard box.contains(place) else { return nil }
    let at = layout.characterIndexForGlyph(at: glyph)
    let line = markdown.lines[markdown.lineIndex(at: at)]
    guard let span = markdown.spans(in: line).last(where: { $0.content.contains(at) && LinkTarget($0.kind) != nil }) else { return nil }
    // Being edited: the tap puts the caret in it.
    if state.isEditing, span.markers.contains(where: { shown($0) > 0 }) { return nil }
    return LinkTarget(span.kind)
  }

  @objc private func tappedLink(_ tap: UITapGestureRecognizer) {
    guard tap.state == .ended, let target = linkTarget(at: tap.location(in: textView)) else { return }
    textView.endEditing(true)
    app.open(target, from: note)
  }

  /// Whether the text may have this gesture.
  func mayBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    if recognizer is UIPanGestureRecognizer { return true }
    let point = recognizer.location(in: textView)
    if recognizer === linkTap { return linkTarget(at: point) != nil }
    let isOnBlock = items.contains { $0.map { !$0.isHidden && $0.frame.contains(point) } ?? false }
    if isOnBlock || checks.values.contains(where: { $0.frame.contains(point) }) || textView.titleField.frame.contains(point) { return false }
    if recognizer is UITapGestureRecognizer, linkTarget(at: point) != nil { return false }
    return true
  }

  func scroll(to offset: Int) {
    let index = markdown.lineIndex(at: offset)
    let y = textView.textContainerInset.top + lineRect(index).minY - insets.top - 12
    let lowest = max(-insets.top, textView.contentSize.height + insets.bottom - textView.bounds.height)
    isScrolled = true
    textView.setContentOffset(CGPoint(x: 0, y: min(lowest, max(-insets.top, y))), animated: !styler.look.reducesMotion)
  }
}

// MARK: - The text view's events

extension EditorController: NSTextStorageDelegate {
  nonisolated func textStorage(_ storage: NSTextStorage, didProcessEditing mask: NSTextStorage.EditActions, range: NSRange, changeInLength change: Int) {
    guard mask.contains(.editedCharacters) else { return }
    MainActor.assumeIsolated { replaced(range.location..<NSMaxRange(range), growing: change) }
  }

  private func replaced(_ range: Range<Int>, growing change: Int) {
    guard let before = edited else {
      edited = range
      return
    }
    func moved(_ at: Int) -> Int { at >= range.upperBound - change ? at + change : min(at, range.upperBound) }
    edited = min(range.lowerBound, moved(before.lowerBound))..<max(range.upperBound, moved(before.upperBound))
  }
}

extension EditorController: UITextViewDelegate, UIGestureRecognizerDelegate {
  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { false }

  func textViewDidBeginEditing(_ textView: UITextView) {
    if textView === self.textView {
      state.isEditing = true
      deselectBlock()
      ensureLastLine()
      selectionChanged(isAnimated: true)
    } else {
      state.isEditingTitle = true
    }
  }

  func textViewDidEndEditing(_ textView: UITextView) {
    if textView === self.textView {
      state.isEditing = false
      state.trigger = nil
      // The end of what an input method was composing.
      if textView.markedTextRange == nil, !identical(currentText, agreed) { textChanged(isTyping: false) }
      deselectBlock()
      restyle(setReveals(animated: true))
    } else {
      state.isEditingTitle = false
      commitTitle()
      // Left as it was, or empty: the note may have another title by now.
      if titlesSaving == 0, let note { showTitle(note) }
    }
  }

  func textViewDidChange(_ textView: UITextView) {
    guard textView === self.textView else {
      self.textView.titleField.updatePlaceholder()
      state.title = self.textView.titleField.text ?? ""
      placeTitle()
      return
    }
    guard !isApplying, textView.markedTextRange == nil else { return }
    textChanged(isTyping: true)
    selectionChanged(isAnimated: false)
  }

  func textViewDidChangeSelection(_ textView: UITextView) {
    guard textView === self.textView, !isApplying, textView.markedTextRange == nil else { return }
    selectionChanged(isAnimated: true)
    updateTrigger()
  }

  func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    guard textView === self.textView else {
      if text == "\n" {
        _ = self.textView.becomeFirstResponder()
        return false
      }
      return true
    }
    guard textView.markedTextRange == nil, markdown.units.count == textView.textStorage.length, styler.display != .source else { return true }

    if text.isEmpty {
      if let selectedBlock {
        deleteBlock(selectedBlock)
        return false
      }
      if range.length == 1, textView.selectedRange.length == 0, textView.selectedRange.location == range.location + 1 {
        let index = markdown.lineIndex(at: textView.selectedRange.location)
        if index > 0, markdown.lines[index].marker.isEmpty, textView.selectedRange.location == markdown.lines[index].range.lowerBound, case .block(let block) = markdown.lines[index - 1].kind,
          let item = items[block]
        {
          // First the block is picked, then a second press takes it.
          item.isSelected = true
          selectedBlock = item
          return false
        }
        if let change = editing.backspace() {
          apply(change)
          return false
        }
      }
    }

    // Blocks go as a whole or not at all.
    var whole = range.location..<NSMaxRange(range)
    if range.length > 0 {
      for (index, block) in markdown.blocks.enumerated() where room(for: index) != nil && block.range.lowerBound < whole.upperBound && block.range.upperBound > whole.lowerBound {
        whole = min(whole.lowerBound, block.range.lowerBound)..<max(whole.upperBound, block.range.upperBound)
      }
      if whole != range.location..<NSMaxRange(range) {
        let end = whole.lowerBound + text.utf16.count
        apply(EditorChange(range: whole, text: text, selection: end..<end))
        return false
      }
    }

    if text == "\n", let change = editing.newline() {
      apply(change)
      return false
    }
    if text == "\t" {
      apply(editing.indent())
      return false
    }
    if text == " ", range.length == 0 {
      let line = markdown.lines[markdown.lineIndex(at: range.location)]
      if case .block = line.kind { return true }
      if let tag = SymbolTags.tag(markdown.units, in: line.range, endingAt: range.location) {
        let end = tag.range.lowerBound + tag.symbol.utf16.count + 1
        apply(EditorChange(range: tag.range, text: tag.symbol + " ", selection: end..<end), isTyping: true)
        return false
      }
    }
    return true
  }

  func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
    guard textView === self.textView, range.length > 0, styler.display != .source else { return nil }
    func action(_ action: Preferences.FormatAction) -> UIAction {
      UIAction(title: action.label, image: UIImage(systemName: action.icon)) { [weak self] _ in self?.perform(action) }
    }
    let format = UIMenu(title: "Format", image: UIImage(systemName: "textformat"), children: [Preferences.FormatAction.bold, .italic, .strikethrough, .highlight, .code].map(action))
    return UIMenu(children: [format, action(.link), action(.noteLink)] + suggestedActions)
  }
}

/// A task's round box.
final class CheckButton: UIButton {
  var line = 0
  var pressed: (() -> Void)?
  private var isDone: Bool?
  private var size: CGFloat = 0
  private var look = Look.standard

  init() {
    super.init(frame: .zero)
    addAction(UIAction { [weak self] _ in self?.pressed?() }, for: .touchUpInside)
    accessibilityTraits = .button
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func style(_ look: Look) {
    self.look = look
    if let isDone { draw(isDone, isAnimated: false) }
  }

  func set(_ isDone: Bool, size: CGFloat, isAnimated: Bool) {
    guard isDone != self.isDone || size != self.size else { return }
    self.isDone = isDone
    self.size = size
    draw(isDone, isAnimated: isAnimated)
  }

  private func draw(_ isDone: Bool, isAnimated: Bool) {
    let configuration = UIImage.SymbolConfiguration(pointSize: size * 1.22, weight: isDone ? .medium : .light)
    let image = UIImage(systemName: isDone ? "checkmark.circle.fill" : "circle", withConfiguration: configuration)
    tintColor = isDone ? look.uiColor(.accent) : look.uiColor(.muted)
    if isAnimated, let imageView, let image, !look.reducesMotion {
      imageView.setSymbolImage(image, contentTransition: .replace)
    }
    setImage(image, for: .normal)
    accessibilityLabel = isDone ? "Done" : "Not done"
  }
}
