import OSLog
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Moves one screen at a time. The system lets a screen open while another one
/// is still closing, and close while it's still opening. Done quickly, that
/// leaves the bars of both standing.
final class Navigator {
  fileprivate(set) weak var controller: UINavigationController?
  /// Closes the screen on top.
  var back: () -> Void = {}
  private var next: (() -> Void)?
  private var turn = 0
  private lazy var gate = TouchGate(navigator: self)
  private lazy var edge = EdgeSwipe(navigator: self)

  fileprivate func attach(to controller: UINavigationController?) {
    guard let controller else { return }
    self.controller = controller
    if let window = controller.view.window, gate.view !== window {
      window.addGestureRecognizer(gate)
      window.addGestureRecognizer(edge)
    }
  }

  fileprivate enum Movement {
    case opening, closing(UIView?)
  }

  fileprivate var movement: Movement? {
    guard let controller, let transition = controller.transitionCoordinator, let from = transition.viewController(forKey: .from) else { return nil }
    return controller.viewControllers.contains(from) ? .opening : .closing(from.view)
  }

  /// Runs `step`, which opens a screen: at once when nothing moves, or as soon
  /// as the screen that's closing is gone. While one opens it does nothing:
  /// that's a second tap on the same row.
  func whenStill(_ step: @escaping () -> Void) {
    switch movement {
    case nil: step()
    case .opening: break
    case .closing: afterMovement(step)
    }
  }

  /// The last one counts.
  fileprivate func afterMovement(_ step: @escaping () -> Void) {
    next = step
    turn += 1
    let mine = turn
    controller?.transitionCoordinator?.animate(alongsideTransition: nil) { [weak self] _ in
      Task { self?.run(mine) }
    }
    // Should a transition never say that it ended.
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(1.5))
      self?.run(mine)
    }
  }

  private func run(_ mine: Int) {
    guard mine == turn, let step = next else { return }
    next = nil
    step()
  }
}

/// Takes the touches that would interrupt a screen on its way in or out. One
/// that was meant to close the screen does so when it has arrived.
private final class TouchGate: UIGestureRecognizer, UIGestureRecognizerDelegate {
  private weak var navigator: Navigator?
  private var start = CGPoint.zero
  /// Should a transition never end, the app must still take touches.
  private weak var transition: AnyObject?
  private var since = ContinuousClock.now

  init(navigator: Navigator) {
    self.navigator = navigator
    super.init(target: nil, action: nil)
    delaysTouchesBegan = true
    delegate = self
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let navigator, let controller = navigator.controller, controller.presentedViewController == nil, let movement = navigator.movement else { return false }
    if transition !== controller.transitionCoordinator {
      transition = controller.transitionCoordinator
      since = .now
    } else if ContinuousClock.now - since > .seconds(2) {
      return false
    }
    switch movement {
    case .opening: return true
    case .closing(let leaving):
      // The list under it may be tapped already: `whenStill` waits.
      guard let view = touch.view else { return true }
      return view.isDescendant(of: controller.navigationBar) || leaving.map(view.isDescendant(of:)) ?? false
    }
  }

  override func canPrevent(_ other: UIGestureRecognizer) -> Bool { true }
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    guard state == .possible, let touch = touches.first else { return }
    start = touch.location(in: view)
    state = .began
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { state = .changed }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .cancelled }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    if let touch = touches.first, closes(from: start, to: touch.location(in: view)) { goBack() }
    state = .ended
  }

  /// A tap on the back button, or a swipe that closes a screen.
  private func closes(from start: CGPoint, to end: CGPoint) -> Bool {
    let (x, y) = (end.x - start.x, end.y - start.y)
    if x > 60, x > abs(y) { return true }
    if y > 100, y > abs(x) { return true }
    guard abs(x) < 20, abs(y) < 20, let bar = navigator?.controller?.navigationBar else { return false }
    let place = bar.convert(end, from: view)
    return bar.bounds.contains(place) && (bar.effectiveUserInterfaceLayoutDirection == .rightToLeft ? place.x > bar.bounds.width - 80 : place.x < 80)
  }

  private func goBack() {
    guard let navigator else { return }
    if navigator.movement == nil { navigator.back() } else { navigator.afterMovement { [weak navigator] in navigator?.back() } }
  }
}

/// A swipe from the edge always goes back. The system's own follows the finger,
/// but it gives way when something in the screen wants the touch, as a text being
/// written does. This one only steps in when nothing has moved by the end.
private final class EdgeSwipe: UIScreenEdgePanGestureRecognizer, UIGestureRecognizerDelegate {
  private weak var navigator: Navigator?
  private weak var screen: UIViewController?
  private var isTaken = false

  init(navigator: Navigator) {
    self.navigator = navigator
    super.init(target: nil, action: nil)
    addTarget(self, action: #selector(swiped))
    edges = Self.isMirrored ? .right : .left
    cancelsTouchesInView = false
    delegate = self
  }

  private static var isMirrored: Bool { UIApplication.shared.userInterfaceLayoutDirection == .rightToLeft }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard let navigator, let controller = navigator.controller else { return false }
    return controller.viewControllers.count > 1 && controller.presentedViewController == nil && navigator.movement == nil
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

  @objc private func swiped() {
    guard let navigator, let controller = navigator.controller else { return }
    if state == .began {
      isTaken = false
      screen = controller.topViewController
    }
    if navigator.movement != nil { isTaken = true }
    guard state == .ended, !isTaken else { return }
    let side: CGFloat = Self.isMirrored ? -1 : 1
    let (way, speed) = (translation(in: view).x * side, velocity(in: view).x * side)
    guard speed > -100, way > 90 || way > 30 && speed > 400 else { return }
    // The system's may still be about to start with the same last touch.
    Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(60))
      guard let screen = self?.screen, navigator.movement == nil, controller.topViewController === screen else { return }
      log.notice("Edge swipe: the system left it to us")
      navigator.back()
    }
  }
}

/// Finds the navigation controller around a screen.
struct NavigationReader: UIViewControllerRepresentable {
  let navigator: Navigator

  final class Reader: UIViewController {
    var navigator: Navigator?

    override func viewWillAppear(_ animated: Bool) {
      super.viewWillAppear(animated)
      navigator?.attach(to: navigationController)
    }

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      navigator?.attach(to: navigationController)
    }
  }

  func makeUIViewController(context: Context) -> Reader {
    let reader = Reader()
    reader.navigator = navigator
    reader.view.isUserInteractionEnabled = false
    return reader
  }

  func updateUIViewController(_ reader: Reader, context: Context) {}
}
