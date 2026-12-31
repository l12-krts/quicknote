import Observation
import QuicknoteKit
import SwiftUI

/// What the bars around the editor show of it.
@Observable
final class EditorState {
  /// The body has the keyboard.
  var isEditing = false
  var isEditingTitle = false
  var wraps: Set<String> = []
  var headingLevel = 0
  var line: MarkdownText.Line.Kind = .blank
  var isQuote = false
  var canUndo = false
  var canRedo = false
  /// `[[` or the block menu being typed.
  var trigger: MarkdownEditing.Trigger?
  /// The table with a cell being edited.
  var table: TableSession?
  /// A block open in its own sheet.
  var blockEdit: BlockEdit?
  var attach: AttachSource?
  var title = ""
  var isTitleHidden = false

  var isBusy: Bool { isEditing || isEditingTitle || table != nil }
}

enum AttachSource: String, Identifiable {
  case photos, camera, files, scan
  var id: String { rawValue }
}

/// A block to change in a sheet: its kind, and the text between its fences.
struct BlockEdit: Identifiable, Equatable {
  enum Kind: Equatable {
    case pie, graph, math, embed, spoiler, image, code
  }

  let id = UUID()
  var kind: Kind
  /// Which block of the note.
  var index: Int
  var title = ""
  var body: String
  var width: Int?
  var isNew = false
}

/// A cell of a table with the caret in it.
@Observable
final class TableSession {
  var cell: CellPosition
  var text = ""
  var completion: FormulaEditing.Completion?
  var signature: (function: FormulaFunction, argument: Int)?
  var rows = 0
  var columns = 0
  @ObservationIgnored weak var view: TableBlockView?

  init(cell: CellPosition, view: TableBlockView) {
    self.cell = cell
    self.view = view
  }
}
