import XCTest

/// Walks through the app with the demo notes, and leaves a picture of each
/// screen behind. The build attaches them to its run.
@MainActor
final class QuicknoteUITests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws {
    continueAfterFailure = true
    app.launchArguments = ["-demo"]
  }

  override func tearDown() async throws {
    if (testRun?.failureCount ?? 0) > 0 { shoot("Failed, \(name)") }
  }

  private func launch() {
    XCUIDevice.shared.appearance = .dark
    XCUIDevice.shared.orientation = .portrait
    app.launch()
    XCTAssert(note("Everything at once").waitForExistence(timeout: 30))
  }

  private func shoot(_ name: String) {
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    picture.name = name
    picture.lifetime = .keepAlways
    add(picture)
  }

  private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
  private func note(_ title: String) -> XCUIElement { element("note-\(title)") }

  private func wait(_ element: XCUIElement, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
    XCTAssert(element.waitForExistence(timeout: 10), message.isEmpty ? "\(element) didn’t come up" : message, file: file, line: line)
  }

  private func settle(_ seconds: Double = 0.8) { Thread.sleep(forTimeInterval: seconds) }

  private func goBack() {
    app.navigationBars.buttons.element(boundBy: 0).tap()
    wait(element("settings"))
    settle()
  }

  private var text: XCUIElement { element("note-text") }

  func testListAndNote() {
    launch()
    settle(1.5)
    shoot("01 Notes")
    note("Everything at once").tap()
    wait(text)
    settle(1.5)
    shoot("02 Note")
    text.swipeUp()
    settle()
    shoot("03 Note, further down")
    goBack()

    XCUIDevice.shared.appearance = .light
    settle(3)
    shoot("04 Notes, light")
    note("Weekend in the hills").tap()
    wait(text)
    settle(1.5)
    shoot("05 Picture, tasks and a callout")
  }

  func testBlocks() {
    launch()
    let budget = note("Budget")
    app.swipeUp(velocity: .slow)
    settle()
    shoot("05b Notes, scrolled")
    if !budget.exists || !budget.isHittable { app.swipeDown(velocity: .slow) }
    budget.tap()
    wait(text)
    settle(1.5)
    shoot("06 Table and pie chart")
    let cell = element("cell-B2")
    wait(cell)
    cell.tap()
    let field = element("cell-field")
    wait(field)
    settle()
    shoot("07 Editing a cell")
    field.typeText("5")
    element("done").tap()
    settle(1.2)
    XCTAssert((text.value as? String ?? "").contains("9005"), "The cell’s new number isn’t in the note")
    goBack()

    let folder = element("folder-Study")
    for _ in 0..<4 where !folder.exists || !folder.isHittable { app.swipeDown() }
    folder.tap()
    let waves = note("Waves")
    wait(waves)
    settle()
    shoot("08 Folder")
    waves.tap()
    wait(text)
    settle(1.5)
    shoot("09 Math, graph and spoiler")
  }

  func testWriting() {
    launch()
    element("newNote").tap()
    let title = element("note-title")
    wait(title)
    settle()
    title.typeText("Shopping")
    title.typeText("\n")
    text.typeText("- [ ] Milk\nBread\n\nSome **bold** words")
    settle()
    shoot("10 Writing")
    let written = text.value as? String ?? ""
    XCTAssert(written.contains("- [ ] Milk\n- [ ] Bread\n"), "Return didn’t go on with the checklist: \(written)")
    XCTAssert(written.contains("Some **bold** words"), written)
    text.typeText("\n:tab")
    settle()
    shoot("11 Block menu")
    element("done").tap()
    settle()
    shoot("12 Written")
    goBack()
    wait(note("Shopping"))
    XCTAssert(element("home-status").label.contains("11 Notes"), element("home-status").label)
  }

  func testCustomize() {
    launch()
    element("settings").tap()
    wait(element("settings-theme"))
    settle()
    shoot("13 Settings")
    element("settings-theme").tap()
    settle()
    shoot("14 Colors")
    element("settings-done").tap()
    settle()
    for (index, page) in ["shape", "bars", "list", "home", "editor"].enumerated() {
      element("settings").tap()
      wait(element("settings-\(page)"))
      element("settings-\(page)").tap()
      settle()
      shoot("\(15 + index) Settings, \(page)")
      if page == "list" { app.buttons["Gallery"].firstMatch.tap() }
      element("settings-done").tap()
      settle()
    }
    shoot("20 Gallery")
  }

  func testVaultsSearchAndGraph() {
    launch()
    element("vault-menu").tap()
    settle()
    shoot("21 Vaults")
    app.buttons["Work"].firstMatch.tap()
    settle(1.2)
    shoot("22 Empty vault")
    element("vault-menu").tap()
    app.buttons["Notes"].firstMatch.tap()
    wait(note("Everything at once"))

    let search = app.searchFields.firstMatch
    wait(search)
    search.tap()
    search.typeText("hut")
    wait(note("Hut dinner"))
    settle()
    shoot("23 Search")
  }

  /// Opening and closing faster than the screens move.
  func testFastTaps() {
    launch()
    settle(1.5)
    let compose = element("newNote").frame
    let row = note("Weekend in the hills").frame
    note("Weekend in the hills").tap()
    wait(text)
    settle(1.5)
    let back = app.navigationBars.buttons.element(boundBy: 0).frame
    goBack()
    settle()
    for (name, open) in [("compose", compose), ("row", row)] {
      for gap in [0.1, 0.18, 0.27, 0.36, 0.5, 0.7] {
        let pair = [open, back].map { NSValue(cgPoint: CGPoint(x: $0.midX, y: $0.midY)) }
        let round = "\(name), \(Int(gap * 1000)) ms"
        if let problem = FastTaps.tap(Array(repeating: pair, count: 5).flatMap(\.self), gap: gap) { return XCTFail(problem) }
        settle(2.5)
        // One screen or the other, never the bars of both.
        let (list, editor) = (element("settings").exists, element("note-menu").exists)
        print("FAST \(round): list \(list), note \(editor)")
        if list == editor {
          XCTFail("\(round): \(list ? "the bars of the list and of a note" : "no bars")")
          shoot("Stuck, \(round)")
          app.terminate()
          launch()
          settle(1.5)
          continue
        }
        if editor { goBack() }
        // And it still works.
        note("Weekend in the hills").tap()
        if !text.waitForExistence(timeout: 5) || !text.isHittable {
          XCTFail("\(round): a note doesn’t open any more")
          shoot("Stuck after, \(round)")
          app.terminate()
          launch()
          settle(1.5)
          continue
        }
        settle()
        goBack()
      }
    }
  }

  /// Recorded by the build, which makes pictures of the moments marked here.
  func testMotion() {
    launch()
    settle(1.5)
    func mark(_ name: String) { print("MARK \(name) \(Date().timeIntervalSince1970)") }
    let row = note("Weekend in the hills")
    mark("open")
    row.tap()
    wait(text)
    settle(1.5)
    mark("back")
    app.navigationBars.buttons.element(boundBy: 0).tap()
    wait(element("settings"))
    settle(1.5)
    // The first keyboard after a start takes the longest to load, so twice.
    for name in ["compose", "again"] {
      mark(name)
      element("newNote").tap()
      let title = element("note-title")
      wait(title)
      wait(app.keyboards.firstMatch, "The keyboard didn’t come up in a new note")
      settle(1.5)
      let back = app.navigationBars.buttons.element(boundBy: 0)
      XCTAssertLessThan(back.frame.minX, 20, "The new note stopped before it was fully open")
      XCTAssertGreaterThanOrEqual(title.frame.minY, back.frame.maxY, "The title is under the back button")
      settle(1)
      goBack()
      settle(1)
    }
  }

  /// The whole way to a real server and back, when there is one.
  func testSync() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let url = environment["QN_SERVER_URL"], let key = environment["QN_SERVER_KEY"] else { throw XCTSkip("No sync server") }
    launch()
    element("settings").tap()
    wait(element("settings-sync"))
    element("settings-sync").tap()
    let address = element("server-url")
    wait(address)
    address.tap()
    address.typeText(url)
    element("server-key").tap()
    element("server-key").typeText(key)
    shoot("24 Sync, connecting")
    element("connect").tap()
    let upload = element("upload-vault")
    if !upload.waitForExistence(timeout: 20) {
      let problem = app.staticTexts["connect-error"].firstMatch
      XCTFail("Couldn’t connect: \(problem.exists ? problem.label : "no message")")
      return
    }
    upload.tap()
    let synced = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Synced'")).firstMatch
    XCTAssert(synced.waitForExistence(timeout: 30), "It didn’t sync")
    settle()
    shoot("25 Synced")
  }
}
