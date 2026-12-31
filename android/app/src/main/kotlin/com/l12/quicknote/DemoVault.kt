package com.l12.quicknote

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import com.l12.quicknote.core.NoteFile
import com.l12.quicknote.core.NoteMeta
import com.l12.quicknote.core.Stamp
import com.l12.quicknote.core.VaultFolder
import com.l12.quicknote.core.VaultPath
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.sin

/** The notes behind the screenshots and the interface tests. */
object DemoVault {
  fun write(root: File) {
    val vault = VaultFolder(File(root, "Notes").also { it.mkdirs() })
    val now = System.currentTimeMillis()
    notes.forEachIndexed { index, note ->
      val at = Stamp.text(now - note.daysAgo * 86_400_000L - index * 60_000L)
      val folder = VaultPath.parent(note.path)
      if (folder.isNotEmpty()) vault.createFolder(folder)
      vault.write(note.path, NoteFile(NoteMeta("demo-$index", at, at, note.isPinned), note.text.trimIndent() + "\n").encoded().toByteArray())
    }
    vault.write("attachments/ridge.png", picture())
    vault.createFolder("Recipes")
    File(root, "Work").mkdirs()
  }

  private class Entry(val path: String, val daysAgo: Int, val text: String, val isPinned: Boolean = false)

  private val notes = listOf(
    Entry(
      "Everything at once.md", 0,
      """
      ## A heading
      Some **bold**, some *italic*, some ~~struck~~ and some `code`.

      - A bullet
      - Another one
        - One inside

      1. First
      2. Second

      - [ ] Something to do
      - [x] Something done

      | Item | Price | Count | Total |
      | --- | ---: | ---: | ---: |
      | Coffee | 3.5 | 4 | =B2*C2 |
      | Bread | 4 | 2 | =B3*C3 |
      | **Sum** | | | =SUM(D2:D3) |

      See [the project page](https://github.com/l12-krts/quicknote) or [[Weekend in the hills]]. #demo
      """,
      isPinned = true,
    ),
    Entry(
      "Weekend in the hills.md", 0,
      """
      ![Ridge](attachments/ridge.png)

      Two nights, one hut, no signal. Back by Sunday evening.

      ## Pack
      - [x] Boots
      - [x] Head torch
      - [ ] Map, on paper
      - [ ] Stove and gas

      > [!tip] Leave early
      > The car park is full by eight.

      Food is in [[Hut dinner]]. #trips
      """,
    ),
    Entry(
      "Recipes/Hut dinner.md", 1,
      """
      One pot, fifteen minutes. For the [[Weekend in the hills]].

      1. Fry an onion
      2. Add rice, tomatoes and stock
      3. Wait as long as you can

      #cooking
      """,
    ),
    Entry(
      "Budget.md", 2,
      """
      | | Plan | Spent | Left |
      | --- | ---: | ---: | ---: |
      | Rent | 900 | 900 | =B2-C2 |
      | Food | 320 | 214 | =B3-C3 |
      | Trips | 180 | 95 | =B4-C4 |
      | **All** | =SUM(B2:B4) | =SUM(C2:C4) | =SUM(D2:D4) |

      ```qn-pie
      Rent: 900
      Food: 214
      Trips: 95
      ```
      """,
    ),
    Entry(
      "Study/Waves.md", 3,
      """
      A wave is ${'$'}y = A \sin(kx - \omega t)${'$'}, and two of them add up.

      ${'$'}${'$'}
      \int_0^{\pi} \sin(x)\,dx = 2
      ${'$'}${'$'}

      ```qn-graph
      sin(x)
      sin(x) + sin(2*x)/2
      ```

      ```qn-spoiler What is the period of sin(2x)?
      Half of ${'$'}2\pi${'$'}, so ${'$'}\pi${'$'}.
      ```

      #study
      """,
    ),
    Entry(
      "Study/Reading list.md", 5,
      """
      - [ ] The Design of Everyday Things
      - [ ] A Pattern Language
      - [x] The Timeless Way of Building

      > Less, but better.

      #study #books
      """,
    ),
    Entry(
      "Ideas.md", 12,
      """
      A shelf that is also a lamp. A lamp that is also a clock.

      Sketch it before [[Weekend in the hills]].
      """,
    ),
    Entry(
      "Recipes/Flatbread.md", 20,
      """
      Flour, water, salt, a hot pan.

      1. Mix and rest for half an hour
      2. Roll thin
      3. One minute a side

      #cooking
      """,
    ),
    Entry(
      "Notes from the workshop.md", 48,
      """
      ### What went well
      - Everyone built something
      - The short breaks

      ### For next time
      ```kotlin
      val seats = people.size + 2
      println("Bring ${'$'}seats chairs")
      ```
      """,
    ),
    Entry(
      "Guitar.md", 130,
      """
      Fingerpicking, twenty minutes a day. Slowly, then a little less slowly.
      """,
    ),
  )

  private fun picture(): ByteArray {
    val (width, height) = 900 to 500
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.shader = LinearGradient(0f, 0f, 0f, 420f, Color.rgb(115, 140, 217), Color.rgb(250, 184, 128), Shader.TileMode.CLAMP)
    canvas.drawPaint(paint)
    paint.shader = null
    for (depth in 0 until 4) {
      val ridge = Path().apply { moveTo(0f, height.toFloat()) }
      for (x in 0..width step 6) {
        val wave = sin(x / (150f - depth * 18) + depth * 1.7f) * 42 + sin(x / 47f + depth) * 13
        ridge.lineTo(x.toFloat(), 215 + depth * 72 + wave)
      }
      ridge.lineTo(width.toFloat(), height.toFloat())
      ridge.close()
      paint.color = Color.rgb(82 - depth * 18, 97 - depth * 18, 143 - depth * 25)
      canvas.drawPath(ridge, paint)
    }
    return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
  }
}
