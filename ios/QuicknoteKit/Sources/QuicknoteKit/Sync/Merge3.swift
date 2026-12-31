import Foundation

// Line diffs and three-way merges, for sync: two devices changed the same note
// since they last agreed on it (the base). Changes to different lines merge;
// changes to the same lines that differ are a conflict, shown between markers.
// The same rules as the desktop app's merge3.js: both sides of a sync must
// come to the same result. Works on bytes, see ExactText.swift.

/// A piece of text, compared byte by byte: a line with its break, or a word.
typealias Piece = ArraySlice<UInt8>

public struct MergeResult: Equatable, Sendable {
  public var clean: Bool
  public var text: String
  public var conflicts: Int
}

public enum MergeMarkers {
  public static let ours = "<<<<<<< This device"
  public static let separator = "======="
  public static let theirs = ">>>>>>> Other device"
}

/// `a[a]` became `b[b]`.
struct Hunk: Equatable {
  var a: Range<Int>
  var b: Range<Int>
}

// MARK: - Diff

private let newline: UInt8 = 0x0A

/// Past this many differences a diff stops looking for the shortest edit and
/// calls the rest one change: still correct, just coarser.
private let maxEditDistance = 2000

func splitLines(_ bytes: [UInt8]) -> [Piece] {
  var lines: [Piece] = []
  var start = 0
  for index in bytes.indices where bytes[index] == newline {
    lines.append(bytes[start...index])
    start = index + 1
  }
  if start < bytes.count { lines.append(bytes[start...]) }
  return lines
}

/// Myers' O(ND) diff over arrays of ids: the changed regions, in order.
func diff(ids a: [Int], _ b: [Int]) -> [Hunk] {
  var start = 0
  while start < a.count, start < b.count, a[start] == b[start] { start += 1 }
  var endA = a.count
  var endB = b.count
  while endA > start, endB > start, a[endA - 1] == b[endB - 1] {
    endA -= 1
    endB -= 1
  }
  let n = endA - start
  let m = endB - start
  if n == 0, m == 0 { return [] }
  let whole = [Hunk(a: start..<endA, b: start..<endB)]
  if n == 0 || m == 0 { return whole }

  let most = n + m
  let offset = most + 1
  var v = [Int](repeating: 0, count: 2 * most + 3)
  var trace: [[Int]] = []
  var found: Int?
  search: for d in 0...min(most, maxEditDistance) {
    trace.append(Array(v[(offset - d - 1)..<min(v.count, offset + d + 2)]))
    for k in stride(from: -d, through: d, by: 2) {
      let down = k == -d || (k != d && v[offset + k - 1] < v[offset + k + 1])
      var x = down ? v[offset + k + 1] : v[offset + k - 1] + 1
      var y = x - k
      while x < n, y < m, a[start + x] == b[start + y] {
        x += 1
        y += 1
      }
      v[offset + k] = x
      if x >= n, y >= m {
        found = d
        break search
      }
    }
  }
  guard let found else { return whole }

  // Back through the trace, collecting the matched diagonals.
  var matches: [(Int, Int)] = []
  var x = n
  var y = m
  for d in stride(from: found, through: 0, by: -1) {
    let saved = trace[d]
    let at = { (k: Int) in saved[k + d + 1] }
    let k = x - y
    let previousK = k == -d || (k != d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    let previousX = d == 0 ? 0 : at(previousK)
    let previousY = d == 0 ? 0 : previousX - previousK
    while x > previousX, y > previousY {
      matches.append((x - 1, y - 1))
      x -= 1
      y -= 1
    }
    x = previousX
    y = previousY
  }

  var hunks: [Hunk] = []
  var ai = 0
  var bi = 0
  for (ma, mb) in matches.reversed() {
    if ma > ai || mb > bi { hunks.append(Hunk(a: (start + ai)..<(start + ma), b: (start + bi)..<(start + mb))) }
    ai = ma + 1
    bi = mb + 1
  }
  if ai < n || bi < m { hunks.append(Hunk(a: (start + ai)..<(start + n), b: (start + bi)..<(start + m))) }
  return hunks
}

struct Interner {
  private var ids: [Piece: Int] = [:]

  mutating func callAsFunction(_ pieces: [Piece]) -> [Int] {
    pieces.map { piece in
      if let id = ids[piece] { return id }
      let id = ids.count
      ids[piece] = id
      return id
    }
  }
}

func diff(_ a: [Piece], _ b: [Piece]) -> [Hunk] {
  var intern = Interner()
  let first = intern(a)
  return diff(ids: first, intern(b))
}

/// A side-by-side view of two texts, for the conflict resolver.
public struct DiffBlock: Equatable, Sendable {
  public var changed: Bool
  public var a: String
  public var b: String
}

public func diffBlocks(_ a: String, _ b: String) -> [DiffBlock] {
  let first = splitLines(Array(a.utf8))
  let second = splitLines(Array(b.utf8))
  var blocks: [DiffBlock] = []
  var at = 0
  let same = { (range: Range<Int>) in
    let text = string(first[range])
    return DiffBlock(changed: false, a: text, b: text)
  }
  for hunk in diff(first, second) {
    if hunk.a.lowerBound > at { blocks.append(same(at..<hunk.a.lowerBound)) }
    blocks.append(DiffBlock(changed: true, a: string(first[hunk.a]), b: string(second[hunk.b])))
    at = hunk.a.upperBound
  }
  if at < first.count { blocks.append(same(at..<first.count)) }
  return blocks
}

// MARK: - Merge

enum Region {
  case settled([Piece])
  case conflict(base: [Piece], ours: [Piece], theirs: [Piece])
}

private func string(_ pieces: some Collection<Piece>) -> String {
  String(decoding: pieces.joined(), as: UTF8.self)
}

private func withBreak(_ lines: [Piece]) -> [Piece] {
  guard let last = lines.last, last.last != newline else { return lines }
  return lines.dropLast() + [last + [newline]]
}

private struct SidedHunk {
  var hunk: Hunk
  var isOurs: Bool

  /// Overlapping changes from different sides clash, and so do two insertions
  /// at the same place. One right before or after a changed range doesn't.
  func clashes(with other: SidedHunk) -> Bool {
    let x = hunk.a
    let y = other.hunk.a
    if x.lowerBound < y.upperBound, y.lowerBound < x.upperBound { return true }
    return x.isEmpty && y.isEmpty && x.lowerBound == y.lowerBound
  }
}

private func sideText(_ lines: [Piece], _ base: [Piece], _ hunks: [SidedHunk], _ range: Range<Int>) -> [Piece] {
  var out: [Piece] = []
  var at = range.lowerBound
  for sided in hunks {
    out += base[at..<sided.hunk.a.lowerBound]
    out += lines[sided.hunk.b]
    at = sided.hunk.a.upperBound
  }
  return out + base[at..<range.upperBound]
}

func mergeRegions(base: [Piece], ours: [Piece], theirs: [Piece]) -> [Region] {
  var intern = Interner()
  let baseIDs = intern(base)
  let mineIDs = intern(ours)
  let theirIDs = intern(theirs)
  let tagged =
    (diff(ids: baseIDs, mineIDs).map { SidedHunk(hunk: $0, isOurs: true) }
    + diff(ids: baseIDs, theirIDs).map { SidedHunk(hunk: $0, isOurs: false) })
    .sorted { x, y in
      if x.hunk.a.lowerBound != y.hunk.a.lowerBound { return x.hunk.a.lowerBound < y.hunk.a.lowerBound }
      if x.hunk.a.upperBound != y.hunk.a.upperBound { return x.hunk.a.upperBound < y.hunk.a.upperBound }
      return x.isOurs && !y.isOurs
    }

  // Changes that clash, directly or through one another, form one group.
  var groups: [(range: Range<Int>, hunks: [SidedHunk])] = []
  for sided in tagged {
    if let group = groups.last,
      group.hunks.contains(where: { $0.isOurs != sided.isOurs && $0.clashes(with: sided) })
        || sided.hunk.a.lowerBound < group.range.upperBound
    {
      groups[groups.count - 1].hunks.append(sided)
      groups[groups.count - 1].range = group.range.lowerBound..<max(group.range.upperBound, sided.hunk.a.upperBound)
    } else {
      groups.append((sided.hunk.a, [sided]))
    }
  }

  var regions: [Region] = []
  func keep(_ lines: some Collection<Piece>) {
    if !lines.isEmpty { regions.append(.settled(Array(lines))) }
  }
  var at = 0
  for group in groups {
    keep(base[at..<group.range.lowerBound])
    let mine = group.hunks.filter(\.isOurs)
    let others = group.hunks.filter { !$0.isOurs }
    let o = sideText(ours, base, mine, group.range)
    let t = sideText(theirs, base, others, group.range)
    if others.isEmpty || o == t {
      regions.append(.settled(o))
    } else if mine.isEmpty {
      regions.append(.settled(t))
    } else {
      // Lines both sides agree on at the edges stay outside the markers.
      var head = 0
      while head < o.count, head < t.count, o[head] == t[head] { head += 1 }
      var tail = 0
      while tail < o.count - head, tail < t.count - head, o[o.count - 1 - tail] == t[t.count - 1 - tail] { tail += 1 }
      keep(o[..<head])
      regions.append(
        .conflict(base: Array(base[group.range]), ours: Array(o[head..<(o.count - tail)]), theirs: Array(t[head..<(t.count - tail)])))
      keep(o[(o.count - tail)...])
    }
    at = group.range.upperBound
  }
  keep(base[at...])
  return regions
}

private func usesCRLF(_ bytes: [UInt8]) -> Bool {
  var crlf = 0
  var lf = 0
  for index in bytes.indices where bytes[index] == newline {
    if index > 0, bytes[index - 1] == 0x0D { crlf += 1 } else { lf += 1 }
  }
  return crlf > 0 && crlf >= lf
}

private func crlfToLF(_ bytes: [UInt8]) -> [UInt8] {
  guard bytes.contains(0x0D) else { return bytes }
  var out: [UInt8] = []
  out.reserveCapacity(bytes.count)
  for index in bytes.indices {
    if bytes[index] == 0x0D, index + 1 < bytes.count, bytes[index + 1] == newline { continue }
    out.append(bytes[index])
  }
  return out
}

private func lfToCRLF(_ bytes: [UInt8]) -> [UInt8] {
  bytes.flatMap { $0 == newline ? [0x0D, newline] : [$0] }
}

/// The plain three-way merge, by lines.
public func merge3(base: String, ours: String, theirs: String) -> MergeResult {
  let o = Array(ours.utf8)
  let t = Array(theirs.utf8)
  if o == t { return MergeResult(clean: true, text: ours, conflicts: 0) }
  let regions = mergeRegions(
    base: splitLines(crlfToLF(Array(base.utf8))), ours: splitLines(crlfToLF(o)), theirs: splitLines(crlfToLF(t)))
  var out: [UInt8] = []
  var conflicts = 0
  for region in regions {
    switch region {
    case .settled(let lines): out += lines.joined()
    case .conflict(_, let mine, let others):
      conflicts += 1
      out += Array((MergeMarkers.ours + "\n").utf8)
      out += withBreak(mine).joined()
      out += Array((MergeMarkers.separator + "\n").utf8)
      out += withBreak(others).joined()
      out += Array((MergeMarkers.theirs + "\n").utf8)
    }
  }
  if usesCRLF(o) || (o.isEmpty && usesCRLF(t)) { out = lfToCRLF(out) }
  return MergeResult(clean: conflicts == 0, text: String(decoding: out, as: UTF8.self), conflicts: conflicts)
}

// MARK: - Settling what a line merge can't

private let maxWordMerge = 20000

/// Words, single spaces and signs. Scripts written without spaces go by
/// character: a sentence there would otherwise be one word.
func words(_ text: String) -> [Piece] {
  enum Kind { case word, unspaced, other }
  let isMark = { (scalar: Unicode.Scalar) -> Bool in
    switch scalar.properties.generalCategory {
    case .nonspacingMark, .spacingMark, .enclosingMark: true
    default: false
    }
  }
  var out: [Piece] = []
  var current: [UInt8] = []
  var kind = Kind.other
  func flush() {
    if !current.isEmpty { out.append(current[...]) }
    current = []
  }
  for scalar in text.unicodeScalars {
    let next: Kind = isUnspaced(scalar) ? .unspaced : isWordScalar(scalar) || isMark(scalar) || scalar == "_" ? .word : .other
    let joins = next == .word && (kind == .word || (kind == .unspaced && isMark(scalar)))
    if !joins {
      flush()
      kind = next
    }
    current += Array(String(scalar).utf8)
  }
  flush()
  return out
}

private func isWordScalar(_ scalar: Unicode.Scalar) -> Bool {
  switch scalar.properties.generalCategory {
  case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
    .decimalNumber, .letterNumber, .otherNumber:
    true
  default: false
  }
}

/// How much of the base's words a side's edit left alone, 0 to 1.
private func keptWords(_ base: [Piece], _ side: [Piece]) -> Double {
  let isWord = base.map { String(decoding: $0, as: UTF8.self).unicodeScalars.contains(where: isWordScalar) }
  let total = isWord.count(where: { $0 })
  guard total > 0 else { return 0 }
  let gone = diff(base, side).reduce(0) { sum, hunk in sum + isWord[hunk.a].count(where: { $0 }) }
  return 1 - Double(gone) / Double(total)
}

/// Two edits of the same lines that touch different words of them: both
/// applied. nil when they touch the same words, or when a side rewrote most of
/// the text (matching what little is left would shuffle two sentences).
private func mergeWords(base: [Piece], ours: [Piece], theirs: [Piece]) -> [UInt8]? {
  let texts = [base, ours, theirs].map { string($0) }
  if texts.contains(where: { $0.trimmed().isEmpty || $0.utf16.count > maxWordMerge }) { return nil }
  let parts = texts.map(words)
  if keptWords(parts[0], parts[1]) < 0.5 || keptWords(parts[0], parts[2]) < 0.5 { return nil }
  var out: [UInt8] = []
  for region in mergeRegions(base: parts[0], ours: parts[1], theirs: parts[2]) {
    guard case .settled(let pieces) = region else { return nil }
    out += pieces.joined()
  }
  return out
}

/// Both sides added lines at the same place: both stay, the other side's first
/// since it was there first. nil when one looks like an unfinished copy of the
/// other.
private func keepBothAdded(ours: [Piece], theirs: [Piece]) -> [UInt8]? {
  let first = { (lines: [Piece]) in
    let line = lines.first.map { String(decoding: $0, as: UTF8.self) } ?? ""
    return line.replacing(/^\s*(?:[-*+]|[0-9]+[.)])?\s*(?:\[[ xX]\]\s*)?/, with: "", maxReplacements: 1).trimmed()
  }
  let o = first(ours)
  let t = first(theirs)
  if !o.isEmpty, !t.isEmpty, o.utf8.starts(with: t.utf8) || t.utf8.starts(with: o.utf8) { return nil }
  return Array((withBreak(theirs) + withBreak(ours)).joined())
}

/// `merge3`, going further before it calls something a conflict: edits to
/// different words of the same lines are both applied, and lines both sides
/// added at the same place are both kept.
public func mergeText(base: String, ours: String, theirs: String) -> MergeResult {
  let plain = merge3(base: base, ours: ours, theirs: theirs)
  if plain.clean || base.isEmpty || ours.isEmpty || theirs.isEmpty { return plain }
  let sides = [base, ours, theirs].map { Array($0.utf8) }
  let ends = sides.map { $0.last == newline }
  let lines = zip(sides, ends).map { bytes, ended in splitLines(crlfToLF(bytes) + (ended ? [] : [newline])) }
  var out: [UInt8] = []
  for region in mergeRegions(base: lines[0], ours: lines[1], theirs: lines[2]) {
    switch region {
    case .settled(let pieces): out += pieces.joined()
    case .conflict(let b, let o, let t):
      guard let settled = b.isEmpty ? keepBothAdded(ours: o, theirs: t) : mergeWords(base: b, ours: o, theirs: t) else { return plain }
      out += settled
    }
  }
  // The final newline comes from the side that changed it.
  let ended = ends[1] != ends[0] ? ends[1] : ends[2]
  if !ended, out.last == newline { out.removeLast() }
  if usesCRLF(sides[1]) { out = lfToCRLF(out) }
  return MergeResult(clean: true, text: String(decoding: out, as: UTF8.self), conflicts: 0)
}

/// Does a text still hold conflict markers (an edited merge left half done)?
public func hasConflictMarkers(_ text: String) -> Bool {
  let lines = text.withUnixLineBreaks.lines()
  return lines.contains { $0.hasPrefix("<<<<<<< ") } && lines.contains(MergeMarkers.separator) && lines.contains { $0.hasPrefix(">>>>>>> ") }
}

// MARK: - Edits for an open editor

/// A replacement in a text, in UTF-16 offsets of the text before any of them.
public struct TextEdit: Equatable, Sendable {
  public var range: Range<Int>
  public var insert: String
}

/// `a` → `b` as separate small edits, in order, so a caret between two of them
/// stays with its text.
public func textEdits(from a: String, to b: String) -> [TextEdit] {
  let old = splitLines(Array(a.utf8))
  let new = splitLines(Array(b.utf8))
  var edits: [TextEdit] = []
  var line = 0
  var at = 0
  for hunk in diff(old, new) {
    while line < hunk.a.lowerBound {
      at += String(decoding: old[line], as: UTF8.self).utf16.count
      line += 1
    }
    let edit = smallestEdit(from: string(old[hunk.a]), to: string(new[hunk.b]))
    edits.append(TextEdit(range: (at + edit.range.lowerBound)..<(at + edit.range.upperBound), insert: edit.insert))
  }
  return edits
}

/// The smallest single edit that turns `a` into `b`.
func smallestEdit(from a: String, to b: String) -> TextEdit {
  let x = Array(a.utf16)
  let y = Array(b.utf16)
  var from = 0
  while from < x.count, from < y.count, x[from] == y[from] { from += 1 }
  var endX = x.count
  var endY = y.count
  while endX > from, endY > from, x[endX - 1] == y[endY - 1] {
    endX -= 1
    endY -= 1
  }
  // Never split a surrogate pair.
  if from > 0, UTF16.isLeadSurrogate(x[from - 1]) { from -= 1 }
  if endX < x.count, UTF16.isTrailSurrogate(x[endX]) {
    endX += 1
    endY += 1
  }
  return TextEdit(range: from..<endX, insert: String(decoding: y[from..<endY], as: UTF16.self))
}

// MARK: - Scripts written without spaces between words

private func isUnspaced(_ scalar: Unicode.Scalar) -> Bool {
  guard scalar.value >= 0xE00 else { return false }
  var low = 0
  var high = unspacedRanges.count
  while low < high {
    let middle = (low + high) / 2
    if unspacedRanges[middle].upperBound < scalar.value { low = middle + 1 } else { high = middle }
  }
  return low < unspacedRanges.count && unspacedRanges[low].contains(scalar.value)
}

/// Han, Hiragana, Katakana, Thai, Lao, Khmer and Myanmar.
private let unspacedRanges: [ClosedRange<UInt32>] = [
    0xE01...0xE3A, 0xE40...0xE5B, 0xE81...0xE82, 0xE84...0xE84, 0xE86...0xE8A, 0xE8C...0xEA3, 0xEA5...0xEA5,
    0xEA7...0xEBD, 0xEC0...0xEC4, 0xEC6...0xEC6, 0xEC8...0xECE, 0xED0...0xED9, 0xEDC...0xEDF, 0x1000...0x109F,
    0x1780...0x17DD, 0x17E0...0x17E9, 0x17F0...0x17F9, 0x19E0...0x19FF, 0x2E80...0x2E99, 0x2E9B...0x2EF3,
    0x2F00...0x2FD5, 0x3005...0x3005, 0x3007...0x3007, 0x3021...0x3029, 0x3038...0x303B, 0x3041...0x3096,
    0x309D...0x309F, 0x30A1...0x30FA, 0x30FD...0x30FF, 0x31F0...0x31FF, 0x32D0...0x32FE, 0x3300...0x3357,
    0x3400...0x4DBF, 0x4E00...0x9FFF, 0xA9E0...0xA9FE, 0xAA60...0xAA7F, 0xF900...0xFA6D, 0xFA70...0xFAD9,
    0xFF66...0xFF6F, 0xFF71...0xFF9D, 0x116D0...0x116E3, 0x16FE2...0x16FE3, 0x16FF0...0x16FF6,
    0x1AFF0...0x1AFF3, 0x1AFF5...0x1AFFB, 0x1AFFD...0x1AFFE, 0x1B000...0x1B122, 0x1B132...0x1B132,
    0x1B150...0x1B152, 0x1B155...0x1B155, 0x1B164...0x1B167, 0x1F200...0x1F200, 0x20000...0x2A6DF,
    0x2A700...0x2B81D, 0x2B820...0x2CEAD, 0x2CEB0...0x2EBE0, 0x2EBF0...0x2EE5D, 0x2F800...0x2FA1D,
    0x30000...0x3134A, 0x31350...0x33479,
]
