import SwiftUI
import UIKit

/// Opens one screen at a time. SwiftUI lets a screen open while another one is
/// still closing, and then leaves the bars of both standing.
final class Navigator {
  fileprivate(set) weak var controller: UINavigationController?
  private var next: (() -> Void)?
  private var turn = 0

  /// Runs `step`, which opens a screen: at once when nothing moves, or as soon
  /// as the screen that's closing is gone. While one opens it does nothing:
  /// that's a second tap on the same row.
  func whenStill(_ step: @escaping () -> Void) {
    guard let controller, let transition = controller.transitionCoordinator else { return step() }
    if let from = transition.viewController(forKey: .from), controller.viewControllers.contains(from) { return }
    // The last tap counts.
    next = step
    turn += 1
    let mine = turn
    transition.animate(alongsideTransition: nil) { [weak self] _ in
      Task { self?.run(mine) }
    }
    // Should a transition never say that it ended.
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(1))
      self?.run(mine)
    }
  }

  private func run(_ mine: Int) {
    guard mine == turn, let step = next else { return }
    next = nil
    step()
  }
}

/// Finds the navigation controller around a screen.
struct NavigationReader: UIViewControllerRepresentable {
  let navigator: Navigator

  final class Reader: UIViewController {
    var navigator: Navigator?

    override func viewWillAppear(_ animated: Bool) {
      super.viewWillAppear(animated)
      navigator?.controller = navigationController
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
