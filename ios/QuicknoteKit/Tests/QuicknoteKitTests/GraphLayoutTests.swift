import Testing

@testable import QuicknoteKit

@Suite struct GraphLayoutTests {
  private func layout(_ count: Int, links: [String: Set<String>] = [:], around center: String? = nil) -> GraphLayout {
    var layout = GraphLayout()
    _ = layout.show((0..<count).map { ("\($0)", "Note \($0)") }, links: links, around: center)
    return layout
  }

  private func distance(_ layout: GraphLayout, _ a: Int, _ b: Int) -> Double {
    let way = layout.nodes[a].at - layout.nodes[b].at
    return (way * way).sum().squareRoot()
  }

  @Test func `linked notes end up closer than others, and none on top of another`() async {
    let links: [String: Set<String>] = ["0": ["1", "2"], "1": ["0"], "3": ["4"]]
    let settled = await layout(12, links: links).settled()
    #expect(settled.isStill)
    #expect(settled.edges.count == 3)
    #expect(settled.nodes[0].links == 2)
    var (linked, others): ([Double], [Double]) = ([], [])
    for a in 0..<12 {
      for b in 0..<a {
        let between = distance(settled, a, b)
        #expect(between > 20)
        if settled.edges.contains(.init(a: b, b: a)) { linked.append(between) } else { others.append(between) }
      }
    }
    #expect(linked.allSatisfy { $0 < 130 })
    let mean = (linked: linked.reduce(0, +) / 3, others: others.reduce(0, +) / Double(others.count))
    #expect(mean.linked < mean.others)
  }

  @Test func `notes in the same place come apart`() async {
    var layout = layout(3)
    for index in 0..<3 { layout.hold(index, at: .zero) }
    layout.release()
    let settled = await layout.settled()
    #expect(distance(settled, 0, 1) > 20)
    #expect(distance(settled, 1, 2) > 20)
  }

  @Test func `a held note stays at the finger, and its neighbor follows`() {
    var layout = layout(2, links: ["0": ["1"]])
    layout.hold(0, at: [400, 0])
    for _ in 0..<200 {
      layout.hold(0, at: [400, 0])
      layout.step()
    }
    #expect(layout.nodes[0].at == [400, 0])
    #expect(distance(layout, 0, 1) < 200)
    #expect(layout.node(at: [405, 3], within: 20) == 0)
    #expect(layout.node(at: [430, 30], within: 20) == nil)
  }

  @Test func `the graph of a note has its neighbors and theirs`() {
    let chain: [String: Set<String>] = ["0": ["1"], "1": ["2"], "2": ["3"], "3": ["4"]]
    #expect(layout(6, links: chain, around: "0").nodes.map(\.id) == ["0", "1", "2"])
  }

  @Test func `a new title moves nothing, and a new note leaves the others where they are`() async {
    var settled = await layout(5).settled()
    let places = settled.nodes.map(\.at)
    let isOther = settled.show((0..<5).map { ("\($0)", "Other \($0)") }, links: [:])
    #expect(!isOther)
    #expect(settled.isStill)
    #expect(settled.nodes[2].title == "Other 2")
    let changed = settled.show((0..<6).map { ("\($0)", "") }, links: [:])
    #expect(changed)
    #expect(Array(settled.nodes.map(\.at).prefix(5)) == places)
  }

  @Test func `a big vault settles without flying apart`() async {
    var links: [String: Set<String>] = [:]
    for number in 1..<400 { links["\(number)"] = ["\(number / 3)"] }
    let settled = await layout(400, links: links).settled()
    let (low, high) = settled.bounds
    #expect(settled.nodes.allSatisfy { $0.at.x.isFinite && $0.at.y.isFinite })
    #expect((high - low).max() < 4000)
  }
}
