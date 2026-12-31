import Charts
import QuicknoteKit
import SwiftUI

struct PieBlock: View {
  let chart: PieChart
  @Environment(\.look) private var look
  @State private var selected: Double?

  var body: some View {
    let slices = chart.slices
    if slices.isEmpty {
      BlockHint(icon: "chart.pie", text: "Pie chart: tap to add amounts")
    } else {
      HStack(spacing: 20) {
        Chart(slices) { slice in
          SectorMark(angle: .value(slice.label, slice.value), innerRadius: .ratio(0.58), angularInset: slices.count > 1 ? 1.5 : 0)
            .cornerRadius(4)
            .foregroundStyle(look.chartColor(slice.id))
        }
        .chartLegend(.hidden)
        .frame(width: 128, height: 128)
        VStack(alignment: .leading, spacing: 7) {
          ForEach(slices) { slice in
            HStack(spacing: 8) {
              Circle().fill(look.chartColor(slice.id)).frame(width: 9, height: 9)
              Text(slice.label).font(look.font(.subheadline)).lineLimit(1)
              Spacer(minLength: 6)
              Text(slice.percent).font(look.font(.subheadline, .medium)).monospacedDigit().foregroundStyle(look.textSoft)
            }
          }
        }
      }
      .padding(16)
      .background(look.card, in: .rect(cornerRadius: look.corner(16), style: .continuous))
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Pie chart: " + slices.map { "\($0.label) \($0.percent)" }.joined(separator: ", "))
    }
  }
}

struct GraphBlock: View {
  let content: String
  var edit: (() -> Void)?
  @Environment(\.look) private var look
  @State private var x: Double?

  init(body: String, edit: (() -> Void)? = nil) {
    content = body
    self.edit = edit
  }

  private struct Curve: Identifiable {
    var id: String
    var color: Int
    var points: [(x: Double, y: Double)]
  }

  /// The curves in pieces: a line isn't drawn across a pole.
  private func curves(_ graphs: [GraphExpression]) -> [Curve] {
    graphs.enumerated().flatMap { index, graph in
      graph.curves().enumerated().map { part, points in Curve(id: "\(index)/\(part)", color: index, points: points) }
    }
  }

  /// Most of the curves: a value near a pole doesn't flatten the rest.
  private func range(_ curves: [Curve]) -> ClosedRange<Double> {
    let values = curves.flatMap { $0.points.map(\.y) }.sorted()
    guard let first = values.first, let last = values.last else { return -1...1 }
    var (low, high) = (first, last)
    if values.count > 40 {
      let (a, b) = (values[values.count / 20], values[values.count - 1 - values.count / 20])
      let reach = max(b - a, 1e-6)
      (low, high) = (max(first, a - reach * 0.5), min(last, b + reach * 0.5))
    }
    if high - low < 1e-9 { (low, high) = (low - 1, high + 1) }
    let space = (high - low) * 0.08
    return low - space...high + space
  }

  var body: some View {
    let graphs = GraphExpression.all(in: content)
    let curves = curves(graphs)
    if curves.isEmpty {
      Button { edit?() } label: { BlockHint(icon: "chart.xyaxis.line", text: "Graph: tap to write a function of x, like sin(x)") }.buttonStyle(.plain)
    } else {
      let range = range(curves)
      VStack(alignment: .leading, spacing: 10) {
        Button { edit?() } label: {
          FlowLayout(spacing: 12) {
            ForEach(Array(graphs.enumerated()), id: \.offset) { index, graph in
              HStack(spacing: 6) {
                Capsule().fill(look.chartColor(index)).frame(width: 14, height: 4)
                Text(graph.text).font(.system(.footnote, design: .monospaced))
                if let x, let y = graph.value(at: x) { Text(numberText((y * 1000).rounded() / 1000)).font(.footnote).monospacedDigit().foregroundStyle(look.muted) }
              }
            }
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        Chart {
          RuleMark(x: .value("x", 0)).foregroundStyle(look.muted.opacity(0.5)).lineStyle(StrokeStyle(lineWidth: 1))
          if range.contains(0) { RuleMark(y: .value("y", 0)).foregroundStyle(look.muted.opacity(0.5)).lineStyle(StrokeStyle(lineWidth: 1)) }
          ForEach(curves) { curve in
            ForEach(Array(curve.points.enumerated()), id: \.offset) { _, point in
              LineMark(x: .value("x", point.x), y: .value("y", point.y), series: .value("curve", curve.id))
                .foregroundStyle(look.chartColor(curve.color))
                .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            }
          }
          if let x {
            RuleMark(x: .value("x", x)).foregroundStyle(look.accent.opacity(0.6))
            ForEach(Array(graphs.enumerated()), id: \.offset) { index, graph in
              if let y = graph.value(at: x), range.contains(y) {
                PointMark(x: .value("x", x), y: .value("y", y)).foregroundStyle(look.chartColor(index)).symbolSize(60)
              }
            }
          }
        }
        .chartXSelection(value: $x)
        .chartXScale(domain: -10...10)
        .chartYScale(domain: range)
        .chartLegend(.hidden)
        .chartXAxis { AxisMarks(values: .automatic(desiredCount: 5)) { _ in axis } }
        .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { _ in axis } }
        .chartPlotStyle { $0.clipped() }
        .frame(height: 190)
        let unread = GraphExpression.lines(in: content).filter { GraphExpression($0) == nil }
        if !unread.isEmpty { Text("Can’t draw \(unread.joined(separator: ", "))").font(.footnote).foregroundStyle(look.danger) }
      }
      .padding(14)
      .background(look.card, in: .rect(cornerRadius: look.corner(16), style: .continuous))
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Graph of " + graphs.map(\.text).joined(separator: ", "))
    }
  }

  @AxisMarkBuilder
  private var axis: some AxisMark {
    AxisGridLine().foregroundStyle(look.line.opacity(0.6))
    AxisValueLabel().foregroundStyle(look.muted)
  }
}
