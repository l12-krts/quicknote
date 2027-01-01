import QuicknoteKit
import SwiftUI
import UIKit

/// A table: every cell in its place, formulas worked out, and one cell at a time
/// open for writing.
final class TableBlockView: UIView {
  private weak var host: BlockHost?
  private weak var controller: EditorController?
  private var look: Look
  private(set) var table: MarkdownTable
  private let scroll = UIScrollView()
  private let grid = TableGrid()
  private let field = CellField()
  private var width: CGFloat = 0
  private(set) var session: TableSession?
  private var committing: Task<Void, Never>?
  private var isChanging = false

  init(host: BlockHost, controller: EditorController, source: String, look: Look) {
    (self.host, self.controller, self.look) = (host, controller, look)
    table = MarkdownTable(markdown: source)
    super.init(frame: .zero)
    scroll.showsHorizontalScrollIndicator = false
    scroll.alwaysBounceHorizontal = false
    scroll.clipsToBounds = false
    scroll.contentInsetAdjustmentBehavior = .never
    addSubview(scroll)
    scroll.addSubview(grid)
    grid.backgroundColor = .clear
    field.delegate = self
    field.isHidden = true
    grid.addSubview(field)
    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
    tap.delegate = self
    grid.addGestureRecognizer(tap)
    clipsToBounds = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ source: String, look: Look) {
    self.look = look
    let new = MarkdownTable(markdown: source)
    // What was just written here comes back without the space at a cell's end,
    // which may be the one before the next word.
    if new != table, !isChanging {
      let mine = committing == nil ? nil : session?.cell
      table = new
      if let mine, mine.row < new.rowCount, mine.column < new.columnCount { table[mine] = field.text }
      if let cell = session?.cell {
        // Changed by a sync while a cell is open.
        if cell.row < new.rowCount, cell.column < new.columnCount { if field.text != table[cell] { field.text = table[cell] } } else { leaveCell() }
      }
    }
    arrange()
  }

  // MARK: Layout

  func height(for width: CGFloat) -> CGFloat {
    if width != self.width || grid.layout == nil {
      self.width = width
      arrange()
    }
    return grid.layout?.size.height ?? 44
  }

  private func arrange() {
    guard width > 0 else { return }
    let layout = TableLayout(table: table, look: look, width: width, editing: session?.cell, editedText: field.text)
    grid.layout = layout
    grid.look = look
    grid.session = session
    grid.frame = CGRect(origin: .zero, size: layout.size)
    grid.setNeedsDisplay()
    grid.updateAccessibility(table)
    scroll.frame = CGRect(x: 0, y: 0, width: width, height: layout.size.height)
    scroll.contentSize = layout.size
    placeField()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.width > 0, bounds.width != width {
      width = bounds.width
      arrange()
    }
  }

  private func placeField() {
    guard let cell = session?.cell, let frame = grid.layout?.frame(cell) else { return }
    field.frame = frame.insetBy(dx: TableLayout.padding.width, dy: TableLayout.padding.height)
  }

  func cell(at point: CGPoint) -> CellPosition? { grid.layout?.cell(at: convert(point, to: grid)) }

  // MARK: Editing

  func begin(_ cell: CellPosition, selectsAll: Bool = false) {
    guard cell.row < table.rowCount, cell.column < table.columnCount, let controller else { return }
    if session == nil {
      session = TableSession(cell: cell, view: self)
      field.isHidden = false
    } else {
      session?.cell = cell
    }
    field.text = table[cell]
    field.style(look, isHeader: cell.row == 0)
    field.textAlignment = TableLayout.alignment(table, cell.column)
    field.inputAccessoryView = controller.accessory
    controller.state.table = session
    arrange()
    updateSession()
    if !field.isFirstResponder { field.becomeFirstResponder() }
    if selectsAll { field.selectAll(nil) } else { field.selectedRange = NSRange(location: field.text.utf16.count, length: 0) }
    showCell()
  }

  func keepVisible() { showCell() }

  private func showCell() {
    guard let cell = session?.cell, let frame = grid.layout?.frame(cell), let controller else { return }
    scroll.scrollRectToVisible(frame.insetBy(dx: -24, dy: 0), animated: true)
    let place = grid.convert(frame, to: controller.textView).insetBy(dx: 0, dy: -20)
    controller.reveal(place)
  }

  func endEditing() {
    if field.isFirstResponder { field.resignFirstResponder() } else { finish() }
  }

  /// The row or column being written in is gone: there's nothing to write back,
  /// and the note is just being read.
  private func leaveCell() {
    committing?.cancel()
    committing = nil
    session = nil
    field.isHidden = true
    if controller?.state.table?.view === self { controller?.state.table = nil }
    if field.isFirstResponder { field.resignFirstResponder() }
  }

  private func finish() {
    guard session != nil else { return }
    commit()
    session = nil
    field.isHidden = true
    if controller?.state.table?.view === self { controller?.state.table = nil }
    arrange()
    resized()
  }

  /// Writes the table into the note.
  func commit() {
    committing?.cancel()
    committing = nil
    guard let host, let controller, !isChanging else { return }
    isChanging = true
    controller.replaceBlock(host, with: table.markdown)
    isChanging = false
  }

  private func commitSoon() {
    committing?.cancel()
    committing = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(500))
      if !Task.isCancelled { self?.commit() }
    }
  }

  private func resized() {
    if let host { controller?.sizeChanged(host, isAnimated: false) }
  }

  private func updateSession() {
    guard let session else { return }
    let text = field.text ?? ""
    let caret = field.selectedRange.location
    session.text = text
    session.rows = table.rowCount
    session.columns = table.columnCount
    session.completion = TableEvaluator.isFormula(text) ? FormulaEditing.completion(text, caret: caret) : nil
    session.signature = TableEvaluator.isFormula(text) ? FormulaEditing.signature(text, caret: caret) : nil
  }

  private func changed() {
    guard let cell = session?.cell else { return }
    table[cell] = field.text
    updateSession()
    let height = grid.layout?.size.height
    arrange()
    if grid.layout?.size.height != height { resized() }
    commitSoon()
  }

  // MARK: The bar's buttons

  func insert(_ text: String, replacing range: Range<Int>? = nil, caretBack: Int = 0) {
    let whole = field.text as NSString
    let place = range.map { NSRange($0) } ?? field.selectedRange
    field.text = whole.replacingCharacters(in: place, with: text)
    field.selectedRange = NSRange(location: place.location + text.utf16.count - caretBack, length: 0)
    changed()
  }

  func startFormula() {
    if !TableEvaluator.isFormula(field.text) {
      field.text = "="
      field.selectedRange = NSRange(location: 1, length: 0)
      changed()
    }
  }

  func choose(_ function: FormulaFunction) {
    guard let range = session?.completion?.range else { return }
    insert("\(function.name)()", replacing: range, caretBack: 1)
  }

  func move(rows: Int = 0, columns: Int = 0) {
    guard let cell = session?.cell else { return }
    var next = CellPosition(row: cell.row + rows, column: cell.column + columns)
    if next.column >= table.columnCount { next = CellPosition(row: next.row + 1, column: 0) }
    if next.column < 0 { next = CellPosition(row: next.row - 1, column: table.columnCount - 1) }
    guard next.row >= 0 else { return }
    if next.row >= table.rowCount { change { $0.insertRow(at: $0.rowCount) } }
    begin(next)
  }

  /// A change to the table's rows or columns.
  func change(moving cell: CellPosition? = nil, _ change: (inout MarkdownTable) -> Void) {
    change(&table)
    if var open = cell ?? session?.cell, session != nil {
      open.row = min(open.row, table.rowCount - 1)
      open.column = min(open.column, table.columnCount - 1)
      session?.cell = open
      field.text = table[open]
      field.style(look, isHeader: open.row == 0)
      updateSession()
    }
    arrange()
    commit()
    resized()
  }

  func menu(for cell: CellPosition) -> [UIMenuElement] {
    let row = UIMenu(title: "Row", image: UIImage(systemName: "rectangle.split.1x2"), children: rowActions(cell).map { item in menuAction(item.title, item.icon, item.attributes, item.run) })
    let column = UIMenu(title: "Column", image: UIImage(systemName: "rectangle.split.2x1"), children: columnActions(cell).map { item in menuAction(item.title, item.icon, item.attributes, item.run) })
    return [row, column]
  }

  struct TableAction: Identifiable {
    var title: String
    var icon: String
    var attributes: UIMenuElement.Attributes = []
    var run: () -> Void
    var id: String { title }
  }

  func rowActions(_ cell: CellPosition) -> [TableAction] {
    [
      TableAction(title: "Insert row above", icon: "arrow.up", attributes: cell.row == 0 ? .disabled : []) { [weak self] in
        self?.change(moving: CellPosition(row: cell.row + 1, column: cell.column)) { $0.insertRow(at: cell.row) }
      },
      TableAction(title: "Insert row below", icon: "arrow.down") { [weak self] in self?.change { $0.insertRow(at: cell.row + 1) } },
      TableAction(title: "Delete row", icon: "trash", attributes: table.rowCount <= 1 || cell.row == 0 ? [.destructive, .disabled] : .destructive) { [weak self] in
        self?.change { $0.deleteRow(at: cell.row) }
      },
    ]
  }

  func columnActions(_ cell: CellPosition) -> [TableAction] {
    [
      TableAction(title: "Insert column left", icon: "arrow.left") { [weak self] in
        self?.change(moving: CellPosition(row: cell.row, column: cell.column + 1)) { $0.insertColumn(at: cell.column) }
      },
      TableAction(title: "Insert column right", icon: "arrow.right") { [weak self] in self?.change { $0.insertColumn(at: cell.column + 1) } },
      TableAction(title: "Align left", icon: "text.alignleft") { [weak self] in self?.change { $0.align(column: cell.column, .leading) } },
      TableAction(title: "Align center", icon: "text.aligncenter") { [weak self] in self?.change { $0.align(column: cell.column, .center) } },
      TableAction(title: "Align right", icon: "text.alignright") { [weak self] in self?.change { $0.align(column: cell.column, .trailing) } },
      TableAction(title: "Sort ascending", icon: "arrow.up.arrow.down") { [weak self] in self?.change { $0.sort(byColumn: cell.column) } },
      TableAction(title: "Sort descending", icon: "arrow.up.arrow.down") { [weak self] in self?.change { $0.sort(byColumn: cell.column, descending: true) } },
      TableAction(title: "Delete column", icon: "trash", attributes: table.columnCount <= 1 ? [.destructive, .disabled] : .destructive) { [weak self] in
        self?.change { $0.deleteColumn(at: cell.column) }
      },
    ]
  }

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    guard let cell = grid.layout?.cell(at: tap.location(in: grid)) else { return }
    if let session, session.cell != cell, TableEvaluator.isFormula(field.text), takesReference {
      // Pointing at a cell while writing a formula puts it in.
      insert(cell.name)
      return
    }
    begin(cell)
  }

  /// Whether a cell's name can stand at the caret.
  private var takesReference: Bool {
    let before = (field.text as NSString).substring(to: field.selectedRange.location)
    guard let last = before.last(where: { !$0.isWhitespace }) else { return false }
    return "=(,;:+-*/^&<>".contains(last)
  }
}

extension TableBlockView: UITextViewDelegate, UIGestureRecognizerDelegate {
  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    !(touch.view?.isDescendant(of: field) ?? false)
  }

  func textViewDidChange(_ textView: UITextView) { changed() }

  func textViewDidChangeSelection(_ textView: UITextView) {
    if session != nil { updateSession() }
  }

  func textViewDidEndEditing(_ textView: UITextView) { finish() }

  func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    if text == "\n" {
      move(rows: 1)
      return false
    }
    if text == "\t" {
      move(columns: 1)
      return false
    }
    if let grid = FormulaEditing.pastedGrid(text), let cell = session?.cell {
      change { $0.paste(grid, at: cell) }
      return false
    }
    return true
  }
}

/// Where a cell is written.
private final class CellField: UITextView {
  init() {
    super.init(frame: .zero, textContainer: nil)
    isScrollEnabled = false
    contentInsetAdjustmentBehavior = .never
    backgroundColor = .clear
    textContainerInset = .zero
    textContainer.lineFragmentPadding = 0
    smartDashesType = .no
    smartQuotesType = .no
    autocapitalizationType = .none
    accessibilityIdentifier = "cell-field"
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func style(_ look: Look, isHeader: Bool) {
    font = look.noteFont(TableLayout.size(look), weight: isHeader ? .semibold : .regular)
    textColor = look.uiColor(.text)
    tintColor = look.uiColor(.accent)
  }
}

/// How wide and high the cells are, and their texts.
struct TableLayout {
  static let padding = CGSize(width: 11, height: 9)
  static let widest: CGFloat = 240

  var texts: [[NSAttributedString]]
  var columns: [CGFloat]
  var rows: [CGFloat]
  let size: CGSize

  static func alignment(_ table: MarkdownTable, _ column: Int) -> NSTextAlignment {
    guard table.alignments.indices.contains(column) else { return .left }
    return switch table.alignments[column] {
    case .center: .center
    case .trailing: .right
    default: .left
    }
  }

  static func size(_ look: Look) -> CGFloat { (look.textSize * 0.95).rounded() }

  init(table: MarkdownTable, look: Look, width: CGFloat, editing: CellPosition?, editedText: String?) {
    let values = TableEvaluator(rows: table.rows)
    let size = Self.size(look)
    let danger = look.uiColor(.danger)
    let texts = (0..<table.rowCount).map { row in
      (0..<table.columnCount).map { column in
        let cell = CellPosition(row: row, column: column)
        let alignment = Self.alignment(table, column)
        // The open cell shows what's written, not what it comes to.
        if cell == editing { return NSAttributedString(string: editedText ?? "", attributes: [.font: look.noteFont(size, weight: row == 0 ? .semibold : .regular)]) }
        let text = InlineText.attributed(values.shown(cell), look: look, size: size, weight: row == 0 ? .semibold : .regular, alignment: alignment)
        guard values.error(cell) != nil else { return text }
        let red = NSMutableAttributedString(attributedString: text)
        red.addAttribute(.foregroundColor, value: danger, range: NSRange(location: 0, length: red.length))
        return red
      }
    }
    func measure(_ text: NSAttributedString, _ width: CGFloat) -> CGSize {
      if text.length == 0 { return .zero }
      return text.boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil).size
    }
    let side = 2 * Self.padding.width
    var columns = (0..<table.columnCount).map { column in
      let natural = texts.map { measure($0[column], .greatestFiniteMagnitude).width.rounded(.up) + 1 }.max() ?? 0
      return max(56, min(Self.widest, natural) + side)
    }
    let total = columns.reduce(0, +)
    let share = width / CGFloat(max(1, columns.count))
    if columns.allSatisfy({ $0 <= share }) {
      columns = columns.map { _ in share }
    } else if total < width {
      let extra = (width - total) / CGFloat(columns.count)
      columns = columns.map { $0 + extra }
    }
    let line = look.noteFont(size).lineHeight
    rows = texts.map { row in
      let tallest = zip(row, columns).map { measure($0, $1 - side).height.rounded(.up) }.max() ?? 0
      return max(line, tallest) + 2 * Self.padding.height
    }
    self.texts = texts
    self.columns = columns
    self.size = CGSize(width: columns.reduce(0, +), height: rows.reduce(0, +))
  }

  func frame(_ cell: CellPosition) -> CGRect? {
    guard rows.indices.contains(cell.row), columns.indices.contains(cell.column) else { return nil }
    return CGRect(x: columns[..<cell.column].reduce(0, +), y: rows[..<cell.row].reduce(0, +), width: columns[cell.column], height: rows[cell.row])
  }

  func cell(at point: CGPoint) -> CellPosition? {
    guard point.x >= 0, point.y >= 0, point.x < size.width, point.y < size.height else { return nil }
    var (x, y): (CGFloat, CGFloat) = (0, 0)
    let column = columns.firstIndex { x += $0; return point.x < x }
    let row = rows.firstIndex { y += $0; return point.y < y }
    guard let row, let column else { return nil }
    return CellPosition(row: row, column: column)
  }
}

private final class TableGrid: UIView {
  var layout: TableLayout?
  var look = Look.standard
  weak var session: TableSession?

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentMode = .redraw
    isOpaque = false
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ rect: CGRect) {
    guard let layout else { return }
    let whole = CGRect(origin: .zero, size: layout.size).insetBy(dx: 0.5, dy: 0.5)
    let shape = UIBezierPath(roundedRect: whole, cornerRadius: min(16, look.corner(10)))
    let context = UIGraphicsGetCurrentContext()
    context?.saveGState()
    shape.addClip()
    UIColor(look.cardColor).setFill()
    if let header = layout.rows.first { UIRectFill(CGRect(x: 0, y: 0, width: layout.size.width, height: header)) }

    // The cells the formula being written names, in its colors.
    if let session, TableEvaluator.isFormula(session.text) {
      for reference in FormulaEditing.references(session.text) {
        let color = UIColor(look.chartColor(reference.color))
        guard let from = layout.frame(CellPosition(row: reference.cells.top, column: reference.cells.left)),
          let to = layout.frame(CellPosition(row: min(reference.cells.bottom, layout.rows.count - 1), column: min(reference.cells.right, layout.columns.count - 1)))
        else { continue }
        color.withAlphaComponent(0.18).setFill()
        UIRectFillUsingBlendMode(from.union(to), .normal)
      }
    }

    let line = look.uiColor(.border)
    line.setFill()
    var y: CGFloat = 0
    for height in layout.rows.dropLast() {
      y += height
      UIRectFill(CGRect(x: 0, y: y - 0.5, width: layout.size.width, height: 1))
    }
    var x: CGFloat = 0
    for width in layout.columns.dropLast() {
      x += width
      UIRectFill(CGRect(x: x - 0.5, y: 0, width: 1, height: layout.size.height))
    }
    for (row, texts) in layout.texts.enumerated() {
      for (column, text) in texts.enumerated() {
        let cell = CellPosition(row: row, column: column)
        guard cell != session?.cell, let frame = layout.frame(cell), frame.intersects(rect) else { continue }
        text.draw(with: frame.insetBy(dx: TableLayout.padding.width, dy: TableLayout.padding.height), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
      }
    }
    context?.restoreGState()
    line.setStroke()
    shape.lineWidth = 1
    shape.stroke()
    if let cell = session?.cell, let frame = layout.frame(cell) {
      look.uiColor(.accent).setStroke()
      let border = UIBezierPath(roundedRect: frame.insetBy(dx: 1, dy: 1), cornerRadius: 4)
      border.lineWidth = 2
      border.stroke()
    }
  }

  /// The cells for VoiceOver.
  func updateAccessibility(_ table: MarkdownTable) {
    guard let layout else { return }
    var elements: [Any] = subviews.filter { !$0.isHidden }
    for (row, texts) in layout.texts.enumerated() {
      for (column, text) in texts.enumerated() {
        let cell = CellPosition(row: row, column: column)
        guard cell != session?.cell, let frame = layout.frame(cell) else { continue }
        let element = UIAccessibilityElement(accessibilityContainer: self)
        element.accessibilityLabel = text.length == 0 ? "Empty cell" : text.string
        element.accessibilityHint = cell.name
        element.accessibilityIdentifier = "cell-\(cell.name)"
        element.accessibilityTraits = row == 0 ? .header : .staticText
        element.accessibilityFrameInContainerSpace = frame
        elements.append(element)
      }
    }
    accessibilityElements = elements
  }
}
