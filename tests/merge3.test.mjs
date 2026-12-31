import test from 'node:test';
import assert from 'node:assert/strict';
import { diffBlocks, diffLines, hasConflictMarkers, MARKERS, merge3, mergeText, splitLines, textChange, textChanges } from '../src/lib/merge3.js';

const lines = (...items) => items.map((item) => `${item}\n`).join('');

test('splitLines keeps line breaks and a last line without one', () => {
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('a'), ['a']);
  assert.deepEqual(splitLines('a\nb'), ['a\n', 'b']);
  assert.deepEqual(splitLines('a\nb\n'), ['a\n', 'b\n']);
  assert.deepEqual(splitLines('\n\n'), ['\n', '\n']);
});

test('diffLines finds the changed regions', () => {
  assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'x', 'c']), [{ aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 }]);
  assert.deepEqual(diffLines([], ['a']), [{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
  assert.deepEqual(diffLines(['a', 'b'], []), [{ aStart: 0, aEnd: 2, bStart: 0, bEnd: 0 }]);
});

test('diffLines is minimal and reproduces the target (random cases)', () => {
  let seed = 7;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const lcs = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) d[i][j] = a[i - 1] === b[j - 1] ? d[i - 1][j - 1] + 1 : Math.max(d[i - 1][j], d[i][j - 1]);
    return d[a.length][b.length];
  };
  for (let round = 0; round < 1500; round += 1) {
    const a = Array.from({ length: rand(14) }, () => 'abc'[rand(3)]);
    const b = Array.from({ length: rand(14) }, () => 'abc'[rand(3)]);
    const hunks = diffLines(a, b);
    const rebuilt = [];
    let at = 0;
    for (const hunk of hunks) {
      rebuilt.push(...a.slice(at, hunk.aStart), ...b.slice(hunk.bStart, hunk.bEnd));
      at = hunk.aEnd;
    }
    rebuilt.push(...a.slice(at));
    assert.deepEqual(rebuilt, b);
    const edits = hunks.reduce((sum, hunk) => sum + (hunk.aEnd - hunk.aStart) + (hunk.bEnd - hunk.bStart), 0);
    assert.equal(edits, a.length + b.length - 2 * lcs(a, b));
  }
});

test('one side changed: take it', () => {
  const base = lines('a', 'b', 'c');
  const changed = lines('a', 'B', 'c', 'd');
  assert.deepEqual(merge3(base, changed, base).text, changed);
  assert.deepEqual(merge3(base, base, changed).text, changed);
  assert.equal(merge3(base, changed, base).clean, true);
});

test('changes to different lines merge', () => {
  const base = lines('title', '', 'one', 'two', 'three', 'four', 'five');
  const ours = lines('title', '', 'ONE', 'two', 'three', 'four', 'five');
  const theirs = lines('title', '', 'one', 'two', 'three', 'four', 'FIVE', 'six');
  const result = merge3(base, ours, theirs);
  assert.equal(result.clean, true);
  assert.equal(result.text, lines('title', '', 'ONE', 'two', 'three', 'four', 'FIVE', 'six'));
});

test('changes on neighbouring lines merge', () => {
  const result = merge3(lines('a', 'b'), lines('A', 'b'), lines('a', 'B'));
  assert.equal(result.clean, true);
  assert.equal(result.text, lines('A', 'B'));
});

test('an insertion next to a change on the other side merges', () => {
  const result = merge3(lines('a', 'b', 'c'), lines('a', 'new', 'b', 'c'), lines('a', 'B', 'c'));
  assert.equal(result.clean, true);
  assert.equal(result.text, lines('a', 'new', 'B', 'c'));
});

test('the same change on both sides is no conflict', () => {
  const result = merge3(lines('a', 'b', 'c'), lines('a', 'X', 'c'), lines('a', 'X', 'c', 'd'));
  assert.equal(result.clean, true);
  assert.equal(result.text, lines('a', 'X', 'c', 'd'));
});

test('different changes to the same line conflict, between markers', () => {
  const result = merge3(lines('a', 'b', 'c'), lines('a', 'mine', 'c'), lines('a', 'theirs', 'c'));
  assert.equal(result.clean, false);
  assert.equal(result.conflicts, 1);
  assert.equal(result.text, lines('a', MARKERS.ours, 'mine', MARKERS.sep, 'theirs', MARKERS.theirs, 'c'));
  assert.ok(hasConflictMarkers(result.text));
  const region = result.regions.find((r) => r.kind === 'conflict');
  assert.deepEqual(region, { kind: 'conflict', base: ['b\n'], ours: ['mine\n'], theirs: ['theirs\n'] });
});

test('two insertions at the same place conflict (their order is unknown)', () => {
  const result = merge3(lines('a', 'z'), lines('a', 'm', 'z'), lines('a', 'n', 'z'));
  assert.equal(result.clean, false);
  assert.equal(result.text, lines('a', MARKERS.ours, 'm', MARKERS.sep, 'n', MARKERS.theirs, 'z'));
});

test('a delete against an edit inside it conflicts', () => {
  const result = merge3(lines('a', 'b', 'c', 'd'), lines('a', 'd'), lines('a', 'b', 'C', 'd'));
  assert.equal(result.clean, false);
  assert.equal(result.text, lines('a', MARKERS.ours, MARKERS.sep, 'b', 'C', MARKERS.theirs, 'd'));
});

test('lines both sides agree on stay outside the markers', () => {
  const result = merge3(lines('a', 'b'), lines('a', 'x', 'same', 'y'), lines('a', 'z', 'same', 'y'));
  assert.equal(result.text, lines('a', MARKERS.ours, 'x', MARKERS.sep, 'z', MARKERS.theirs, 'same', 'y'));
});

test('several conflicts and clean changes in one file', () => {
  const base = lines('1', '2', '3', '4', '5', '6', '7');
  const ours = lines('1', 'two', '3', '4', 'five', '6', '7');
  const theirs = lines('1', 'TWO', '3', 'FOUR', '5', '6', 'SEVEN');
  const result = merge3(base, ours, theirs);
  assert.equal(result.conflicts, 1);
  assert.equal(result.text, lines('1', MARKERS.ours, 'two', MARKERS.sep, 'TWO', MARKERS.theirs, '3', 'FOUR', 'five', '6', 'SEVEN'));
});

test('a missing final newline is a change like any other', () => {
  // Only theirs dropped the final newline: taken.
  assert.equal(merge3('a\nb\n', 'a\nb\n', 'a\nb').text, 'a\nb');
  // Ours edits line 1, theirs adds text after a last line without newline.
  const result = merge3('a\nb', 'A\nb', 'a\nb\nc');
  assert.equal(result.clean, true);
  assert.equal(result.text, 'A\nb\nc');
  // Both changed the unterminated last line: conflict, and the markers
  // still sit on lines of their own.
  const clash = merge3('a\nb', 'a\nx', 'a\ny');
  assert.equal(clash.text, `a\n${MARKERS.ours}\nx\n${MARKERS.sep}\ny\n${MARKERS.theirs}\n`);
});

test('CRLF files merge and keep CRLF', () => {
  const base = 'a\r\nb\r\nc\r\n';
  const result = merge3(base, 'A\r\nb\r\nc\r\n', 'a\r\nb\r\nC\r\n');
  assert.equal(result.clean, true);
  assert.equal(result.text, 'A\r\nb\r\nC\r\n');
  // One side converted to LF while the other edited: still merges.
  const mixed = merge3(base, 'a\r\nB\r\nc\r\n', 'a\nb\nc\nd\n');
  assert.equal(mixed.clean, true);
  assert.equal(mixed.text, 'a\r\nB\r\nc\r\nd\r\n');
});

test('unicode text merges by line', () => {
  const base = lines('Café ☕', 'naïve', '日本語', '👩‍👩‍👧 family');
  const ours = lines('Café ☕☕', 'naïve', '日本語', '👩‍👩‍👧 family');
  const theirs = lines('Café ☕', 'naïve', '日本語です', '👩‍👩‍👧 family', '🎉');
  const result = merge3(base, ours, theirs);
  assert.equal(result.clean, true);
  assert.equal(result.text, lines('Café ☕☕', 'naïve', '日本語です', '👩‍👩‍👧 family', '🎉'));
});

test('empty base: two new versions of the same file', () => {
  assert.equal(merge3('', 'same\n', 'same\n').text, 'same\n');
  const result = merge3('', 'mine\n', 'theirs\n');
  assert.equal(result.clean, false);
  assert.equal(result.text, lines(MARKERS.ours, 'mine', MARKERS.sep, 'theirs', MARKERS.theirs));
  // One side empty: everything comes from the other.
  assert.equal(merge3('', '', 'new\n').text, 'new\n');
});

test('a side that deleted everything against an untouched other', () => {
  assert.equal(merge3(lines('a', 'b'), '', lines('a', 'b')).text, '');
});

test('merges are symmetric when clean (random cases)', () => {
  let seed = 11;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const text = () => Array.from({ length: rand(9) }, () => `${'abcde'[rand(5)]}\n`).join('');
  for (let round = 0; round < 1500; round += 1) {
    const base = text();
    const ours = text();
    const theirs = text();
    assert.equal(merge3(base, ours, base).text, ours);
    assert.equal(merge3(base, base, theirs).text, theirs);
    const forward = merge3(base, ours, theirs);
    if (forward.clean) {
      const backward = merge3(base, theirs, ours);
      assert.equal(backward.clean, true);
      assert.equal(backward.text, forward.text);
    } else {
      assert.ok(hasConflictMarkers(forward.text));
    }
  }
});

test('diffBlocks pairs the two sides for display', () => {
  const blocks = diffBlocks(lines('a', 'b', 'c'), lines('a', 'B', 'c', 'd'));
  assert.deepEqual(blocks, [
    { kind: 'same', a: ['a\n'], b: ['a\n'] },
    { kind: 'changed', a: ['b\n'], b: ['B\n'] },
    { kind: 'same', a: ['c\n'], b: ['c\n'] },
    { kind: 'changed', a: [], b: ['d\n'] }
  ]);
});

test('hasConflictMarkers needs all three markers', () => {
  assert.equal(hasConflictMarkers('<<<<<<< x\n'), false);
  assert.equal(hasConflictMarkers(`${MARKERS.ours}\na\n${MARKERS.sep}\nb\n${MARKERS.theirs}\n`), true);
  assert.equal(hasConflictMarkers('a\r\n<<<<<<< This device\r\n=======\r\n>>>>>>> Other device\r\n'), true);
});

test('textChange is the smallest single edit', () => {
  const apply = (a, { from, to, insert }) => a.slice(0, from) + insert + a.slice(to);
  for (const [a, b] of [['hello world', 'hello brave world'], ['abc', 'abc'], ['', 'x'], ['x', ''], ['aaa', 'aa'], ['line 1\nline 2\n', 'line 1\nline two\nline 3\n'], ['a😀b', 'a😁b']]) {
    const change = textChange(a, b);
    assert.equal(apply(a, change), b);
  }
  assert.deepEqual(textChange('hello world', 'hello brave world'), { from: 6, to: 6, insert: 'brave ' });
  // Emoji differing in the low surrogate: the whole pair is replaced.
  assert.deepEqual(textChange('a😀b', 'a😁b'), { from: 1, to: 3, insert: '😁' });
});

test('mergeText: edits to different words of one line are both applied', () => {
  const base = 'The meeting is on Monday at noon in the small room.';
  const result = mergeText(base, base.replace('Monday', 'Tuesday'), base.replace('small', 'big'));
  assert.equal(result.clean, true);
  assert.equal(result.text, 'The meeting is on Tuesday at noon in the big room.');
  // In a table row, and without spaces between words.
  assert.equal(mergeText('| a | b | c |\n', '| a1 | b | c |\n', '| a | b | c3 |\n').text, '| a1 | b | c3 |\n');
  assert.equal(mergeText('今日は天気がいい', '明日は天気がいい', '今日は天気が悪い').text, '明日は天気が悪い');
});

test('mergeText: the same words, or a rewritten line, still conflict', () => {
  const clash = [
    ['Call Ann on Monday', 'Call Ann on Tuesday', 'Call Ann on Friday'],
    ['the same line', 'A wrote this', 'the same line!'],
    ['a b c d', '', 'a b c D'],
    ['title\n', 'A says left title\n', 'B says right title\n']
  ];
  for (const [base, ours, theirs] of clash) {
    const result = mergeText(base, ours, theirs);
    assert.equal(result.clean, false, base);
    assert.deepEqual(result, merge3(base, ours, theirs));
  }
});

test('mergeText: lines added at the same place are both kept', () => {
  assert.equal(mergeText(lines('- a'), lines('- a', '- mine'), lines('- a', '- theirs')).text, lines('- a', '- theirs', '- mine'));
  // Notes rarely end with a newline.
  assert.equal(mergeText('- a', '- a\n- mine', '- a\n- theirs').text, '- a\n- theirs\n- mine');
  assert.equal(mergeText('a\r\nb', 'a\r\nb\r\nx', 'a\r\nb\r\ny').text, 'a\r\nb\r\ny\r\nx');
  // What both added stays once.
  assert.equal(mergeText(lines('a'), lines('a', 'both', 'x'), lines('a', 'both', 'y')).text, lines('a', 'both', 'y', 'x'));
  // Two versions of one unfinished line, and two whole files, aren't that.
  assert.equal(mergeText(lines('a'), lines('a', 'Hello wor'), lines('a', 'Hello world')).clean, false);
  assert.equal(mergeText('', 'mine\n', 'theirs\n').clean, false);
});

test('mergeText never drops a word either side added (random cases)', () => {
  let seed = 5;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed >> 8) % n;
  };
  let id = 0;
  let clean = 0;
  for (let round = 0; round < 1500; round += 1) {
    const base = Array.from({ length: 1 + rand(5) }, () => Array.from({ length: 1 + rand(6) }, () => `w${(id += 1)}`));
    const edit = () => {
      const added = [];
      const rows = base.map((row) => [...row]);
      for (let n = 1 + rand(2); n > 0; n -= 1) {
        const word = `n${(id += 1)}`;
        added.push(word);
        if (rand(3) === 0) rows.splice(rand(rows.length + 1), 0, [word]);
        else {
          const row = rows[rand(rows.length)];
          row.splice(rand(row.length + 1), 0, word);
        }
      }
      return { text: rows.map((row) => row.join(' ')).join('\n'), added };
    };
    const ours = edit();
    const theirs = edit();
    const result = mergeText(base.map((row) => row.join(' ')).join('\n'), ours.text, theirs.text);
    if (!result.clean) continue;
    clean += 1;
    const words = result.text.split(/\s+/);
    for (const word of [...ours.added, ...theirs.added, ...base.flat()]) assert.equal(words.filter((w) => w === word).length, 1, `${word} in ${result.text}`);
  }
  assert.ok(clean > 700, `only ${clean} merged`);
});

test('textChanges reproduces the target with separate edits', () => {
  const apply = (a, changes) => [...changes].reverse().reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), a);
  const a = 'one\ntwo\nthree\nfour\n';
  const b = 'ONE\ntwo\nthree\nfour!\nfive';
  assert.equal(apply(a, textChanges(a, b)), b);
  // What sits between the edits isn't touched.
  assert.ok(textChanges(a, b).every(({ from, to }) => to <= 3 || from >= 14));
  for (const [x, y] of [['', 'x'], ['x', ''], ['a', 'a'], ['a\nb', 'a\nb\nc'], ['a\nb\n', 'b\n']]) assert.equal(apply(x, textChanges(x, y)), y);
});
