import QuicknoteKit
import UIKit

/// The map of notes. A scroll view moves and zooms it, so it glides, bounces and
/// stops under a finger like everything else on the phone. The notes are layers:
/// while the map only moves, nothing is drawn again.
final class GraphView: UIView {
  var open: (String) -> Void = { _ in }
  var hasHaptics = true

  private var layout = GraphLayout()
  private var mainNote: String?
  private var look = Look.standard
  private let scroll = UIScrollView()
  private let world = UIView()
  private let lines = CAShapeLayer()
  private var dots: [Dot] = []
  private var held: Int?
  private var link: CADisplayLink?
  private var behind: CFTimeInterval = 0
  private var flight: Flight?
  /// Someone moved or zoomed it, or else it keeps all of the map in view.
  private var isMoved = false

  /// Room in every direction: nobody gets to the edge of it.
  private static let side: CGFloat = 20_000
  private static let middle = SIMD2<Double>(repeating: side / 2)
  private static let zooms: ClosedRange<CGFloat> = 0.15...4

  /// A move to a place that isn't a finger's.
  private struct Flight {
    var from: (zoom: CGFloat, center: CGPoint)
    var to: (zoom: CGFloat, center: CGPoint)
    var start: CFTimeInterval
    static let time: CFTimeInterval = 0.45
  }

  private final class Dot {
    let layer = CALayer()
    let circle = CALayer()
    var name: CATextLayer?
    lazy var element = GraphNodeElement()
    var radius: CGFloat = 0

    func forgetName() {
      name?.removeFromSuperlayer()
      name = nil
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    accessibilityIdentifier = "graph"
    scroll.delegate = self
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.showsVerticalScrollIndicator = false
    scroll.showsHorizontalScrollIndicator = false
    scroll.scrollsToTop = false
    scroll.minimumZoomScale = Self.zooms.lowerBound
    scroll.maximumZoomScale = Self.zooms.upperBound
    world.frame = CGRect(x: 0, y: 0, width: Self.side, height: Self.side)
    scroll.contentSize = world.bounds.size
    lines.fillColor = nil
    world.layer.addSublayer(lines)
    scroll.addSubview(world)
    addSubview(scroll)

    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
    tap.delegate = self
    scroll.addGestureRecognizer(tap)
    // A swipe always moves the map: a note comes along only once it was held.
    let hold = UILongPressGestureRecognizer(target: self, action: #selector(heldNote))
    hold.minimumPressDuration = 0.25
    hold.delegate = self
    scroll.addGestureRecognizer(hold)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  // MARK: What it shows

  var count: Int { layout.nodes.count }

  func show(_ notes: [Note], links: [String: Set<String>], around center: String?) async {
    var next = layout
    let isFirst = next.nodes.isEmpty
    mainNote = center
    guard next.show(notes.map { ($0.id, $0.title) }, links: links, around: center) else {
      layout = next
      dots.forEach { $0.forgetName() }
      updateNames()
      return
    }
    // It comes up nearly settled: only the rest of it is there to watch.
    if isFirst { next = await next.settled(to: 0.12) }
    if look.reducesMotion { next = await next.settled() }
    guard !Task.isCancelled else { return }
    held = nil
    layout = next
    makeDots()
    if isFirst, bounds.width > 0 { place(fitting) }
    tick()
  }

  func apply(_ new: Look) {
    guard new != look else { return }
    look = new
    makeDots()
  }

  /// All of the map, in the middle.
  func showAll() {
    isMoved = false
    if look.reducesMotion { place(fitting) } else { flight = Flight(from: view, to: fitting, start: CACurrentMediaTime()) }
    tick()
  }

  // MARK: Where it looks

  private func still(_ change: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    change()
    CATransaction.commit()
  }

  private var zoom: CGFloat { scroll.zoomScale }

  /// What's between the bars.
  private var room: CGRect { bounds.inset(by: safeAreaInsets) }

  /// The zoom, and the place of the map in the middle between the bars.
  private var view: (zoom: CGFloat, center: CGPoint) {
    (zoom, CGPoint(x: (scroll.contentOffset.x + room.midX) / zoom, y: (scroll.contentOffset.y + room.midY) / zoom))
  }

  private func place(_ view: (zoom: CGFloat, center: CGPoint)) {
    scroll.zoomScale = view.zoom
    scroll.contentOffset = CGPoint(x: view.center.x * view.zoom - room.midX, y: view.center.y * view.zoom - room.midY)
    updateNames()
  }

  private var box: CGRect {
    let (low, high) = layout.bounds
    return CGRect(x: low.x + Self.side / 2, y: low.y + Self.side / 2, width: high.x - low.x, height: high.y - low.y)
  }

  private var fitting: (zoom: CGFloat, center: CGPoint) {
    let (box, room) = (self.box, self.room.insetBy(dx: 48, dy: 48))
    let zoom = min(1.5, room.width / max(1, box.width), room.height / max(1, box.height))
    return (min(Self.zooms.upperBound, max(Self.zooms.lowerBound, zoom)), CGPoint(x: box.midX, y: box.midY))
  }

  /// The nearest place that still has some of the map around the middle.
  private func inReach(_ offset: CGPoint) -> CGPoint {
    let (box, seen) = (self.box.applying(CGAffineTransform(scaleX: zoom, y: zoom)), room.insetBy(dx: room.width / 4, dy: room.height / 4))
    guard seen.width > 0, seen.height > 0 else { return offset }
    return CGPoint(
      x: min(box.maxX - seen.minX, max(box.minX - seen.maxX, offset.x)),
      y: min(box.maxY - seen.minY, max(box.minY - seen.maxY, offset.y)))
  }

  private func comeBack() {
    let offset = inReach(scroll.contentOffset)
    if offset != scroll.contentOffset { scroll.setContentOffset(offset, animated: !look.reducesMotion) }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard scroll.frame != bounds else { return }
    let before = view
    scroll.frame = bounds
    if !layout.nodes.isEmpty, bounds.width > 0 { place(isMoved ? before : fitting) }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    if !isMoved, !layout.nodes.isEmpty, bounds.width > 0 { place(fitting) }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil else {
      link?.invalidate()
      link = nil
      return
    }
    // A swipe to the right in the middle of a screen goes back, but here it
    // moves the map. The one from the edge stays.
    let screens = sequence(first: self as UIResponder, next: \.next).lazy.compactMap { $0 as? UIViewController }
    if let navigation = screens.compactMap(\.navigationController).first {
      navigation.interactiveContentPopGestureRecognizer?.require(toFail: scroll.panGestureRecognizer)
    }
    tick()
  }

  // MARK: Drawing

  private func makeDots() {
    still {
      lines.strokeColor = look.uiColor(.muted).withAlphaComponent(0.45).cgColor
      dots.forEach { $0.layer.removeFromSuperlayer() }
      dots = layout.nodes.map { node in
        let dot = Dot()
        let isCenter = node.id == mainNote
        dot.radius = 4 + min(10, CGFloat(node.links).squareRoot() * 2.2)
        let color = isCenter || node.links > 0 ? look.uiColor(.accent).withAlphaComponent(isCenter ? 1 : 0.8) : look.uiColor(.muted)
        dot.circle.bounds = CGRect(x: 0, y: 0, width: dot.radius * 2, height: dot.radius * 2)
        dot.circle.cornerRadius = dot.radius
        dot.circle.backgroundColor = color.cgColor
        if isCenter {
          let ring = CALayer()
          ring.frame = dot.circle.bounds.insetBy(dx: -5, dy: -5)
          ring.cornerRadius = dot.radius + 5
          ring.backgroundColor = look.uiColor(.accent).withAlphaComponent(0.25).cgColor
          dot.circle.addSublayer(ring)
        }
        dot.layer.addSublayer(dot.circle)
        world.layer.addSublayer(dot.layer)
        return dot
      }
      movedNotes()
      zoomed()
    }
  }

  /// The notes' places, after a step.
  private func movedNotes() {
    let path = CGMutablePath()
    for (dot, node) in zip(dots, layout.nodes) { dot.layer.position = Self.place(node) }
    for edge in layout.edges {
      path.move(to: Self.place(layout.nodes[edge.a]))
      path.addLine(to: Self.place(layout.nodes[edge.b]))
    }
    lines.path = path
  }

  private static func place(_ node: GraphLayout.Node) -> CGPoint { CGPoint(x: node.at.x + middle.x, y: node.at.y + middle.y) }

  /// The map gets larger, but not its lines and names, and its notes only a little.
  private func zoomed() {
    lines.lineWidth = 1 / zoom
    for index in dots.indices { size(index) }
    updateNames()
  }

  private var dotScale: CGFloat { max(0.6, min(1.4, zoom)) }

  private func size(_ index: Int) {
    let (dot, scale) = (dots[index], dotScale * (held == index ? 1.35 : 1))
    dot.layer.transform = CATransform3DMakeScale(1 / zoom, 1 / zoom, 1)
    dot.circle.transform = CATransform3DMakeScale(scale, scale, 1)
    dot.name?.position = CGPoint(x: 0, y: dot.radius * scale + 4)
  }

  /// Names of the notes in view, once there is room for them.
  private func updateNames() {
    let strength = min(1, max(0, (zoom - (dots.count < 60 ? 0.4 : 0.95)) / 0.15))
    let shown = CGRect(origin: scroll.contentOffset, size: bounds.size).insetBy(dx: -120, dy: -60)
    still {
      for (dot, node) in zip(dots, layout.nodes) {
        let strength = node.id == mainNote ? 1 : strength
        let isShown = strength > 0 && shown.contains(dot.layer.position.applying(CGAffineTransform(scaleX: zoom, y: zoom)))
        guard isShown else {
          dot.forgetName()
          continue
        }
        let name = dot.name ?? makeName(node, of: dot)
        name.opacity = Float(strength)
      }
    }
  }

  private func makeName(_ node: GraphLayout.Node, of dot: Dot) -> CATextLayer {
    let font = UIFont.preferredFont(forTextStyle: .caption2)
    let name = CATextLayer()
    let size = (node.title as NSString).size(withAttributes: [.font: font])
    name.string = node.title
    name.font = font
    name.fontSize = font.pointSize
    name.foregroundColor = look.uiColor(.textSoft).cgColor
    name.contentsScale = traitCollection.displayScale
    name.alignmentMode = .center
    name.truncationMode = .end
    name.anchorPoint = CGPoint(x: 0.5, y: 0)
    name.bounds = CGRect(x: 0, y: 0, width: min(160, ceil(size.width) + 2), height: ceil(size.height))
    name.position = CGPoint(x: 0, y: dot.radius * dotScale + 4)
    dot.layer.addSublayer(name)
    dot.name = name
    return name
  }

  // MARK: Time

  /// Runs for as long as something moves by itself.
  private func tick() {
    guard window != nil, link == nil, flight != nil || !layout.isStill else { return }
    behind = 0
    let link = CADisplayLink(target: Ticker(view: self), selector: #selector(Ticker.tick))
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  /// The link holds on to its target.
  private final class Ticker: NSObject {
    weak var view: GraphView?
    init(view: GraphView) { self.view = view }
    @objc func tick(_ link: CADisplayLink) {
      if let view { view.advance(link) } else { link.invalidate() }
    }
  }

  private func advance(_ link: CADisplayLink) {
    // Steps of the same size on any screen, and no more than a few at once.
    behind = min(behind + link.targetTimestamp - link.timestamp, 3.0 / 60)
    var steps = 0
    while behind >= 1.0 / 60 - 0.0005 {
      behind -= 1.0 / 60
      steps += 1
    }
    if steps > 0, !layout.isStill {
      for _ in 0..<steps { layout.step() }
      still { movedNotes() }
      // New names come into view as the notes move.
      if !scroll.isDragging, !scroll.isDecelerating { updateNames() }
    }
    if let flight {
      let part = min(1, max(0, (link.targetTimestamp - flight.start) / Flight.time))
      let eased = 1 - pow(1 - part, 3)
      // All of the map may still be settling.
      let (from, to) = (flight.from, isMoved ? flight.to : fitting)
      place((
        from.zoom * pow(to.zoom / from.zoom, eased),
        CGPoint(x: from.center.x + (to.center.x - from.center.x) * eased, y: from.center.y + (to.center.y - from.center.y) * eased)
      ))
      if part == 1 { self.flight = nil }
    }
    if flight == nil, layout.isStill {
      link.invalidate()
      self.link = nil
    }
  }

  // MARK: Fingers

  private func point(_ recognizer: UIGestureRecognizer) -> SIMD2<Double> {
    let place = recognizer.location(in: world)
    return SIMD2(place.x, place.y) - Self.middle
  }

  private func note(under recognizer: UIGestureRecognizer) -> Int? { layout.node(at: point(recognizer), within: 28 / zoom) }

  /// Nothing to hold on to where there is no note: that may still become a swipe.
  /// Nor with two fingers: they zoom.
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer is UILongPressGestureRecognizer, recognizer.view === scroll else { return super.gestureRecognizerShouldBegin(recognizer) }
    return scroll.pinchGestureRecognizer?.numberOfTouches ?? 0 < 2 && note(under: recognizer) != nil
  }

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    if let node = note(under: tap) { open(layout.nodes[node].id) }
  }

  @objc private func heldNote(_ hold: UILongPressGestureRecognizer) {
    switch hold.state {
    case .began:
      guard let node = note(under: hold) else { return }
      held = node
      isMoved = true
      if hasHaptics { UIImpactFeedbackGenerator(style: .medium, view: self).impactOccurred() }
      layout.hold(node, at: point(hold))
      size(node)
    case .changed:
      guard let held else { return }
      layout.hold(held, at: point(hold))
      still { movedNotes() }
    default:
      guard let node = held else { return }
      held = nil
      layout.release()
      size(node)
    }
    tick()
  }

  // MARK: VoiceOver

  override var accessibilityElements: [Any]? {
    get {
      dots.indices.compactMap { index in
        let place = dots[index].layer.position
        let middle = CGPoint(x: place.x * zoom - scroll.contentOffset.x, y: place.y * zoom - scroll.contentOffset.y)
        guard bounds.contains(middle) else { return nil }
        let (element, node) = (dots[index].element, layout.nodes[index])
        element.accessibilityContainer = self
        element.accessibilityLabel = node.title
        element.accessibilityIdentifier = "node-\(node.title)"
        element.accessibilityTraits = .button
        element.accessibilityFrameInContainerSpace = CGRect(x: middle.x - 22, y: middle.y - 22, width: 44, height: 44)
        element.activate = { [weak self] in self?.open(node.id) }
        return element
      }
    }
    set {}
  }
}

private final class GraphNodeElement: UIAccessibilityElement {
  var activate: () -> Void = {}

  override init() { super.init(accessibilityContainer: NSNull()) }

  override func accessibilityActivate() -> Bool {
    activate()
    return true
  }
}

extension GraphView: UIGestureRecognizerDelegate {
  /// A touch that stops the map isn't meant for a note.
  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { !scroll.isDecelerating && flight == nil }
}

extension GraphView: UIScrollViewDelegate {
  func viewForZooming(in scrollView: UIScrollView) -> UIView? { world }

  func scrollViewDidZoom(_ scrollView: UIScrollView) { still { zoomed() } }

  func scrollViewDidScroll(_ scrollView: UIScrollView) { if flight == nil { updateNames() } }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    flight = nil
    isMoved = true
  }

  func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
    flight = nil
    isMoved = true
  }

  func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset target: UnsafeMutablePointer<CGPoint>) {
    target.pointee = inReach(target.pointee)
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) { if !willDecelerate { comeBack() } }
  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { comeBack() }
  func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
    if !scroll.isDragging, !scroll.isDecelerating { comeBack() }
  }
}
