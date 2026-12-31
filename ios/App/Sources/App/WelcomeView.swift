import QuicknoteKit
import SwiftUI

/// Before there is a vault: start one, or bring one over from the server.
struct WelcomeView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.look) private var look
  @State private var isShown = false

  var body: some View {
    VStack(spacing: 28) {
      Spacer()
      Image("Logo")
        .resizable()
        .scaledToFit()
        .frame(width: 112, height: 112)
        .scaleEffect(isShown || look.reducesMotion ? 1 : 0.8)
      VStack(spacing: 8) {
        Text("Quicknote").font(look.font(.largeTitle, .bold))
        Text("Your notes are plain Markdown files, on this phone and on your own server.")
          .font(look.font(.body))
          .foregroundStyle(look.muted)
          .multilineTextAlignment(.center)
      }
      .padding(.horizontal, 32)
      Spacer()
      GlassEffectContainer(spacing: 14) {
        VStack(spacing: 14) {
          Button {
            app.createVault(named: "Notes")
          } label: {
            Text("Start Writing").font(look.font(.headline)).frame(maxWidth: .infinity).padding(.vertical, 8)
          }
          .buttonStyle(.glassProminent)
          .tint(look.accentFill)
          .accessibilityIdentifier("start")
          Button {
            app.sheet = .settings(.sync)
          } label: {
            Text("Connect to a Sync Server").font(look.font(.headline)).frame(maxWidth: .infinity).padding(.vertical, 8)
          }
          .buttonStyle(.glass)
        }
      }
      .padding(.horizontal, 28)
      .padding(.bottom, 20)
    }
    .opacity(isShown ? 1 : 0)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(look.background)
    .onAppear { withAnimation(look.reducesMotion ? .easeOut(duration: 0.3) : .spring(duration: 0.6, bounce: 0.2)) { isShown = true } }
  }
}
