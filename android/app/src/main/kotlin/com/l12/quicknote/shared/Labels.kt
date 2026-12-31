package com.l12.quicknote.shared

import com.l12.quicknote.R
import com.l12.quicknote.core.Preferences.FormatAction
import com.l12.quicknote.core.Preferences.HomeAction
import com.l12.quicknote.core.Preferences.HomeSection
import com.l12.quicknote.core.Preferences.NoteAction
import com.l12.quicknote.core.Preferences.NoteList

// Names and icons of what the bars and menus can hold.

val NoteAction.label: String
  get() = when (this) {
    NoteAction.CHECKLIST -> "Checklist"
    NoteAction.ATTACH -> "Attach"
    NoteAction.NEW_NOTE -> "New note"
    NoteAction.FORMAT -> "Format"
    NoteAction.TABLE -> "Table"
    NoteAction.NOTE_LINK -> "Link to a note"
    NoteAction.UNDO -> "Undo"
    NoteAction.REDO -> "Redo"
    NoteAction.FIND -> "Find in note"
    NoteAction.PIN -> "Pin"
    NoteAction.MOVE -> "Move"
    NoteAction.RENAME -> "Rename"
    NoteAction.DUPLICATE -> "Duplicate"
    NoteAction.OUTLINE -> "Outline"
    NoteAction.MENTIONS -> "Linked mentions"
    NoteAction.GRAPH -> "Graph"
    NoteAction.MARKDOWN -> "Show Markdown"
    NoteAction.COPY -> "Copy Markdown"
    NoteAction.INFO -> "Info"
    NoteAction.DAILY_NOTE -> "Today’s note"
    NoteAction.DELETE -> "Delete"
  }

val NoteAction.icon: Int
  get() = when (this) {
    NoteAction.CHECKLIST -> R.drawable.ic_checklist
    NoteAction.ATTACH -> R.drawable.ic_attach_file
    NoteAction.NEW_NOTE -> R.drawable.ic_edit_square
    NoteAction.FORMAT -> R.drawable.ic_match_case
    NoteAction.TABLE -> R.drawable.ic_table_chart
    NoteAction.NOTE_LINK -> R.drawable.ic_link
    NoteAction.UNDO -> R.drawable.ic_undo
    NoteAction.REDO -> R.drawable.ic_redo
    NoteAction.FIND -> R.drawable.ic_search
    NoteAction.PIN -> R.drawable.ic_keep
    NoteAction.MOVE -> R.drawable.ic_drive_file_move
    NoteAction.RENAME -> R.drawable.ic_edit
    NoteAction.DUPLICATE -> R.drawable.ic_content_copy
    NoteAction.OUTLINE -> R.drawable.ic_toc
    NoteAction.MENTIONS -> R.drawable.ic_north_west
    NoteAction.GRAPH -> R.drawable.ic_hub
    NoteAction.MARKDOWN -> R.drawable.ic_code
    NoteAction.COPY -> R.drawable.ic_content_copy
    NoteAction.INFO -> R.drawable.ic_info
    NoteAction.DAILY_NOTE -> R.drawable.ic_today
    NoteAction.DELETE -> R.drawable.ic_delete
  }

val HomeAction.label: String
  get() = when (this) {
    HomeAction.NEW_NOTE -> "New note"
    HomeAction.DAILY_NOTE -> "Today’s note"
    HomeAction.NEW_TASK -> "New task"
    HomeAction.NEW_FOLDER -> "New folder"
    HomeAction.GRAPH -> "Graph"
    HomeAction.VIEW_OPTIONS -> "View options"
    HomeAction.SYNC_NOW -> "Sync now"
  }

val HomeAction.icon: Int
  get() = when (this) {
    HomeAction.NEW_NOTE -> R.drawable.ic_edit_square
    HomeAction.DAILY_NOTE -> R.drawable.ic_today
    HomeAction.NEW_TASK -> R.drawable.ic_checklist
    HomeAction.NEW_FOLDER -> R.drawable.ic_create_new_folder
    HomeAction.GRAPH -> R.drawable.ic_hub
    HomeAction.VIEW_OPTIONS -> R.drawable.ic_view_agenda
    HomeAction.SYNC_NOW -> R.drawable.ic_sync
  }

val FormatAction.label: String
  get() = when (this) {
    FormatAction.BLOCK -> "Add block"
    FormatAction.HEADING -> "Heading"
    FormatAction.BOLD -> "Bold"
    FormatAction.ITALIC -> "Italic"
    FormatAction.STRIKETHROUGH -> "Strikethrough"
    FormatAction.HIGHLIGHT -> "Highlight"
    FormatAction.CODE -> "Code"
    FormatAction.CHECKLIST -> "Checklist"
    FormatAction.BULLETS -> "Bulleted list"
    FormatAction.NUMBERS -> "Numbered list"
    FormatAction.QUOTE -> "Quote"
    FormatAction.OUTDENT -> "Outdent"
    FormatAction.INDENT -> "Indent"
    FormatAction.NOTE_LINK -> "Link to a note"
    FormatAction.LINK -> "Link"
    FormatAction.ATTACH -> "Attach"
    FormatAction.TABLE -> "Table"
    FormatAction.MATH -> "Math"
    FormatAction.DATE -> "Today’s date"
    FormatAction.UNDO -> "Undo"
    FormatAction.REDO -> "Redo"
    FormatAction.HIDE_KEYBOARD -> "Hide keyboard"
  }

val FormatAction.icon: Int
  get() = when (this) {
    FormatAction.BLOCK -> R.drawable.ic_add
    FormatAction.HEADING -> R.drawable.ic_format_size
    FormatAction.BOLD -> R.drawable.ic_format_bold
    FormatAction.ITALIC -> R.drawable.ic_format_italic
    FormatAction.STRIKETHROUGH -> R.drawable.ic_format_strikethrough
    FormatAction.HIGHLIGHT -> R.drawable.ic_ink_highlighter
    FormatAction.CODE -> R.drawable.ic_code
    FormatAction.CHECKLIST -> R.drawable.ic_checklist
    FormatAction.BULLETS -> R.drawable.ic_format_list_bulleted
    FormatAction.NUMBERS -> R.drawable.ic_format_list_numbered
    FormatAction.QUOTE -> R.drawable.ic_format_quote
    FormatAction.OUTDENT -> R.drawable.ic_format_indent_decrease
    FormatAction.INDENT -> R.drawable.ic_format_indent_increase
    FormatAction.NOTE_LINK -> R.drawable.ic_description
    FormatAction.LINK -> R.drawable.ic_link
    FormatAction.ATTACH -> R.drawable.ic_attach_file
    FormatAction.TABLE -> R.drawable.ic_table_chart
    FormatAction.MATH -> R.drawable.ic_function
    FormatAction.DATE -> R.drawable.ic_calendar_month
    FormatAction.UNDO -> R.drawable.ic_undo
    FormatAction.REDO -> R.drawable.ic_redo
    FormatAction.HIDE_KEYBOARD -> R.drawable.ic_keyboard_hide
  }

val HomeSection.label: String
  get() = when (this) {
    HomeSection.CAPTURE -> "Quick capture"
    HomeSection.PINNED -> "Pinned"
    HomeSection.FOLDERS -> "Folders"
    HomeSection.TASKS -> "Tasks"
    HomeSection.CALENDAR -> "Calendar"
    HomeSection.RECENT -> "Recent"
    HomeSection.TAGS -> "Tags"
    HomeSection.NOTES -> "All notes"
  }

val HomeSection.icon: Int
  get() = when (this) {
    HomeSection.CAPTURE -> R.drawable.ic_bolt
    HomeSection.PINNED -> R.drawable.ic_keep
    HomeSection.FOLDERS -> R.drawable.ic_folder
    HomeSection.TASKS -> R.drawable.ic_checklist
    HomeSection.CALENDAR -> R.drawable.ic_calendar_month
    HomeSection.RECENT -> R.drawable.ic_schedule
    HomeSection.TAGS -> R.drawable.ic_tag
    HomeSection.NOTES -> R.drawable.ic_sticky_note_2
  }

val NoteList.Layout.label: String
  get() = when (this) {
    NoteList.Layout.LIST -> "List"
    NoteList.Layout.COMPACT -> "Compact"
    NoteList.Layout.GALLERY -> "Gallery"
  }

val NoteList.Layout.icon: Int
  get() = when (this) {
    NoteList.Layout.LIST -> R.drawable.ic_view_agenda
    NoteList.Layout.COMPACT -> R.drawable.ic_view_list
    NoteList.Layout.GALLERY -> R.drawable.ic_grid_view
  }

val NoteList.Grouping.label: String
  get() = when (this) {
    NoteList.Grouping.DATE -> "Date"
    NoteList.Grouping.FOLDER -> "Folder"
    NoteList.Grouping.NONE -> "Nothing"
  }

val NoteList.Sort.label: String
  get() = when (this) {
    NoteList.Sort.MODIFIED -> "Last edited"
    NoteList.Sort.CREATED -> "Created"
    NoteList.Sort.TITLE -> "Title"
  }
