package com.l12.quicknote.core

import com.l12.quicknote.core.MarkdownEditing.Prefix
import com.l12.quicknote.core.MarkdownEditing.Wrap
import com.l12.quicknote.core.MarkdownText.BlockKind
import com.l12.quicknote.core.MarkdownText.Kind
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest {
  private fun kinds(text: String) = MarkdownText(text).lines.map { it.kind }

  @Test
  fun lines() {
    assertEquals(listOf(Kind.Heading(1), Kind.Heading(3), Kind.Paragraph, Kind.Paragraph), kinds("# One\n### Three\n#tag\n####### seven"))
    assertEquals(listOf(Kind.Bullet, Kind.Bullet, Kind.Bullet, Kind.Ordered("1."), Kind.Ordered("12)")), kinds("- a\n* b\n+ c\n1. d\n12) e"))
    assertEquals(listOf(Kind.Task(false), Kind.Task(true), Kind.Task(true), Kind.Bullet, Kind.Task(false)), kinds("- [ ] a\n- [x] b\n1. [X] c\n- [y] d\n- [ ]"))
    assertEquals(listOf(Kind.Paragraph, Kind.Divider, Kind.Divider, Kind.Divider, Kind.Paragraph, Kind.Paragraph), kinds("text\n---\n***\n- - -\n--\n-"))
    assertEquals(listOf(Kind.Blank), kinds(""))
  }

  @Test
  fun nesting() {
    val note = MarkdownText("- a\n  - b\n    - c\n  - d\n- e\n1. f\n   - g\n\ntext\n  - h")
    assertEquals(listOf(0, 1, 2, 1, 0, 0, 1, 0, 0, 0), note.lines.map { it.depth })
  }

  @Test
  fun quotesAndCallouts() {
    val note = MarkdownText("> [!warning] Mind\n> - the gap\n> > deep\nplain\n> quote")
    assertEquals(listOf(1, 1, 2, 0, 1), note.lines.map { it.quote })
    assertEquals("warning", note.lines[0].callout?.type)
    assertEquals("Mind", note[note.lines[0].content])
    assertEquals(Kind.Bullet to "warning", note.lines[1].kind to note.lines[1].callout?.type)
    assertEquals("the gap", note[note.lines[1].content])
    assertNull(note.lines[4].callout)
  }

  @Test
  fun blocks() {
    val note = MarkdownText(
      "---\ntag: x\n---\n```swift\nlet a = 1\n```\n| a | b |\n|---|---|\n| 1 | 2 |\nafter\n$$\nx^2\n$$\n$$ y $$\n```qn-spoiler Secret plan\nhush\n```\n![pic|200](<attachments/a b.png>)\n![[Plan]]\n```qn-pie\nA: 1")
    assertEquals(
      listOf(
        BlockKind.FrontMatter, BlockKind.Code("swift"), BlockKind.Table, BlockKind.Math, BlockKind.Math, BlockKind.Spoiler("Secret plan"),
        BlockKind.File("attachments/a b.png", "pic", 200), BlockKind.Note("Plan"), BlockKind.Pie,
      ),
      note.blocks.map { it.kind })
    assertEquals("let a = 1", note[note.blocks[1].body])
    assertEquals("x^2", note[note.blocks[3].body])
    assertEquals("y", note[note.blocks[4].body].trimmed())
    assertEquals("hush", note[note.blocks[5].body])
    assertEquals(false, note.blocks.last().isClosed)
    assertEquals(Kind.Paragraph, note.lines[9].kind)
    // Every line is in the note once, in order.
    assertEquals(note.text, note.lines.joinToString("\n") { note[it.range] })
  }

  @Test
  fun emptyFences() {
    for (text in listOf("```\n```", "```", "$$\n$$", "```\n\n```", "$$")) {
      for (block in MarkdownText(text).blocks) assertTrue(text, block.body.from <= block.body.to && block.body.to <= text.length)
    }
  }

  private fun spans(text: String) = MarkdownInline.spans(text, 0 upTo text.length).map { it.kind to text.substring(it.content) }

  @Test
  fun inline() {
    assertEquals(
      listOf(
        InlineKind.Strong to "b", InlineKind.Emphasis to "c", InlineKind.Strikethrough to "d", InlineKind.Highlight to "e", InlineKind.Code to "f",
        InlineKind.Math to "g",
      ),
      spans("a **b** *c* ~~d~~ ==e== `f` \$g$"))
    assertEquals(listOf(InlineKind.Emphasis to "**both**", InlineKind.Strong to "both"), spans("***both***"))
    assertEquals(listOf(InlineKind.Strong to "a *b* c", InlineKind.Emphasis to "b"), spans("**a *b* c**"))
    assertEquals(listOf(InlineKind.Emphasis to "real"), spans("snake_case_name and _real_"))
    for (plain in listOf("2 * 3 * 4", "costs $5 and $6", "a ** b ** c == d == e")) assertEquals(plain, emptyList<Any>(), spans(plain))
    assertEquals(listOf(InlineKind.Escape to "*", InlineKind.Escape to "*", InlineKind.Code to "*x*"), spans("\\*not\\* `*x*`"))
    assertEquals(listOf(InlineKind.Link("https://x.y/z_(1)") to "a **b**", InlineKind.Strong to "b"), spans("[a **b**](https://x.y/z_(1)) end"))
    assertEquals(listOf(InlineKind.WikiLink("Plan#A") to "the plan", InlineKind.WikiEmbed("p.png") to "p.png"), spans("[[Plan#A|the plan]] ![[p.png]]"))
    assertEquals(
      listOf(InlineKind.Address("https://a.b/c_d") to "https://a.b/c_d", InlineKind.Address("https://www.x.org") to "www.x.org"),
      spans("see https://a.b/c_d. or (www.x.org)"))
    assertEquals(listOf(InlineKind.Tag to "#one", InlineKind.Tag to "#a/b-c", InlineKind.Tag to "#two"), spans("#one #2 #a/b-c x#no (#two)"))
    assertEquals(listOf(InlineKind.Strong to "日本", InlineKind.Strong to "é"), spans("**日本**語 and **é**"))
  }

  @Test
  fun plainText() {
    val text = "# Title\n\nSome **bold** [link](x) [[Note|alias]]\n- [ ] task `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n![pic](x.png)\n$$\nx\n$$"
    assertEquals("Title\nSome bold link alias\ntask code\na b\n1 2\npic", PlainText.all(text))
    assertEquals("Title Some bold link al…", PlainText.preview(text, 24))
    assertEquals("Buy milk", PlainText.title("\n\n- [ ] **Buy** milk\nmore"))
    assertNull(PlainText.title("  \n"))
    assertEquals(PlainText.Count(4, 17), PlainText.count("Don’t panic, it’s 42"))
  }

  /** Whatever it's given, the reading covers the text and stays inside it. */
  @Test
  fun anything() {
    val pieces = listOf(
      "**", "*", "_", "~~", "==", "`", "```", "$", "$$", "[[", "]]", "[", "](", ")", "![", "|", "\n", "\n", "- ", "[ ] ", "1. ", "> ", "#", "# ", "---", "a", " ",
      "é", "🎉", "\\", "<", ">", "https://", "|-|", ":", "[!note]")
    val random = Random(3)
    repeat(600) {
      val text = (0..random.nextInt(24)).joinToString("") { pieces.random(random) }
      val note = MarkdownText(text)
      assertEquals(text, note.lines.joinToString("\n") { note[it.range] })
      for (line in note.lines) for (span in note.spans(line)) {
        assertTrue(text, span.range.from >= line.range.from && span.range.to <= line.range.to)
        assertTrue(text, span.range.from <= span.content.from && span.content.to <= span.range.to)
      }
      PlainText.all(text)
      for (caret in 0..text.length) {
        val editing = MarkdownEditing(note, Range.at(caret))
        val changes = listOfNotNull(
          editing.toggle(Wrap.BOLD), editing.toggle(Prefix.TASK), editing.setHeading(2), editing.indent(), editing.outdent(), editing.newline(),
          editing.backspace(), editing.insertBlock("x"))
        for (change in changes) {
          val length = change.appliedTo(text).length
          assertTrue("$text $caret $change", change.selection.from in 0..length && change.selection.to in change.selection.from..length)
        }
      }
    }
  }
}

class EditingTest {
  /** Text with `¦` for the caret, or two for the ends of the selection. */
  private fun run(marked: String, edit: (MarkdownEditing) -> EditorChange?): String? {
    val parts = marked.split('¦')
    val text = parts.joinToString("")
    val start = parts[0].length
    val selection = start upTo if (parts.size > 2) start + parts[1].length else start
    val change = edit(MarkdownEditing(MarkdownText(text), selection)) ?: return null
    return StringBuilder(change.appliedTo(text)).apply {
      insert(change.selection.to, '¦')
      if (!change.selection.isEmpty) insert(change.selection.from, '¦')
    }.toString()
  }

  private fun check(before: String, after: String?, edit: (MarkdownEditing) -> EditorChange?) = assertEquals(before, after, run(before, edit))

  @Test
  fun formatting() {
    check("a ¦word¦ b", "a **¦word¦** b") { it.toggle(Wrap.BOLD) }
    check("a **¦word¦** b", "a ¦word¦ b") { it.toggle(Wrap.BOLD) }
    check("a **wo¦rd** b", "a wo¦rd b") { it.toggle(Wrap.BOLD) }
    check("a wo¦rd b", "a *wo¦rd* b") { it.toggle(Wrap.ITALIC) }
    check("a ¦", "a `¦`") { it.toggle(Wrap.CODE) }
    check("a `¦`", "a ¦") { it.toggle(Wrap.CODE) }
    check("¦a \n- b¦", "¦**a **\n- **b**¦") { it.toggle(Wrap.BOLD) }
    check("x¦ word ¦y", "x ==¦word¦== y") { it.toggle(Wrap.HIGHLIGHT) }
  }

  @Test
  fun lists() {
    check("te¦xt", "- te¦xt") { it.toggle(Prefix.BULLET) }
    check("- te¦xt", "te¦xt") { it.toggle(Prefix.BULLET) }
    check("- te¦xt", "- [ ] te¦xt") { it.toggle(Prefix.TASK) }
    check("- [x] te¦xt", "1. te¦xt") { it.toggle(Prefix.ORDERED) }
    check("¦a\n\nb\nc¦", "1. ¦a\n\n2. b\n3. c¦") { it.toggle(Prefix.ORDERED) }
    check("¦", "- [ ] ¦") { it.toggle(Prefix.TASK) }
    check("te¦xt", "> te¦xt") { it.toggle(Prefix.QUOTE) }
    check("> te¦xt", "te¦xt") { it.toggle(Prefix.QUOTE) }
    check("te¦xt", "## te¦xt") { it.setHeading(2) }
    check("## te¦xt", "te¦xt") { it.setHeading(2) }
    check("## te¦xt", "# te¦xt") { it.setHeading(1) }
    check("1. a\n- b¦", "1. a\n   - b¦") { it.indent() }
    check("- a\n  - b¦", "- a\n- b¦") { it.outdent() }
    check("1. a\n   - b¦", "1. a\n- b¦") { it.outdent() }
  }

  @Test
  fun returnKey() {
    check("- a¦", "- a\n- ¦") { it.newline() }
    check("- [x] a¦", "- [x] a\n- [ ] ¦") { it.newline() }
    check("9. a¦b", "9. a\n10. ¦b") { it.newline() }
    check("- a\n- ¦", "- a\n¦") { it.newline() }
    check("- a\n  - ¦", "- a\n- ¦") { it.newline() }
    check("plain¦", null) { it.newline() }
    check("> quote¦", null) { it.newline() }
    check("> quo¦te", "> quo\n> ¦te") { it.newline() }
    check("> [!note] A¦", "> [!note] A\n> ¦") { it.newline() }
    check("> [!note] A\n> ¦", "> [!note] A\n¦") { it.newline() }
    check("```\n- a¦\n```", null) { it.newline() }
  }

  @Test
  fun backspaceKey() {
    check("- [ ] ¦a", "¦a") { it.backspace() }
    check("- ¦a", "¦a") { it.backspace() }
    check("- a\n  - ¦b", "- a\n- ¦b") { it.backspace() }
    check("## ¦a", "¦a") { it.backspace() }
    check("> ¦a", "¦a") { it.backspace() }
    check("- a¦", null) { it.backspace() }
    check("¦a", null) { it.backspace() }
  }

  @Test
  fun insertions() {
    check("a¦", "a\n```\n¦\n```\n") { it.insertBlock("```\n\n```", 4) }
    check("a\n¦\nb", "a\n---¦\nb") { it.insertBlock("---") }
    check("see ¦this¦", "see [this](¦)") { it.link() }
    check("¦https://a.b¦", "[¦](https://a.b)") { it.link() }
    check("¦Plan¦", "[[¦Plan¦]]") { it.noteLink() }
  }

  @Test
  fun triggers() {
    fun trigger(marked: String) = marked.split('¦').let { MarkdownEditing(MarkdownText(it.joinToString("")), Range.at(it[0].length)).trigger(":") }
    assertEquals(MarkdownEditing.Trigger.NoteLink("Pl", 4 upTo 10), trigger("see [[Pl¦]]"))
    assertNull(trigger("see [[Plan]] ¦"))
    assertEquals(MarkdownEditing.Trigger.Block("ta", 0 upTo 3), trigger(":ta¦"))
    assertNull(trigger("at 10:30¦"))
    assertNull(trigger("`:ta¦`"))
    assertNull(trigger("note: ¦"))
  }
}
