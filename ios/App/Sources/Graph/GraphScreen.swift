import QuicknoteKit
import SwiftUI
import UIKit

/// The notes and the links between them, as a map that settles by itself.
struct GraphScreen: View {
  /// The note in the middle; nil for all of them.
  let noteID: String?
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var map = GraphMap()
  @State private var zoom: CGFloat = 1
  @State private var zoomStart: CGFloat = 1
  @State private var pan = CGSize.zero
  @State private var panStart = CGSize.zero
  @State private var grabbed: Int?
  @State private var isReady = false

  var body: some View {
    GeometryReader { proxy in
      let center = CGPoint(x: proxy.size.width / 2 + pan.width, y: proxy.size.height / 2 + pan.height)
      TimelineView(.animation(paused: map.isStill)) { context in
        Canvas { canvas, size in
          map.step(to: context.date)
          draw(&canvas, size, center)
        }
      }
      .contentShape(.rect)
      .gesture(drag(center))
      .simultaneousGesture(
        MagnifyGesture()
          .onChanged { zoom = min(5, max(0.15, zoomStart * $0.magnification)) }
          .onEnded { _ in zoomStart = zoom }
      )
      .onTapGesture { place in
        if let node = map.node(at: point(place, center), within: 26 / zoom) { app.open(map.nodes[node].id) }
      }
      .accessibilityLabel("Graph of \(map.nodes.count) notes")
      .accessibilityIdentifier("graph")
    }
    .overlay {
      if isReady, map.nodes.count < 2 {
        ContentUnavailableView("No Links Yet", systemImage: "point.3.connected.trianglepath.dotted", description: Text("Type [[ in a note to link it to another."))
      }
    }
    .background(look.background)
    .ignoresSafeArea(edges: .bottom)
    .navigationTitle(noteID.flatMap { app.store?.note($0)?.title } ?? "Graph")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button("Center", systemImage: "scope") {
          withAnimation(look.spring) { (zoom, zoomStart, pan, panStart) = (1, 1, .zero, .zero) }
        }
        .tint(look.text)
      }
    }
    .task(id: app.store?.version) {
      guard let store = app.store else { return }
      await store.updateIndex()
      map.show(store.list, store.index.outgoing, around: noteID)
      isReady = true
    }
  }

  private func point(_ place: CGPoint, _ center: CGPoint) -> CGPoint { CGPoint(x: (place.x - center.x) / zoom, y: (place.y - center.y) / zoom) }

  private func drag(_ center: CGPoint) -> some Gesture {
    DragGesture(minimumDistance: 4)
      .onChanged { value in
        if grabbed == nil, value.translation.width.magnitude + value.translation.height.magnitude < 14, let node = map.node(at: point(value.startLocation, center), within: 24 / zoom) { grabbed = node }
        if let grabbed {
          map.hold(grabbed, at: point(value.location, center))
        } else {
          pan = CGSize(width: panStart.width + value.translation.width, height: panStart.height + value.translation.height)
        }
      }
      .onEnded { value in
        if grabbed != nil {
          map.release()
          grabbed = nil
          return
        }
        // It glides on a little.
        let glide = CGSize(width: panStart.width + value.predictedEndTranslation.width, height: panStart.height + value.predictedEndTranslation.height)
        panStart = glide
        withAnimation(look.reducesMotion ? nil : .easeOut(duration: 0.45)) { pan = glide }
      }
  }

  private func draw(_ canvas: inout GraphicsContext, _ size: CGSize, _ center: CGPoint) {
    func place(_ node: GraphMap.Node) -> CGPoint { CGPoint(x: center.x + node.at.x * zoom, y: center.y + node.at.y * zoom) }
    var lines = Path()
    for edge in map.edges {
      lines.move(to: place(map.nodes[edge.a]))
      lines.addLine(to: place(map.nodes[edge.b]))
    }
    canvas.stroke(lines, with: .color(look.muted.opacity(0.35)), lineWidth: 1)
    let shown = CGRect(origin: .zero, size: size).insetBy(dx: -60, dy: -60)
    let showsNames = map.nodes.count < 60 ? zoom > 0.5 : zoom > 1.1
    for node in map.nodes {
      let at = place(node)
      guard shown.contains(at) else { continue }
      let isCenter = node.id == noteID
      let radius = (4 + min(10, CGFloat(node.links).squareRoot() * 2.2)) * max(0.6, min(1.4, zoom))
      let circle = Path(ellipseIn: CGRect(x: at.x - radius, y: at.y - radius, width: radius * 2, height: radius * 2))
      canvas.fill(circle, with: .color(isCenter || node.links > 0 ? look.accent.opacity(isCenter ? 1 : 0.8) : look.muted))
      if isCenter { canvas.stroke(circle.strokedPath(StrokeStyle(lineWidth: 5)), with: .color(look.accent.opacity(0.25))) }
      if showsNames || isCenter {
        canvas.draw(Text(node.title).font(.caption2).foregroundStyle(look.textSoft), at: CGPoint(x: at.x, y: at.y + radius + 4), anchor: .top)
      }
    }
  }
}

/// Where the graph's notes are: linked ones pull each other close, all others
/// push apart.
@Observable
final class GraphMap {
  struct Node {
    var id: String
    var title: String
    var links = 0
    var at: CGPoint
    var speed = CGVector.zero
  }

  struct Edge: Hashable {
    var a: Int
    var b: Int
  }

  @ObservationIgnored private(set) var nodes: [Node] = []
  @ObservationIgnored private(set) var edges: [Edge] = []
  private(set) var isStill = true
  @ObservationIgnored private var heat: CGFloat = 0
  @ObservationIgnored private var held: (node: Int, at: CGPoint)?
  @ObservationIgnored private var last: Date?

  func show(_ notes: [Note], _ links: [String: Set<String>], around center: String?) {
    var wanted: Set<String>?
    if let center {
      // The note, its neighbors, and theirs.
      var near: Set<String> = [center]
      for _ in 0..<2 {
        var next = near
        for (from, to) in links {
          if near.contains(from) { next.formUnion(to) }
          if !near.isDisjoint(with: to) { next.insert(from) }
        }
        near = next
        if near.count > 60 { break }
      }
      wanted = near
    }
    let notes = notes.filter { wanted?.contains($0.id) ?? true }
    let before = Dictionary(nodes.map { ($0.id, $0) }) { first, _ in first }
    var index: [String: Int] = [:]
    var made: [Node] = []
    for (number, note) in notes.enumerated() {
      index[note.id] = number
      // A spiral, so the first frame already has room for each.
      let turn = Double(number) * 2.4
      let reach = 14 * Double(number + 1).squareRoot()
      made.append(Node(id: note.id, title: note.title, at: before[note.id]?.at ?? CGPoint(x: cos(turn) * reach, y: sin(turn) * reach)))
    }
    var seen: Set<[Int]> = []
    var joined: Set<Edge> = []
    for (from, targets) in links {
      guard let a = index[from] else { continue }
      for target in targets {
        guard let b = index[target], a != b, seen.insert([min(a, b), max(a, b)]).inserted else { continue }
        joined.insert(Edge(a: min(a, b), b: max(a, b)))
        made[a].links += 1
        made[b].links += 1
      }
    }
    if made.map(\.id) == nodes.map(\.id), joined == Set(edges) {
      for number in made.indices { nodes[number].title = made[number].title }
      return
    }
    // The numbers mean other notes now.
    held = nil
    (nodes, edges) = (made, Array(joined))
    warm(before.isEmpty ? 1 : 0.4)
    if UIAccessibility.isReduceMotionEnabled {
      while heat > 0.01 { move() }
      isStill = true
    }
  }

  private func warm(_ to: CGFloat) {
    heat = max(heat, to)
    last = nil
    isStill = nodes.isEmpty
  }

  func hold(_ node: Int, at place: CGPoint) {
    held = (node, place)
    warm(0.35)
  }

  func release() { held = nil }

  func node(at place: CGPoint, within reach: CGFloat) -> Int? {
    nodes.indices.map { ($0, hypot(nodes[$0].at.x - place.x, nodes[$0].at.y - place.y)) }.filter { $0.1 < reach }.min { $0.1 < $1.1 }?.0
  }

  /// Up to a frame's time, in steps of the same size on any screen.
  func step(to date: Date) {
    guard !isStill else { return }
    let passed = last.map { date.timeIntervalSince($0) } ?? 1.0 / 60
    guard passed > 0 else { return }
    last = date
    for _ in 0..<max(1, min(3, Int((passed * 60).rounded()))) { move() }
    if heat <= 0.01, held == nil { Task { isStill = true } }
  }

  private func move() {
    let count = nodes.count
    guard count > 0 else { return }
    let reach: CGFloat = 170
    // Only notes in cells next to each other push: far ones hardly would.
    var cells: [SIMD2<Int32>: [Int]] = [:]
    func cell(_ at: CGPoint) -> SIMD2<Int32> { SIMD2(Int32((at.x / reach).rounded(.down)), Int32((at.y / reach).rounded(.down))) }
    for index in 0..<count { cells[cell(nodes[index].at), default: []].append(index) }
    for index in 0..<count {
      let at = nodes[index].at
      var push = CGVector(dx: -at.x * 0.012, dy: -at.y * 0.012)
      let home = cell(at)
      for dx in Int32(-1)...1 {
        for dy in Int32(-1)...1 {
          for other in cells[home &+ SIMD2(dx, dy)] ?? [] where other != index {
            var (x, y) = (at.x - nodes[other].at.x, at.y - nodes[other].at.y)
            var distance = hypot(x, y)
            if distance < 0.5 { (x, y, distance) = (CGFloat(index % 7) - 3, CGFloat(index % 5) - 2, 3) }
            guard distance < reach else { continue }
            let strength = 420 / (distance * distance) + (1 - distance / reach) * 0.35
            push.dx += x / distance * strength
            push.dy += y / distance * strength
          }
        }
      }
      nodes[index].speed.dx += push.dx * heat
      nodes[index].speed.dy += push.dy * heat
    }
    for edge in edges {
      let (a, b) = (nodes[edge.a].at, nodes[edge.b].at)
      let (x, y) = (b.x - a.x, b.y - a.y)
      let distance = max(1, hypot(x, y))
      let pull = (distance - 78) * 0.055 * heat / max(1, CGFloat(min(nodes[edge.a].links, nodes[edge.b].links)).squareRoot())
      nodes[edge.a].speed.dx += x / distance * pull
      nodes[edge.a].speed.dy += y / distance * pull
      nodes[edge.b].speed.dx -= x / distance * pull
      nodes[edge.b].speed.dy -= y / distance * pull
    }
    for index in 0..<count {
      nodes[index].speed.dx *= 0.82
      nodes[index].speed.dy *= 0.82
      nodes[index].at.x += nodes[index].speed.dx
      nodes[index].at.y += nodes[index].speed.dy
    }
    if let held, held.node < count {
      nodes[held.node].at = held.at
      nodes[held.node].speed = .zero
    }
    heat *= 0.988
  }
}
