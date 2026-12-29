import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, serializeProject } from '../web/lib/project.ts';
import { baseFormat, formatText, formattedRanges, replaceText } from '../web/lib/text-format.ts';

const sample = text => ({ ...newOverlay(0), text });
const range = (start, end) => ({ start, end });
const first = range(0, 2);
const yellow = { color: '#ffd338' }, bold = { fontWeight: 700 };

test('bold, colour and underline can overlap independently and combine back into one run', () => {
  const o = sample('中路突破');
  formatText(o, first, yellow);
  formatText(o, range(1, 3), bold);
  formatText(o, range(1, 2), { underline: true });
  assert.deepEqual(o.runs, [
    { start: 0, end: 1, style: yellow },
    { start: 1, end: 2, style: { ...yellow, ...bold, underline: true } },
    { start: 2, end: 3, style: bold },
  ]);
  formatText(o, range(1, 3), { fontWeight: 400, underline: false });
  assert.deepEqual(o.runs, [{ ...first, style: yellow }]);
  formatText(o, range(2, 2), { ...bold, fontSize: 65 });
  assert.equal(o.fontWeight, 700);
  assert.equal(o.fontSize, 65);
  assert.deepEqual(o.runs, [{ ...first, style: yellow }]);
  formatText(o, range(1, 3), null);
  assert.deepEqual(o.runs, [{ start: 0, end: 1, style: yellow }]);
  formatText(o, range(0, 4), { color: '#00ff00' });
  assert.equal(o.runs, undefined);
  assert.equal(o.color, '#00ff00');
});

test('typing, replacing, backspacing and deleting repeated characters preserve neighbouring formats', () => {
  const o = sample('车车车车');
  formatText(o, range(1, 3), yellow);
  replaceText(o, '车车车', range(0, 1), 0);
  assert.deepEqual(o.runs, [{ ...first, style: yellow }]);
  replaceText(o, '车马车车', range(1, 1), 2);
  assert.deepEqual(o.runs, [{ start: 0, end: 3, style: yellow }]);
  replaceText(o, '车兵兵车车', range(1, 2), 3);
  assert.deepEqual(o.runs, [{ start: 0, end: 4, style: yellow }]);
  replaceText(o, '车兵车车', range(3, 3), 2);
  assert.deepEqual(o.runs, [{ start: 0, end: 3, style: yellow }]);
  replaceText(o, '车兵车', range(3, 3), 3);
  assert.deepEqual(o.runs, [{ start: 0, end: 3, style: yellow }]);
  replaceText(o, '新标题', range(0, 3), 3);
  assert.equal(o.runs, undefined);
});

test('formatting never splits emoji, combining marks or a joined sequence', () => {
  const o = sample('a👨‍👩‍👧‍👦e\u0301b');
  formatText(o, range(2, 3), yellow);
  formatText(o, range(13, 14), bold);
  assert.deepEqual(o.runs, [
    { start: 1, end: 12, style: yellow },
    { start: 12, end: 14, style: bold },
  ]);
  replaceText(o, 'a👨‍👩‍👧‍👦e\u0301\u0302b', range(14, 14), 15);
  assert.equal(o.runs[1].end, 15);
  assert.deepEqual(formattedRanges(o).map(r => o.text.slice(r.start, r.end)), ['a', '👨‍👩‍👧‍👦', 'e\u0301\u0302', 'b']);
});

test('old projects retain their weight, and optional font settings and rich text survive project validation', () => {
  const p = createProject(parsePgn('1. d4 d5 *'));
  const old = sample('旧文字');
  delete old.fontWeight;
  const rich = { ...sample('新的\n格式'), fontFamily: '微软雅黑', italic: true, strokeWidth: 3.5, strokeColor: '#226677',
    letterSpacing: -1.5, lineHeight: 1.7, underline: true };
  formatText(rich, first, { ...bold, ...yellow, fontSize: 64, fontFamily: 'Times New Roman', strokeColor: '#2244ff', italic: false });
  p.edits.overlays = [old, rich];
  const saved = parseProject(serializeProject(p)).edits.overlays;
  assert.deepEqual(saved, p.edits.overlays);
  assert.equal(baseFormat(saved[0]).fontWeight, 600);
  assert.equal(formattedRanges(saved[1])[0].style.italic, false);
  assert.equal(formattedRanges(saved[1])[1].style.italic, true);
});

test('reject invalid fonts, inherited keys, overlaps, out-of-bounds ranges and split graphemes', () => {
  const p = createProject(parsePgn('1. d4 d5 *'));
  const o = sample('A😀B');
  for (const bad of [
    { fontFamily: '"Arial", url(test)' }, { fontWeight: 2000 }, { lineHeight: 0 }, { letterSpacing: -99 },
    { strokeWidth: -1 }, { italic: 1 }, { underline: 'false' }, { strokeColor: 'yellow' },
    { runs: [{ start: 0, end: 2, style: bold }] },
    { runs: [{ start: 0, end: 5, style: bold }] },
    { runs: [{ start: 0, end: 1, style: { fontWeight: 100 } }] },
    { runs: [{ start: 0, end: 1, style: { text: 'foreign' } }] },
    { runs: [{ start: 0, end: 3, style: bold }, { start: 1, end: 4, style: bold }] },
  ]) {
    p.edits.overlays = [{ ...o, ...bad }];
    assert.throws(() => parseProject(JSON.stringify(p)), /叠加元素/);
  }
});
