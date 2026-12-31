import QuicknoteKit
import SwiftUI

/// Changes a chart, a formula, a spoiler, … with how it will look above.
struct BlockEditor: View {
  @State var edit: BlockEdit
  let note: Note?
  let save: (BlockEdit) -> Void
  @Environment(\.look) private var look
  @Environment(\.dismiss) private var dismiss

  init(edit: BlockEdit, note: Note?, save: @escaping (BlockEdit) -> Void) {
    _edit = State(initialValue: edit)
    self.note = note
    self.save = save
  }

  var body: some View {
    NavigationStack {
      Form {
        switch edit.kind {
        case .pie: PieFields(text: $edit.body)
        case .graph: GraphFields(text: $edit.body)
        case .math: MathFields(text: $edit.body)
        case .embed: EmbedFields(text: $edit.body)
        case .spoiler: SpoilerFields(title: $edit.title, text: $edit.body, note: note)
        case .image: ImageFields(edit: $edit, note: note)
        case .code: EmptyView()
        }
      }
      .scrollContentBackground(.hidden)
      .background(look.background)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Done", systemImage: "checkmark", role: .confirm) {
            save(edit)
            dismiss()
          }
          .accessibilityIdentifier("block-done")
        }
      }
    }
    .presentationDetents([.large])
  }

  private var title: String {
    switch edit.kind {
    case .pie: "Pie Chart"
    case .graph: "Function Graph"
    case .math: "Math"
    case .embed: "Web Page"
    case .spoiler: "Spoiler"
    case .image: "File"
    case .code: "Code"
    }
  }
}

private struct PieFields: View {
  @Binding var text: String
  @State private var items: [Row] = []
  @Environment(\.look) private var look

  private struct Row: Identifiable, Equatable {
    let id = UUID()
    var label: String
    var amount: String
  }

  private var chart: PieChart { PieChart(items: items.map { .init(label: $0.label, amount: $0.amount) }) }

  var body: some View {
    Section { PieBlock(chart: chart).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
    Section {
      ForEach($items) { $item in
        HStack {
          TextField("Label", text: $item.label)
          TextField("0", text: $item.amount)
            .keyboardType(.decimalPad)
            .multilineTextAlignment(.trailing)
            .frame(width: 90)
        }
      }
      .onDelete { items.remove(atOffsets: $0) }
      .onMove { items.move(fromOffsets: $0, toOffset: $1) }
      Button("Add Slice", systemImage: "plus") { withAnimation { items.append(Row(label: "Slice \(items.count + 1)", amount: "10")) } }
    } footer: {
      Text("Swipe a slice to remove it.")
    }
    .listRowBackground(look.surface)
    .onAppear { if items.isEmpty { items = PieChart(text).items.map { Row(label: $0.label, amount: $0.amount) } } }
    .onChange(of: items) { text = chart.text }
  }
}

private struct GraphFields: View {
  @Binding var text: String
  @State private var lines: [Row] = []
  @Environment(\.look) private var look

  private struct Row: Identifiable, Equatable {
    let id = UUID()
    var text: String
  }

  var body: some View {
    Section { GraphBlock(body: text).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
    Section {
      ForEach(Array($lines.enumerated()), id: \.element.id) { index, $line in
        HStack {
          Circle().fill(look.chartColor(index)).frame(width: 10, height: 10)
          TextField("sin(x)", text: $line.text)
            .font(.system(.body, design: .monospaced))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
          if !line.text.isEmpty, GraphExpression(line.text) == nil {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityLabel("This isn’t a function of x")
          }
        }
      }
      .onDelete { lines.remove(atOffsets: $0) }
      if lines.count < GraphExpression.limit { Button("Add Function", systemImage: "plus") { withAnimation { lines.append(Row(text: "")) } } }
    } footer: {
      Text("Functions of x, like x^2 - 3, sin(x) or sqrt(abs(x)).")
    }
    .listRowBackground(look.surface)
    .onAppear { if lines.isEmpty { lines = GraphExpression.lines(in: text).map { Row(text: $0) } } }
    .onChange(of: lines) { text = lines.map(\.text).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.joined(separator: "\n") }
  }
}

private struct MathFields: View {
  @Binding var text: String
  @Environment(\.look) private var look

  private static let pieces = ["\\frac{a}{b}", "x^{2}", "x_{i}", "\\sqrt{x}", "\\sum_{i=1}^{n}", "\\int_{a}^{b}", "\\pi", "\\alpha", "\\times", "\\leq", "\\infty", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}"]

  var body: some View {
    Section { MathBlock(tex: text).listRowBackground(look.surface) }
    Section {
      TextEditor(text: $text)
        .font(.system(.body, design: .monospaced))
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .frame(minHeight: 110)
      ScrollView(.horizontal) {
        HStack {
          ForEach(Self.pieces, id: \.self) { piece in
            Button {
              text += (text.isEmpty || text.hasSuffix(" ") ? "" : " ") + piece
            } label: {
              if let formula = Formula.inline(piece, look: look, size: 15) { Image(uiImage: formula.image).accessibilityLabel(piece) } else { Text(piece) }
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
          }
        }
      }
      .scrollIndicators(.hidden)
    } header: {
      Text("LaTeX")
    }
    .listRowBackground(look.surface)
  }
}

private struct EmbedFields: View {
  @Binding var text: String
  @Environment(\.look) private var look

  var body: some View {
    Section {
      TextField("https://", text: $text)
        .keyboardType(.URL)
        .textContentType(.URL)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    } header: {
      Text("Address")
    } footer: {
      Text(EmbedBlock.url(text) == nil ? "Write the address of a web page or a YouTube video." : "The page loads in the note when you tap it.")
    }
    .listRowBackground(look.surface)
  }
}

private struct SpoilerFields: View {
  @Binding var title: String
  @Binding var text: String
  let note: Note?
  @Environment(\.look) private var look

  var body: some View {
    Section("Title") { TextField("Spoiler", text: $title) }.listRowBackground(look.surface)
    Section {
      TextEditor(text: $text).frame(minHeight: 180)
    } header: {
      Text("Hidden text")
    } footer: {
      Text("Markdown works in here too.")
    }
    .listRowBackground(look.surface)
    if !text.isEmpty { Section("Preview") { MarkdownView(text: text, note: note) }.listRowBackground(look.surface) }
  }
}

private struct ImageFields: View {
  @Binding var edit: BlockEdit
  let note: Note?
  @Environment(\.look) private var look

  var body: some View {
    Section { FileBlock(destination: edit.body, name: edit.title, width: edit.width, note: note, isInteractive: false).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
    Section("Name") { TextField("Name", text: $edit.title) }.listRowBackground(look.surface)
    if FileKind(edit.body) == .image {
      Section("Size") {
        Toggle("Full width", isOn: Binding(get: { edit.width == nil }, set: { edit.width = $0 ? nil : 240 }))
        if let width = edit.width {
          Slider(value: Binding(get: { Double(width) }, set: { edit.width = Int($0) }), in: 60...600, step: 10) { Text("Width") }
        }
      }
      .listRowBackground(look.surface)
    }
  }
}
