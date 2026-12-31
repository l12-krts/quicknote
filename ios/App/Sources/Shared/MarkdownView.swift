import QuicknoteKit
import SwiftUI

/// Markdown to read, not to edit: in spoilers, embedded notes and previews.
struct MarkdownView: View {
  let text: String
  var note: Note?
  @Environment(\.look) private var look

  private struct Item: Identifiable {
    var id: Int
    var line: MarkdownText.Line?
    var block: MarkdownText.Block?
  }

  var body: some View {
    let markdown = MarkdownText(text)
    let size = look.textSize
    VStack(alignment: .leading, spacing: size * 0.35) {
      ForEach(items(markdown)) { item in
        if let block = item.block {
          StaticBlock(block: block, markdown: markdown, note: note)
        } else if let line = item.line {
          self.line(line, markdown, size: size)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func items(_ markdown: MarkdownText) -> [Item] {
    var items: [Item] = []
    var at = 0
    while at < markdown.lines.count {
      let line = markdown.lines[at]
      if case .block(let index) = line.kind {
        items.append(Item(id: at, block: markdown.blocks[index]))
        at = markdown.blocks[index].lines.upperBound
      } else {
        if line.kind != .blank { items.append(Item(id: at, line: line)) }
        at += 1
      }
    }
    return items
  }

  @ViewBuilder
  private func line(_ line: MarkdownText.Line, _ markdown: MarkdownText, size: CGFloat) -> some View {
    let isQuote = line.quote > 0
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      switch line.kind {
      case .divider: Rectangle().fill(look.line).frame(height: 1).padding(.vertical, 6)
      case .bullet:
        Text("•").foregroundStyle(look.textSoft)
        content(line, markdown, size: size)
      case .ordered(let number):
        Text(number).monospacedDigit().foregroundStyle(look.textSoft)
        content(line, markdown, size: size)
      case .task(let isDone):
        Image(systemName: isDone ? "checkmark.circle.fill" : "circle").foregroundStyle(isDone ? look.accent : look.muted)
        content(line, markdown, size: size).strikethrough(isDone).foregroundStyle(isDone ? look.muted : look.text)
      case .heading(let level):
        content(line, markdown, size: size * LineStyler.headingScale(level), weight: .bold)
      default: content(line, markdown, size: size)
      }
    }
    .font(.system(size: size, design: look.noteFont.design))
    .padding(.leading, CGFloat(line.depth) * size * 1.4 + (isQuote ? 12 : 0))
    .overlay(alignment: .leading) { if isQuote { Capsule().fill(look.accent.opacity(0.6)).frame(width: 3) } }
  }

  private func content(_ line: MarkdownText.Line, _ markdown: MarkdownText, size: CGFloat, weight: Font.Weight = .regular) -> some View {
    Text(InlineText.attributed(markdown.units, line.content, look: look, size: size, weight: weight)).fixedSize(horizontal: false, vertical: true)
  }
}

/// A block of such a text.
private struct StaticBlock: View {
  let block: MarkdownText.Block
  let markdown: MarkdownText
  let note: Note?
  @Environment(\.look) private var look

  var body: some View {
    let body = markdown[block.body]
    switch block.kind {
    case .code, .frontMatter:
      Text(body)
        .font(.system(size: look.textSize * 0.85, design: .monospaced))
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(look.card, in: .rect(cornerRadius: look.corner(12), style: .continuous))
    case .table: StaticTable(table: MarkdownTable(markdown: markdown[block.range]))
    case .math: MathBlock(tex: body)
    case .pie: PieBlock(chart: PieChart(body))
    case .graph: GraphBlock(body: body)
    case .spoiler(let title): Label(title.isEmpty ? "Spoiler" : title, systemImage: "chevron.right").foregroundStyle(look.textSoft)
    case .embed: Label(body.split(separator: "\n").first.map(String.init) ?? "Web page", systemImage: "globe").foregroundStyle(look.textSoft).lineLimit(1)
    case .file(let destination, let name, let width): FileBlock(destination: destination, name: name, width: width, note: note, isInteractive: false)
    case .note(let target): Label(target, systemImage: "doc.text").foregroundStyle(look.accent)
    }
  }
}

struct StaticTable: View {
  let table: MarkdownTable
  @Environment(\.look) private var look

  var body: some View {
    let values = TableEvaluator(rows: table.rows)
    ScrollView(.horizontal) {
      Grid(horizontalSpacing: 0, verticalSpacing: 0) {
        ForEach(0..<table.rowCount, id: \.self) { row in
          GridRow {
            ForEach(0..<table.columnCount, id: \.self) { column in
              Text(InlineText.attributed(values.shown(CellPosition(row: row, column: column)), look: look, size: look.textSize * 0.92))
                .fontWeight(row == 0 ? .semibold : .regular)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .border(look.line, width: 0.5)
            }
          }
        }
      }
    }
    .scrollIndicators(.hidden)
  }
}
