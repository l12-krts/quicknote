import BackgroundTasks
import QuicknoteKit
import SwiftUI

@main
struct QuicknoteApp: App {
  @State private var app = AppModel.start()
  @Environment(\.scenePhase) private var phase

  static let refreshTask = "com.l12.quicknote.sync"

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(app)
    }
    .onChange(of: phase) { _, phase in
      switch phase {
      case .active: app.cameToFront()
      case .background:
        app.wentToBackground()
        Self.scheduleRefresh()
      default: break
      }
    }
    .backgroundTask(.appRefresh(Self.refreshTask)) {
      await Self.scheduleRefresh()
      await app.syncInBackground()
    }
  }

  private static func scheduleRefresh() {
    let request = BGAppRefreshTaskRequest(identifier: refreshTask)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 30 * 60)
    try? BGTaskScheduler.shared.submit(request)
  }
}
