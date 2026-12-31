import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendLine, setTaskDone, taskLabel, tasksIn } from '../src/lib/tasks.js';
import { greeting, isoDay, monthDays, timerText, weekStartOf } from '../src/lib/dates.js';
import { fillTemplate, usesTime } from '../src/lib/template.js';
import { cellAt, cellNumber, seriesOf, tablesIn } from '../src/lib/noteTables.js';
import { DEFAULT_SHAPE, normalizeShape, shapeVars } from '../src/lib/shape.js';
import { sandboxPage } from '../src/lib/sandbox.js';

const NOTE = '---\n- [ ] no\n---\n# Plan\n- [ ] Buy **milk**\n  - [x] Oat\n```\n- [ ] code\n```\n1. [ ] See [[Trip/Plan|the plan]]\n- [] not one\n';

test('tasks are found outside code and front matter', () => {
  assert.deepEqual(tasksIn(NOTE).map(({ line, done, depth }) => [line, done, depth]), [[4, false, 0], [5, true, 1], [9, false, 0]]);
  assert.equal(taskLabel('Buy **milk** from [[Shops/Corner|the corner]] and [here](x)'), 'Buy milk from the corner and here');
  assert.equal(taskLabel('snake_case_name stays'), 'snake_case_name stays');
});

test('ticking changes only that task, even after the note moved on', () => {
  const [milk] = tasksIn(NOTE);
  assert.equal(setTaskDone(NOTE, milk, true), NOTE.replace('- [ ] Buy', '- [x] Buy'));
  const moved = `intro\n${NOTE.slice(NOTE.indexOf('# Plan'))}`;
  assert.ok(setTaskDone(moved, milk, true).includes('- [x] Buy **milk**'));
  assert.equal(setTaskDone('nothing left', milk, true), null);
  assert.equal(setTaskDone(setTaskDone(NOTE, milk, true), { ...milk, done: true }, false), NOTE);
});

test('a line is added at the end of a note', () => {
  assert.equal(appendLine('a\n\n\n', '- b'), 'a\n- b\n');
  assert.equal(appendLine('', '- b'), '- b\n');
});

test('a month shows six weeks from the first day of the week', () => {
  const days = monthDays(2026, 1, 1);
  assert.equal(days.length, 42);
  assert.equal(days[0].iso, '2026-01-26');
  assert.equal(days.find((day) => day.inMonth).iso, '2026-02-01');
  assert.equal(monthDays(2026, 1, 0)[0].iso, '2026-02-01');
  assert.equal(isoDay(new Date(2026, 0, 5)), '2026-01-05');
  assert.ok([0, 1, 6].includes(weekStartOf('en-US')));
});

test('timers and greetings', () => {
  assert.equal(timerText(1500), '25:00');
  assert.equal(timerText(0.2), '00:01');
  assert.equal(timerText(3661), '1:01:01');
  assert.equal(greeting(new Date(2026, 0, 1, 9)), 'Good morning');
});

test('templates fill known names only', () => {
  let asked = 0;
  const values = { note: 'Plan', tasks: () => { asked += 1; return 3; } };
  assert.equal(fillTemplate('{note}: {nope} {constructor}', values), 'Plan: {nope} {constructor}');
  assert.equal(asked, 0);
  assert.equal(fillTemplate('{tasks}', values), '3');
  assert.ok(usesTime('It is {time}') && !usesTime('{note}'));
});

const TABLES = '# Budget\n\n| Item | Cost |\n| --- | --: |\n| Food | 1200.50 |\n| Rent | =B2*2 |\n| **Total** | =SUM(B2:B3) |\n\ntext\n\n| A |\n|---|\n| x |\n';

test('tables are read with their formulas worked out', () => {
  const tables = tablesIn(TABLES);
  assert.deepEqual(tables.map((table) => table.name), ['Budget', 'Budget (2)']);
  assert.deepEqual(seriesOf(tables[0]), [{ label: 'Food', value: 1200.5 }, { label: 'Rent', value: 2401 }]);
  assert.equal(cellNumber(cellAt(tables[0], 'B4')), 3601.5);
  assert.equal(cellAt(tables[0], 'Z99'), null);
  assert.deepEqual(seriesOf(tables[1]), []);
  assert.equal(cellNumber('n/a'), null);
});

test('the standard shape leaves the stylesheet alone', () => {
  assert.ok(Object.values(shapeVars(DEFAULT_SHAPE)).every((value) => value === null));
  assert.equal(shapeVars({ radius: 0 })['--r-lg'], '0px');
  assert.deepEqual(normalizeShape({ radius: 9999, density: 'x', lines: -5 }), { radius: 250, density: 100, lines: 0, shadows: 100 });
});

test('a component’s code can not write its way out of its page', () => {
  const page = sandboxPage({ html: '<iframe srcdoc="x"></iframe><h:IFRAME/><b>ok</b>', css: '</style><meta http-equiv=refresh>', js: 'const a = "</script><script>"; // <!--' });
  assert.ok(!/<\/?(h:)?iframe/i.test(page.replace(/document\.createElement\('iframe'\)/, '')));
  // The outer page has one script; the inner one is text inside it.
  assert.equal(page.match(/<\/script/gi).length, 1);
  assert.ok(page.includes("frame-src 'none'"));
});
