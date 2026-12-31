package com.l12.quicknote.home

import com.l12.quicknote.core.Note
import com.l12.quicknote.core.Preferences.NoteList
import com.l12.quicknote.core.compareNaturally
import com.l12.quicknote.day
import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

/** Notes under the headings of the list. */
data class NoteGroup(val title: String, val notes: List<Note>)

object NoteGroups {
  fun sorted(notes: List<Note>, list: NoteList): List<Note> {
    val sorted = when (list.sort) {
      NoteList.Sort.MODIFIED -> notes  // how the store keeps them
      NoteList.Sort.CREATED -> notes.sortedWith(compareByDescending<Note> { it.created }.thenBy { it.path })
      NoteList.Sort.TITLE -> notes.sortedWith { a, b -> compareNaturally(a.title, b.title) }
    }
    return if (list.isReversed) sorted.reversed() else sorted
  }

  fun groups(notes: List<Note>, list: NoteList, today: LocalDate = LocalDate.now()): List<NoteGroup> {
    if (notes.isEmpty()) return emptyList()
    val sorted = sorted(notes, list)
    val isByDate = list.grouping == NoteList.Grouping.DATE && list.sort != NoteList.Sort.TITLE
    if (!isByDate && list.grouping != NoteList.Grouping.FOLDER) return listOf(NoteGroup("Notes", sorted))
    val groups = sorted.groupBy { note ->
      if (isByDate) title(day(if (list.sort == NoteList.Sort.CREATED) note.created else note.modified), today) else note.folder.ifEmpty { "Notes" }
    }
    val order = if (isByDate) groups.keys.toList() else groups.keys.sortedWith { a, b ->
      if (a == "Notes" || b == "Notes") (b == "Notes").compareTo(a == "Notes") else compareNaturally(a, b)
    }
    return order.map { NoteGroup(it, groups.getValue(it)) }
  }

  private fun title(day: LocalDate, today: LocalDate): String = when {
    day >= today -> "Today"
    day >= today.minusDays(1) -> "Yesterday"
    day >= today.minusDays(7) -> "Previous 7 Days"
    day >= today.minusDays(30) -> "Previous 30 Days"
    day.year == today.year -> day.month.getDisplayName(TextStyle.FULL_STANDALONE, Locale.getDefault()).replaceFirstChar { it.titlecase(Locale.getDefault()) }
    else -> day.year.toString()
  }
}
