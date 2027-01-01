import Foundation
import OSLog
import QuicknoteKit
import UIKit

/// The notes behind the screenshots and the interface tests (`-demo`, and with
/// `-blocks` also a note of everything a note can show).
enum DemoVault {
  static func write(to root: URL, hasBlocks: Bool = false) {
    let vault = VaultFolder(root: root.appendingPathComponent("Notes", isDirectory: true))
    let day: TimeInterval = 86_400
    for (index, note) in (notes + (hasBlocks ? [everyBlock] : [])).enumerated() {
      let when = Date(timeIntervalSinceNow: -note.daysAgo * day - Double(index) * 60)
      let meta = NoteMeta(id: "demo-\(index)", createdAt: Stamp.text(when), updatedAt: Stamp.text(when), pinned: note.isPinned)
      do {
        let folder = VaultPath.parent(note.path)
        if !folder.isEmpty { try vault.createFolder(folder) }
        _ = try vault.write(note.path, Data(NoteFile(meta: meta, content: note.text).encoded().utf8))
      } catch {
        log.error("Demo note: \(error.localizedDescription, privacy: .public)")
      }
    }
    if let picture = picture().pngData() { _ = try? vault.write("attachments/ridge.png", picture) }
    if hasBlocks {
      if let picture = picture(CGSize(width: 900, height: 1500)).pngData() { _ = try? vault.write("attachments/valley.png", picture) }
      _ = try? vault.write("attachments/plan.txt", Data("Up, and down again.\n".utf8))
    }
    try? vault.createFolder("Recipes")
    try? FileManager.default.createDirectory(at: root.appendingPathComponent("Work", isDirectory: true), withIntermediateDirectories: true)
  }

  private struct Entry {
    var path: String
    var daysAgo: Double
    var isPinned = false
    var text: String
  }

  private static let notes: [Entry] = [
    Entry(
      path: "Everything at once.md", daysAgo: 0, isPinned: true,
      text: """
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
        """),
    Entry(
      path: "Weekend in the hills.md", daysAgo: 0,
      text: """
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
        """),
    Entry(
      path: "Recipes/Hut dinner.md", daysAgo: 1,
      text: """
        One pot, fifteen minutes. For the [[Weekend in the hills]].

        1. Fry an onion
        2. Add rice, tomatoes and stock
        3. Wait as long as you can

        #cooking
        """),
    Entry(
      path: "Budget.md", daysAgo: 2,
      text: """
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
        """),
    Entry(
      path: "Study/Waves.md", daysAgo: 3,
      text: """
        A wave is $y = A \\sin(kx - \\omega t)$, and two of them add up.

        $$
        \\int_0^{\\pi} \\sin(x)\\,dx = 2
        $$

        ```qn-graph
        sin(x)
        sin(x) + sin(2*x)/2
        ```

        ```qn-spoiler What is the period of sin(2x)?
        Half of $2\\pi$, so $\\pi$.
        ```

        #study
        """),
    Entry(
      path: "Study/Reading list.md", daysAgo: 5,
      text: """
        - [ ] The Design of Everyday Things
        - [ ] A Pattern Language
        - [x] The Timeless Way of Building

        > Less, but better.

        #study #books
        """),
    Entry(path: "Ideas.md", daysAgo: 12, text: "A shelf that is also a lamp. A lamp that is also a clock.\n\nSketch it before [[Weekend in the hills]].\n"),
    Entry(path: "Recipes/Flatbread.md", daysAgo: 20, text: "Flour, water, salt, a hot pan.\n\n1. Mix and rest for half an hour\n2. Roll thin\n3. One minute a side\n\n#cooking\n"),
    Entry(
      path: "Notes from the workshop.md", daysAgo: 48,
      text: """
        ### What went well
        - Everyone built something
        - The short breaks

        ### For next time
        ```swift
        let seats = people.count + 2
        print("Bring \\(seats) chairs")
        ```
        """),
    Entry(path: "Guitar.md", daysAgo: 130, text: "Fingerpicking, twenty minutes a day. Slowly, then a little less slowly.\n"),
  ]

  /// Every kind of line and block, with text between them. What the tests look
  /// for has a name of its own.
  private static let everyBlock = Entry(
    path: "Every block.md", daysAgo: 0, isPinned: true,
    text: #"""
      ---
      place: the hills
      ---
      The front matter is above, and a picture comes next.

      ![Ridge](attachments/ridge.png)

      ## Lists
      - A bullet
        - One inside
      1. First
      2. Second
      - [x] Something done

      | Item | Price | Count | Total |
      | --- | ---: | ---: | ---: |
      | Coffee | 3.5 | 4 | =B2*C2 |
      | Bread | 4 | 2 | =B3*C3 |
      | **Sum** | | | =SUM(D2:D3) |

      A wave is $y = A \sin(kx - \omega t)$, and two of them add up. This goes on for long enough to take more than one row.

      $$
      \int_0^{\pi} \sin(x)\,dx = 2
      $$

      > Less, but better.

      ```qn-graph
      sin(x)
      sin(x) + sin(2*x)/2
      ```

      > [!tip] Leave early
      > The car park is full by eight.

      ```qn-pie
      Rent: 900
      Food: 214
      Trips: 95
      ```

      ### Files
      ![Valley](attachments/valley.png)

      Between a tall picture and a small one.

      ![Small|160](attachments/ridge.png)

      [[Hut dinner]] comes after this.

      ![[Hut dinner]]

      ![Plan](attachments/plan.txt)

      ![Gone](attachments/gone.pdf)

      ![Far away](https://example.com/far.png)

      ---

      ```qn-embed
      https://example.com
      ```

      ```swift
      let seats = people.count + 2
      print("Bring \(seats) chairs")
      ```

      ```qn-spoiler What is the period?
      Half of $2\pi$, so $\pi$.
      ```

      - [ ] Something to do

      The last line, with **bold** and `code`.
      """#)

  private static func picture(_ size: CGSize = CGSize(width: 900, height: 500)) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: size, format: format).image { context in
      let colors = [UIColor(red: 0.98, green: 0.72, blue: 0.5, alpha: 1).cgColor, UIColor(red: 0.45, green: 0.55, blue: 0.85, alpha: 1).cgColor]
      if let sky = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 1]) {
        context.cgContext.drawLinearGradient(sky, start: CGPoint(x: 0, y: 420), end: .zero, options: [.drawsAfterEndLocation])
      }
      for layer in 0..<4 {
        let depth = CGFloat(layer)
        let ridge = UIBezierPath()
        ridge.move(to: CGPoint(x: 0, y: size.height))
        for x in stride(from: CGFloat(0), through: size.width, by: 6) {
          let wave = sin(x / (150 - depth * 18) + depth * 1.7) * 42 + sin(x / 47 + depth) * 13
          ridge.addLine(to: CGPoint(x: x, y: 215 + depth * 72 + wave))
        }
        ridge.addLine(to: CGPoint(x: size.width, y: size.height))
        ridge.close()
        UIColor(red: 0.32 - depth * 0.07, green: 0.38 - depth * 0.07, blue: 0.56 - depth * 0.1, alpha: 1).setFill()
        ridge.fill()
      }
    }
  }
}
