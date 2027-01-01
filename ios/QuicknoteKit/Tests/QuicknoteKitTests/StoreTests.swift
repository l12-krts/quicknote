import Foundation
import Testing

@testable import QuicknoteKit

/// A folder of its own, gone after the test.
final class Scratch {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("qn-\(UUID().uuidString)")
  var folder: VaultFolder { VaultFolder(root: url) }

  init() { try! FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
  deinit { try? FileManager.default.removeItem(at: url) }

  func write(_ path: String, _ text: String) { _ = try! folder.write(path, Data(text.utf8)) }
  func read(_ path: String) -> String? { try? folder.readText(path) }
  func content(_ path: String) -> String? { read(path).map { NoteFile(parsing: $0).content } }
  /// As another app would: with another time.
  func change(_ path: String, _ text: String) throws {
    write(path, text)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 5)], ofItemAtPath: url.appendingPathComponent(path).path)
  }
  var notes: [String] { folder.scan().filter { !$0.isFolder }.map(\.path) }
}

@MainActor
@Suite struct StoreTests {
  let scratch = Scratch()
  let store: VaultStore

  init() { store = VaultStore(id: "v", folder: scratch.folder) }

  @Test func loadsWhatIsThere() async {
    scratch.write("Plan.md", "<!-- quicknote: {\"id\":\"n-1\",\"updatedAt\":\"2026-01-02T00:00:00.000Z\",\"pinned\":true} -->\nText")
    scratch.write("Work/Deep/Other.md", "No header")
    scratch.write("attachments/pic.png", "x")
    scratch.write("Old.assets/in.md", "not a note")
    await store.load()
    #expect(store.list.map(\.title) == ["Other", "Plan"])
    #expect(store.note("n-1")?.isPinned == true)
    #expect(store.folders == ["Work", "Work/Deep"])
    #expect(store.file("attachments/pic.png") != nil)
    #expect(store.note(at: "work/deep/OTHER.md")?.id == "p:work/deep/other.md")
    // Reading changes nothing.
    await store.flush()
    #expect(scratch.read("Work/Deep/Other.md") == "No header")
  }

  @Test func anEditorBehindTheNoteTakesNothingBack() async throws {
    let start = "one\ntwo\nthree\n"
    scratch.write("A.md", start)
    await store.load()
    let id = try #require(store.note(at: "A.md")?.id)

    // A sync added a line; the editor hasn't seen it when the next key comes.
    store.setContent(id, "one\ntwo\nthree\nfrom the desktop\n")
    #expect(store.edit(id, from: start, to: "one, typed\ntwo\nthree\n") == "one, typed\ntwo\nthree\nfrom the desktop\n")
    #expect(store.note(id)?.content == "one, typed\ntwo\nthree\nfrom the desktop\n")
    #expect(store.list.count == 1)

    // In step: just the new text.
    let now = try #require(store.note(id)?.content)
    #expect(store.edit(id, from: now, to: "all new") == "all new")

    // The same words changed twice: both texts stay.
    store.setContent(id, "all blue")
    #expect(store.edit(id, from: "all new", to: "all green") == "all green")
    #expect(store.note(id)?.content == "all green")
    #expect(store.note(at: "A (conflict).md")?.content == "all blue")
  }

  @Test func aClosedStoreWritesNothing() async throws {
    scratch.write("A.md", "text")
    await store.load()
    let id = try #require(store.note(at: "A.md")?.id)
    store.setContent(id, "unsaved")
    store.close()
    try FileManager.default.removeItem(at: scratch.url)
    store.setContent(id, "later")
    await store.flush()
    try await Task.sleep(for: .milliseconds(700))
    #expect(!FileManager.default.fileExists(atPath: scratch.url.path))
  }

  @Test func typedFolders() {
    #expect(VaultPath.safeFolder(" /Work: notes//Daily/ ") == "Work notes/Daily")
    #expect(VaultPath.safeFolder("../..") == "")
  }

  @Test func draftsBecomeNotes() async throws {
    await store.load()
    let draft = store.draft(in: "Ideas")
    #expect(store.list.isEmpty)
    store.setContent(draft.id, "First line\nmore")
    #expect(store.list.map(\.path) == ["Ideas/Untitled.md"])
    await store.flush()
    #expect(scratch.content("Ideas/Untitled.md") == "First line\nmore")
    await store.settle(draft.id)
    #expect(store.note(draft.id)?.path == "Ideas/First line.md")
    #expect(scratch.notes == ["Ideas/First line.md"])

    let empty = store.draft()
    await store.settle(empty.id)
    #expect(store.note(empty.id) == nil)

    let blanked = store.draft()
    store.setContent(blanked.id, "x")
    store.setContent(blanked.id, "")
    await store.settle(blanked.id)
    #expect(store.list.count == 1)

    let titled = store.draft()
    try await store.rename(titled.id, to: "Given")
    await store.flush()
    #expect(scratch.content("Given.md") == "")
    await store.settle(titled.id)
    #expect(store.note(titled.id)?.title == "Given")
  }

  @Test func savesAfterTyping() async throws {
    await store.load()
    var changes = 0
    store.onDiskChange = { changes += 1 }
    let note = store.create(title: "A", content: "1")
    await store.flush()
    store.setContent(note.id, "2")
    store.setContent(note.id, "3")
    #expect(scratch.content("A.md") == "1")
    try await Task.sleep(for: .milliseconds(900))
    #expect(scratch.content("A.md") == "3")
    #expect(changes == 2)
  }

  @Test func linksToTitlesWithAHash() async throws {
    scratch.write("C.md", "The letter")
    scratch.write("C# notes.md", "The language")
    scratch.write("Index.md", "[[C# notes]], [[C# notes#Types|types]], [[C#History]] and [[Gone#x]]")
    await store.load()
    let letter = try #require(store.note(at: "C.md")).id
    let language = try #require(store.note(at: "C# notes.md")).id
    let index = try #require(store.note(at: "Index.md")).id
    let links = try #require(await NoteIndexer().index(store.list))
    #expect(links.outgoing[index] == [letter, language])
    #expect(links.missing == ["Gone": 1])

    // The note called "C" moves: links to the other one stay.
    try await store.rename(letter, to: "Letter C")
    #expect(store.note(index)?.content == "[[C# notes]], [[C# notes#Types|types]], [[Letter C#History]] and [[Gone#x]]")
    try await store.rename(language, to: "F# notes")
    #expect(store.note(index)?.content == "[[F# notes]], [[F# notes#Types|types]], [[Letter C#History]] and [[Gone#x]]")
    #expect(store.resolve("F# notes#Types")?.id == language)
    try await store.rename(language, to: "Languages")
    #expect(store.note(index)?.content == "[[Languages]], [[Languages#Types|types]], [[Letter C#History]] and [[Gone#x]]")
  }

  @Test func renamesFollowLinks() async throws {
    scratch.write("Plan.md", "The plan")
    scratch.write("Work/Todo.md", "See [[Plan#Goals|it]], [[plan]] and `[[Plan]]`")
    await store.load()
    let plan = try #require(store.note(at: "Plan.md"))
    try await store.rename(plan.id, to: "Big: plan?")
    #expect(store.note(plan.id)?.title == "Big- plan-" || store.note(plan.id)?.title == "Big plan")
    let title = try #require(store.note(plan.id)?.title)
    await store.flush()
    #expect(scratch.content("Work/Todo.md") == "See [[\(title)#Goals|it]], [[\(title)]] and `[[Plan]]`")
    #expect(store.resolve(title)?.id == plan.id)

    let todo = try #require(store.note(at: "Work/Todo.md"))
    await #expect(throws: VaultError.self) {
      try await store.move(todo.id, to: "")
      try await store.rename(todo.id, to: title.uppercased())
    }
  }

  @Test func movesFolders() async throws {
    scratch.write("Work/A.md", "a")
    scratch.write("Work/Deep/B.md", "b")
    scratch.write("Index.md", "[[Work/A]] [[B]]")
    await store.load()
    #expect(try await store.renameFolder("Work", to: "Job") == "Job")
    await store.flush()
    #expect(Set(scratch.notes) == ["Index.md", "Job/A.md", "Job/Deep/B.md"])
    #expect(scratch.content("Index.md") == "[[A]] [[B]]")
    #expect(store.folders == ["Job", "Job/Deep"])
    await #expect(throws: VaultError.folderInItself) { try await store.moveFolder("Job", to: "Job/Deep/Job") }
    #expect(try await store.createFolder("Job") == "Job 1")
  }

  @Test func deletesAndUndoes() async throws {
    scratch.write("A.md", "a")
    scratch.write("F/B.md", "b")
    await store.load()
    let note = try #require(store.note(at: "A.md"))
    store.setContent(note.id, "a, edited")
    let deleted = try #require(try await store.delete(note.id))
    #expect(scratch.notes == ["F/B.md"])
    #expect(await store.trashedNotes().map(\.path) == ["A.md"])
    try await store.restore(deleted)
    #expect(store.note(at: "A.md")?.content == "a, edited")

    let folder = try await store.deleteFolder("F")
    #expect(store.folders.isEmpty && store.list.count == 1)
    try await store.restore(folder)
    #expect(store.note(at: "F/B.md") != nil)

    try await store.delete(try #require(store.note(at: "F/B.md")).id)
    let trashed = try #require(await store.trashedNotes().first)
    try await store.restore(trashed)
    #expect(store.note(at: "F/B.md")?.content == "b")
  }

  @Test func picksUpOutsideChanges() async throws {
    scratch.write("A.md", "one\ntwo\nthree")
    scratch.write("B.md", "b")
    await store.load()
    let a = try #require(store.note(at: "A.md"))
    try scratch.change("A.md", "one\ntwo\nthree\nfour")
    scratch.write("C.md", "c")
    try scratch.folder.trash("B.md")
    await store.refresh()
    #expect(store.note(a.id)?.content == "one\ntwo\nthree\nfour")
    #expect(Set(store.list.map(\.title)) == ["A", "C"])

    // Under an edit that isn't saved yet: both stay.
    store.setContent(a.id, "ONE\ntwo\nthree\nfour")
    try scratch.change("A.md", "one\ntwo\nthree\nfour\nfive")
    await store.refresh()
    await store.flush()
    #expect(store.note(a.id)?.content == "ONE\ntwo\nthree\nfour\nfive")
    #expect(scratch.content("A.md") == "ONE\ntwo\nthree\nfour\nfive")
  }

  @Test func neverOverwritesAnUnseenChange() async throws {
    scratch.write("A.md", "one word")
    await store.load()
    let a = try #require(store.note(at: "A.md"))
    store.setContent(a.id, "one term")
    try scratch.change("A.md", "one sentence")
    await store.flush()
    #expect(scratch.content("A.md") == "one term")
    #expect(scratch.content("A (conflict).md") == "one sentence")

    // A file that appeared where a new note is about to be saved.
    let new = store.create(title: "New", content: "mine")
    scratch.write("New.md", "theirs")
    await store.flush()
    #expect(store.note(new.id)?.content == "mine")
    #expect(Set(scratch.notes).isSuperset(of: ["New.md", "New (conflict).md"]))
  }

  @Test func aRenamedFileStaysTheSameNote() async throws {
    await store.load()
    let note = store.create(title: "A", content: "a")
    await store.flush()
    try scratch.folder.move("A.md", to: "Sub/B.md")
    await store.refresh()
    #expect(store.note(note.id)?.path == "Sub/B.md")
    #expect(store.list.count == 1)
  }

  @Test func attachments() async throws {
    await store.load()
    #expect(try await store.attach(Data([1]), named: "pic.png") == "attachments/pic.png")
    #expect(try await store.attach(Data([2]), named: "pic.png") == "attachments/pic 1.png")
    #expect(store.folders.isEmpty)
    #expect(store.file("attachments/pic%201.png") != nil)
    #expect(store.file("attachments/none.png") == nil)
  }

  @Test func indexesTheVault() async throws {
    scratch.write("A.md", "- [ ] open\n- [x] done\n#home [[B]] [[Missing]]")
    scratch.write("B.md", "#home #work/x")
    await store.load()
    await store.updateIndex()
    let (a, b) = (try #require(store.note(at: "A.md")), try #require(store.note(at: "B.md")))
    #expect(store.index.openTasks.map(\.task.label) == ["open"])
    #expect(store.index.tags.map(\.name) == ["#home", "#work/x"])
    #expect(store.index.incoming[b.id] == [a.id])
    #expect(store.index.missing == ["Missing": 1])
    let ticked = try #require(store.index.openTasks[0].task.setting(done: true, in: "new line\n" + a.content))
    #expect(ticked.contains("- [x] open"))
  }

  @Test func searches() async throws {
    scratch.write("Shopping list.md", "Milk and **eggs**")
    scratch.write("Trip.md", "Buy eggs before the shopping trip to Zürich")
    await store.load()
    let search = { (query: String) in await store.searcher.search(store.list, for: query) }
    #expect(await search("shop").compactMap { store.note($0.id)?.title } == ["Shopping list", "Trip"])
    #expect(await search("eggs milk").compactMap { store.note($0.id)?.title } == ["Shopping list"])
    let hit = try #require(await search("zürich").first?.excerpt)
    #expect(hit.text.hasSuffix("Zürich") && hit.ranges.count == 1)
    #expect(await search("nothing here").isEmpty)
  }
}

@MainActor
@Suite struct VaultListTests {
  @Test func vaults() throws {
    let scratch = Scratch()
    let root = scratch.url.appendingPathComponent("Vaults")
    let file = scratch.url.appendingPathComponent("vaults.json")
    let list = VaultList(root: root, file: file)
    #expect(list.vaults.isEmpty)
    let notes = try list.create("Notes")
    try list.create("notes")
    #expect(list.vaults.map(\.name) == ["Notes", "notes 2"])
    list.open(notes.id)
    try list.rename(notes.id, to: "Mine")
    try FileManager.default.createDirectory(at: root.appendingPathComponent("From Files"), withIntermediateDirectories: true)

    let again = VaultList(root: root, file: file)
    #expect(again.vaults.map(\.name) == ["Mine", "notes 2", "From Files"])
    #expect(again.openID == notes.id)
    try again.delete(notes.id)
    #expect(again.openID == again.vaults.first?.id)
  }
}

@Suite struct PreferenceTests {
  @Test func surviveUnknownValues() throws {
    var preferences = Preferences()
    preferences.theme = "hacker"
    preferences.accent = ThemeColor("#f0a")
    preferences.home = [.tasks, .notes]
    preferences.list.layout = .gallery
    let data = try JSONEncoder().encode(preferences)
    #expect(try JSONDecoder().decode(Preferences.self, from: data) == preferences)

    let odd = #"{"theme":"light","fontSize":900,"noteFont":"wingdings","home":["tasks","hologram","tasks"],"list":{"layout":"spiral","previewLines":2},"formatBar":["bold",7,"italic"],"shape":{"radius":120,"density":100,"lines":100,"shadows":100}}"#
    let read = try JSONDecoder().decode(Preferences.self, from: Data(odd.utf8))
    #expect(read.theme == "light" && read.fontSize == 26 && read.noteFont == .system)
    #expect(read.home == [.tasks, .notes] && read.list.layout == .list && read.list.previewLines == 2)
    #expect(read.formatBar == [.bold, .italic] && read.shape.radius == 120)
  }

  @Test(arguments: ["#7c9cff", "#facc15", "#ffffff", "#4ade80"]) func whiteShowsOnShades(hex: String) throws {
    let white = try #require(ThemeColor("#fff"))
    let shade = try #require(ThemeColor(hex)).underWhite()
    #expect(shade.contrast(with: white) >= 4.5)
    #expect(shade.contrast(with: white) < 5.2)
  }

  @Test func darkColorsStayUnderWhite() throws {
    let blue = try #require(ThemeColor("#1d3fae"))
    #expect(blue.underWhite() == blue)
  }

  @Test func themeFiles() throws {
    let file = "# Mine\n```json\n{\"name\":\"Mint\",\"bg\":\"#fff\",\"surface\":\"rgb(240, 250, 245)\",\"text\":\"#111\",\"accent\":\"hsl(160 60% 40%)\",\"shape\":{\"radius\":999}}\n```"
    let theme = try #require(Theme(file: file, named: "mint.md"))
    #expect(theme.name == "Mint" && !theme.isDark && theme.shape?.radius == 250)
    #expect(theme[.surface].hex == "#f0faf5" && theme[.accent].hex == "#29a37a")
    #expect(theme[.danger] == Theme.builtIn[1].theme[.danger])
    let again = try #require(Theme(file: theme.file(), named: "x.json"))
    #expect(Theme.Key.allCases.allSatisfy { again[$0].hex == theme[$0].hex })
    #expect(Theme(file: "{\"bg\":\"#000\"}", named: "x") == nil)
    #expect(Theme(file: "not a theme", named: "x") == nil)

    var preferences = Preferences()
    preferences.add(theme)
    preferences.add(theme)
    #expect(preferences.customThemes.map(\.name) == ["Mint", "Mint 2"])
    #expect(preferences.theme(systemIsDark: true).name == "Mint 2")
    preferences.removeTheme(named: "Mint 2")
    #expect(preferences.theme == "system")
  }
}
