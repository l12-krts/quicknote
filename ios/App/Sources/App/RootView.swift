import QuickLook
import QuicknoteKit
import SwiftUI
import UIKit

struct RootView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.colorScheme) private var systemScheme
  @Environment(\.accessibilityReduceMotion) private var reducesMotion
  @State private var systemIsDark = UITraitCollection.current.userInterfaceStyle != .light

  private var look: Look { Look(app.preferences, isDark: systemIsDark, reducesMotion: reducesMotion) }
  private var followsSystem: Bool { app.preferences.theme(systemIsDark: true).isDark != app.preferences.theme(systemIsDark: false).isDark }

  var body: some View {
    @Bindable var app = app
    let look = look
    Group {
      if app.vaults.vaults.isEmpty {
        WelcomeView()
          .transition(.opacity)
      } else {
        MainView()
          .transition(.opacity)
      }
    }
    .animation(look.soft, value: app.vaults.vaults.isEmpty)
    .sheet(item: $app.sheet) { sheet in
      SheetView(sheet: sheet)
        .appearance(look, followsSystem: followsSystem)
    }
    .appearance(look, followsSystem: followsSystem)
    .background(SystemStyleReader(isDark: $systemIsDark))
  }
}

extension View {
  /// The look, for a screen or a sheet.
  func appearance(_ look: Look, followsSystem: Bool) -> some View {
    environment(\.look, look)
      .tint(look.accent)
      .fontDesign(look.interfaceFont.design)
      .foregroundStyle(look.text)
      .preferredColorScheme(followsSystem ? nil : look.theme.isDark ? .dark : .light)
  }
}

/// Knows whether the system is dark, also while the app's own theme overrides
/// it: the window scene isn't overridden.
private struct SystemStyleReader: UIViewRepresentable {
  @Binding var isDark: Bool

  final class Reader: UIView {
    var changed: ((Bool) -> Void)?
    private var registration: (any UITraitChangeRegistration)?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard let scene = window?.windowScene else { return }
      report(scene)
      if registration == nil {
        registration = scene.registerForTraitChanges([UITraitUserInterfaceStyle.self]) { [weak self] (scene: UIWindowScene, _: UITraitCollection) in
          self?.report(scene)
        }
      }
    }

    private func report(_ scene: UIWindowScene) { changed?(scene.traitCollection.userInterfaceStyle == .dark) }
  }

  func makeUIView(context: Context) -> Reader {
    let view = Reader()
    view.isUserInteractionEnabled = false
    view.changed = { isDark in
      Task { @MainActor in if self.isDark != isDark { self.isDark = isDark } }
    }
    return view
  }

  func updateUIView(_ view: Reader, context: Context) {}
}

/// The list and the screens opened from it.
struct MainView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @Namespace private var zoom

  var body: some View {
    @Bindable var app = app
    NavigationStack(path: $app.path) {
      HomeView()
        .navigationDestination(for: Route.self) { route in
          destination(route)
        }
    }
    .environment(\.zoomSpace, zoom)
    .overlay(alignment: .bottom) { ToastView() }
    .prompts()
    .quickLookPreview($app.quickLook)
  }

  @ViewBuilder
  private func destination(_ route: Route) -> some View {
    switch route {
    case .note(let id, let source, let isNew):
      if let store = app.store {
        NoteScreen(app: app, store: store, noteID: id, isNew: isNew)
          .id(id)
          .zoomed(from: source, in: zoom, isOn: !look.reducesMotion)
      }
    case .folder(let folder): FolderView(folder: folder)
    case .tag(let tag): TagView(tag: tag)
    case .tasks: TasksView()
    case .trash: TrashView()
    case .graph: GraphScreen(noteID: nil)
    case .localGraph(let id): GraphScreen(noteID: id)
    }
  }
}

extension EnvironmentValues {
  @Entry var zoomSpace: Namespace.ID?
}

extension View {
  /// Opens out of the row it was tapped on.
  @ViewBuilder
  fileprivate func zoomed(from source: String?, in space: Namespace.ID, isOn: Bool) -> some View {
    if let source, isOn { navigationTransition(.zoom(sourceID: source, in: space)) } else { modifier(FadeIn(isOn: !isOn)) }
  }

  @ViewBuilder
  func zoomSource(_ id: String, in space: Namespace.ID?) -> some View {
    // Without a clip shape: that would also cut the row where it stands, and
    // rows round only the corners of their card.
    if let space {
      matchedTransitionSource(id: id, in: space)
    } else {
      self
    }
  }
}

private struct FadeIn: ViewModifier {
  let isOn: Bool
  @State private var isShown = false

  func body(content: Content) -> some View {
    content
      .opacity(isShown || !isOn ? 1 : 0)
      .onAppear { withAnimation(.easeOut(duration: 0.25)) { isShown = true } }
  }
}

struct ToastView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look

  var body: some View {
    ZStack {
      if let toast = app.toast {
        HStack(spacing: 10) {
          Image(systemName: toast.icon).foregroundStyle(look.accent)
          Text(toast.text).font(look.font(.subheadline, .medium)).lineLimit(3)
          if let action = toast.action {
            Button(action) {
              toast.run?()
              app.hideToast()
            }
            .font(look.font(.subheadline, .semibold))
            .buttonStyle(.plain)
            .foregroundStyle(look.accent)
            .padding(.leading, 4)
          }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 13)
        .glassEffect(look.glass.interactive(), in: .capsule)
        .padding(.horizontal, 24)
        .padding(.bottom, 68)
        .onTapGesture { app.hideToast() }
        .transition(look.reducesMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .bottom)))
        .id(toast.id)
      }
    }
    .sensoryFeedback(.impact(weight: .light), trigger: app.toast) { _, new in app.preferences.haptics && new != nil }
  }
}

/// The sheets that can come up over anything.
private struct SheetView: View {
  let sheet: AppSheet
  @Environment(AppModel.self) private var app

  var body: some View {
    switch sheet {
    case .settings(let page): SettingsView(start: page)
    case .move(let id): FolderPicker(moving: .note(id))
    case .moveFolder(let path): FolderPicker(moving: .folder(path))
    case .conflicts: ConflictsView()
    case .heldDeletes: HeldDeletesView()
    }
  }
}
