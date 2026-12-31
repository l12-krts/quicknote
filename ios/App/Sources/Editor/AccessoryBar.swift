import QuicknoteKit
import SwiftUI
import UIKit

/// The glass bar over the keyboard. The keyboard carries it, so it moves with
/// it, also while it's being swiped away.
final class AccessoryBar: UIView {
  private weak var controller: EditorController?
  private var host: UIHostingController<AnyView>?

  init(controller: EditorController) {
    self.controller = controller
    super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 60))
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    backgroundColor = .clear
    update()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: 60) }

  func update() {
    guard let controller else { return }
    let look = controller.styler.look
    let bar = AnyView(
      EditorBar(controller: controller, state: controller.state)
        .environment(controller.app)
        .environment(\.look, look)
        .tint(look.accent)
        .foregroundStyle(look.text)
        .fontDesign(look.interfaceFont.design))
    if let host {
      host.rootView = bar
      return
    }
    let host = UIHostingController(rootView: bar)
    host.safeAreaRegions = []
    host.view.backgroundColor = .clear
    host.view.frame = bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(host.view)
    self.host = host
  }
}

struct EditorBar: View {
  let controller: EditorController
  let state: EditorState
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    GlassEffectContainer(spacing: 10) {
      HStack(spacing: 10) {
        if let table = state.table {
          TableBar(session: table).transition(.opacity)
        } else {
          Group {
            switch state.trigger {
            case .noteLink(let query, _): LinkSuggestions(controller: controller, query: query)
            case .block(let query, _): BlockSuggestions(controller: controller, query: query)
            case nil: FormatStrip(controller: controller, state: state)
            }
          }
          .transition(.opacity)
        }
        Button {
          controller.endEditing()
        } label: {
          Image(systemName: "checkmark").font(.body.weight(.semibold)).frame(width: 46, height: 46).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .foregroundStyle(look.accent)
        .glassEffect(look.glass.interactive(), in: .circle)
        .accessibilityLabel("Done")
        .accessibilityIdentifier("done")
      }
    }
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
    .frame(maxHeight: .infinity, alignment: .bottom)
    .animation(.snappy(duration: 0.22), value: state.trigger == nil)
    .animation(.snappy(duration: 0.22), value: state.table == nil)
  }
}

/// A row that scrolls sideways, in glass.
private struct Strip<Content: View>: View {
  @ViewBuilder let content: Content
  @Environment(\.look) private var look

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 2) { content }
        .padding(.horizontal, 7)
        .frame(height: 46)
    }
    .scrollIndicators(.hidden)
    .clipShape(.capsule)
    .glassEffect(look.glass.interactive(), in: .capsule)
  }
}

private struct FormatStrip: View {
  let controller: EditorController
  let state: EditorState
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    Strip {
      ForEach(app.preferences.formatBar) { action in
        if action == .heading {
          Menu {
            ForEach(1...3, id: \.self) { level in
              Button("Heading \(level)", systemImage: state.headingLevel == level ? "checkmark" : "textformat.size") { controller.apply(controller.editing.setHeading(level)) }
            }
            Button("Text", systemImage: state.headingLevel == 0 ? "checkmark" : "text.alignleft") { controller.apply(controller.editing.setHeading(0)) }
          } label: {
            icon(action)
          }
          .menuOrder(.fixed)
        } else {
          Button { controller.perform(action) } label: { icon(action) }
            .buttonStyle(.plain)
            .disabled(!isEnabled(action))
            .accessibilityAddTraits(isOn(action) ? .isSelected : [])
        }
      }
    }
  }

  private func icon(_ action: Preferences.FormatAction) -> some View {
    Image(systemName: action.icon)
      .font(.system(size: 17, weight: .medium))
      .foregroundStyle(isOn(action) ? look.accent : isEnabled(action) ? look.text : look.muted.opacity(0.5))
      .frame(width: 40, height: 36)
      .background { if isOn(action) { Capsule().fill(look.accent.opacity(0.18)) } }
      .contentShape(.rect)
      .accessibilityLabel(action.label)
      .animation(.easeOut(duration: 0.15), value: isOn(action))
  }

  private func isEnabled(_ action: Preferences.FormatAction) -> Bool {
    switch action {
    case .undo: state.canUndo
    case .redo: state.canRedo
    default: true
    }
  }

  private func isOn(_ action: Preferences.FormatAction) -> Bool {
    switch action {
    case .heading: state.headingLevel > 0
    case .bold: state.wraps.contains(MarkdownEditing.Wrap.bold.rawValue)
    case .italic: state.wraps.contains(MarkdownEditing.Wrap.italic.rawValue)
    case .strikethrough: state.wraps.contains(MarkdownEditing.Wrap.strikethrough.rawValue)
    case .highlight: state.wraps.contains(MarkdownEditing.Wrap.highlight.rawValue)
    case .code: state.wraps.contains(MarkdownEditing.Wrap.code.rawValue)
    case .checklist: if case .task = state.line { true } else { false }
    case .bullets: state.line == .bullet
    case .numbers: if case .ordered = state.line { true } else { false }
    case .quote: state.isQuote
    default: false
    }
  }
}

private struct Chip: View {
  let icon: String
  let title: String
  var isFirst = false
  let run: () -> Void
  @Environment(\.look) private var look

  var body: some View {
    Button(action: run) {
      HStack(spacing: 7) {
        Image(systemName: icon).foregroundStyle(look.accent)
        Text(title).lineLimit(1)
      }
      .font(look.font(.subheadline, .medium))
      .padding(.horizontal, 12)
      .frame(height: 34)
      .background { if isFirst { Capsule().fill(look.accent.opacity(0.16)) } }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

private struct LinkSuggestions: View {
  let controller: EditorController
  let query: String

  var body: some View {
    let found = NoteLinks.suggestions(controller.store.list, for: query, excluding: controller.noteID, limit: 12)
    let name = query.trimmingCharacters(in: .whitespaces)
    Strip {
      ForEach(Array(found.enumerated()), id: \.element.id) { index, suggestion in
        Chip(icon: "doc.text", title: suggestion.title, isFirst: index == 0) { controller.choose(suggestion) }
      }
      if !name.isEmpty, !found.contains(where: { $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }) {
        Chip(icon: "plus", title: "New “\(name)”", isFirst: found.isEmpty) { controller.chooseNew(name) }
      }
    }
  }
}

private struct BlockSuggestions: View {
  let controller: EditorController
  let query: String

  var body: some View {
    let found = BlockChoice.matching(query)
    if found.isEmpty {
      FormatStrip(controller: controller, state: controller.state)
    } else {
      Strip {
        ForEach(Array(found.enumerated()), id: \.element.id) { index, block in
          Chip(icon: block.icon, title: block.label, isFirst: index == 0) { controller.choose(block) }
        }
      }
    }
  }
}

/// For the open cell: formulas, moving on, rows and columns.
private struct TableBar: View {
  let session: TableSession
  @Environment(\.look) private var look

  var body: some View {
    Strip {
      if let completion = session.completion, !completion.functions.isEmpty {
        ForEach(completion.functions.prefix(12)) { function in
          Chip(icon: "function", title: function.name) { session.view?.choose(function) }
        }
      } else if let signature = session.signature {
        help(signature.function, signature.argument)
      } else if TableEvaluator.isFormula(session.text) {
        ForEach(["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "IF", "ROUND"], id: \.self) { name in
          Chip(icon: "function", title: name) { session.view?.insert("\(name)()", caretBack: 1) }
        }
      } else {
        Text(session.cell.name).font(.system(.subheadline, design: .monospaced, weight: .semibold)).foregroundStyle(look.muted).padding(.horizontal, 10)
        button("Formula", "function") { session.view?.startFormula() }
        button("Previous cell", "arrow.left") { session.view?.move(columns: -1) }
        button("Next cell", "arrow.right") { session.view?.move(columns: 1) }
        menu("Row", "rectangle.split.1x2", session.view?.rowActions(session.cell) ?? [])
        menu("Column", "rectangle.split.2x1", session.view?.columnActions(session.cell) ?? [])
      }
    }
  }

  private func button(_ title: String, _ icon: String, _ run: @escaping () -> Void) -> some View {
    Button(action: run) { Image(systemName: icon).font(.system(size: 17, weight: .medium)).frame(width: 42, height: 36).contentShape(.rect) }
      .buttonStyle(.plain)
      .accessibilityLabel(title)
  }

  private func menu(_ title: String, _ icon: String, _ actions: [TableBlockView.TableAction]) -> some View {
    Menu {
      ForEach(actions) { action in
        Button(action.title, systemImage: action.icon, role: action.attributes.contains(.destructive) ? .destructive : nil, action: action.run)
          .disabled(action.attributes.contains(.disabled))
      }
    } label: {
      HStack(spacing: 6) {
        Image(systemName: icon)
        Text(title).font(look.font(.subheadline, .medium))
      }
      .padding(.horizontal, 10)
      .frame(height: 36)
    }
    .menuOrder(.fixed)
  }

  /// `IF(condition, `**`value if true`**`, …)`
  private func help(_ function: FormulaFunction, _ argument: Int) -> some View {
    let active = function.activeArgument(argument)
    var text = AttributedString("\(function.name)(")
    for (index, name) in function.arguments.enumerated() {
      if index > 0 { text += AttributedString(", ") }
      var part = AttributedString(name)
      part.foregroundColor = index == active ? look.accent : look.muted
      if index == active { part.inlinePresentationIntent = .stronglyEmphasized }
      text += part
    }
    text += AttributedString(")")
    return HStack(spacing: 10) {
      Text(text).font(.system(.subheadline, design: .monospaced))
      Text(function.summary).font(look.font(.footnote)).foregroundStyle(look.muted)
    }
    .padding(.horizontal, 10)
  }
}
