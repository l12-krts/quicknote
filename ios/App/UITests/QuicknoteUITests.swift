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

  /// What stands under a table stays there while the table is written in.
  func testBlocksKeepTheirRoom() {
    launch()
    let budget = note("Budget")
    app.swipeUp(velocity: .slow)
    settle()
    if !budget.exists || !budget.isHittable { app.swipeDown(velocity: .slow) }
    budget.tap()
    wait(text)
    settle(1.5)
    let pie = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Pie chart'")).firstMatch
    wait(pie)
    func gap() -> CGFloat { pie.frame.minY - element("cell-A5").frame.maxY }
    let before = gap()
    XCTAssertGreaterThan(before, 0)
    element("cell-B2").tap()
    let field = element("cell-field")
    wait(field)
    field.typeText("5")
    settle(1.2)
    print("ROOM before \(before), while editing \(gap())")
    XCTAssertEqual(gap(), before, accuracy: 1, "The table lost its room while it was edited")
    shoot("07b Under a table, editing")
    // A pause after a space doesn’t take the space.
    element("cell-A3").tap()
    settle(0.5)
    field.typeText(" and")
    field.typeText(" ")
    settle(1.2)
    field.typeText("drink")
    settle(1.2)
    XCTAssert((text.value as? String ?? "").contains("| Food and drink |"), text.value as? String ?? "")
    element("done").tap()
    settle(1.2)
    XCTAssertEqual(gap(), before, accuracy: 1, "The table lost its room after it was edited")
    shoot("07c Under a table, edited")
  }

  // MARK: Scrolling

  /// Blocks keep their place in the text and their size wherever the note is
  /// scrolled to: also halfway under the bars, and after a fling.
  func testBlocksStayWhileScrolling() {
    openEveryBlock()
    scrollThrough(from: 0.3, to: 0.72)
  }

  /// The same over the keyboard, which covers more of the blocks.
  func testBlocksStayWhileWriting() {
    openEveryBlock()
    element("note-title").tap()
    wait(app.keyboards.firstMatch)
    settle()
    scrollThrough(from: 0.2, to: 0.45)
    XCTAssert(app.keyboards.firstMatch.exists, "The keyboard went away, so this didn’t test what it’s for")
  }

  private func openEveryBlock() {
    app.launchArguments.append("-blocks")
    launch()
    note("Every block").tap()
    wait(text)
    settle(1.5)
  }

  /// Where everything in the note is on the screen. All in one look: one after
  /// the other, they'd be of different moments.
  private func places() -> [String: CGRect]? {
    func find(_ id: String, in part: any XCUIElementSnapshot) -> (any XCUIElementSnapshot)? {
      if part.identifier == id { return part }
      for child in part.children { if let found = find(id, in: child) { return found } }
      return nil
    }
    guard let screen = try? app.snapshot(), let text = find("note-text", in: screen) else { return nil }
    var parts: [String: CGRect] = [:]
    var twice: Set<String> = []
    func collect(_ part: any XCUIElementSnapshot) {
      let name = part.identifier.isEmpty ? part.label : part.identifier
      // What's off the screen has no place, or none to rely on.
      if !name.isEmpty, !name.contains("scroll bar"), part.frame.width > 0, part.frame.height > 0, part.frame.intersects(screen.frame) {
        let key = "\(part.elementType.rawValue) \(name.prefix(60))"
        if parts[key] != nil { twice.insert(key) }
        parts[key] = part.frame
      }
      part.children.forEach(collect)
    }
    text.children.forEach(collect)
    // Two of a name can't be told apart.
    return parts.filter { !twice.contains($0.key) }
  }

  /// Down the note and up again in small steps, then in flings. `from` and `to`:
  /// the part of the screen's height the finger has.
  private func scrollThrough(from high: Double, to low: Double) {
    // Where each part is in the note: on the screen, before any scrolling.
    var first: [String: CGRect] = [:]
    var worst: [String: (off: CGFloat, text: String)] = [:]
    var looks: [String: Int] = [:]
    /// Compares what's on the screen with what was seen before. Returns how far
    /// the note is scrolled, by where most of the parts are.
    @discardableResult
    func check(_ when: String) -> CGFloat? {
      guard let parts = places() else {
        XCTFail("The note wasn’t there, \(when)")
        return nil
      }
      let moves = parts.compactMap { name, frame in first[name].map { $0.minY - frame.minY } }.sorted()
      guard first.isEmpty || !moves.isEmpty else {
        XCTFail("Nothing on the screen was there before, \(when)")
        return nil
      }
      let scrolled = moves.isEmpty ? 0 : moves[moves.count / 2]
      for (name, frame) in parts {
        let now = frame.offsetBy(dx: 0, dy: scrolled)
        looks[name, default: 0] += 1
        guard let before = first[name] else {
          first[name] = now
          continue
        }
        let off = [now.minX - before.minX, now.minY - before.minY, now.width - before.width, now.height - before.height]
        let most = off.map(abs).max() ?? 0
        // Frames come rounded to the screen's pixels.
        if most > 1, most > worst[name]?.off ?? 0 {
          worst[name] = (most, "moved by \(off[0]), \(off[1]) and grew by \(off[2]), \(off[3]), on the screen at \(frame), \(when)")
        }
      }
      return scrolled
    }
    // Beside the blocks: in them a drag may be theirs.
    func drag(_ distance: CGFloat) {
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: distance > 0 ? low : high))
      start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -distance)), withVelocity: 500, thenHoldForDuration: 0.2)
      settle(0.3)
    }
    func fling(isDown: Bool) {
      let (top, bottom) = (app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: high)), app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: low)))
      (isDown ? bottom : top).press(forDuration: 0.05, thenDragTo: isDown ? top : bottom, withVelocity: 2500, thenHoldForDuration: 0)
      settle(1.5)
    }
    /// Until the note doesn't go any further. Not further than the top: a pull
    /// from there closes the note.
    func go(_ distance: CGFloat, _ when: String) {
      guard var at = check(when) else { return }
      for step in 1...80 {
        drag(distance)
        guard let now = check("\(when), step \(step)") else { return }
        if distance > 0 ? now - at < 2 : now < 2 {
          print("SCROLL \(when): \(step) steps, scrolled by \(now)")
          XCTAssertGreaterThan(step, 6, "Too few stops on the way to tell, \(when)")
          return
        }
        if step.isMultiple(of: 6) { shoot("Scroll, \(when), \(step)") }
        at = now
      }
      XCTFail("The note has no end, \(when)")
    }
    // Not the same steps, so that blocks stop at other places on the way up.
    go(130, "down")
    shoot("Scroll, the end")
    go(-117, "up")
    shoot("Scroll, back at the top")
    for _ in 0..<3 {
      fling(isDown: true)
      check("flung down")
    }
    for _ in 0..<8 {
      guard let at = check("flung up"), at > 2 else { break }
      fling(isDown: false)
    }

    for (name, frame) in first.sorted(by: { $0.value.minY < $1.value.minY }) { print("SCROLL \(looks[name] ?? 0)x \(name): \(frame)") }
    for (name, problem) in worst.sorted(by: { $0.value.off > $1.value.off }) { XCTFail("SCROLL “\(name)” \(problem.text)") }
    let expected = [
      "Image, Ridge", "cell-A1", "cell-D4", "sin(x)", "Graph of", "Pie chart", "Image, Valley", "Image, Small", "Hut dinner", "Plan", "Gone", "Far away", "Tap to load", "What is the period",
    ]
    for part in expected { XCTAssert(looks.contains { $0.key.contains(part) && $0.value > 2 }, "“\(part)” wasn’t seen") }
    // As high as their width and the picture's shape make them. A block has the
    // whole row, also around a picture that's 160 wide.
    let row = app.frame.width - 44
    for (name, height) in [("Image, Ridge", row * 500 / 900), ("Image, Small", 160 * 500 / 900), ("Image, Valley", row * 1500 / 900)] {
      guard let frame = first.first(where: { $0.key.contains(name) })?.value else { continue }
      XCTAssertEqual(frame.height, height, accuracy: 1.5, "\(name) doesn’t have its picture’s shape")
    }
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

  /// Opening and closing faster than the screens move. The simulator is slower
  /// than a phone, so the gaps are longer than a hand's.
  func testFastTaps() {
    for how in ["back", "edge", "drag"] { fastTaps(how, gaps: [0.35, 0.85], counts: [2, 4]) }
  }

  /// All of it takes half an hour each: the workflow runs these only when asked to.
  func testFastTapsOnBack() { fastTaps("back") }
  func testFastTapsWithEdgeSwipes() { fastTaps("edge") }
  func testFastTapsWithDrags() { fastTaps("drag") }

  private func fastTaps(_ how: String, gaps: [Double] = [0.15, 0.35, 0.6, 0.85, 1.1, 1.4, 1.8], counts: [Int] = [2, 3, 4, 6]) {
    launch()
    settle(1.5)
    func tap(_ element: XCUIElement) -> CGRect { CGRect(x: element.frame.midX, y: element.frame.midY, width: 0, height: 0) }
    let opens = [("new", tap(element("newNote"))), ("row", tap(note("Weekend in the hills")))]
    // Swipes start where the list has no row.
    let y = app.staticTexts["Today"].firstMatch.frame.midY
    let close: CGRect
    switch how {
    case "back":
      note("Weekend in the hills").tap()
      wait(text)
      settle(1.5)
      close = tap(app.navigationBars.buttons.element(boundBy: 0))
      goBack()
    case "edge": close = CGRect(x: 1, y: y, width: 330, height: 0)
    default: close = CGRect(x: 200, y: y, width: 0, height: 300)
    }
    for (what, open) in opens {
      for gap in gaps {
        for count in counts {
          let round = "\(what) \(how) \(Int(gap * 1000)) ms x\(count)"
          let touches = (0..<count).map { NSValue(cgRect: $0.isMultiple(of: 2) ? open : close) }
          if let problem = FastTaps.play(touches, gap: gap) { return XCTFail(problem) }
          if !comesToRest(round) {
            app.terminate()
            launch()
            settle(1)
          }
        }
      }
    }
  }

  /// One screen or the other, never the bars of both; and from there, the way
  /// back to the list and into a note.
  private func comesToRest(_ round: String) -> Bool {
    settle(1)
    struct Bars: Equatable {
      var list = false, compose = false, note = false, tools = false
      var isList: Bool { list && compose && !note && !tools }
      var isNote: Bool { note && !list && !compose }
    }
    // All in one look: one after the other, they'd be of different moments.
    func look() -> Bars {
      var ids: Set<String> = []
      func collect(_ part: any XCUIElementSnapshot) {
        ids.insert(part.identifier)
        part.children.forEach(collect)
      }
      if let screen = try? app.snapshot() { collect(screen) }
      return Bars(list: ids.contains("settings"), compose: ids.contains("newNote"), note: ids.contains("note-menu"), tools: ids.contains("attach"))
    }
    var same = 0
    var last = Bars()
    let start = Date()
    while same < 3, Date().timeIntervalSince(start) < 25 {
      let now = look()
      same = now == last && (now.isList || now.isNote) ? same + 1 : 0
      last = now
      settle(0.3)
    }
    let seconds = String(format: "%.1f", Date().timeIntervalSince(start))
    print("FAST \(round): \(last.isList ? "list" : last.isNote ? "note" : "\(last)"), \(seconds) s")
    shoot("Fast, \(round)")
    guard same >= 3 else {
      XCTFail("\(round): \(last)")
      print(app.debugDescription)
      return false
    }
    if last.isNote {
      app.navigationBars.buttons.element(boundBy: 0).tap()
      guard element("settings").waitForExistence(timeout: 5) else {
        XCTFail("\(round): no way back")
        return false
      }
      settle(1)
    }
    guard note("Weekend in the hills").isHittable, !element("attach").exists else {
      XCTFail("\(round): the list doesn’t answer, or a note’s bar is still there")
      shoot("Fast, \(round), after")
      return false
    }
    return true
  }

  /// Recorded by the build, which makes pictures of the moments marked here.
  func testMotion() {
    launch()
    // While the app stands still, as it does right after a start in a simulator
    // that's being filmed, a tap passes for a long press.
    settle(4)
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

    mark("search")
    app.searchFields.firstMatch.tap()
    settle(1.5)
    closeSearch()
    settle(1)

    row.press(forDuration: 1.2)
    waitForPreview()
    settle()
    mark("preview")
    tapPreview()
    wait(text)
    settle(1.5)
    mark("swipe after a preview")
    swipeFromEdge(y: 0.45, holding: 0.6)
    wait(element("settings"))
    settle(1)

    row.tap()
    wait(text)
    settle(1.5)
    mark("swipe")
    swipeFromEdge(y: 0.45, holding: 0.6)
    wait(element("settings"))
    settle(1)

    row.tap()
    wait(text)
    settle(1.5)
    openGraph()
    mark("graph")
    FastTaps.play([NSValue(cgRect: CGRect(x: 300, y: 600, width: -130, height: -170))], gap: 0.1)
    settle(2)
  }

  // MARK: Gestures

  /// From the edge to the middle of the screen. `y`: how far down.
  private func swipeFromEdge(y: Double, holding: Double = 0) {
    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.002, dy: y))
    let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: y))
    start.press(forDuration: 0.02, thenDragTo: end, withVelocity: 700, thenHoldForDuration: holding)
  }

  /// What's in the preview itself is hidden from tests, but its menu isn't.
  private func waitForPreview() { wait(app.buttons["Duplicate"].firstMatch, "No preview, or no menu under it") }
  private func tapPreview() { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap() }

  private func closeSearch() {
    let button = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'close' OR label CONTAINS[c] 'cancel'")).firstMatch
    if !button.exists { print(app.debugDescription) }
    button.tap()
  }

  private func openGraph() {
    element("note-menu").tap()
    app.buttons["Graph"].firstMatch.tap()
    wait(element("graph"))
    wait(element("node-Hut dinner"))
    settle(2)
  }

  /// The swipe goes back from everywhere: on the title, a picture, the text, a
  /// checkbox, an empty place, and while writing.
  func testEdgeSwipe() {
    func swipe(_ y: Double, holding: Double = 0, _ message: String) {
      swipeFromEdge(y: y, holding: holding)
      if !element("settings").waitForExistence(timeout: 4) {
        shoot("Failed, \(message)")
        XCTFail(message)
        goBack()
      }
      settle()
    }
    launch()
    settle(1.5)
    for y in [0.14, 0.18, 0.28, 0.38, 0.5, 0.55, 0.7, 0.85] {
      note("Weekend in the hills").tap()
      wait(text)
      settle(1.5)
      swipe(y, "A swipe \(y) down doesn’t go back")
    }
    for y in [0.18, 0.3] {
      note("Hut dinner").tap()
      wait(text)
      settle(1.5)
      text.tap()
      wait(app.keyboards.firstMatch)
      settle()
      swipe(y, "A swipe \(y) down doesn’t go back while writing")
    }
    for (round, y) in [0.5, 0.28, 0.85, 0.5, 0.14].enumerated() {
      note("Weekend in the hills").press(forDuration: 1.2)
      waitForPreview()
      settle()
      tapPreview()
      wait(text)
      settle(1.5)
      swipe(y, holding: round.isMultiple(of: 2) ? 0 : 0.5, "A swipe \(y) down doesn’t go back from a note opened from its preview")
    }
    element("newNote").tap()
    wait(app.keyboards.firstMatch)
    settle()
    swipeFromEdge(y: 0.3)
    XCTAssert(element("settings").waitForExistence(timeout: 4), "A swipe doesn’t go back from a new note")
    settle()
    // Out of a folder one screen at a time.
    element("folder-Recipes").tap()
    wait(note("Hut dinner"))
    settle()
    note("Hut dinner").tap()
    wait(text)
    settle(1.5)
    swipeFromEdge(y: 0.5)
    wait(note("Hut dinner"), "A swipe out of a folder’s note doesn’t lead to the folder")
    settle()
    XCTAssertFalse(element("settings").exists, "One swipe closed two screens")
  }

  func testPreview() {
    launch()
    settle()
    let row = note("Weekend in the hills")
    row.press(forDuration: 1.2)
    waitForPreview()
    settle()
    shoot("26 Preview")
    tapPreview()
    wait(text, "A tap on the preview doesn’t open the note")
    settle(1.5)
    shoot("27 Opened from the preview")
    XCTAssertEqual(element("note-title").value as? String, "Weekend in the hills")
    goBack()

    // A tap next to it only closes it, and the menu still works.
    row.press(forDuration: 1.2)
    waitForPreview()
    settle()
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.66)).tap()
    settle(1.2)
    XCTAssertFalse(text.exists)
    XCTAssert(row.isHittable)
    row.press(forDuration: 1.2)
    wait(app.buttons["Duplicate"].firstMatch)
    app.buttons["Duplicate"].firstMatch.tap()
    settle(1.5)
    XCTAssert(element("home-status").label.contains("11 Notes"), element("home-status").label)
    // A swipe on the row does what it did.
    note("Hut dinner").swipeLeft()
    settle()
    shoot("28 Swiped row")
  }

  /// The list stays where it is when the search opens.
  func testSearchStays() {
    launch()
    settle()
    let status = element("home-status")
    let before = status.frame.minY
    app.searchFields.firstMatch.tap()
    wait(app.keyboards.firstMatch)
    settle(1.2)
    shoot("29 Search, open")
    XCTAssertEqual(status.frame.minY, before, accuracy: 0.5, "The list jumped as the search opened")
    closeSearch()
    settle(1.2)
    XCTAssertEqual(status.frame.minY, before, accuracy: 0.5, "The list jumped as the search closed")
  }

  func testGraph() {
    launch()
    settle(1.5)
    note("Weekend in the hills").tap()
    wait(text)
    settle()
    openGraph()
    shoot("30 Graph")
    let (node, other) = (element("node-Hut dinner"), element("node-Weekend in the hills"))
    func places() -> (CGPoint, CGPoint) { (CGPoint(x: node.frame.midX, y: node.frame.midY), CGPoint(x: other.frame.midX, y: other.frame.midY)) }
    let graph = element("graph").frame
    func at(_ x: Double, _ y: Double) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)) }

    // Slowly: as far as the finger, and no further. Starting on a note, too.
    for start in [CGPoint(x: 60, y: graph.maxY - 180), places().0] {
      let before = places()
      at(start.x, start.y).press(forDuration: 0.02, thenDragTo: at(start.x + 60, start.y - 90), withVelocity: 150, thenHoldForDuration: 0.4)
      settle()
      let after = places()
      print("GRAPH slow drag moved \(after.0.x - before.0.x), \(after.0.y - before.0.y)")
      XCTAssertEqual(after.0.x - before.0.x, 60, accuracy: 14)
      XCTAssertEqual(after.0.y - before.0.y, -90, accuracy: 14)
      XCTAssertEqual(after.0.x - after.1.x, before.0.x - before.1.x, accuracy: 1, "One note moved without the others")
      element("graph-all").tap()
      settle(1)
    }

    // Quickly: it glides on.
    let before = places()
    FastTaps.play([NSValue(cgRect: CGRect(x: 60, y: graph.maxY - 180, width: 0, height: -90))], gap: 0.1)
    settle(0.1)
    let soon = places()
    settle(2)
    let after = places()
    print("GRAPH flick of 90 moved \(soon.0.y - before.0.y), then \(after.0.y - before.0.y)")
    XCTAssertLessThan(after.0.y - before.0.y, -130, "A flick doesn’t glide on")
    shoot("31 Graph, moved")
    element("graph-all").tap()
    settle(1)
    XCTAssertEqual(places().0.x, before.0.x, accuracy: 3)
    XCTAssertEqual(places().0.y, before.0.y, accuracy: 3)

    // A held note comes along, and the others stay more or less.
    let held = places()
    at(held.0.x, held.0.y).press(forDuration: 0.6, thenDragTo: at(held.0.x, held.0.y + 120), withVelocity: 200, thenHoldForDuration: 0.3)
    shoot("32 Graph, a note dragged")
    settle(2)
    func distance() -> CGFloat { hypot(places().0.x - places().1.x, places().0.y - places().1.y) }
    let apart = distance()
    // A slow simulator misses the start of it.
    element("graph").pinch(withScale: 4, velocity: 3)
    settle()
    shoot("33 Graph, closer")
    print("GRAPH pinched from \(apart) to \(distance())")
    XCTAssertGreaterThan(distance(), apart * 1.3, "Two fingers don’t zoom")
    element("graph-all").tap()
    settle(2)
    node.tap()
    settle(1.5)
    XCTAssertEqual(element("note-title").value as? String, "Hut dinner", "A tap doesn’t open a note of the graph")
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
