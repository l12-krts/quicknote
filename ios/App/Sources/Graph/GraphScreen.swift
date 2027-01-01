import QuicknoteKit
import SwiftUI

/// The notes and the links between them, as a map that settles by itself.
struct GraphScreen: View {
  /// The note in the middle; nil for all of them.
  let noteID: String?
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var graph: GraphView?
  /// How many notes it shows, once it does.
  @State private var count: Int?

  var body: some View {
    ZStack {
      look.background
      if let graph { GraphHost(graph: graph, look: look).opacity(count == nil ? 0 : 1) }
    }
    .ignoresSafeArea()
    .overlay {
      if let count, count < 2 {
        ContentUnavailableView("No Links Yet", systemImage: "point.3.connected.trianglepath.dotted", description: Text("Type [[ in a note to link it to another."))
      }
    }
    .navigationTitle(noteID.flatMap { app.store?.note($0)?.title } ?? "Graph")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button("Show All", systemImage: "scope") { graph?.showAll() }
          .tint(look.text)
          .accessibilityIdentifier("graph-all")
      }
    }
    .task(id: app.store?.version) {
      guard let store = app.store else { return }
      let graph = self.graph ?? makeGraph()
      await store.updateIndex()
      guard !Task.isCancelled else { return }
      await graph.show(store.list, links: store.index.outgoing, around: noteID)
      if !Task.isCancelled { withAnimation(.easeOut(duration: 0.25)) { count = graph.count } }
    }
  }

  private func makeGraph() -> GraphView {
    let made = GraphView()
    made.open = { [app] in app.open($0) }
    made.hasHaptics = app.preferences.haptics
    made.apply(look)
    graph = made
    return made
  }
}

private struct GraphHost: UIViewRepresentable {
  let graph: GraphView
  let look: Look

  func makeUIView(context: Context) -> GraphView { graph }
  func updateUIView(_ graph: GraphView, context: Context) { graph.apply(look) }
}
