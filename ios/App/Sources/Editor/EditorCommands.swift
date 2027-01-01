import QuicknoteKit
import SwiftUI
import UIKit

/// A block of the block menu: what it's called and what it puts in the note.
struct BlockChoice: Identifiable, Hashable {
  enum Kind: Hashable {
    case heading(Int)
    case bullet, ordered, task, quote, callout, code, table, math, divider, link, wikiLink, file, embed, pie, graph, spoiler
  }

  var kind: Kind
  var label: String
  var icon: String
  var words: String
  var id: Kind { kind }

  static let all: [BlockChoice] = [
    BlockChoice(kind: .heading(1), label: "Heading 1", icon: "textformat.size.larger", words: "title h1"),
    BlockChoice(kind: .heading(2), label: "Heading 2", icon: "textformat.size", words: "subtitle h2"),
    BlockChoice(kind: .heading(3), label: "Heading 3", icon: "textformat.size.smaller", words: "h3"),
    BlockChoice(kind: .bullet, label: "Bulleted list", icon: "list.bullet", words: "ul list"),
    BlockChoice(kind: .ordered, label: "Numbered list", icon: "list.number", words: "ol ordered"),
    BlockChoice(kind: .task, label: "Checklist", icon: "checklist", words: "todo task checkbox"),
    BlockChoice(kind: .table, label: "Table", icon: "tablecells", words: "grid spreadsheet formula"),
    BlockChoice(kind: .file, label: "Image or file", icon: "photo", words: "attach attachment photo picture pdf video document"),
    BlockChoice(kind: .callout, label: "Callout", icon: "info.circle", words: "note info warning tip"),
    BlockChoice(kind: .quote, label: "Quote", icon: "text.quote", words: "blockquote"),
    BlockChoice(kind: .code, label: "Code", icon: "chevron.left.forwardslash.chevron.right", words: "snippet pre"),
    BlockChoice(kind: .math, label: "Math", icon: "function", words: "latex tex equation formula"),
    BlockChoice(kind: .pie, label: "Pie chart", icon: "chart.pie", words: "donut data"),
    BlockChoice(kind: .graph, label: "Function graph", icon: "chart.xyaxis.line", words: "plot curve"),
    BlockChoice(kind: .spoiler, label: "Spoiler", icon: "eye.slash", words: "collapse toggle details hidden"),
    BlockChoice(kind: .embed, label: "Web page", icon: "globe", words: "iframe embed website"),
    BlockChoice(kind: .divider, label: "Divider", icon: "minus", words: "separator rule line"),
    BlockChoice(kind: .link, label: "Link", icon: "link", words: "url"),
    BlockChoice(kind: .wikiLink, label: "Link to a note", icon: "doc.text", words: "wiki reference"),
  ]

  /// The ones a query means, names before other words.
  static func matching(_ query: String) -> [BlockChoice] {
    let query = query.lowercased()
    if query.isEmpty { return all }
    func rank(_ choice: BlockChoice) -> Int? {
      let label = choice.label.lowercased()
      if label.hasPrefix(query) { return 0 }
      if label.split(separator: " ").contains(where: { $0.hasPrefix(query) }) { return 1 }
      if choice.words.split(separator: " ").contains(where: { $0.hasPrefix(query) }) { return 2 }
      return nil
    }
    return all.compactMap { choice in rank(choice).map { (choice, $0) } }.sorted { $0.1 < $1.1 }.map(\.0)
  }
}

extension EditorController {
  func perform(_ action: Preferences.FormatAction) {
    switch action {
    case .block:
      // The same menu as typing the character gives.
      focus()
      insertTyped(app.preferences.blockTrigger, needsSpace: true)
    case .heading: apply(editing.setHeading(editing.headingLevel == 0 ? 1 : editing.headingLevel == 3 ? 0 : editing.headingLevel + 1))
    case .bold: apply(editing.toggle(.bold))
    case .italic: apply(editing.toggle(.italic))
    case .strikethrough: apply(editing.toggle(.strikethrough))
    case .highlight: apply(editing.toggle(.highlight))
    case .code: apply(editing.toggle(.code))
    case .checklist: toggle(.task)
    case .bullets: toggle(.bullet)
    case .numbers: toggle(.ordered)
    case .quote: toggle(.quote)
    case .outdent: apply(editing.outdent())
    case .indent: apply(editing.indent())
    case .noteLink:
      focus()
      apply(editing.noteLink(), isTyping: true)
    case .link:
      focus()
      apply(editing.link())
    case .attach: state.attach = .photos
    case .table: insert(.table)
    case .math: insert(.math)
    case .date: apply(editing.insert(AppModel.day()))
    case .undo: undo()
    case .redo: redo()
    case .hideKeyboard: endEditing()
    }
  }

  func undo() {
    textView.undoManager?.undo()
  }

  func redo() {
    textView.undoManager?.redo()
  }

  func focus() {
    if !textView.isFirstResponder { textView.becomeFirstResponder() }
  }

  func endEditing() {
    state.table?.view?.endEditing()
    textView.endEditing(true)
  }

  private func toggle(_ prefix: MarkdownEditing.Prefix) {
    if !state.isEditing {
      // From the bottom bar with the keyboard away: at the note's end.
      let end = markdown.units.count
      textView.selectedRange = NSRange(location: end, length: 0)
      focus()
      if prefix == .task, let last = markdown.lines.last, last.kind != .blank {
        apply(editing.insertBlock("- [ ] "))
        return
      }
    }
    apply(editing.toggle(prefix))
  }

  private func insertTyped(_ text: String, needsSpace: Bool) {
    let at = selection.lowerBound
    let isAtStart = at == 0 || markdown.units[at - 1] == 0x20 || markdown.units[at - 1] == 0x0A || editing.note.lines[markdown.lineIndex(at: at)].marker.upperBound == at
    apply(editing.insert((needsSpace && !isAtStart ? " " : "") + text), isTyping: true)
  }

  // MARK: Suggestions

  func choose(_ suggestion: NoteLinks.Suggestion) {
    guard case .noteLink(_, let range) = state.trigger else { return }
    let text = "[[\(suggestion.link)]]"
    let end = range.lowerBound + text.utf16.count
    apply(EditorChange(range: range, text: text, selection: end..<end))
    clearTrigger()
  }

  /// A link to a note there isn't yet.
  func chooseNew(_ title: String) {
    guard case .noteLink(_, let range) = state.trigger else { return }
    let text = "[[\(title)]]"
    let end = range.lowerBound + text.utf16.count
    apply(EditorChange(range: range, text: text, selection: end..<end))
    clearTrigger()
  }

  func choose(_ block: BlockChoice) {
    if case .block(_, let range) = state.trigger {
      apply(EditorChange(range: range, text: "", selection: range.lowerBound..<range.lowerBound))
    }
    clearTrigger()
    insert(block.kind)
  }

  func clearTrigger() {
    withAnimation(.snappy(duration: 0.2)) { state.trigger = nil }
  }

  // MARK: Blocks

  func insert(_ kind: BlockChoice.Kind) {
    if !state.isEditing {
      let end = markdown.units.count
      textView.selectedRange = NSRange(location: end, length: 0)
    }
    switch kind {
    case .heading(let level): apply(editing.setHeading(level))
    case .bullet: apply(editing.toggle(.bullet))
    case .ordered: apply(editing.toggle(.ordered))
    case .task: apply(editing.toggle(.task))
    case .quote: apply(editing.toggle(.quote))
    case .callout: apply(editing.insertBlock("> [!note] Note\n> ", caret: 17))
    case .code: apply(editing.insertBlock("```\n\n```", caret: 4))
    case .divider: apply(editing.insertBlock("---", caret: 4))
    case .link: apply(editing.link())
    case .wikiLink: apply(editing.noteLink(), isTyping: true)
    case .file: state.attach = .photos
    case .table:
      if let index = insertAndFind("| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |"), let table = tableView(index) { table.begin(CellPosition(row: 0, column: 0), selectsAll: true) }
    case .math: edit(insertAndFind("$$\nx\n$$"), isNew: true)
    case .embed: edit(insertAndFind("```qn-embed\nhttps://\n```"), isNew: true)
    case .pie: edit(insertAndFind("```qn-pie\nFirst: 50\nSecond: 30\nThird: 20\n```"), isNew: true)
    case .graph: edit(insertAndFind("```qn-graph\nsin(x)\n```"), isNew: true)
    case .spoiler: edit(insertAndFind("```qn-spoiler Spoiler\n\n```"), isNew: true)
    }
  }

  /// Puts a block in and says which one it is now.
  private func insertAndFind(_ text: String) -> Int? {
    let change = editing.insertBlock(text)
    apply(EditorChange(range: change.range, text: change.text, selection: min(change.selection.lowerBound + 1, change.range.lowerBound + change.text.utf16.count)..<min(change.selection.lowerBound + 1, change.range.lowerBound + change.text.utf16.count)))
    let start = change.range.lowerBound + (change.text.hasPrefix("\n") ? 1 : 0)
    return markdown.blocks.firstIndex { $0.range.lowerBound == start }
  }

  /// Files that are in the vault now.
  func insertFiles(_ paths: [(name: String, path: String)]) {
    if paths.isEmpty { return }
    let text = paths.map { "![\($0.name.replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: ""))](\(VaultPath.markdownDestination($0.path)))" }
    if !state.isEditing, selection.upperBound == 0 {
      let end = markdown.units.count
      textView.selectedRange = NSRange(location: end, length: 0)
    }
    let change = editing.insertBlock(text.joined(separator: "\n"))
    apply(change)
  }

  func attach(_ files: [(data: Data, name: String)]) {
    app.attempt { [self] in
      var paths: [(name: String, path: String)] = []
      for file in files { paths.append((file.name, try await store.attach(file.data, named: file.name))) }
      insertFiles(paths)
    }
  }

  // MARK: Editing a block in a sheet

  func edit(_ index: Int?, isNew: Bool = false) {
    guard let index, markdown.blocks.indices.contains(index) else { return }
    let block = markdown.blocks[index]
    let body = markdown[block.body]
    let edit: BlockEdit? =
      switch block.kind {
      case .pie: BlockEdit(kind: .pie, index: index, body: body)
      case .graph: BlockEdit(kind: .graph, index: index, body: body)
      case .math: BlockEdit(kind: .math, index: index, body: body)
      case .embed: BlockEdit(kind: .embed, index: index, body: body)
      case .spoiler(let title): BlockEdit(kind: .spoiler, index: index, title: title, body: body)
      case .file(let destination, let name, let width): BlockEdit(kind: .image, index: index, title: name, body: destination, width: width)
      default: nil
      }
    guard var edit else { return }
    edit.isNew = isNew
    editedItem = items.indices.contains(index) ? items[index] : nil
    endEditing()
    state.blockEdit = edit
  }

  func save(_ edit: BlockEdit) {
    // A sync may have put lines above it, or taken it away.
    var index = edit.index
    if let editedItem {
      guard let now = self.index(of: editedItem) else {
        app.show("That block isn’t in the note any more", icon: "exclamationmark.triangle")
        return
      }
      index = now
    }
    guard markdown.blocks.indices.contains(index) else { return }
    let block = markdown.blocks[index]
    let source = markdown[block.range]
    // The fence it has, longer than any in the text.
    func fenced(_ info: String) -> String {
      var fence = String(source.prefix { $0 == "`" || $0 == "~" })
      if fence.count < 3 { fence = "```" }
      while edit.body.contains(fence) { fence += String(fence.first!) }
      return "\(fence)\(info)\n\(edit.body)\n\(fence)"
    }
    let text: String
    switch (edit.kind, block.kind) {
    case (.pie, .pie): text = fenced("qn-pie")
    case (.graph, .graph): text = fenced("qn-graph")
    case (.embed, .embed): text = fenced("qn-embed")
    case (.spoiler, .spoiler): text = fenced("qn-spoiler \(edit.title.split(whereSeparator: \.isNewline).joined(separator: " "))")
    case (.math, .math): text = source.hasPrefix("$$") ? "$$\n\(edit.body)\n$$" : fenced("math")
    case (.image, .file):
      let name = edit.title.filter { !"[]|".contains($0) && !$0.isNewline }
      text = "![\(name)\(edit.width.map { "|\($0)" } ?? "")](\(VaultPath.markdownDestination(edit.body)))"
    default: return
    }
    replaceBlock(index, with: text)
  }

  func copyBlock(_ item: BlockHost) {
    guard let index = index(of: item) else { return }
    UIPasteboard.general.string = markdown[markdown.blocks[index].range]
  }

  // MARK: Pasting

  /// True when the paste was more than text.
  func paste(_ board: UIPasteboard) -> Bool {
    if board.hasImages, !board.hasStrings, let images = board.images, !images.isEmpty {
      attach(images.compactMap { image in image.pngData().map { ($0, "Pasted image.png") } })
      return true
    }
    guard let text = board.string, styler.display != .source else { return false }
    // An address over selected text makes it a link.
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if !selection.isEmpty, FileKind.isWeb(trimmed), !trimmed.contains(where: \.isWhitespace), !markdown[selection].contains("\n") {
      apply(editing.link(to: trimmed))
      return true
    }
    if let grid = FormulaEditing.pastedGrid(text), grid.count > 1, (grid.map(\.count).max() ?? 0) > 1 {
      apply(editing.insertBlock(MarkdownTable(rows: grid).markdown))
      return true
    }
    apply(editing.insert(text.withUnixLineBreaks))
    return true
  }
}

// MARK: - Links

extension AppModel {
  func open(_ target: LinkTarget, from note: Note?) {
    switch target {
    case .web(let address): if let url = URL(string: address) { UIApplication.shared.open(url) }
    case .note(let name): openNote(named: name)
    case .file(let destination):
      let path = destination.removingPercentEncoding ?? destination
      if let url = store?.file(destination, from: note) {
        quickLook = url
      } else if let found = store?.note(at: path) ?? store?.note(at: path + ".md") ?? store?.note(at: VaultPath.join(note?.folder ?? "", path)) {
        open(found.id)
      } else {
        show("“\(VaultPath.name(path))” isn’t in this vault", icon: "questionmark.folder")
      }
    }
  }

  /// The note a `[[link]]` names, made when there is none.
  func openNote(named name: String) {
    if let note = store?.resolve(name) {
      open(note.id)
    } else if let place = NoteLinks.place(for: name) {
      show("There’s no note called “\(place.title)” yet", icon: "doc.badge.plus", action: "Create") { [weak self] in
        guard let self, let note = store?.create(folder: place.folder, title: place.title) else { return }
        open(note.id)
      }
    }
  }
}
