import Foundation

/// Where the notes of the graph are: linked ones pull each other close, all
/// others push apart, until it has settled.
public struct GraphLayout: Sendable {
  public struct Node: Sendable {
    public var id: String
    public var title: String
    public var links = 0
    public var at: SIMD2<Double>
    var speed = SIMD2<Double>.zero
  }

  public struct Edge: Hashable, Sendable {
    public var a: Int
    public var b: Int
  }

  public private(set) var nodes: [Node] = []
  public private(set) var edges: [Edge] = []
  /// How much still moves, from 1 down.
  public private(set) var heat = 0.0
  private var held: (node: Int, at: SIMD2<Double>)?

  public init() {}

  private static let stillHeat = 0.01
  public var isStill: Bool { heat <= Self.stillHeat }

  /// Shows these notes, all of them or those around one. Notes that were there
  /// stay where they are. Returns whether anything has to find its place.
  public mutating func show(_ notes: [(id: String, title: String)], links: [String: Set<String>], around center: String? = nil) -> Bool {
    let wanted = center.map { Self.near($0, links) }
    let notes = notes.filter { wanted?.contains($0.id) ?? true }
    let before = Dictionary(nodes.map { ($0.id, $0.at) }) { first, _ in first }
    var index: [String: Int] = [:]
    var made: [Node] = []
    for (number, note) in notes.enumerated() {
      index[note.id] = number
      // A spiral, so there's already room for each.
      let turn = Double(number) * 2.4
      let reach = 14 * Double(number + 1).squareRoot()
      made.append(Node(id: note.id, title: note.title, at: before[note.id] ?? SIMD2(cos(turn), sin(turn)) * reach))
    }
    var joined: Set<Edge> = []
    for (from, targets) in links {
      guard let a = index[from] else { continue }
      for target in targets {
        guard let b = index[target], a != b, joined.insert(Edge(a: min(a, b), b: max(a, b))).inserted else { continue }
        made[a].links += 1
        made[b].links += 1
      }
    }
    if made.map(\.id) == nodes.map(\.id), joined == Set(edges) {
      for number in made.indices { nodes[number].title = made[number].title }
      return false
    }
    // The numbers mean other notes now.
    held = nil
    nodes = made
    edges = joined.sorted { ($0.a, $0.b) < ($1.a, $1.b) }
    heat = nodes.isEmpty ? 0 : max(heat, before.isEmpty ? 1 : 0.4)
    return true
  }

  /// The note, its neighbors, and theirs.
  private static func near(_ center: String, _ links: [String: Set<String>]) -> Set<String> {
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
    return near
  }

  /// Cooled down to `heat`, away from the caller: a big vault takes a moment.
  @concurrent
  public func settled(to heat: Double = 0) async -> GraphLayout {
    var layout = self
    while layout.heat > max(heat, Self.stillHeat), !Task.isCancelled { layout.step() }
    return layout
  }

  /// Keeps a note at a place, and the others follow.
  public mutating func hold(_ node: Int, at place: SIMD2<Double>) {
    guard nodes.indices.contains(node) else { return }
    held = (node, place)
    nodes[node].at = place
    heat = max(heat, 0.35)
  }

  public mutating func release() { held = nil }

  public func node(at place: SIMD2<Double>, within reach: Double) -> Int? {
    var nearest: (node: Int, distance: Double)?
    for index in nodes.indices {
      let distance = Self.length(nodes[index].at - place)
      if distance < nearest?.distance ?? reach { nearest = (index, distance) }
    }
    return nearest?.node
  }

  /// The corners of what's shown.
  public var bounds: (low: SIMD2<Double>, high: SIMD2<Double>) {
    guard let first = nodes.first else { return (.zero, .zero) }
    return nodes.reduce(into: (first.at, first.at)) { box, node in
      box.0 = pointwiseMin(box.0, node.at)
      box.1 = pointwiseMax(box.1, node.at)
    }
  }

  private static func length(_ vector: SIMD2<Double>) -> Double { (vector * vector).sum().squareRoot() }

  /// A sixtieth of a second.
  public mutating func step() {
    guard !isStill, !nodes.isEmpty else { return }
    pushApart()
    pullTogether()
    for index in nodes.indices {
      nodes[index].speed *= 0.82
      nodes[index].at += nodes[index].speed
    }
    if let held {
      nodes[held.node].at = held.at
      nodes[held.node].speed = .zero
    }
    heat *= 0.988
  }

  private mutating func pushApart() {
    let reach = 170.0
    // Only notes in cells next to each other push: far ones hardly would. Each
    // cell is a chain through `next`, found by a number made of its place.
    let cells = nodes.map { SIMD2<Int32>(($0.at / reach).rounded(.down), rounding: .down) }
    let mask = (1 << (Int.bitWidth - nodes.count.leadingZeroBitCount)) * 2 - 1
    func slot(_ cell: SIMD2<Int32>) -> Int { (Int(cell.x) &* 73_856_093 ^ Int(cell.y) &* 19_349_663) & mask }
    var heads = [Int](repeating: -1, count: mask + 1)
    var next = [Int](repeating: -1, count: nodes.count)
    for index in nodes.indices {
      let at = slot(cells[index])
      next[index] = heads[at]
      heads[at] = index
    }
    for index in nodes.indices {
      let at = nodes[index].at
      var push = at * -0.012
      for dx in Int32(-1)...1 {
        for dy in Int32(-1)...1 {
          let cell = cells[index] &+ SIMD2(dx, dy)
          var other = heads[slot(cell)]
          while other >= 0 {
            defer { other = next[other] }
            // Each pair once.
            guard other > index, cells[other] == cell else { continue }
            var away = at - nodes[other].at
            var distance = Self.length(away)
            guard distance < reach else { continue }
            if distance < 3 {
              if distance < 0.5 { (away, distance) = (SIMD2(cos(Double(index)), sin(Double(index))), 1) }
              away /= distance
              distance = 3
            } else {
              away /= distance
            }
            let force = away * (420 / (distance * distance) + (1 - distance / reach) * 0.35)
            push += force
            nodes[other].speed -= force * heat
          }
        }
      }
      nodes[index].speed += push * heat
    }
  }

  private mutating func pullTogether() {
    for edge in edges {
      let way = nodes[edge.b].at - nodes[edge.a].at
      let distance = max(1, Self.length(way))
      let pull = (distance - 78) * 0.055 * heat / max(1, Double(min(nodes[edge.a].links, nodes[edge.b].links)).squareRoot())
      nodes[edge.a].speed += way / distance * pull
      nodes[edge.b].speed -= way / distance * pull
    }
  }
}
