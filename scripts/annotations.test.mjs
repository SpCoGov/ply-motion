import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { parsePgn, SAMPLE_PGN } from '../web/lib/game.ts';
import { createProject, projectPlans, projectSounds, projectTimeMap, parseProject, serializeProject, regenerateProject } from '../web/lib/project.ts';
import { applyEdit, editedProject, createHistory, effectTrack } from '../web/lib/editing.ts';
import { editAnnotations, pathKey, solidPaint } from '../web/lib/annotations.ts';
import { atGap, besidePlane, layerGap, layerOrder, nativeOrder } from '../web/lib/layers.ts';
import { adjacentLayer, adjacentObject, hitLayer, layerLayout, reorderAt } from '../web/editor/layer-layout.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { annotationTrack, dragAnnotation, setAnnotationRange, moveVisualBar, toggleVisualRow, dropVisualBar,
  insertVisualRow, configureVisualRow, moveSceneObjects, moveVisualRow, switchVisualSide, deleteVisualRow, addVisualKey, nagRowMerge } from '../web/lib/annotation-track.ts';
import { samplePaint, spanningAnnotations } from '../web/lib/annotation-paint.ts';
import { glyphSvg, isNagId, nagImage, statusGlyph } from '../web/lib/glyphs.ts';
import { MOVE_NAGS, displayNag, moveNag, nagInfo } from '../web/lib/nags.ts';
import { cleanAssets } from '../web/lib/assets.ts';
import { alignMovesToBeats } from '../web/lib/camera-beats.ts';

const game = (pgn = '1. e4 d5 2. exd5 *') => createProject(parsePgn(pgn));
const colour = solidPaint('#156aff', .7);
const route = { squares: ['a3', 'a4', 'd4'], paint: colour };
const roundTrip = p => parseProject(serializeProject(p));
const annotate = (p, index, change) => applyEdit(p, edits => editAnnotations(edits, p.segments[index].id, change));
const active = (p, index, type) => projectPlans(p)[index].events.filter(e => e.type === type && !e.hidden);

test('manual NAG uses the same editable badge clips without altering the PGN or analysis', () => {
  const p = game(), move = p.segments[0];
  const q = annotate(p, 0, a => { a.nag = 'brilliant'; a.from = colour; });
  assert.equal(q.analysis, null);
  assert.equal(q.pgn, p.pgn);
  assert.equal(q.segments[0].snapshot.cls, null);
  assert.equal(projectPlans(q)[0].cls, 'brilliant');
  const badge = editedProject(q).clips.find(c => c.effect === 'nag');
  assert.equal(badge.kind, 'clip');
  assert.equal(badge.durationMs, 320);
  const r = applyEdit(q, edits => {
    edits.clips[badge.id] = { startMs: 280, durationMs: 400 };
    edits.copies.push({ id: 'copy:manual', sourceId: badge.id, startMs: 700, durationMs: 320 });
  });
  assert.equal(active(r, 0, 'nag').length, 2);
  const restored = regenerateProject(roundTrip(r));
  assert.equal(restored.edits.pending, undefined);
  assert.deepEqual(projectPlans(restored), projectPlans(r));
  const changed = annotate(restored, 0, a => { a.nag = 'blunder'; });
  assert.deepEqual(changed.edits.annotations[move.id].from, colour);
  assert.equal(projectPlans(changed)[0].cls, 'blunder');
  assert.equal(projectPlans(changed)[0].nagAt, 280);
  const disabled = annotate(changed, 0, a => { a.nag = null; });
  assert.equal(active(disabled, 0, 'nag').length, 0);
  const auto = annotate(disabled, 0, a => { delete a.nag; });
  assert.equal(projectPlans(auto)[0].duration, move.durationMs);
  assert.equal(projectPlans(roundTrip(auto))[0].cls, null);
  const again = annotate(auto, 0, a => { a.nag = 'good'; });
  assert.equal(active(again, 0, 'nag').length, 2);
  assert.equal(projectPlans(again)[0].nagAt, 280);
  const imported = game('1. e4! e5 *');
  const removed = annotate(imported, 0, a => { a.nag = null; });
  assert.equal(projectPlans(removed)[0].cls, null);
  assert.equal(projectPlans(annotate(removed, 0, a => { delete a.nag; }))[0].cls, 'great');
});

test('changes in annotation duration retime untouched landing sounds only and undo as one action', () => {
  const p = game(), history = createHistory();
  const q = annotate(p, 0, a => { a.nag = 'great'; });
  history.push(p, q);
  const extra = projectPlans(q)[0].duration - projectPlans(p)[0].duration;
  assert.ok(extra > 0);
  const old = projectSounds(p);
  assert.deepEqual(projectSounds(q).map(c => c.at), old.map((c, i) => c.at + (i ? extra : 0)));
  assert.deepEqual(annotate(q, 0, a => { delete a.nag; }), p);
  assert.deepEqual(history.undo(q), p);
  assert.deepEqual(history.redo(p), q);
  for (const config of ['lock', 'manual', 'beat']) {
    let before = game();
    if (config === 'lock') before.edits.trackStates = { 'audio:sfx': { locked: true } };
    if (config === 'manual') before.edits.clips['sound:2'] = { startMs: 1205 };
    if (config === 'beat') {
      before.edits.beats = [600, 850, 1250, 2000];
      before = { ...before, edits: alignMovesToBeats(before) };
    }
    const after = annotate(before, 0, a => { a.paths = { 'custom:route': route }; });
    assert.equal(projectSounds(roundTrip(after))[1].at, projectSounds(before)[1].at);
  }
});

test('landing sounds follow every edit that moves a landing, and leave manual, locked and beat cues in place', () => {
  const p = game('1. e4 e5 2. Nf3 Nc6 3. Bc4 *'), id = p.segments[1].id;
  const lands = q => {
    const { ranges } = projectTimeMap(q), clips = editedProject(q).clips;
    return q.segments.map((s, i) => ranges[i].start + clips.find(c => c.effect === 'land' && c.moveId === s.id).startMs);
  };
  const at = q => editedProject(q).clips.filter(c => c.effect === 'sound').map(c => c.startMs);
  const move = editedProject(p).clips.find(c => c.effect === 'move' && c.moveId === id);
  const edits = {
    segment: e => { e.segments[id] = { durationMs: 2000 }; },
    stretch: e => { e.clips[move.id] = { durationMs: move.durationMs + 600 }; },
    delay: e => { e.clips[move.id] = { startMs: move.startMs + 900 }; },
    route: e => editAnnotations(e, id, a => { a.nag = 'great'; a.paths = { 'custom:route': route }; }),
  };
  assert.deepEqual(at(p), lands(p));
  for (const [name, change] of Object.entries(edits)) {
    const history = createHistory(), q = applyEdit(p, change);
    history.push(p, q);
    assert.ok(lands(q)[4] > lands(p)[4], name);
    assert.deepEqual(at(q), lands(q), name);
    assert.deepEqual(at(roundTrip(q)), lands(q), name);
    assert.deepEqual(history.undo(q), p, name);
    assert.deepEqual(applyEdit(q, e => { e.clips = {}; e.segments = {}; delete e.annotations; }), p, name);

    const manual = applyEdit(p, e => { e.clips['sound:4'] = { startMs: 1205 }; });
    const moved = applyEdit(manual, change);
    assert.equal(at(moved)[3], 1205, name);
    assert.deepEqual(at(applyEdit(moved, e => { delete e.clips['sound:4']; })), lands(moved), name);

    const locked = applyEdit(p, e => { e.trackStates = { 'audio:sfx': { locked: true } }; });
    assert.deepEqual(at(applyEdit(locked, change)), at(p), name);

    const beat = applyEdit(p, e => { e.beats = Array.from({ length: 40 }, (_, i) => 600 + i * 500); });
    const aligned = applyEdit(beat, e => { Object.assign(e, alignMovesToBeats(beat)); });
    assert.deepEqual(at(aligned), lands(aligned), name);
    assert.deepEqual(at(applyEdit(aligned, change)), at(aligned), name);
  }
});

test('spanning PGN and manual badges release the next move and keep the original waiting mode reversible', () => {
  const plain = game('1. e4 e5 2. Nf3 Nc6 *');
  for (const p of [game('1. e4!! e5 2. Nf3 Nc6 *'), annotate(plain, 0, a => { a.nag = 'brilliant'; })]) {
    assert.equal(projectTimeMap(p).ranges[1].start, 860);
    const q = annotate(p, 0, a => { a.nagSpan = { mode: 'moves', steps: 2 }; });
    const starts = projectTimeMap(q).ranges.map(r => r.start);
    assert.deepEqual(starts, projectTimeMap(plain).ranges.map(r => r.start));
    assert.deepEqual(projectSounds(q), projectSounds(plain));
    assert.equal(projectPlans(q)[0].cls, 'brilliant');
    const [exit] = active(q, 0, 'nag-exit');
    assert.equal(exit.at + exit.editorDuration, starts[2]);
    assert.deepEqual(annotate(q, 0, a => { delete a.nagSpan; }), p);
    assert.deepEqual(projectPlans(roundTrip(q)), projectPlans(q));
    assert.deepEqual(projectPlans(regenerateProject(q)), projectPlans(q));
    const timed = annotate(q, 0, a => { a.nagSpan = { mode: 'time', durationMs: 7500 }; });
    assert.equal(projectTimeMap(timed).duration, 7600);
    assert.equal(projectTimeMap(timed, 2).duration, 3800);
    assert.equal(projectTimeMap(timed).ranges[1].start, 560);
    const end = annotate(timed, 0, a => { a.nagSpan = { mode: 'end' }; });
    assert.equal(active(end, 0, 'nag-exit').length, 0);
    assert.equal(projectTimeMap(end).duration, projectTimeMap(plain).duration);
    const fixed = applyEdit(end, edits => { edits.segments[p.segments[0].id] = { durationMs: 1250 }; });
    assert.equal(projectTimeMap(fixed).ranges[1].start, 1250);
  }
});

test('independent mark timing extends the last frame only, follows beat starts and keeps disabled spans inert', () => {
  const p = game('1. e4 e5 2. Nf3 Nc6 *');
  const wait = annotate(p, 0, a => {
    a.marks = [{ id: 'custom:ring', square: 'e4', shape: 'ring', paint: colour, startMs: 150, durationMs: 4500 }];
  });
  assert.equal(projectTimeMap(wait).ranges[1].start, 4650);
  const timed = annotate(wait, 0, a => { a.marks[0].span = { mode: 'time', durationMs: 5123 }; });
  assert.deepEqual(projectTimeMap(timed).ranges, projectTimeMap(p).ranges);
  assert.equal(projectTimeMap(timed).duration, 5273);
  assert.equal(projectTimeMap(roundTrip(timed), .5).duration, 10546);
  assert.deepEqual(annotate(timed, 0, a => { delete a.marks[0].span; }), wait);
  const off = annotate(timed, 0, a => { a.marks[0].hidden = true; });
  assert.deepEqual(projectTimeMap(off), projectTimeMap(p));
  const steps = annotate(timed, 0, a => {
    a.nag = 'great';
    a.nagSpan = a.marks[0].span = { mode: 'moves', steps: 2 };
  });
  const aligned = applyEdit(steps, e => {
    e.beats = [600, 850, 1250, 2000];
    Object.assign(e, alignMovesToBeats({ ...steps, edits: e }));
  });
  const map = projectTimeMap(aligned), plans = projectPlans(aligned);
  assert.deepEqual(map.ranges.map(r => r.start), [40, 290, 690, 1440]);
  const second = spanningAnnotations(aligned, plans, map, 1);
  assert.equal(second.marks[0].offset, 250);
  assert.equal(second.marks[0].end, 650);
  assert.equal(second.badges[0].end, 400);
  assert.ok(second.badges[0].exit.at < 400);
  assert.deepEqual(spanningAnnotations(aligned, plans, map, 2), { marks: [], badges: [] });
  assert.equal(projectSounds(aligned)[1].at, 850);
});

test('nonblocking badge entrance and exit never retime a separate hanging-piece warning or a copied clip', () => {
  const g = parsePgn('1. e4 d5 2. Qh5 Nf6 3. a3?? Nxh5 *');
  g.moves[4].motif = { kind: 'hung-piece', text: 'Qh5' };
  const p = createProject(g), s = p.segments[4];
  assert.equal(s.snapshot.freePiece.to, 'h5');
  const nag = p.clips.find(c => c.effect === 'nag' && c.moveId === s.id);
  const slow = applyEdit(p, e => { e.clips[nag.id] = { durationMs: 3000 }; });
  assert.ok(projectPlans(slow)[4].duration > 3000);
  const overlap = annotate(slow, 4, a => { a.nagSpan = { mode: 'time', durationMs: 8000 }; });
  assert.equal(projectPlans(overlap)[4].duration, s.durationMs);
  const exits = active(overlap, 4, 'nag-exit');
  assert.deepEqual(exits.map(e => e.at + e.editorDuration), [s.durationMs, nag.startMs + 8000]);
  assert.equal(exits[0].giftOnly, true);
  const copy = applyEdit(overlap, e => { e.copies.push({ id: 'copy:badge', sourceId: nag.id, startMs: 1500, durationMs: 350 }); });
  assert.equal(projectPlans(copy)[4].duration, 1850);
  assert.equal(active(copy, 4, 'nag').filter(e => e.copied).length, 1);
});

test('annotation bars show complete effective intervals and pack overlaps independently of the viewport', () => {
  const original = game('1. e4!! e5 2. Nf3 Nc6 *');
  const move = original.segments[0];
  const q = annotate(original, 0, a => {
    a.marks = [
      { id: 'custom:whole', shape: 'ring', square: 'b3', paint: colour, size: 1.6 },
      { id: 'custom:timed', shape: 'fill', square: 'c4', paint: colour, startMs: 50, span: { mode: 'time', durationMs: 7800 } },
    ];
  });
  const p = annotate(q, 1, a => {
    a.nag = 'great'; a.nagSize = 2;
    a.nagSpan = { mode: 'moves', steps: 2 };
    a.marks = [{ id: 'custom:whole', shape: 'dot', square: 'g5', paint: colour, span: { mode: 'end' } }];
  });
  const map = projectTimeMap(p);
  const { bars, lanes } = annotationTrack(p, map);
  assert.equal(lanes, 3);
  assert.equal(bars.length, 5);
  assert.equal(new Set(bars.map(b => b.key)).size, 5);
  assert.deepEqual(bars.map(b => [b.square, b.start, b.end]), [
    ['b3', 0, map.ranges[1].start], ['c4', 50, 7850], ['e4', 100, 860],
    ['g5', map.ranges[1].start, 7850], ['e5', map.ranges[1].start + 100, map.ranges[3].start],
  ]);
  for (const bar of bars) for (const other of bars) {
    if (bar !== other && bar.lane === other.lane) assert.ok(bar.end <= other.start || other.end <= bar.start);
  }
  assert.deepEqual(annotationTrack(roundTrip(p), map), annotationTrack(editedProject(p), map));
  const [whole, , nag] = bars;
  const edit = (bar, edge, to) => applyEdit(p, e => setAnnotationRange(e, bar, dragAnnotation(bar, edge, to, p.output.fps)));
  assert.deepEqual(edit(whole, 'left', -500).edits, p.edits);
  assert.deepEqual(edit(nag, 'right', nag.end).edits, p.edits);
  const short = edit(nag, 'right', 0);
  assert.equal(projectTimeMap(short).ranges[1].start, 560);
  assert.ok(Math.abs(short.edits.annotations[move.id].nagSpan.durationMs - 1000 / p.output.fps) < .001);
  const long = edit(whole, 'right', 9300);
  assert.equal(projectTimeMap(long).duration, 9300);
  assert.deepEqual(projectTimeMap(long).ranges, map.ranges);
  const later = edit(nag, 'move', 1275);
  const moved = annotationTrack(later, projectTimeMap(later)).bars.find(b => b.key === nag.key);
  assert.equal(moved.start, 1275);
  assert.equal(moved.end - moved.start, nag.end - nag.start);
  assert.equal(active(later, 0, 'nag')[0].at, moved.start);
  assert.deepEqual(roundTrip(later).edits, later.edits);

  // Moving beyond one local minute does not stretch the source move. Restoring
  // “默认时序” restores the actual original entrance, ring and exit.
  const far = roundTrip(edit(nag, 'move', 90000));
  assert.equal(visualTrack(far).bars.find(b => b.key === nag.key).start, 90000);
  assert.equal(projectTimeMap(far).duration, 90000 + nag.end - nag.start);
  const wait = annotate(far, 0, a => { delete a.nagSpan; });
  assert.equal(editedProject(wait).segments[0].durationMs, editedProject(p).segments[0].durationMs);
  assert.equal(active(wait, 0, 'nag-exit')[0].at, active(p, 0, 'nag-exit')[0].at);
  const fractional = annotate(p, 0, a => { a.nagSpan = { mode: 'time', durationMs: 1000 / 30 }; });
  const badge = annotationTrack(fractional, projectTimeMap(fractional)).bars.find(b => b.kind === 'nag');
  const offset = applyEdit(fractional, e => setAnnotationRange(e, badge, dragAnnotation(badge, 'move', 20000, 30)));
  assert.equal(offset.edits.annotations[move.id].nagSpan.durationMs, 1000 / 30);
});

const visualTrack = p => annotationTrack(p, projectTimeMap(p));
const layerMove = (p, key, target) => {
  const track = visualTrack(p), bar = track.bars.find(b => b.key === key);
  return applyEdit(p, e => moveVisualBar(e, track, bar, target));
};

test('visual layers arrange screen and board clips without retiming the source, and round-trip through history', () => {
  const base = game('1. e4!! e5 2. Nf3 Nc6 *'), [s, t] = base.segments;
  const p = applyEdit(base, e => {
    e.annotations = {
      [s.id]: { nagSpan: { mode: 'moves', steps: 3 }, marks: [
        { id: 'custom:mark', shape: 'fill', square: 'f3', paint: colour, span: { mode: 'end' } },
      ] },
      [t.id]: { marks: [{ id: 'custom:mark', shape: 'dot', square: 'f3', paint: colour, span: { mode: 'time', durationMs: 1100 } }] },
    };
    e.overlays = [{ ...newOverlay(0), id: 'title' }, { ...newOverlay(200), id: 'sub' }];
  });
  const mark = s.id + '/custom:mark', dot = t.id + '/custom:mark', nag = s.id + '/nag';
  const keys = p => visualTrack(p).rows.map(row => row.keys);
  assert.deepEqual(keys(p), [['overlay/sub'], ['overlay/title'], [nag], [dot], [mark]]);
  const q = layerMove(p, mark, 0);
  assert.deepEqual(keys(q), [[mark], ['overlay/sub'], ['overlay/title'], [nag], [dot]]);
  const r = layerMove(q, 'overlay/sub', 4);
  const expected = [[mark], ['overlay/title'], [nag], [dot], ['overlay/sub']];
  assert.deepEqual(keys(r), expected);
  assert.deepEqual(keys(roundTrip(r)), expected);
  assert.deepEqual(keys(regenerateProject(r)), expected);
  assert.deepEqual(projectTimeMap(r), projectTimeMap(p));
  assert.deepEqual(projectSounds(r), projectSounds(p));
  assert.deepEqual(r.edits.annotations, p.edits.annotations);
  assert.deepEqual(r.edits.overlays, p.edits.overlays);
  assert.equal(p.edits.visualLayers, undefined);
  const order = layerOrder(r);
  for (let i = 1; i < expected.length; i++) assert.ok(order.get(expected[i - 1][0]).z > order.get(expected[i][0]).z);
  const history = createHistory();
  history.push(p, q); history.push(q, r);
  const undo = history.undo(r);
  assert.deepEqual(undo.edits, q.edits);
  assert.deepEqual(history.undo(undo).edits, p.edits);
  assert.deepEqual(history.redo(p).edits, q.edits);
  const lowest = layerOrder(layerMove(r, mark, 5)).get(mark);
  assert.equal(lowest.band, 'underlay');
  assert.ok(lowest.z < 0);
});

test('manual V tracks preserve blank rows and separate overlaps without changing clip membership', () => {
  const p = applyEdit(game(), e => {
    e.overlays = [0, 500, 1000].map((time, i) => ({ ...newOverlay(time), id: 'text' + i, durationMs: 500 }));
  });
  const key = 'overlay/text1';
  assert.equal(visualTrack(p).lanes, 1);
  const separate = layerMove(p, key, -1);
  assert.equal(visualTrack(separate).lanes, 2);
  const joined = layerMove(separate, key, 1);
  assert.equal(visualTrack(joined).lanes, 2);
  assert.deepEqual(visualTrack(joined).rows[0].keys, []);
  assert.deepEqual(visualTrack(joined).slots, [1, 1]);
  const bar = visualTrack(joined).bars[1];
  const trim = (edge, to) => applyEdit(joined, e => setAnnotationRange(e, bar, dragAnnotation(bar, edge, to, 30)));
  const split = trim('move', 700);
  assert.equal(visualTrack(split).lanes, 2);
  assert.deepEqual(visualTrack(split).slots, [1, 2]);
  assert.deepEqual(visualTrack(split).bars.map(b => b.lane), [1, 1, 1]);
  assert.equal(visualTrack(split).bars[1].end, 1200);
  assert.equal(trim('left', -1).edits.overlays[1].startMs, 0);
  assert.equal(trim('right', 999999).edits.overlays[1].durationMs, 600000);
  assert.equal(trim('move', 999999999).edits.overlays[1].startMs, 120000000 - 500);
  const removed = applyEdit(split, e => { e.overlays.splice(1, 1); });
  assert.equal(roundTrip(removed).edits.visualLayers.flatMap(row => row.keys).includes(key), false);
  const cleared = roundTrip(applyEdit(removed, e => { delete e.overlays; }));
  assert.deepEqual(visualTrack(cleared).rows.map(r => r.keys), [[], []]);
  assert.deepEqual(visualTrack(cleared).rows.map(r => r.id), visualTrack(split).rows.map(r => r.id));
});

test('independent marks and NAGs can lead their source without moving the game or changing earlier evaluations', () => {
  const p = game('1. e4 e5 2. Nf3!! Nc6 3. Bb5 a6 *');
  const id = p.segments[2].id;
  p.edits.annotations = { [id]: { nagSpan: { mode: 'moves', steps: 2 }, marks: [
    { id: 'custom:lead', square: 'c5', shape: 'ring', paint: colour, span: { mode: 'end' } },
  ] } };
  const track = visualTrack(p), strip = (bar, at) => ({ start: at, end: at + 700 });
  const q = roundTrip(applyEdit(p, e => {
    for (const bar of track.bars) setAnnotationRange(e, bar, strip(bar, bar.kind === 'nag' ? 180 : 0));
  }));
  const timeline = visualTrack(q), m = projectTimeMap(q);
  assert.deepEqual(m.ranges, projectTimeMap(p).ranges);
  assert.deepEqual(projectSounds(q), projectSounds(p));
  assert.deepEqual(timeline.bars.map(b => [b.kind, b.start, b.end, b.moveId]), [['mark', 0, 700, id], ['nag', 180, 880, id]]);
  assert.deepEqual(Object.keys(q.edits.annotations), [id]);
  assert.deepEqual(q.edits.clips, p.edits.clips);
  const plans = projectPlans(q);
  assert.equal(plans[0].cls, null);
  assert.equal(plans[2].cls, 'brilliant');
  for (const index of [1, 0, 2, 0]) {
    const { marks, badges } = spanningAnnotations(q, plans, m, index);
    if (index === 2) { assert.equal(marks.length + badges.length, 0); continue; }
    assert.equal(marks[0].ply, 3);
    assert.equal(marks[0].offset, m.ranges[index].start);
    assert.equal(badges[0].ply, 3);
    assert.equal(badges[0].enter.at + m.ranges[index].start, 180);
    assert.equal(badges[0].end + m.ranges[index].start, 880);
  }
  const far = applyEdit(q, e => setAnnotationRange(e, timeline.bars[0], strip(timeline.bars[0], 75000)));
  assert.equal(projectTimeMap(far).duration, 75700);
  assert.equal(projectTimeMap(far, 2).duration, 37850);
  for (const at of [-1, NaN, 120000000]) {
    assert.throws(() => annotate(q, 2, a => { a.nagSpan.timelineStartMs = at; }), /标注/);
  }
});

test('empty V tracks save names, heights and locks before inserting any clips', () => {
  const p = game();
  const add = (project, id) => applyEdit(project, e => insertVisualRow(e, visualTrack(project), 0, id));
  const q = add(add(p, 'v:lower'), 'v:upper');
  const named = applyEdit(q, e => configureVisualRow(e, visualTrack(q), 1, { name: '  标题 ', height: 74 }));
  const locked = roundTrip(applyEdit(named, e => toggleVisualRow(e, visualTrack(named), 1, 'locked')));
  const track = visualTrack(locked);
  assert.equal(track.lanes, 2);
  assert.deepEqual(track.rows[1], { id: 'v:lower', name: '标题', height: 74, locked: true, keys: [], band: 'screen' });
  assert.throws(() => applyEdit(locked, e => deleteVisualRow(e, track, 1)), /锁定/);
  assert.throws(() => applyEdit(locked, e => { e.visualLayers.pop(); }), /锁定/);
  const insert = (e, index) => {
    e.overlays = [{ ...newOverlay(150), id: 'title' }];
    addVisualKey(e, track, index, 'overlay/title');
  };
  assert.throws(() => applyEdit(locked, e => insert(e, 1)), /锁定/);
  const active = applyEdit(locked, e => insert(e, 0));
  assert.throws(() => applyEdit(active, e => deleteVisualRow(e, visualTrack(active), 0)), /空轨道/);
  const bar = visualTrack(active).bars[0];
  assert.throws(() => applyEdit(active, e => dropVisualBar(e, visualTrack(active), bar, { index: 1 })), /锁定/);
  const unlocked = applyEdit(active, e => toggleVisualRow(e, visualTrack(active), 1, 'locked'));
  const after = applyEdit(unlocked, e => deleteVisualRow(e, visualTrack(unlocked), 1));
  assert.deepEqual(visualTrack(after).rows.map(r => r.id), ['v:upper']);
  assert.deepEqual(after.edits.overlays, active.edits.overlays);
});

test('changing sides inserts next to the pieces, a plain seam inherits its neighbour and End goes under the board', () => {
  const p = game();
  p.edits.overlays = ['one', 'two', 'three', 'four'].map(id => ({ ...newOverlay(0), id }));
  p.edits.visualLayers = p.edits.overlays.map(({ id }, i) => ({ id: 'v:' + id, band: i < 2 ? 'screen' : 'back', keys: ['overlay/' + id] }));
  const ids = project => visualTrack(project).rows.map(r => [r.id, r.band]);
  const q = applyEdit(p, e => switchVisualSide(e, visualTrack(p), 0));
  assert.deepEqual(ids(q), [['v:two', 'screen'], ['v:one', 'back'], ['v:three', 'back'], ['v:four', 'back']]);
  const r = applyEdit(q, e => switchVisualSide(e, visualTrack(q), 3));
  assert.deepEqual(ids(r), [['v:two', 'screen'], ['v:four', 'front'], ['v:one', 'back'], ['v:three', 'back']]);
  assert.deepEqual(r.edits.overlays, p.edits.overlays);
  const base = game();
  base.edits.overlays = p.edits.overlays.slice(0, 2);
  const t = visualTrack(base);
  const extra = applyEdit(base, e => dropVisualBar(e, t, t.bars[0], { index: 2, insert: true }));
  assert.ok(visualTrack(extra).rows.every(row => row.band === 'screen'));
  assert.equal(visualTrack(layerMove(extra, t.bars[0].key, 3)).rows.at(-1).band, 'underlay');
});

test('a V track crosses both piece groups and the original grid in either direction', () => {
  const p = game(), key = 'overlay/title';
  p.edits.overlays = [{ ...newOverlay(100), id: 'title' }];
  p.edits.visualLayers = [{ id: 'v:only', band: 'front', keys: [key], name: '字幕', height: 61 }];
  const stack = p => layerLayout(visualTrack(p), 36).stack.map(r => r.id ?? r.kind);
  const overview = [
    ['track', 'group:w', 'group:b', 'board'],
    ['group:w', 'track', 'group:b', 'board'],
    ['group:w', 'group:b', 'track', 'board'],
    ['group:w', 'group:b', 'board', 'track'],
  ];
  let current = p;
  assert.deepEqual(stack(current), overview[0]);
  for (const [step, index] of [[1, 1], [1, 2], [1, 3], [-1, 2], [-1, 1], [-1, 0]]) {
    const track = visualTrack(current), layout = layerLayout(track, 36);
    const other = layout.stack[layout.rows[0].stackIndex + step], y = other.top + other.height / 2;
    const { gap, line } = reorderAt(track, layout, 0, y);
    assert.equal(line, step > 0 ? other.bottom : other.top);
    assert.deepEqual(adjacentLayer(layout, 0, step), gap);
    assert.deepEqual(hitLayer(layout, y, true, 0), { ...gap, insert: true, line });
    current = roundTrip(applyEdit(current, e => moveVisualRow(e, track, 0, gap)));
    assert.deepEqual(stack(current), overview[index]);
    const firstBlack = p.objects.find(o => o.color === 'b').id;
    assert.deepEqual(current.edits.visualLayers, [{ ...p.edits.visualLayers[0], band: ['front', 'back', 'back', 'underlay'][index],
      ...(index === 1 ? { before: firstBlack } : {}) }]);
    assert.deepEqual(current.edits.overlays, p.edits.overlays);
    assert.deepEqual(projectTimeMap(current), projectTimeMap(p));
    const { z } = layerOrder(current).get(key);
    for (const o of p.objects.filter(o => o.kind === 'piece')) {
      assert.equal(z < layerOrder(current).get(o.id).z, index >= (o.color === 'w' ? 1 : 2));
    }
    assert.equal(z < 0, index === 3);
  }
  assert.deepEqual(current.edits, p.edits);
});

test('moving a whole side or one piece includes its actions and preserves identity, camera timing and undo', () => {
  const p = game('1. e4!! d5 2. exd5 *');
  const [move] = p.segments, id = move.objectId;
  const track = visualTrack(p);
  const view = layerLayout(track, 36, undefined, undefined, {
    open: new Set(['w', id]), height: key => key === id ? 61 : key.includes('/effect/') ? 40 : 33,
  });
  const pawn = view.stack.find(r => r.id === id);
  assert.equal(pawn.parent, 'w');
  assert.ok(pawn.effects.includes('move') && pawn.effects.includes('nag'));
  assert.equal(pawn.height, 61 + 40 * pawn.effects.length);
  const hit = hitLayer(view, pawn.bottom - 2);
  assert.equal(hit.line, pawn.bottom);
  assert.equal(layerGap(track.native, hit), pawn.start + 1);
  const after = applyEdit(p, e => moveSceneObjects(e, track, [id], atGap(track.native, track.native.length, track.rows.length)));
  assert.equal(nativeOrder(after).at(-1), id);
  assert.ok(layerOrder(after).get(id).z < 0);
  const placed = visualTrack(after), layout = layerLayout(placed, 36);
  assert.deepEqual(layout.stack.map(r => r.id ?? 'V'), ['V', 'group:w', 'group:b', 'board', id]);
  const group = layout.stack.find(r => r.id === 'group:b');
  const gap = adjacentObject(layout, group, 1);
  const next = roundTrip(applyEdit(after, e => moveSceneObjects(e, placed, group.members, gap)));
  assert.deepEqual(nativeOrder(next).slice(-group.members.length - 2), ['board', ...group.members, id]);
  assert.ok(group.members.every(k => layerOrder(next).get(k).z < 0 && layerOrder(next).get(k).z > layerOrder(next).get(id).z));
  assert.deepEqual(next.objects, p.objects);
  assert.deepEqual(next.segments, p.segments);
  assert.deepEqual(next.clips, p.clips);
  assert.deepEqual(projectTimeMap(next), projectTimeMap(p));
  const history = createHistory();
  history.push(p, after); history.push(after, next);
  assert.deepEqual(history.undo(next), after);
  assert.deepEqual(history.undo(after), p);
  assert.deepEqual(history.redo(p), after);
  assert.deepEqual(history.redo(after), next);
});

test('object order rejects missing, repeated, foreign, audio and locked objects and restores legacy eye switches', () => {
  const p = game(), ids = nativeOrder(p);
  for (const order of [null, 42, [], [...ids.slice(1), ids[1]], [...ids.slice(1), 'piece:w:p:x1'], [...ids.slice(1), 'audio:sfx']]) {
    assert.throws(() => applyEdit(p, e => { e.objectOrder = order; }), /图层/);
  }
  for (const before of ['board', 'audio:sfx', 'unknown', 1]) {
    assert.throws(() => applyEdit(p, e => { e.visualLayers = [{ id: 'v:test', band: 'back', before, keys: [] }]; }), /图层/);
  }
  const restored = roundTrip(applyEdit(p, e => {
    e.trackStates = { 'plane:board': { hidden: true }, 'plane:pieces': { hidden: true }, [ids[0]]: { locked: true } };
  }));
  assert.deepEqual(restored.edits.trackStates, { board: { hidden: true }, 'group:w': { hidden: true }, 'group:b': { hidden: true }, [ids[0]]: { locked: true } });
  const track = visualTrack(restored), view = layerLayout(track, 36);
  for (const list of [[ids[0]], view.stack[0].members]) {
    assert.throws(() => applyEdit(restored, e => moveSceneObjects(e, track, list, atGap(ids, ids.length, 0))), /锁定/);
  }
});

test('mixed drag order matches every piece, board and V item after repeated moves through the grid', () => {
  let p = game();
  p.edits.overlays = ['a', 'b', 'c', 'd'].map(id => ({ ...newOverlay(0), id }));
  p.edits.visualLayers = ['screen', 'front', 'back', 'underlay'].map((band, i) =>
    ({ id: 'v:' + i, keys: ['overlay/' + p.edits.overlays[i].id], band }));
  const ids = nativeOrder(p);
  const expected = ['overlay/a', 'overlay/b', ...ids.slice(0, -1), 'overlay/c', 'board', 'overlay/d'];
  let seed = 123;
  const pick = length => (seed = seed * 16807 % 2147483647) % length;
  for (let i = 0; i < 150; i++) {
    const track = visualTrack(p);
    const from = i % 7 === 0 ? expected.indexOf('board') : pick(expected.length);
    const to = pick(expected.length + 1), id = expected[from], above = expected.slice(0, to);
    const count = above.filter(k => !k.startsWith('overlay/')).length;
    const gap = atGap(track.native, count, to - count);
    const neighbour = track.rows[gap.index];
    if (neighbour && layerGap(track.native, neighbour) === count) Object.assign(gap, { before: neighbour.before, band: neighbour.band });
    const lane = track.rows.findIndex(row => row.keys.includes(id));
    p = applyEdit(p, e => lane < 0 ? moveSceneObjects(e, track, [id], gap) : moveVisualRow(e, track, lane, gap));
    expected.splice(from, 1);
    expected.splice(to - Number(from < to), 0, id);
    if (i % 19 === 0) p = roundTrip(p);
    const z = key => key === 'board' ? 0 : layerOrder(p).get(key).z;
    const sorted = [...expected].sort((a, b) => z(b) - z(a));
    assert.deepEqual(sorted, expected, 'paint order at move ' + i);
    const layout = layerLayout(visualTrack(p), 36);
    assert.deepEqual(layout.stack.flatMap(r => r.members ?? p.edits.visualLayers[r.index].keys), expected, 'row order at move ' + i);
  }
});

test('a drop before the new first piece stays below any rows already above that piece', () => {
  const p = game(), ids = nativeOrder(p);
  p.edits.overlays = ['a', 'b'].map(id => ({ ...newOverlay(0), id }));
  p.edits.visualLayers = [
    { id: 'v:first', keys: ['overlay/a'], band: 'back', before: ids[1] },
    { id: 'v:other', keys: ['overlay/b'], band: 'underlay' },
  ];
  const q = applyEdit(p, e => moveSceneObjects(e, visualTrack(p), [ids[0]], atGap(ids, 2, 1)));
  const track = visualTrack(q), layout = layerLayout(track, 36);
  const row = layout.stack[1];
  const { gap, line } = reorderAt(track, layout, 1, row.top + 1);
  const r = applyEdit(q, e => moveVisualRow(e, track, 1, gap));
  assert.deepEqual(r.edits.visualLayers.map(layer => layer.id), ['v:first', 'v:other']);
  assert.ok(layerOrder(r).get('overlay/a').z > layerOrder(r).get('overlay/b').z);
  assert.equal(layerLayout(visualTrack(r), 36).rows[1].top, line);
});

test('real native rows create new V tracks on either side with no initial V tracks', () => {
  const p = game(), track = visualTrack(p);
  const layout = layerLayout(track, 36);
  assert.deepEqual(layout.stack.map(x => x.id), ['group:w', 'group:b', 'board']);
  const gaps = layout.stack.flatMap(r => [r.top + 2, r.bottom - 2].map(y => hitLayer(layout, y)));
  assert.deepEqual(gaps.map(g => [g.index, g.band, g.line]), [[0, 'front', 0], [0, 'back', 36], [0, 'back', 36], [0, 'back', 72], [0, 'back', 72], [0, 'underlay', 108]]);
  for (const gap of gaps) {
    const next = applyEdit(p, e => insertVisualRow(e, track, gap.index, 'v:new', gap.band, gap.before));
    const view = layerLayout(visualTrack(next), 36);
    assert.equal(view.rows[0].top, gap.line);
    assert.equal(view.rows[0].unit, 36);
  }
});

test('a free drop pins the target, overlaps in paint order and reorders the whole track as one unit', () => {
  const p = game('1. e4!! e5 2. Nf3 Nc6 *');
  const id = p.segments[0].id, nag = id + '/nag', dot = id + '/custom:dot';
  p.edits.overlays = [{ ...newOverlay(150), id: 'title' }];
  p.edits.annotations = { [id]: { marks: [
    { shape: 'dot', square: 'h5', id: 'custom:dot', paint: colour, span: { mode: 'time', durationMs: 1000 } },
  ] } };
  const t = visualTrack(p), mark = t.bars.find(b => b.key === dot);
  const placed = applyEdit(p, e => dropVisualBar(e, t, mark, { index: 0 }, { start: 400, end: 1400 }));
  const next = visualTrack(placed);
  assert.deepEqual(next.rows.map(r => r.keys), [[dot, 'overlay/title'], [nag], []]);
  assert.deepEqual(next.slots, [2, 1, 1]);
  assert.equal(next.bars.find(b => b.key === dot).start, 400);
  assert.deepEqual(placed.edits.overlays, p.edits.overlays);
  assert.ok(layerOrder(placed).get(dot).z > layerOrder(placed).get('overlay/title').z);
  const hidden = applyEdit(placed, e => toggleVisualRow(e, next, 0, 'hidden'));
  const moved = roundTrip(applyEdit(hidden, e => moveVisualRow(e, visualTrack(hidden), 0, 2)));
  const out = visualTrack(moved);
  assert.deepEqual(out.rows.map(r => r.keys), [[nag], [], [dot, 'overlay/title']]);
  assert.equal(out.rows[2].id, next.rows[0].id);
  assert.ok(out.bars.filter(b => b.lane === 2).every(b => b.hidden));
  assert.ok(layerOrder(moved).get(nag).z > layerOrder(moved).get(dot).z);
  assert.deepEqual(moved.edits.annotations, placed.edits.annotations);
  const inside = applyEdit(moved, e => dropVisualBar(e, out, out.bars.find(b => b.key === dot), { index: 2, slot: 1 }));
  assert.ok(layerOrder(inside).get(dot).z < layerOrder(inside).get('overlay/title').z);
  const split = visualTrack(inside);
  const separate = applyEdit(inside, e => dropVisualBar(e, split, split.bars.find(b => b.key === dot), { index: 1, insert: true }));
  assert.deepEqual(visualTrack(separate).rows.map(r => r.keys), [[nag], [dot], [], ['overlay/title']]);
  assert.deepEqual(projectTimeMap(separate), projectTimeMap(placed));
});

test('layer validation, per-row lock and visibility apply to the exact row and protect its contents', () => {
  const base = game(), id = base.segments[0].id;
  const p = applyEdit(base, e => {
    e.annotations = { [id]: { nag: 'best', marks: [{ id: 'custom:m', square: 'd4', shape: 'border', paint: colour }] } };
    e.overlays = [{ ...newOverlay(0), id: 'title' }];
  });
  const toggle = (p, i, key) => applyEdit(p, e => toggleVisualRow(e, visualTrack(p), i, key));
  const locked = toggle(toggle(toggle(p, 2, 'locked'), 1, 'locked'), 0, 'locked');
  assert.ok(visualTrack(locked).bars.every(b => b.locked));
  assert.throws(() => layerMove(locked, 'overlay/title', 2), /锁定/);
  assert.throws(() => applyEdit(locked, e => { e.overlays[0].text = 'changed'; }), /锁定/);
  assert.throws(() => annotate(locked, 0, a => { delete a.marks; }), /锁定/);
  assert.throws(() => annotate(locked, 0, a => { a.nag = 'great'; }), /锁定/);
  const hidden = roundTrip(toggle(locked, 2, 'hidden'));
  assert.deepEqual(visualTrack(hidden).bars.filter(b => b.hidden).map(b => b.key), [id + '/custom:m']);
  const unlocked = toggle(hidden, 2, 'locked');
  const removed = annotate(unlocked, 0, a => { delete a.marks; });
  assert.equal(removed.edits.visualLayers.length, 3);
  assert.deepEqual(removed.edits.visualLayers[2].keys, []);
  const row = { band: 'front', keys: [id + '/nag'] };
  for (const invalid of [null, {}, [null], [row, row], [{ ...row, band: 'other' }], [{ ...row, locked: 1 }],
    [{ ...row, keys: [] }], [{ ...row, id: 'v:a', name: ' ' }], [{ ...row, id: 'v:a', height: 27 }],
    [{ ...row, id: 'v:a' }, { id: 'v:a', band: 'front', keys: [] }], [{ ...row, id: 'v:', height: 100 }],
    [{ ...row, id: 'v:test', height: 21.5 }], [{ ...row, id: 'v:b', name: 'x'.repeat(49) }], [{ ...row, keys: ['overlay/missing'] }], [row, { band: 'screen', keys: ['overlay/title'] }]]) {
    assert.throws(() => applyEdit(p, e => { e.visualLayers = invalid; }), /图层/);
  }
});

test('inserting before a dormant legacy NAG preserves its plane and position on restore', () => {
  const p = game(), [a, b] = p.segments.map(s => s.id);
  p.edits.annotations = { [a]: { marks: [{ id: 'custom:f', shape: 'fill', square: 'e4', paint: colour }] } };
  p.edits.visualLayers = [{ band: 'badge', keys: [b + '/nag'] }, { band: 'back', keys: [a + '/custom:f'] }];
  const t = visualTrack(p);
  assert.equal(t.rows.length, 1);
  const inserted = applyEdit(p, e => insertVisualRow(e, t, 0));
  assert.deepEqual(inserted.edits.visualLayers.map(r => r.band), ['screen', 'badge', 'back']);
  const reveal = annotate(roundTrip(inserted), 1, a => { a.nag = 'great'; });
  assert.deepEqual(visualTrack(reveal).rows.map(r => r.keys), [[], [b + '/nag'], [a + '/custom:f']]);
});

test('a suppressed NAG stays on its own track when its former neighbour is dropped below the pieces', () => {
  const p = game('1. e4!! e5? 2. Nf3 Nc6 *');
  const [a, b] = p.segments.map(s => s.id + '/nag');
  const toggle = p => applyEdit(p, e => toggleVisualRow(e, visualTrack(p), 0, 'hidden'));
  const saved = toggle(toggle(p));
  assert.equal(saved.edits.visualLayers.length, 1);
  const off = annotate(saved, 0, a => { a.nag = null; });
  const moved = roundTrip(layerMove(off, b, besidePlane(visualTrack(off).rows, 'pieces', true, nativeOrder(off))));
  const on = annotate(moved, 0, a => { delete a.nag; });
  assert.deepEqual(visualTrack(on).rows.map(({ band, keys }) => ({ band, keys })), [{ band: 'badge', keys: [a] }, { band: 'back', keys: [b] }]);
});

test('beat-aligned NAG chains reuse one track at peak concurrency without retiming or reordering badges', () => {
  for (const [beat, height] of [[500, 2], [300, 3], [1000, 1]]) {
    const source = game(SAMPLE_PGN);
    source.edits.annotations = Object.fromEntries(source.segments.map(s => [s.id, { nag: 'book' }]));
    source.edits.beats = Array.from({ length: 120 }, (_, i) => i * beat);
    const p = roundTrip({ ...source, edits: alignMovesToBeats(source) });
    const keys = p.segments.map(s => s.id + '/nag').reverse();
    const track = visualTrack(p), row = layerLayout(track, 36).rows[0];
    assert.equal(track.lanes, 1);
    assert.deepEqual(track.rows[0].keys, keys);
    assert.equal(track.bars.length, 40);
    assert.equal(row.slots, height);
    const ends = Array(height).fill(0);
    for (const bar of track.bars) {
      const slot = row.display?.get(bar.key) ?? bar.slot;
      assert.ok(ends[slot] <= bar.start + 1e-7);
      ends[slot] = bar.end;
    }
    assert.equal(p.edits.visualLayers, undefined);
    const pinned = roundTrip(applyEdit(p, e => toggleVisualRow(e, track, 0, 'locked')));
    assert.deepEqual(pinned.edits.visualLayers[0].keys, keys);
    const saved = visualTrack(pinned);
    assert.equal(layerLayout(saved, 36).rows[0].slots, height);
    assert.deepEqual(saved.bars, track.bars.map(b => ({ ...b, locked: true })));
    assert.deepEqual(projectTimeMap(pinned), projectTimeMap(p));
    assert.deepEqual(projectSounds(pinned), projectSounds(p));
  }
});

test('joining saved NAG rows respects custom tracks, locks, dormant badges and paint order', () => {
  const p = game(SAMPLE_PGN);
  const keys = p.segments.slice(0, 10).map(s => s.id + '/nag').reverse();
  p.edits.annotations = Object.fromEntries(p.segments.slice(0, 9).map(s => [s.id, { nag: 'great' }]));
  p.edits.visualLayers = keys.map((key, i) => ({ id: 'v:t' + i, band: 'badge', keys: [key] }));
  const rows = p.edits.visualLayers;
  rows[3].locked = true;
  rows[5].hidden = true;
  rows[7].name = '保留';
  rows[9].height = 40;
  const track = visualTrack(p);
  for (const row of rows.slice(3)) assert.equal(nagRowMerge(p.edits, track, row.id), undefined);
  const joined = roundTrip(applyEdit(p, nagRowMerge(p.edits, track, rows[1].id)));
  assert.deepEqual(joined.edits.visualLayers, [{ ...rows[1], keys: keys.slice(0, 3) }, ...rows.slice(3)]);
  assert.deepEqual(keys.map(k => layerOrder(joined).get(k).z), keys.map(k => layerOrder(p).get(k).z));
  assert.deepEqual(joined.edits.annotations, p.edits.annotations);
});

test('beat alignment expands a locked V track internally while legacy groups can still be unlocked independently', () => {
  const p = game('1. e4 e5 2. Nf3 Nc6 *');
  p.edits.annotations = Object.fromEntries(p.segments.slice(0, 2).map(s => [s.id, { marks: [
    { shape: 'ring', square: 'c4', id: 'custom:ring', paint: colour, span: { mode: 'time', durationMs: 520 } },
  ] }]));
  assert.equal(visualTrack(p).lanes, 1);
  const locked = applyEdit(p, e => toggleVisualRow(e, visualTrack(p), 0, 'locked'));
  const aligned = applyEdit(locked, e => {
    e.beatStarts = Object.fromEntries(p.segments.map((s, i) => [s.id, i * 310]));
  });
  assert.equal(visualTrack(aligned).lanes, 1);
  assert.deepEqual(visualTrack(aligned).slots, [2]);
  assert.ok(visualTrack(aligned).bars.every(b => b.locked));
  assert.throws(() => annotate(aligned, 0, a => { a.marks[0].size = 2; }), /锁定/);
  const legacy = structuredClone(aligned);
  delete legacy.edits.visualLayers[0].id;
  assert.equal(visualTrack(legacy).lanes, 2);
  const unlocked = applyEdit(legacy, e => toggleVisualRow(e, visualTrack(legacy), 1, 'locked'));
  assert.deepEqual(visualTrack(roundTrip(unlocked)).bars.map(b => b.locked), [false, true]);
  assert.throws(() => annotate(unlocked, 1, a => { a.marks[0].size = 2; }), /锁定/);
  assert.equal(annotate(unlocked, 0, a => { a.marks[0].size = 2; }).edits.annotations[p.segments[0].id].marks[0].size, 2);
});

test('annotation size and track lock apply to shapes, badges and underlying badge phases only', () => {
  const p = annotate(game(), 0, a => {
    a.nag = 'brilliant'; a.nagSize = 1.5;
    a.marks = [{ id: 'custom:mark', square: 'a3', shape: 'border', paint: colour, size: 1.25 }];
  });
  for (const invalid of [null, NaN, -1, 0, 8.1, '2']) {
    assert.throws(() => annotate(p, 0, a => { a.nagSize = invalid; }), /标注/);
    assert.throws(() => annotate(p, 0, a => { a.marks[0].size = invalid; }), /标注/);
  }
  const locked = roundTrip(applyEdit(p, e => { e.trackStates = { annotations: { locked: true, hidden: true } }; }));
  const { bars } = annotationTrack(locked, projectTimeMap(locked));
  assert.equal(bars.length, 2);
  assert.ok(bars.every(b => b.locked));
  assert.equal(active(locked, 0, 'nag').length, 0);
  const nag = bars.find(b => b.kind === 'nag');
  assert.throws(() => applyEdit(locked, e => { e.clips[nag.clipId] = { startMs: 225 }; }), /锁定/);
  assert.throws(() => annotate(locked, 0, a => { a.nagSize = 2; }), /锁定/);
  assert.throws(() => annotate(locked, 0, a => { a.marks[0].size = 2; }), /锁定/);
  assert.throws(() => annotate(locked, 0, a => { delete a.marks; }), /锁定/);
  assert.doesNotThrow(() => annotate(locked, 0, a => { a.from = colour; }));
});

test('span limits and NAG locks are enforced for stored and live changes', () => {
  const p = game('1. e4! e5 *'), id = p.segments[0].id;
  for (const span of [null, 'forever', {}, { mode: 'moves', steps: 0 }, { mode: 'moves', steps: 1.2 },
    { mode: 'time', durationMs: 0 }, { mode: 'time', durationMs: 600001 }, { mode: 'end', steps: 1 }]) {
    assert.throws(() => annotate(p, 0, a => { a.nagSpan = span; }), /标注/);
    const marks = [{ id: 'custom:test', shape: 'fill', paint: colour, square: 'e4', span }];
    assert.throws(() => parseProject(JSON.stringify({ ...p, edits: { ...p.edits, annotations: { [id]: { marks } } } })), /标注/);
  }
  for (const effect of ['nag', 'nag-exit']) {
    const k = effectTrack(p.segments[0].objectId, effect);
    const locked = applyEdit(p, e => { e.trackStates = { [k]: { locked: true } }; });
    assert.throws(() => annotate(locked, 0, a => { a.nagSpan = { mode: 'end' }; }), /锁定/);
  }
});

test('automatic path colour preserves clip edits, direction changes move impacts, reset restores the original', () => {
  const source = game(), relation = source.segments[1].snapshot.relations[0], key = pathKey(relation);
  const step = source.clips.find(c => c.effect === 'relation-square' && c.params.relation.kind === 'attack');
  const p = applyEdit(source, e => { e.clips[step.id] = { startMs: 440, durationMs: 160 }; });
  const edited = annotate(p, 1, a => { a.paths = { [key]: { paint: colour } }; });
  assert.deepEqual(active(edited, 1, 'relation-square'), active(p, 1, 'relation-square'));
  const reversed = annotate(edited, 1, a => { Object.assign(a.paths[key], { squares: ['e4', 'c4', 'd5'], colors: { c4: colour }, startMs: 300, stepMs: 80 }); });
  const reopened = regenerateProject(roundTrip(reversed));
  const steps = active(reopened, 1, 'relation-square').filter(e => e.pathId === key);
  assert.deepEqual(steps.map(e => [e.step.square, e.at]), [['e4', 300], ['c4', 380], ['d5', 460]]);
  assert.deepEqual(active(reopened, 1, 'hit').map(e => e.impact), [{ from: 'e4', target: 'd5' }]);
  for (const step of steps) assert.ok(active(reopened, 1, 'relation-exit').some(e => e.step === step.step));
  const muted = annotate(reopened, 1, a => { a.paths[key].hidden = true; });
  assert.equal(active(muted, 1, 'hit').length, 0);
  assert.ok(active(muted, 1, 'relation-square').every(e => e.relation.kind === 'defense'));
  const restored = annotate(muted, 1, a => { delete a.paths[key]; });
  assert.deepEqual(projectPlans(restored), projectPlans(p));
});

test('new paths can intersect without sharing exit effects or changing the recorded check', () => {
  const p = game('1. f3 e5 2. g4 Qh4# 0-1');
  const key = pathKey(p.segments[3].snapshot.relations.find(r => r.to === 'e1'));
  const q = annotate(p, 3, a => {
    a.paths = { [key]: { hidden: true }, 'custom:left': route, 'custom:right': { ...route, kind: 'defense', startMs: 210 } };
    a.marks = [{ id: 'custom:mark', shape: 'ring', square: 'e1', paint: colour, startMs: 2200, durationMs: 350 }];
  });
  const reopened = roundTrip(q);
  const steps = active(reopened, 3, 'relation-square').filter(e => e.pathId && e.step.square === 'a3');
  assert.equal(steps.length, 2);
  assert.notEqual(steps[0].step, steps[1].step);
  assert.equal(active(reopened, 3, 'check').length, 1);
  assert.equal(active(reopened, 3, 'king-fall').length, 1);
  assert.ok(projectPlans(reopened)[3].duration >= 2550);
});

test('colour sampling is deterministic on seeks, per-square gradients and repeated cycles', () => {
  const p = { ...colour, color: '#ff0000', endColor: '#0000ff', periodMs: 1000 };
  assert.equal(samplePaint({ ...p, mode: 'along' }, 0, .5).color, '#800080');
  for (const mode of ['cycle', 'rainbow', 'flow']) {
    const style = { ...p, mode };
    assert.notDeepEqual(samplePaint(style, 0), samplePaint(style, 500));
    assert.deepEqual(samplePaint(style, 0), samplePaint(style, 1000));
    assert.deepEqual(samplePaint(style, 2500), samplePaint(style, 500));
  }
});

test('annotation validation and locks cover paint, move identity, paths, image references and stored assets', () => {
  const p = game(), id = p.segments[0].id;
  const valid = { id: 'custom:ring', shape: 'ring', square: 'a4', paint: colour };
  const image = { id: 'custom:logo', square: 'h8', shape: 'image', size: 1, rotation: 45, opacity: 1, behind: true, assetId: 'custom:png' };
  for (const a of [
    { nag: 'unknown' }, { from: { ...colour, color: 'red' } }, { to: { ...colour, mode: 'cycle', periodMs: 0 } },
    { paths: { bad: route } }, { paths: { 'custom:r': { squares: ['a0'] } } }, { paths: { 'custom:r': { squares: ['e1', 'e1'] } } },
    { paths: { 'custom:r': { ...route, colors: { e1: colour } } } }, { paths: { 'custom:r': { ...route, stepMs: 59000 } } },
    { marks: [valid, valid] }, { marks: [image] }, { marks: [{ ...valid, square: 'h9' }] },
  ]) assert.throws(() => parseProject(JSON.stringify({ ...p, edits: { ...p.edits, annotations: { [id]: a } } })));
  assert.throws(() => annotate(p, 0, a => { a.from = { ...colour, opacity: NaN }; }));
  assert.throws(() => applyEdit(p, e => { e.annotations = { missing: { nag: 'great' } }; }));
  const owner = p.segments[0].objectId;
  for (const key of ['board', owner, effectTrack(owner, 'nag'), effectTrack(owner, 'target')]) {
    const locked = applyEdit(p, e => { e.trackStates = { [key]: { locked: true } }; });
    assert.throws(() => annotate(locked, 0, a => { a.nag = 'brilliant'; }), /锁定/);
  }
  const media = applyEdit(p, e => {
    e.assets = [{ id: 'custom:png', kind: 'image', source: { kind: 'embedded', name: 'logo.png', data: 'data:image/png;base64,iVBORw0KGgo=' } }];
    e.annotations = { [id]: { marks: [image] } };
    cleanAssets(e);
  });
  assert.equal(roundTrip(media).edits.assets.length, 1);
  assert.equal(applyEdit(media, e => { delete e.annotations; cleanAssets(e); }).edits.assets, undefined);
});

test('redirected attacks respect both hit tracks and wait for the moving piece to land', () => {
  const p = game(), segment = p.segments[1], id = pathKey(segment.snapshot.relations[0]);
  const backwards = { squares: ['e4', 'd5'], startMs: 0 };
  const q = annotate(p, 1, a => { a.paths = { [id]: backwards }; });
  assert.equal(active(q, 1, 'hit')[0].at, active(q, 1, 'settle')[0].at);
  const move = p.clips.find(c => c.effect === 'move' && c.moveId === segment.id);
  const slower = applyEdit(q, e => { e.clips[move.id] = { durationMs: 1400 }; });
  assert.equal(active(slower, 1, 'hit')[0].at, active(slower, 1, 'settle')[0].at);
  for (const square of ['e4', 'd5']) {
    const track = effectTrack(segment.after[square], 'hit');
    const locked = applyEdit(p, e => { e.trackStates = { [track]: { locked: true } }; });
    assert.throws(() => annotate(locked, 1, a => { a.paths = { [id]: backwards }; }), /锁定/);
    assert.doesNotThrow(() => annotate(locked, 1, a => { a.paths = { [id]: { paint: colour } }; }));
    const manual = { squares: ['a1', square] };
    assert.throws(() => annotate(locked, 1, a => { a.paths = { 'custom:t': manual }; }), /锁定/);
    assert.doesNotThrow(() => annotate(locked, 1, a => { a.paths = { 'custom:t': { ...manual, hit: false } }; }));
  }
});

test('only the 30 supplied SVGs can be picked or rendered, in the supplied order', () => {
  const p = game('1. e4 e5 1-0');
  assert.deepEqual(MOVE_NAGS.map(id => parseInt(nagImage(id).split('/').at(-1), 10)), [
    9, 10, 11, 12, 13, 15, 16, 18, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 33, 34,
    35, 37, 40, 41, 43, 44, 46, 48, 49, 64,
  ]);
  const files = new Set(readdirSync(new URL('../web/assets/icons/', import.meta.url)));
  assert.equal(new Set(MOVE_NAGS.map(nagImage)).size, 30);
  for (const id of MOVE_NAGS) {
    assert.ok(isNagId(id));
    const image = nagImage(id);
    assert.match(image, /^assets\/icons\/[\w-]+\.svg$/);
    assert.ok(files.has(image.split('/').at(-1)));
    assert.ok(glyphSvg(id).includes('src="' + image + '"'));
    const q = annotate(p, 1, a => { a.nag = id; });
    const plan = projectPlans(roundTrip(q))[1];
    assert.equal(plan.cls, id);
    assert.deepEqual(plan.outcome, projectPlans(p)[1].outcome);
    assert.equal(q.pgn, p.pgn);
    assert.equal(q.analysis, null);
    assert.ok(active(q, 1, 'nag').some(e => !e.copied));
    assert.ok(nagInfo(id).label);
  }
  for (let n = 0; n < 256; n++) {
    const id = '$' + n;
    assert.equal(isNagId(id), n === 5 || n === 10);
    const automatic = moveNag({ nags: [n] });
    if (automatic) assert.ok(MOVE_NAGS.includes(automatic));
    if (!isNagId(id)) {
      assert.equal(nagImage(id), undefined);
      assert.equal(glyphSvg(id), '');
    }
  }
  for (const [old, current] of [['win-b','win-w'], ['loss-b','loss-w'], ['draw-w','draw-b'],
    ['mate-b','mate-w'], ['timeout-w','timeout-b'], ['resign-w','resign-b']]) {
    assert.equal(isNagId(old), false);
    assert.equal(displayNag(old), current);
    assert.equal(statusGlyph(old.split('-')[0]), glyphSvg(current));
    assert.throws(() => annotate(p, 0, a => { a.nag = old; }), /30 个图标/);
    const prior = structuredClone(p);
    prior.edits.annotations = { [p.segments[0].id]: { nag: old } };
    const q = roundTrip(prior);
    assert.equal(projectPlans(q)[0].cls, current);
    assert.equal(q.edits.annotations[p.segments[0].id].nag, old);
  }
  for (const id of ['constructor', '__proto__', 'win-red', 'mate', '$0', '$256', '$-1', '$10.0', '$005', '$5<svg>', 55])
    assert.throws(() => annotate(p, 1, a => { a.nag = id; }), /标注/);
});

test('old snapshots and manual codes stay intact without creating badges or empty animations', () => {
  // The old editor timed every numeric badge like an !? marker, even unrecognised codes.
  const p = game('1. e4!? e5!? 2. Nf3!? Nc6!? *');
  p.pgn = '1. e4 $16 e5 $11 2. Nf3 $139 Nc6 $255 *';
  const ids = ['$16', '$11', '$139', '$255'];
  p.segments.forEach((s, i) => { s.snapshot.cls = ids[i]; });
  const old = roundTrip(p);
  assert.deepEqual(projectPlans(old).map(plan => plan.cls), [null, '$10', null, null]);
  assert.deepEqual(old.segments.map(s => s.snapshot.cls), ids);
  assert.equal(active(old, 0, 'nag').length, 0);
  assert.equal(active(old, 1, 'nag').length, 1);
  assert.throws(() => annotate(old, 1, a => { a.nag = '$200'; }), /30 个图标/);
  const file = structuredClone(old);
  file.edits.annotations = { [old.segments[1].id]: { nag: '$200' } };
  const prior = annotate(roundTrip(file), 1, a => { a.from = colour; });
  assert.equal(projectPlans(prior)[1].cls, null);
  assert.equal(active(prior, 1, 'nag').length, 0);
  assert.deepEqual(roundTrip(prior).edits.annotations, prior.edits.annotations);
  const next = annotate(prior, 1, a => { a.nag = 'critical'; });
  assert.equal(projectPlans(roundTrip(next))[1].cls, 'critical');
  assert.deepEqual(roundTrip(next).edits.annotations[old.segments[1].id].from, colour);
  const mismatched = structuredClone(old);
  mismatched.segments[2].snapshot.cls = '$16';
  assert.throws(() => roundTrip(mismatched), /动画分类与分析快照不匹配/);
});

test('PGN keeps raw codes while automatic badges use the first supported symbol only', () => {
  const p = game('1. e4!? e5 $16 2. Nf3 $139 Nc6 $255 3. Bb5 $11 a6 $12 4. Ba4 $16 $1 *');
  const ids = ['$5', null, null, null, '$10', '$10', 'great'];
  const restoredProject = regenerateProject(roundTrip(p));
  assert.deepEqual(projectPlans(restoredProject).map(plan => plan.cls), ids);
  assert.equal(restoredProject.pgn, p.pgn);
  const manual = annotate(p, 0, a => { a.nag = 'resign-b'; a.to = colour; });
  const restored = annotate(roundTrip(manual), 0, a => { delete a.nag; });
  assert.equal(projectPlans(restored)[0].cls, '$5');
  assert.deepEqual(restored.edits.annotations[p.segments[0].id].to, colour);
  const legacy = game();
  legacy.pgn = legacy.pgn.replace('e4', 'e4!?');
  assert.equal(projectPlans(roundTrip(legacy))[0].cls, null);
  assert.equal(projectPlans(regenerateProject(roundTrip(legacy)))[0].cls, '$5');
});
