import Foundation
import Testing

@testable import QuicknoteKit

@Suite struct MarkdownTests {
  private func kinds(_ text: String) -> [MarkdownText.Line.Kind] { MarkdownText(text).lines.map(\.kind) }

  @Test func lines() {
    #expect(kinds("# One\n### Three\n#tag\n####### seven") == [.heading(1), .heading(3), .paragraph, .paragraph])
    #expect(kinds("- a\n* b\n+ c\n1. d\n12) e") == [.bullet, .bullet, .bullet, .ordered("1."), .ordered("12)")])
    #expect(kinds("- [ ] a\n- [x] b\n1. [X] c\n- [y] d\n- [ ]") == [.task(isDone: false), .task(isDone: true), .task(isDone: true), .bullet, .task(isDone: false)])
    #expect(kinds("text\n---\n***\n- - -\n--\n-") == [.paragraph, .divider, .divider, .divider, .paragraph, .paragraph])
    #expect(kinds("") == [.blank])
  }

  @Test func nesting() {
    let note = MarkdownText("- a\n  - b\n    - c\n  - d\n- e\n1. f\n   - g\n\ntext\n  - h")
    #expect(note.lines.map(\.depth) == [0, 1, 2, 1, 0, 0, 1, 0, 0, 0])
  }

  @Test func quotesAndCallouts() throws {
    let note = MarkdownText("> [!warning] Mind\n> - the gap\n> > deep\nplain\n> quote")
    #expect(note.lines.map(\.quote) == [1, 1, 2, 0, 1])
    #expect(note.lines[0].callout?.type == "warning")
    #expect(note[note.lines[0].content] == "Mind")
    #expect(note.lines[1].kind == .bullet && note.lines[1].callout?.type == "warning")
    #expect(note[note.lines[1].content] == "the gap")
    #expect(note.lines[4].callout == nil)
  }

  @Test func blocks() throws {
    let note = MarkdownText(
      "---\ntag: x\n---\n```swift\nlet a = 1\n```\n| a | b |\n|---|---|\n| 1 | 2 |\nafter\n$$\nx^2\n$$\n$$ y $$\n```qn-spoiler Secret plan\nhush\n```\n![pic|200](<attachments/a b.png>)\n![[Plan]]\n```qn-pie\nA: 1")
    let kinds = note.blocks.map(\.kind)
    #expect(
      kinds == [
        .frontMatter, .code(language: "swift"), .table, .math, .math, .spoiler(title: "Secret plan"),
        .file(destination: "attachments/a b.png", name: "pic", width: 200), .note(target: "Plan"), .pie,
      ])
    #expect(note.blocks.map { note[$0.body] }[1] == "let a = 1")
    #expect(note[note.blocks[3].body] == "x^2")
    #expect(note[note.blocks[4].body].trimmed() == "y")
    #expect(note[note.blocks[5].body] == "hush")
    #expect(note.blocks.last?.isClosed == false)
    #expect(note.lines[9].kind == .paragraph)
    // Every line is in the note once, in order.
    #expect(note.lines.map { note[$0.range] }.joined(separator: "\n") == note[0..<note.units.count])
  }

  @Test func emptyFences() {
    for text in ["```\n```", "```", "$$\n$$", "```\n\n```", "$$"] {
      let note = MarkdownText(text)
      for block in note.blocks { #expect(block.body.lowerBound <= block.body.upperBound && block.body.upperBound <= note.units.count) }
    }
  }

  private func spans(_ text: String) -> [String] {
    let units = Array(text.utf16)
    return MarkdownInline.spans(units, in: 0..<units.count).map { "\($0.kind) \(String(decoding: units[$0.content], as: UTF16.self))" }
  }

  @Test func inline() {
    #expect(spans("a **b** *c* ~~d~~ ==e== `f` $g$") == ["strong b", "emphasis c", "strikethrough d", "highlight e", "code f", "math g"])
    #expect(spans("***both***") == ["emphasis **both**", "strong both"])
    #expect(spans("**a *b* c**") == ["strong a *b* c", "emphasis b"])
    #expect(spans("snake_case_name and _real_") == ["emphasis real"])
    #expect(spans("2 * 3 * 4") == [])
    #expect(spans("costs $5 and $6") == [])
    #expect(spans(#"\*not\* `*x*`"#) == ["escape *", "escape *", "code *x*"])
    #expect(spans("[a **b**](https://x.y/z_(1)) end") == [#"link("https://x.y/z_(1)") a **b**"#, "strong b"])
    #expect(spans("[[Plan#A|the plan]] ![[p.png]]") == [#"wikiLink("Plan#A") the plan"#, #"wikiEmbed("p.png") p.png"#])
    #expect(spans("see https://a.b/c_d. or (www.x.org)") == [#"address("https://a.b/c_d") https://a.b/c_d"#, #"address("https://www.x.org") www.x.org"#])
    #expect(spans("#one #2 #a/b-c x#no (#two)") == ["tag #one", "tag #a/b-c", "tag #two"])
    #expect(spans("**日本**語 and **é**") == ["strong 日本", "strong é"])
    #expect(spans("a ** b ** c == d == e") == [])
  }

  @Test func plainText() {
    let text = "# Title\n\nSome **bold** [link](x) [[Note|alias]]\n- [ ] task `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n![pic](x.png)\n$$\nx\n$$"
    #expect(PlainText.all(text) == "Title\nSome bold link alias\ntask code\na b\n1 2\npic")
    #expect(PlainText.preview(text, limit: 24) == "Title Some bold link al…")
    #expect(PlainText.title(for: "\n\n- [ ] **Buy** milk\nmore") == "Buy milk")
    #expect(PlainText.title(for: "  \n") == nil)
    #expect(PlainText.count("Don’t panic, it’s 42") == .init(words: 4, characters: 17))
  }

  /// Whatever it's given, the reading covers the text and stays inside it.
  @Test func anything() {
    let pieces = ["**", "*", "_", "~~", "==", "`", "```", "$", "$$", "[[", "]]", "[", "](", ")", "![", "|", "\n", "\n", "- ", "[ ] ", "1. ", "> ", "#", "# ", "---", "a", " ", "é", "🎉", "\\", "<", ">", "https://", "|-|", ":", "[!note]"]
    var random = SplitMix(seed: 3)
    for _ in 0..<600 {
      let text = (0..<Int.random(in: 1...24, using: &random)).map { _ in pieces.randomElement(using: &random)! }.joined()
      let note = MarkdownText(text)
      #expect(note.lines.map { note[$0.range] }.joined(separator: "\n") == text)
      for line in note.lines {
        for span in note.spans(in: line) {
          #expect(span.range.lowerBound >= line.range.lowerBound && span.range.upperBound <= line.range.upperBound, "\(text.debugDescription)")
          #expect(span.range.lowerBound <= span.content.lowerBound && span.content.upperBound <= span.range.upperBound, "\(text.debugDescription)")
        }
      }
      _ = PlainText.all(text)
      for caret in 0...note.units.count {
        let editing = MarkdownEditing(note, selection: caret..<caret)
        for change in [editing.toggle(.bold), editing.toggle(.task), editing.setHeading(2), editing.indent(), editing.outdent(), editing.newline(), editing.backspace(), editing.insertBlock("x")].compactMap(\.self) {
          let length = change.applied(to: text).utf16.count
          #expect(change.selection.lowerBound >= 0 && change.selection.upperBound <= length, "\(text.debugDescription) \(caret) \(change)")
        }
      }
    }
  }
}

struct SplitMix: RandomNumberGenerator {
  var state: UInt64
  init(seed: UInt64) { state = seed }
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
}

@Suite struct EditingTests {
  /// Text with `|` for the caret, or two for the ends of the selection.
  private func run(_ marked: String, _ edit: (MarkdownEditing) -> EditorChange?) -> String? {
    let parts = marked.components(separatedBy: "¦")
    let text = parts.joined()
    let start = parts[0].utf16.count
    let selection = start..<(parts.count > 2 ? start + parts[1].utf16.count : start)
    guard let change = edit(MarkdownEditing(MarkdownText(text), selection: selection)) else { return nil }
    var units = Array(change.applied(to: text).utf16)
    let mark = "¦".utf16.first!
    units.insert(mark, at: change.selection.upperBound)
    if !change.selection.isEmpty { units.insert(mark, at: change.selection.lowerBound) }
    return String(decoding: units, as: UTF16.self)
  }

  @Test func formatting() {
    #expect(run("a ¦word¦ b") { $0.toggle(.bold) } == "a **¦word¦** b")
    #expect(run("a **¦word¦** b") { $0.toggle(.bold) } == "a ¦word¦ b")
    #expect(run("a **wo¦rd** b") { $0.toggle(.bold) } == "a wo¦rd b")
    #expect(run("a wo¦rd b") { $0.toggle(.italic) } == "a *wo¦rd* b")
    #expect(run("a ¦") { $0.toggle(.code) } == "a `¦`")
    #expect(run("a `¦`") { $0.toggle(.code) } == "a ¦")
    #expect(run("¦a \n- b¦") { $0.toggle(.bold) } == "¦**a **\n- **b**¦")
    #expect(run("x¦ word ¦y") { $0.toggle(.highlight) } == "x ==¦word¦== y")
  }

  @Test func lists() {
    #expect(run("te¦xt") { $0.toggle(.bullet) } == "- te¦xt")
    #expect(run("- te¦xt") { $0.toggle(.bullet) } == "te¦xt")
    #expect(run("- te¦xt") { $0.toggle(.task) } == "- [ ] te¦xt")
    #expect(run("- [x] te¦xt") { $0.toggle(.ordered) } == "1. te¦xt")
    #expect(run("¦a\n\nb\nc¦") { $0.toggle(.ordered) } == "1. ¦a\n\n2. b\n3. c¦")
    #expect(run("¦") { $0.toggle(.task) } == "- [ ] ¦")
    #expect(run("te¦xt") { $0.toggle(.quote) } == "> te¦xt")
    #expect(run("> te¦xt") { $0.toggle(.quote) } == "te¦xt")
    #expect(run("te¦xt") { $0.setHeading(2) } == "## te¦xt")
    #expect(run("## te¦xt") { $0.setHeading(2) } == "te¦xt")
    #expect(run("## te¦xt") { $0.setHeading(1) } == "# te¦xt")
    #expect(run("1. a\n- b¦") { $0.indent() } == "1. a\n   - b¦")
    #expect(run("- a\n  - b¦") { $0.outdent() } == "- a\n- b¦")
    #expect(run("1. a\n   - b¦") { $0.outdent() } == "1. a\n- b¦")
  }

  @Test func returnKey() {
    #expect(run("- a¦") { $0.newline() } == "- a\n- ¦")
    #expect(run("- [x] a¦") { $0.newline() } == "- [x] a\n- [ ] ¦")
    #expect(run("9. a¦b") { $0.newline() } == "9. a\n10. ¦b")
    #expect(run("- a\n- ¦") { $0.newline() } == "- a\n¦")
    #expect(run("- a\n  - ¦") { $0.newline() } == "- a\n- ¦")
    #expect(run("plain¦") { $0.newline() } == nil)
    #expect(run("> quote¦") { $0.newline() } == nil)
    #expect(run("> quo¦te") { $0.newline() } == "> quo\n> ¦te")
    #expect(run("> [!note] A¦") { $0.newline() } == "> [!note] A\n> ¦")
    #expect(run("> [!note] A\n> ¦") { $0.newline() } == "> [!note] A\n¦")
    #expect(run("```\n- a¦\n```") { $0.newline() } == nil)
  }

  @Test func backspaceKey() {
    #expect(run("- [ ] ¦a") { $0.backspace() } == "¦a")
    #expect(run("- ¦a") { $0.backspace() } == "¦a")
    #expect(run("- a\n  - ¦b") { $0.backspace() } == "- a\n- ¦b")
    #expect(run("## ¦a") { $0.backspace() } == "¦a")
    #expect(run("> ¦a") { $0.backspace() } == "¦a")
    #expect(run("- a¦") { $0.backspace() } == nil)
    #expect(run("¦a") { $0.backspace() } == nil)
  }

  @Test func insertions() {
    #expect(run("a¦") { $0.insertBlock("```\n\n```", caret: 4) } == "a\n```\n¦\n```\n")
    #expect(run("a\n¦\nb") { $0.insertBlock("---") } == "a\n---¦\nb")
    #expect(run("see ¦this¦") { $0.link() } == "see [this](¦)")
    #expect(run("¦https://a.b¦") { $0.link() } == "[¦](https://a.b)")
    #expect(run("¦Plan¦") { $0.noteLink() } == "[[¦Plan¦]]")
  }

  @Test func triggers() {
    func trigger(_ marked: String) -> MarkdownEditing.Trigger? {
      let parts = marked.components(separatedBy: "¦")
      let at = parts[0].utf16.count
      return MarkdownEditing(MarkdownText(parts.joined()), selection: at..<at).trigger(blockTrigger: ":")
    }
    #expect(trigger("see [[Pl¦]]") == .noteLink(query: "Pl", range: 4..<10))
    #expect(trigger("see [[Plan]] ¦") == nil)
    #expect(trigger(":ta¦") == .block(query: "ta", range: 0..<3))
    #expect(trigger("at 10:30¦") == nil)
    #expect(trigger("`:ta¦`") == nil)
    #expect(trigger("note: ¦") == nil)
  }
}
