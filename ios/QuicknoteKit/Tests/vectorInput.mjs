import { createGraphSvg, formatShare, parsePieItems, pieSlices } from '../../../src/lib/charts.js';
import { attachmentName, markdownDestination, destinationValue, encodeNoteFile, notePathFor, parseNoteFile, safePathSegment, uniqueName } from '../../../src/lib/noteFile.js';
import { mergeText, textChanges } from '../../../src/lib/merge3.js';
import { mergeNoteText } from '../../../src/lib/sync/noteMerge.js';
import { isExcluded, isMergeable, pathProblem, syncKey } from '../../../src/lib/sync/paths.js';
import { extractLinks, retargetLinks } from '../../../src/lib/wikiLinks.js';
import { createLinkResolver } from '../../../src/lib/noteLinks.js';
import { parseTable, serializeTable } from '../../../src/lib/markdownTable.js';
import { createTableEvaluator, formulaCompletion, formulaSignatureAt, parseClipboardGrid, shiftFormulaReferences } from '../../../src/lib/tableFormula.js';
import { deleteColumn, deleteRow, insertColumn, insertRow, pasteGrid, sortByColumn } from '../../../src/lib/tableData.js';

// The same "random" numbers every time.
function dice(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { next, below, pick: (list) => list[below(list.length)] };
}

// ---- Merging ---------------------------------------------------------------------

const LINES = ['', '', '# Plans', '- [ ] call Ana', '- [x] pay rent', 'The quick brown fox jumps over the lazy dog.', 'Ein Satz mit Umlauten: Grüße!', '日本語の文章です。今日は晴れ。', 'Emoji 👩‍👩‍👧 and é', 'one two three four five', '| a | b |', '| - | - |', '```', '    indented', 'tail  '];
const WORDS = ['new', 'words', 'Straße', '晴', '🎉', 'x', '- item', 'and then', ''];

function edited(text, random) {
  const lines = text.split('\n');
  for (let n = 1 + random.below(3); n > 0; n -= 1) {
    const at = random.below(lines.length + 1);
    switch (random.below(4)) {
      case 0: lines.splice(at, 0, random.pick(LINES)); break;
      case 1: lines.splice(at, 1); break;
      default: {
        if (at >= lines.length) break;
        const words = lines[at].split(' ');
        words.splice(random.below(words.length + 1), random.below(2), random.pick(WORDS));
        lines[at] = words.join(' ');
      }
    }
  }
  return lines.join('\n');
}

export function merge() {
  const random = dice(7);
  const out = [];
  for (let i = 0; i < 260; i += 1) {
    const base = i % 10 === 0 ? '' : Array.from({ length: 1 + random.below(9) }, () => random.pick(LINES)).join('\n');
    const ours = edited(base, random);
    const theirs = i % 7 === 0 ? ours : edited(base, random);
    const { clean, text } = mergeText(base, ours, theirs);
    out.push({ base, ours, theirs, clean, text, changes: textChanges(base, ours) });
  }
  return out;
}

// ---- Note files -----------------------------------------------------------------

export function notes() {
  const metas = [
    {},
    { id: 'n-abc', createdAt: '2026-01-02T03:04:05.678Z', updatedAt: '2026-02-02T03:04:05.678Z', pinned: false },
    { id: 'quote " back \\ tab \t line \n end \u0001 é 日 🎉 --> <!--', createdAt: '2026-01-02', pinned: true },
    { id: 'n-x', updatedAt: 'not a date' }
  ];
  const texts = ['', 'Hello', '\n\nTwo blank lines first\n', 'Windows\r\nlines\rand old Mac', '<!-- quicknote: inside -->', '\uFEFFbom'];
  const files = [];
  for (const meta of metas) for (const content of texts) files.push(encodeNoteFile(meta, content));
  files.push('No header', '\uFEFFNo header, a mark', '<!-- quicknote: {broken -->\nBody', '<!--quicknote:{"id":"tight"}-->\nBody', '<!-- quicknote: {"id":"a"} -->   \nBody', '<!-- quicknote: {"id":"a"} --> Body on the line', '<!-- other -->\nBody');
  const parsed = files.map((raw) => {
    const { meta, content } = parseNoteFile(raw);
    return { raw, id: meta.id || null, pinned: Boolean(meta.pinned), content, again: encodeNoteFile(meta, content) };
  });

  const random = dice(11);
  const stamps = [undefined, '2026-01-01T00:00:00.000Z', '2026-05-01T10:00:00.000Z', '2026-05-01T12:00:00.000Z', 'nonsense'];
  const version = (content) => encodeNoteFile({ id: random.pick(['n-1', 'n-1', 'n-2', undefined]), createdAt: random.pick(stamps), updatedAt: random.pick(stamps), pinned: random.below(2) === 1 }, content);
  const merged = Array.from({ length: 80 }, (_, i) => {
    const text = Array.from({ length: 1 + random.below(6) }, () => random.pick(LINES)).join('\n');
    const base = i % 8 === 0 ? '' : version(text);
    const ours = i % 5 === 0 ? edited(text, random) : version(edited(text, random));
    const theirs = i % 5 === 0 ? text : version(i % 2 ? text : edited(text, random));
    const result = mergeNoteText(base, ours, theirs);
    return { base, ours, theirs, clean: result.clean, text: result.text };
  });
  return { parsed, merged };
}

// ---- Names and paths ---------------------------------------------------------------

export function paths() {
  const names = ['Plan', 'a/b\\c', 'what? <now>: "yes" | *', '  spaces  ', '...dots...', 'CON', 'con.txt', 'nul', 'Com1 notes', '', '.', '..', '.hidden', 'tab\there', 'Grüße', 'Gru\u0308ße', 'ÇA', 'ΟΔΟΣ', 'İstanbul', 'ＦＵＬＬ', '日本', '🎉 party', 'x'.repeat(300), `${'é'.repeat(150)} end`, '日'.repeat(119), '🎉'.repeat(100), 'a\u007f\u0085b', 'trailing.', 'trailing ', 'a\u0000b', 'line\nbreak', 'LPT9.md', 'Straße'];
  const full = ['a.md', 'A/B/C.md', 'a//b.md', '/a.md', 'a/../b.md', 'a/./b.md', '.trash/1/a.md', '.obsidian/x', 'node_modules/x.js', 'a/.b/c.md', 'x.qn-tmp', 'con/a.md', 'a/nul.md', 'a/b .md', 'a/b./c.md', 'a:b.md', 'attachments/pic.PNG', 'notes.TXT', 'x.json', 'x.markdown', 'Thumbs.db', '.DS_Store', 'desktop.ini', 'a\\b.md', 'ÄÖ/é.md', `${'long/'.repeat(120)}a.md`, `${'n'.repeat(300)}.md`];
  const files = ['pic.PNG', 'My file #1 (2).pdf', `${'x'.repeat(200)}.pdf`, `${'日'.repeat(119)}.png`, '~$Report.docx', 'Thumbs.db', 'desktop.ini', 'node_modules', 'a.qn-tmp', 'a.QN-TMP', '.hidden.png', '.png', '', 'con.png', 'a\u0085b.png', 'archive.tar.gz', 'no extension', 'odd.exten sion', 'long.abcdefghijk', 'Gru\u0308ße.jpg', 'name .png', '???.png', '日.é'];
  return {
    attachments: files.map((name) => ({ name, safe: attachmentName(name) })),
    segments: names.map((name) => ({ name, safe: safePathSegment(name), path: notePathFor('Folder/Sub', name) })),
    keys: [...names, ...full].map((path) => ({ path, key: syncKey(path) })),
    sync: full.map((path) => ({ path, isProblem: Boolean(pathProblem(path)), isExcluded: Boolean(isExcluded(path)), isMergeable: Boolean(isMergeable(path)) })),
    unique: [
      { folder: 'attachments', name: 'pic.png', taken: [], path: uniqueName('attachments', 'pic.png', new Set()) },
      { folder: 'attachments', name: 'pic.png', taken: ['attachments/pic.png', 'attachments/pic 1.png'], path: uniqueName('attachments', 'pic.png', new Set(['attachments/pic.png', 'attachments/pic 1.png'])) }
    ],
    destinations: ['attachments/pic.png', 'attachments/my pic (1).png', 'a/b<c>.png', 'ünï code.pdf', 'per%20cent.png'].map((path) => ({ path, destination: markdownDestination(path), back: destinationValue(markdownDestination(path)) }))
  };
}

// ---- Links -----------------------------------------------------------------------

export function links() {
  const texts = [
    'See [[Plan]] and [[Work/Plan#Goals|the goals]].',
    '`[[code]]` and ``[[two ` ticks]]`` but [[real]]',
    '```\n[[fenced]]\n```\n[[after]]',
    '~~~js\n[[fenced]]\n```\n[[still]]\n~~~\n[[out]]',
    '   ```\n[[in]]\n  ```  \n[[out]]',
    '```\n[[never closed]]',
    '![[embed.png]] [[a]b]] [[]] [[ ]] [[x\ny]]',
    '[[A|B|C]] [[^block]] [[A^block]] [[a [[b]] c]]',
    'Emoji 🎉 [[Ünï]] 日本 [[日本]]',
    '` [[one tick]] [[x]]',
    '``` [[inline info]]\ntext ```'
  ];
  const map = (target) => ({ Plan: 'Work/Plan 2', a: 'b', real: 'real', 日本: 'Japan', A: 'Z' })[target] ?? null;
  const notesList = [
    { id: '1', title: 'Plan', folder: '', path: 'Plan.md' },
    { id: '2', title: 'Plan', folder: 'Work', path: 'Work/Plan.md' },
    { id: '3', title: 'C# tips', folder: 'Code', path: 'Code/C# tips.md' },
    { id: '4', title: 'Grüße', folder: '', path: 'Grüße.md' }
  ];
  const resolve = createLinkResolver(notesList);
  return {
    found: texts.map((text) => ({ text, links: extractLinks(text).map(({ from, to, target, subpath, alias }) => ({ from, to, target, place: subpath, alias })), retargeted: retargetLinks(text, map) })),
    notes: notesList,
    resolved: ['plan', 'Work/Plan', 'work\\plan', ' Work / Plan ', 'C# tips', 'C# tips#One', 'Plan#x', 'grüße', 'nothing', '', '#only'].map((target) => ({ target, id: resolve(target)?.id ?? null }))
  };
}

// ---- Tables ----------------------------------------------------------------------

const GRID = [
  ['Item', 'Price', 'Qty', 'Done', 'Note'],
  ['Tea', '3.5', '2', 'TRUE', ''],
  ['Cake', '4', '1', 'false', 'tart'],
  ['Milk', '', '3', 'TRUE', 'Tea time'],
  ['Jam', 'n/a', '5', '', '12%'],
  ['=A2&"!"', '=SUM(B2:B5)', '=B2*C2', '=D2', '=1/0']
];

const FORMULAS = ['=1+2*3', '=(1+2)*3', '=2^3^2', '=-2^2', '=50%', '=200*10%', '=7 % 3', '=-7 % 3', '=0.1+0.2', '=1/0', '=B2*C2', '=$B$2+b3', '=SUM(B2:B5)', '=SUM(B5:B2)', '=B4+1', '=B5+1', '=B5', '=E5', '=E5*100',
  '=AVERAGE(B1:C6)', '=AVERAGE(A1:A4)', '=MIN(C2:C5)', '=MAX(C2:C5)', '=MIN(A1)', '=COUNT(A1:E6)', '=COUNTA(A1:E6)', '=COUNTBLANK(A1:E6)', '=COUNTBLANK(A1:G9)', '=COUNTIF(C2:C5,">2")', '=COUNTIF(A2:A5,"t*")', '=COUNTIF(A2:A5,"?a?e")', '=COUNTIF(A2:A5,"<>Tea")', '=COUNTIF(A1:G9,"")', '=COUNTIF(B2:B5,"<>")', '=COUNTIF(C2:C5,3)', '=COUNTIF(D2:D5,TRUE)', '=SUMIF(C2:C5,">1",B2:B5)', '=SUMIF(C2:C5,">1")', '=AVERAGEIF(C2:C5,">9")', '=AVERAGEIF(C2:C5,"<=3")',
  '=PRODUCT(C2:C5)', '=MEDIAN(C2:C5)', '=MEDIAN(C2:C4)', '=MEDIAN(E1)', '=ROUND(2.345,2)', '=ROUND(1.005,2)', '=ROUND(-2.5)', '=ROUND(1234,-2)', '=ROUNDUP(2.01)', '=ROUNDUP(-2.01)', '=ROUNDDOWN(2.99)', '=ROUNDDOWN(-2.99,1)', '=INT(-2.1)', '=TRUNC(-2.19,1)', '=FLOOR(7,3)', '=FLOOR(7,0)', '=CEILING(7,3)', '=CEIL(6.1)', '=ABS(-3)', '=SIGN(-3)', '=SIGN(0)', '=MOD(-7,3)', '=MOD(7,0)', '=POWER(2,10)', '=POW(2,0.5)', '=SQRT(2)', '=SQRT(-1)', '=EXP(1)', '=LN(10)', '=LN(0)', '=LOG(100)', '=LOG(8,2)', '=LOG10(1000)', '=PI()', '=pi',
  '=IF(C2>1,"many","one")', '=IF(C2>5,"many")', '=IF(1)', '=IF(,1,2)', '=IF("x",1,2)', '=IFERROR(1/0,"none")', '=IFERROR(E6,A2)', '=AND(TRUE,D2)', '=AND(D2:D5)', '=OR(D3,D4)', '=AND(A2)', '=NOT(D2)', '=!TRUE', '=TRUE&&FALSE', '=FALSE||TRUE', '=FALSE&&(1/0)', '=CONCAT(A2,"-",C2)', '=CONCATENATE(A2:A4)', '=LEN("Grüße 🎉")', '=LEFT("hello",2)', '=LEFT("hello")', '=RIGHT("hello",3)', '=RIGHT("hello",0)', '=RIGHT("hello",99)', '=MID("hello",2,3)', '=MID("hello",0,3)', '=UPPER("straße")', '=LOWER("ABC")', '=TRIM("  a   b  ")', '=VALUE("12.5%")', '=VALUE("x")', '=A2&" "&C2', '="say ""hi"""', '="open',
  '=1<2', '=2<=2', '="a"="A"', '="a"<"b"', '=1<"a"', '="a"<TRUE', '=1<>1', '=1==1', '=1!=2', '=B4=0', '=B4=""', '=SUM(', '=SUM()', '=FOO(1)', '=foo', '=A1:B2', '=A2:A3+1', '=#REF!', '=#REF!+1', '=1e3', '=1E-7', '=1e21', '=123456789012345678', '=1/3', '=2/3', '=-0', '=0.000001', '=1e-11', '=1.5e300*1e300', '=ZZ99', '=A0', '=C2;C3', '=SUM(C2;C3)', '= 1 + 1 ', '=', '==1', '=1 2', '=((((1))))', '=5%%', '=5%*2', '=A6', '=B6', '=E6', '=ROUND(B6,0)', '=1,2'];

export function tables() {
  const shown = FORMULAS.map((formula) => {
    const evaluator = createTableEvaluator([...GRID, [formula]]);
    return { formula, shown: evaluator.displayAt(6, 0), kind: evaluator.kindAt(6, 0) };
  });
  const circular = [['=B1', '=A1', '=A1+1', '=C1', '=D1', '=E1'], ['=SUM(A2:B2)', '1', '', '', '', '']];
  const loop = createTableEvaluator(circular);

  const cells = ['=A1+B2', '=SUM(A1:C3)', '=$A$2*b$3', '=SUM(C3:A1)', '="A1"&A1', '=LOG10(A10)', 'A1', '=A1 + A1:A2', '=A2'];
  const shifts = [];
  for (const cell of cells) for (const axis of ['row', 'col']) for (const [at, count] of [[0, 1], [1, 1], [1, -1], [0, -1], [2, -2], [9, 1]]) shifts.push({ cell, axis, at, count, text: shiftFormulaReferences(cell, axis, at, count) });

  const sources = [
    '| a | b |\n| - | - |\n| 1 | 2 |',
    'a | b\n:-- | --:\n1 | 2 | 3',
    '| x \\| y | `z` |\n|:-:|---|\n| 日本 | 🎉 |\n|  | |',
    '| =A2*2 | long header |\n| --- | :---: |\n| 5 |',
    '|only|\n|---|'
  ];
  const read = sources.map((text) => {
    const table = parseTable(text);
    return { text, rows: table.rows, align: table.align, markdown: serializeTable(table) };
  });

  const table = { header: true, rows: GRID };
  const pasted = pasteGrid({ header: true, rows: GRID }, 5, 4, [['p', 'q'], ['r']]);
  const edits = {
    insertRow: insertRow(table, 2).rows,
    deleteRow: deleteRow(table, 2).rows,
    insertColumn: insertColumn(table, 1).rows,
    deleteColumn: deleteColumn(table, 1).rows,
    paste: pasted.rows,
    sorted: sortByColumn(table, 1).rows,
    sortedDown: sortByColumn(table, 2, true).rows,
    sortedText: sortByColumn(table, 0).rows
  };

  const typed = ['=su', '=SUM(a', '=SUM(A1, ma', '="su', '=1+ro|(', '=ROUND|(', 'su', '=1 su', '=IF(SUM(A1),', '=IF(SUM(A1', '=(', '=SUM(1,2,3,', '=x.y'].map((text) => {
    const caret = text.includes('|') ? text.indexOf('|') : text.length;
    const source = text.replace('|', '');
    const completion = formulaCompletion(source, caret);
    const signature = formulaSignatureAt(source, caret);
    return {
      text: source,
      caret,
      completion: completion && { start: completion.start, end: completion.end, names: completion.items.map((item) => item.name) },
      signature: signature && { name: signature.fn.name, argument: signature.argIndex }
    };
  });
  const grids = ['a\tb\nc\td\n', 'one', '"x\ty"\t"say ""hi"""\n"two\nlines"\tz', 'a\r\nb', '"open\tb', '"a"b\tc'].map((text) => ({ text, rows: parseClipboardGrid(text) }));
  return { grid: GRID, shown, circular, circularShown: circular.map((row, r) => row.map((_, c) => loop.displayAt(r, c))), shifts, read, edits, typed, grids };
}

// ---- Charts ----------------------------------------------------------------------

export function charts() {
  const pies = ['Tea: 50\nCoffee: 30', 'Tea:1,5, Coffee:2', 'A:1;B:2;:3', '10, 20', 'Zero:0\nBad:x\nPart: 40%', '', 'Time 10:30: 5'].map((text) => ({
    text,
    slices: pieSlices(parsePieItems(text)).map((slice) => ({ label: slice.label, value: slice.amount, percent: formatShare(slice.share), id: slice.index }))
  }));
  // Whether the desktop draws anything for an expression.
  const graphs = ['sin(x)', 'y = x^2 / 10', 'pow(x, 3) / 100', 'max(sin(x), cos(x))', 'sqrt(x)', 'x x', 'foo(x)', '2 * PI * x', 'E^x', 'abs(x) - 3', '1/x', '(x', 'min(1, x, 2)', '2^3^2', '-x', 'x^-1', '.5*x'].map((expression) => ({
    expression,
    isDrawn: !/points=""/.test(createGraphSvg(expression))
  }));
  return { pies, graphs };
}
