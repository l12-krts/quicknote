package com.l12.quicknote.core

import java.io.File
import kotlinx.coroutines.delay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class StoreTest {
  @get:Rule val scratch = Scratch()
  private val store by lazy { VaultStore(scratch.scope, "v", scratch.folder) }

  @Test
  fun loadsWhatIsThere() = scratch.main {
    scratch.write("Plan.md", "<!-- quicknote: {\"id\":\"n-1\",\"updatedAt\":\"2026-01-02T00:00:00.000Z\",\"pinned\":true} -->\nText")
    scratch.write("Work/Deep/Other.md", "No header")
    scratch.write("attachments/pic.png", "x")
    scratch.write("Old.assets/in.md", "not a note")
    store.load()
    assertEquals(listOf("Other", "Plan"), store.list.map { it.title })
    assertEquals(true, store.note("n-1")?.isPinned)
    assertEquals(listOf("Work", "Work/Deep"), store.folders)
    assertNotNull(store.file("attachments/pic.png"))
    assertEquals("p:work/deep/other.md", store.noteAt("work/deep/OTHER.md")?.id)
    // Reading changes nothing.
    store.flush()
    assertEquals("No header", scratch.read("Work/Deep/Other.md"))
  }

  @Test
  fun anEditorBehindTheNoteTakesNothingBack() = scratch.main {
    val start = "one\ntwo\nthree\n"
    scratch.write("A.md", start)
    store.load()
    val id = store.noteAt("A.md")!!.id

    // A sync added a line; the editor hasn't seen it when the next key comes.
    store.setContent(id, "one\ntwo\nthree\nfrom the desktop\n")
    assertEquals("one, typed\ntwo\nthree\nfrom the desktop\n", store.edit(id, start, "one, typed\ntwo\nthree\n"))
    assertEquals("one, typed\ntwo\nthree\nfrom the desktop\n", store.note(id)?.content)
    assertEquals(1, store.list.size)

    // In step: just the new text.
    assertEquals("all new", store.edit(id, store.note(id)!!.content, "all new"))

    // The same words changed twice: both texts stay.
    store.setContent(id, "all blue")
    assertEquals("all green", store.edit(id, "all new", "all green"))
    assertEquals("all green", store.note(id)?.content)
    assertEquals("all blue", store.noteAt("A (conflict).md")?.content)
  }

  @Test
  fun aClosedStoreWritesNothing() = scratch.main {
    scratch.write("A.md", "text")
    store.load()
    val id = store.noteAt("A.md")!!.id
    store.setContent(id, "unsaved")
    store.close()
    scratch.folder.root.deleteRecursively()
    store.setContent(id, "later")
    store.flush()
    delay(700)
    assertTrue(!scratch.folder.root.exists())
  }

  @Test
  fun typedFolders() {
    assertEquals("Work notes/Daily", VaultPath.safeFolder(" /Work: notes//Daily/ "))
    assertEquals("", VaultPath.safeFolder("../.."))
  }

  @Test
  fun draftsBecomeNotes() = scratch.main {
    store.load()
    val draft = store.draft("Ideas")
    assertTrue(store.list.isEmpty())
    store.setContent(draft.id, "First line\nmore")
    assertEquals(listOf("Ideas/Untitled.md"), store.list.map { it.path })
    store.flush()
    assertEquals("First line\nmore", scratch.content("Ideas/Untitled.md"))
    store.settle(draft.id)
    assertEquals("Ideas/First line.md", store.note(draft.id)?.path)
    assertEquals(listOf("Ideas/First line.md"), scratch.notes)

    val empty = store.draft()
    store.settle(empty.id)
    assertNull(store.note(empty.id))

    val blanked = store.draft()
    store.setContent(blanked.id, "x")
    store.setContent(blanked.id, "")
    store.settle(blanked.id)
    assertEquals(1, store.list.size)

    val titled = store.draft()
    store.rename(titled.id, "Given")
    store.flush()
    assertEquals("", scratch.content("Given.md"))
    store.settle(titled.id)
    assertEquals("Given", store.note(titled.id)?.title)
  }

  @Test
  fun savesAfterTyping() = scratch.main {
    store.load()
    var changes = 0
    store.onDiskChange = { changes++ }
    val note = store.create(title = "A", content = "1")
    store.flush()
    store.setContent(note.id, "2")
    store.setContent(note.id, "3")
    assertEquals("1", scratch.content("A.md"))
    delay(1200)
    assertEquals("3", scratch.content("A.md"))
    assertEquals(2, changes)
  }

  @Test
  fun linksToTitlesWithAHash() = scratch.main {
    scratch.write("C.md", "The letter")
    scratch.write("C# notes.md", "The language")
    scratch.write("Index.md", "[[C# notes]], [[C# notes#Types|types]], [[C#History]] and [[Gone#x]]")
    store.load()
    val letter = store.noteAt("C.md")!!.id
    val language = store.noteAt("C# notes.md")!!.id
    val index = store.noteAt("Index.md")!!.id
    val links = NoteIndexer().index(store.list)
    assertEquals(setOf(letter, language), links.outgoing[index]?.toSet())
    assertEquals(mapOf("Gone" to 1), links.missing)

    // The note called "C" moves: links to the other one stay.
    store.rename(letter, "Letter C")
    assertEquals("[[C# notes]], [[C# notes#Types|types]], [[Letter C#History]] and [[Gone#x]]", store.note(index)?.content)
    store.rename(language, "F# notes")
    assertEquals("[[F# notes]], [[F# notes#Types|types]], [[Letter C#History]] and [[Gone#x]]", store.note(index)?.content)
    assertEquals(language, store.resolve("F# notes#Types")?.id)
    store.rename(language, "Languages")
    assertEquals("[[Languages]], [[Languages#Types|types]], [[Letter C#History]] and [[Gone#x]]", store.note(index)?.content)
  }

  @Test
  fun renamesFollowLinks() = scratch.main {
    scratch.write("Plan.md", "The plan")
    scratch.write("Work/Todo.md", "See [[Plan#Goals|it]], [[plan]] and `[[Plan]]`")
    store.load()
    val plan = store.noteAt("Plan.md")!!
    store.rename(plan.id, "Big: plan?")
    val title = store.note(plan.id)!!.title
    assertEquals("Big plan", title)
    store.flush()
    assertEquals("See [[$title#Goals|it]], [[$title]] and `[[Plan]]`", scratch.content("Work/Todo.md"))
    assertEquals(plan.id, store.resolve(title)?.id)

    val todo = store.noteAt("Work/Todo.md")!!
    assertFails<VaultError.Taken> {
      store.move(todo.id, "")
      store.rename(todo.id, title.uppercase())
    }
  }

  @Test
  fun movesFolders() = scratch.main {
    scratch.write("Work/A.md", "a")
    scratch.write("Work/Deep/B.md", "b")
    scratch.write("Index.md", "[[Work/A]] [[B]]")
    store.load()
    assertEquals("Job", store.renameFolder("Work", "Job"))
    store.flush()
    assertEquals(setOf("Index.md", "Job/A.md", "Job/Deep/B.md"), scratch.notes.toSet())
    assertEquals("[[A]] [[B]]", scratch.content("Index.md"))
    assertEquals(listOf("Job", "Job/Deep"), store.folders)
    assertFails<VaultError.FolderInItself> { store.moveFolder("Job", "Job/Deep/Job") }
    assertEquals("Job 1", store.createFolder("Job"))
  }

  @Test
  fun deletesAndUndoes() = scratch.main {
    scratch.write("A.md", "a")
    scratch.write("F/B.md", "b")
    store.load()
    val note = store.noteAt("A.md")!!
    store.setContent(note.id, "a, edited")
    val deleted = store.delete(note.id)!!
    assertEquals(listOf("F/B.md"), scratch.notes)
    assertEquals(listOf("A.md"), store.trashedNotes().map { it.path })
    store.restore(deleted)
    assertEquals("a, edited", store.noteAt("A.md")?.content)

    val folder = store.deleteFolder("F")
    assertTrue(store.folders.isEmpty() && store.list.size == 1)
    store.restore(folder)
    assertNotNull(store.noteAt("F/B.md"))

    store.delete(store.noteAt("F/B.md")!!.id)
    store.restore(store.trashedNotes().first())
    assertEquals("b", store.noteAt("F/B.md")?.content)
  }

  @Test
  fun picksUpOutsideChanges() = scratch.main {
    scratch.write("A.md", "one\ntwo\nthree")
    scratch.write("B.md", "b")
    store.load()
    val a = store.noteAt("A.md")!!
    scratch.change("A.md", "one\ntwo\nthree\nfour")
    scratch.write("C.md", "c")
    scratch.folder.trash("B.md")
    store.refresh()
    assertEquals("one\ntwo\nthree\nfour", store.note(a.id)?.content)
    assertEquals(setOf("A", "C"), store.list.map { it.title }.toSet())

    // Under an edit that isn't saved yet: both stay.
    store.setContent(a.id, "ONE\ntwo\nthree\nfour")
    scratch.change("A.md", "one\ntwo\nthree\nfour\nfive")
    store.refresh()
    store.flush()
    assertEquals("ONE\ntwo\nthree\nfour\nfive", store.note(a.id)?.content)
    assertEquals("ONE\ntwo\nthree\nfour\nfive", scratch.content("A.md"))
  }

  @Test
  fun neverOverwritesAnUnseenChange() = scratch.main {
    scratch.write("A.md", "one word")
    store.load()
    val a = store.noteAt("A.md")!!
    store.setContent(a.id, "one term")
    scratch.change("A.md", "one sentence")
    store.flush()
    assertEquals("one term", scratch.content("A.md"))
    assertEquals("one sentence", scratch.content("A (conflict).md"))

    // A file that appeared where a new note is about to be saved.
    val new = store.create(title = "New", content = "mine")
    scratch.write("New.md", "theirs")
    store.flush()
    assertEquals("mine", store.note(new.id)?.content)
    assertTrue(scratch.notes.containsAll(listOf("New.md", "New (conflict).md")))
  }

  @Test
  fun aRenamedFileStaysTheSameNote() = scratch.main {
    store.load()
    val note = store.create(title = "A", content = "a")
    store.flush()
    scratch.folder.move("A.md", "Sub/B.md")
    store.refresh()
    assertEquals("Sub/B.md", store.note(note.id)?.path)
    assertEquals(1, store.list.size)
  }

  @Test
  fun attachments() = scratch.main {
    store.load()
    assertEquals("attachments/pic.png", store.attach(byteArrayOf(1), "pic.png"))
    assertEquals("attachments/pic 1.png", store.attach(byteArrayOf(2), "pic.png"))
    assertTrue(store.folders.isEmpty())
    assertNotNull(store.file("attachments/pic%201.png"))
    assertNull(store.file("attachments/none.png"))
  }

  @Test
  fun indexesTheVault() = scratch.main {
    scratch.write("A.md", "- [ ] open\n- [x] done\n#home [[B]] [[Missing]]")
    scratch.write("B.md", "#home #work/x")
    store.load()
    store.updateIndex()
    val a = store.noteAt("A.md")!!
    val b = store.noteAt("B.md")!!
    val index = store.index.value
    assertEquals(listOf("open"), index.openTasks.map { it.task.label })
    assertEquals(listOf("#home", "#work/x"), index.tags.map { it.name })
    assertEquals(setOf(a.id), index.incoming[b.id])
    assertEquals(mapOf("Missing" to 1), index.missing)
    assertTrue("- [x] open" in index.openTasks[0].task.setting(true, "new line\n" + a.content)!!)
  }

  @Test
  fun searches() = scratch.main {
    scratch.write("Shopping list.md", "Milk and **eggs**")
    scratch.write("Trip.md", "Buy eggs before the shopping trip to Zürich")
    store.load()
    suspend fun titles(query: String) = store.searcher.search(store.list, query).map { store.note(it.id)?.title }
    assertEquals(listOf("Shopping list", "Trip"), titles("shop"))
    assertEquals(listOf("Shopping list"), titles("eggs milk"))
    val hit = store.searcher.search(store.list, "zürich").first().excerpt!!
    assertTrue(hit.text.endsWith("Zürich") && hit.ranges.size == 1)
    assertTrue(titles("nothing here").isEmpty())
  }

  @Test
  fun sortsNaturally() {
    assertEquals(listOf("a 2", "a 10", "B 1"), listOf("B 1", "a 10", "a 2").sortedWith(::compareNaturally))
  }
}

class VaultListTest {
  @get:Rule val scratch = Scratch()

  @Test
  fun vaults() {
    val root = File(scratch.url, "Vaults")
    val file = File(scratch.url, "vaults.json")
    val list = VaultList(root, file)
    assertTrue(list.vaults.isEmpty())
    val notes = list.create("Notes")
    list.create("notes")
    assertEquals(listOf("Notes", "notes 2"), list.vaults.map { it.name })
    list.open(notes.id)
    list.rename(notes.id, "Mine")
    File(root, "From Files").mkdirs()

    val again = VaultList(root, file)
    assertEquals(listOf("Mine", "notes 2", "From Files"), again.vaults.map { it.name })
    assertEquals(notes.id, again.openID)
    again.delete(notes.id)
    assertEquals(again.vaults.first().id, again.openID)
  }
}

class PreferencesTest {
  @Test
  fun surviveUnknownValues() {
    val preferences = Preferences(
      theme = "hacker", accent = ThemeColor.parse("#f0a"), home = listOf(Preferences.HomeSection.TASKS, Preferences.HomeSection.NOTES),
      list = Preferences.NoteList(layout = Preferences.NoteList.Layout.GALLERY))
    assertEquals(preferences, Preferences.read(preferences.encoded()))
    assertEquals(Preferences(), Preferences.read("nonsense"))

    val read = Preferences.read(
      """{"theme":"light","fontSize":900,"noteFont":"wingdings","home":["tasks","hologram","tasks"],"list":{"layout":"spiral","previewLines":2},"formatBar":["bold",7,"italic"],"shape":{"radius":120,"density":100,"lines":100,"shadows":100}}""")
    assertEquals(listOf("light", 26.0, Preferences.Font.ALLO), listOf(read.theme, read.fontSize, read.noteFont))
    assertEquals(listOf(Preferences.HomeSection.TASKS, Preferences.HomeSection.NOTES), read.home)
    assertEquals(Preferences.NoteList(previewLines = 2), read.list)
    assertEquals(listOf(Preferences.FormatAction.BOLD, Preferences.FormatAction.ITALIC), read.formatBar)
    assertEquals(120, read.shape.radius)
    assertEquals(emptyList<Any>(), Preferences.read("""{"noteTop":[],"homeBar":[]}""").homeBar)
  }

  @Test
  fun themeFiles() {
    val file =
      "# Mine\n```json\n{\"name\":\"Mint\",\"bg\":\"#fff\",\"surface\":\"rgb(240, 250, 245)\",\"text\":\"#111\",\"accent\":\"hsl(160 60% 40%)\",\"shape\":{\"radius\":999}}\n```"
    val theme = Theme.fromFile(file, "mint.md")!!
    assertEquals(listOf("Mint", false, 250), listOf(theme.name, theme.isDark, theme.shape?.radius))
    assertEquals(listOf("#f0faf5", "#29a37a"), listOf(theme[Theme.Key.SURFACE].hex, theme[Theme.Key.ACCENT].hex))
    assertEquals(Theme.builtIn[1].theme[Theme.Key.DANGER], theme[Theme.Key.DANGER])
    val again = Theme.fromFile(theme.file(), "x.json")!!
    assertEquals(Theme.Key.entries.map { theme[it].hex }, Theme.Key.entries.map { again[it].hex })
    assertNull(Theme.fromFile("{\"bg\":\"#000\"}", "x"))
    assertNull(Theme.fromFile("not a theme", "x"))

    val preferences = Preferences().adding(theme).adding(theme)
    assertEquals(listOf("Mint", "Mint 2"), preferences.customThemes.map { it.name })
    assertEquals("Mint 2", preferences.theme(systemIsDark = true).name)
    assertEquals("system", preferences.removingTheme("Mint 2").theme)
  }

  @Test
  fun whiteShowsOnShades() {
    val white = ThemeColor.parse("#fff")!!
    for (hex in listOf("#7c9cff", "#facc15", "#ffffff", "#4ade80")) assertTrue(hex, ThemeColor.parse(hex)!!.underWhite().contrast(white) in 4.5..5.2)
    val blue = ThemeColor.parse("#1d3fae")!!
    assertEquals(blue, blue.underWhite())
  }
}
