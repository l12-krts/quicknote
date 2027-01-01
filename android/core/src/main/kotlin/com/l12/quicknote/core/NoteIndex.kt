package com.l12.quicknote.core

import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield

/** A `- [ ] …` line in a note. `text` is as written, formatting and all: what the task is found by. */
data class NoteTask(val line: Int, val text: String, val isDone: Boolean, val depth: Int) {
  /** As plain text. */
  val label: String get() = PlainText.inline(text)

  /**
   * The note's text with this task ticked or not. The note may have changed
   * since it was listed: a task that moved is found by its text; null means
   * it's gone.
   */
  fun setting(done: Boolean, content: String): String? {
    val found = all(content).filter { it.text == text }.minByOrNull { abs(it.line - line) } ?: return null
    val box = box(MarkdownText(content), found.line) ?: return null
    return content.replaceRange(box, box + 1, if (done) "x" else " ")
  }

  companion object {
    /** A note's tasks; code and front matter don't count. */
    fun all(content: String): List<NoteTask> {
      // Most notes have none.
      if ("[ ]" !in content && "[x]" !in content && "[X]" !in content) return emptyList()
      val note = MarkdownText(content)
      return note.lines.mapIndexedNotNull { index, line ->
        val kind = line.kind as? MarkdownText.Kind.Task ?: return@mapIndexedNotNull null
        if (line.quote > 0) return@mapIndexedNotNull null
        val text = content.substring(line.content).trimmed()
        if (text.isEmpty()) null else NoteTask(index, text, kind.isDone, line.depth)
      }
    }

    /** Where the mark between the brackets is. */
    fun box(note: MarkdownText, line: Int): Int? {
      val item = note.lines[line]
      if (item.kind !is MarkdownText.Kind.Task) return null
      return (item.marker.to - 1 downTo item.marker.from).firstOrNull { note.text[it] == ']' }?.minus(1)
    }

    /** `content` with a line added at its end. */
    fun append(line: String, content: String): String {
      val text = content.trimEnd { it.isSpace() }
      return (if (text.isEmpty()) "" else text + "\n") + line + "\n"
    }
  }
}

/** What all the notes of a vault hold together: tasks, tags and who links to whom. */
data class NoteIndex(
  /** Open ones, from the notes edited last. */
  val openTasks: List<TaskEntry> = emptyList(),
  /** The most used first. */
  val tags: List<Tag> = emptyList(),
  val outgoing: Map<String, Set<String>> = emptyMap(),
  val incoming: Map<String, Set<String>> = emptyMap(),
  /** Links to notes that don't exist, by how often. */
  val missing: Map<String, Int> = emptyMap(),
) {
  data class TaskEntry(val noteID: String, val task: NoteTask) {
    val id: String get() = "$noteID/${task.line}/${task.text}"
  }

  /** `name` with its `#`. */
  data class Tag(val name: String, val notes: Set<String>) {
    val id: String get() = name.lower()
  }
}

/** Reads the notes for the index, each only when its text changed. */
class NoteIndexer {
  private class Facts(val content: String, val links: List<String>, val tasks: List<NoteTask>, val tags: Set<String>)

  private val facts = HashMap<String, Facts>()
  private val lock = Mutex()

  suspend fun index(notes: List<Note>): NoteIndex = withContext(Dispatchers.Default) {
    lock.withLock {
      val resolver = LinkResolver(notes)
      val open = mutableListOf<NoteIndex.TaskEntry>()
      val tags = LinkedHashMap<String, Pair<String, MutableSet<String>>>()
      val outgoing = HashMap<String, MutableSet<String>>()
      val incoming = HashMap<String, MutableSet<String>>()
      val missing = HashMap<String, Int>()
      for ((count, note) in notes.withIndex()) {
        if (count % 50 == 0) yield()
        val facts = facts(note)
        facts.tasks.filter { !it.isDone }.mapTo(open) { NoteIndex.TaskEntry(note.id, it) }
        for (tag in facts.tags) tags.getOrPut(tag.lower()) { tag to mutableSetOf() }.second += note.id
        for (target in facts.links) {
          val link = resolver.split(target)
          val found = link.id
          if (found == null) {
            if (link.target.isNotEmpty()) missing.merge(link.target, 1, Int::plus)
          } else if (found != note.id) {
            outgoing.getOrPut(note.id) { mutableSetOf() } += found
            incoming.getOrPut(found) { mutableSetOf() } += note.id
          }
        }
      }
      val sorted = tags.values.map { NoteIndex.Tag(it.first, it.second) }.sortedWith(compareByDescending<NoteIndex.Tag> { it.notes.size }.thenBy { it.id })
      NoteIndex(open, sorted, outgoing, incoming, missing)
    }
  }

  private fun facts(note: Note): Facts {
    facts[note.id]?.let { if (it.content == note.content) return it }
    return Facts(note.content, WikiLink.all(note.content).map { it.reference }, NoteTask.all(note.content), tags(note.content))
      .also { facts[note.id] = it }
  }

  companion object {
    fun tags(content: String): Set<String> {
      if ('#' !in content) return emptySet()
      val note = MarkdownText(content)
      val tags = LinkedHashSet<String>()
      for (line in note.lines) {
        if (note.text.indexOf('#', line.content.from).let { it < 0 || it >= line.content.to }) continue
        for (span in note.spans(line)) if (span.kind == InlineKind.Tag) tags += note.text.substring(span.range)
      }
      return tags
    }
  }
}
