import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectPlans, projectSounds, serializeProject } from '../web/lib/project.ts';
import { KING_FALL_MS } from '../web/lib/animation-plan.ts';
import { alignMovesToBeats, resolveCamera, cameraPose } from '../web/lib/camera-beats.ts';
import { applyEdit, validateTrackChanges, editedProject, createHistory } from '../web/lib/editing.ts';
import { assignPieceAsset, assignBoardStyle } from '../web/lib/assets.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { previewFrameTime, livePreviewTime, frameTime } from '../web/lib/playback.ts';
import { videoSchedule } from '../web/lib/video.ts';
import { exportDurationError } from '../web/lib/video-settings.ts';

const game = parsePgn('1. e4 e5 *');
test('only decisive endings topple the losing king after the move and check have settled', () => {
  for (const [pgn, loser] of [
    ['1. f3 e5 2. g4 Qh4# *', 'w'], ['1. e4 e5 1-0', 'b'], ['1. e4 e5 2. Ke2 0-1', 'w'],
    ['1. e4 e5 1/2-1/2', null], ['1. e4 d5 2. Bb5+ *', null],
  ]) {
    const p = createProject(parsePgn(pgn));
    assert.deepEqual(parseProject(serializeProject(p)), p);
    const falls = p.clips.filter(c => c.effect === 'king-fall');
    assert.equal(falls.length, loser ? 1 : 0);
    if (!loser) continue;
    const [fall] = falls, last = p.segments.at(-1);
    assert.equal(fall.objectId, p.objects.find(o => o.initialType === 'k' && o.color === loser).id);
    assert.equal(fall.moveId, last.id);
    assert.equal(fall.durationMs, KING_FALL_MS);
    for (const c of p.clips.filter(c => c.moveId === last.id && ['settle', 'check'].includes(c.effect)))
      assert.ok(fall.startMs >= c.startMs + c.durationMs);
    assert.ok(last.durationMs >= fall.startMs + fall.durationMs);
  }
});

test('old decisive projects acquire one editable king fall and keep existing timings', () => {
  const old = createProject(parsePgn('1. f3 e5 2. g4 Qh4# 0-1'));
  old.clips = old.clips.filter(c => c.effect !== 'king-fall');
  const check = old.clips.find(c => c.effect === 'check');
  old.edits.clips[check.id] = { durationMs: 800 };
  const loaded = parseProject(JSON.stringify(old));
  assert.deepEqual(loaded.clips.filter(c => c.effect !== 'king-fall'), old.clips);
  assert.deepEqual(loaded.edits, old.edits);
  const fall = loaded.clips.find(c => c.effect === 'king-fall');
  const edited = applyEdit(loaded, e => { e.clips[fall.id] = { durationMs: 950 }; });
  const plan = projectPlans(edited).at(-1), event = plan.events.find(e => e.type === 'king-fall');
  assert.equal(event.at, check.startMs + 800);
  assert.equal(event.duration, 950);
  assert.ok(plan.duration >= event.at + event.duration);
  assert.deepEqual(parseProject(serializeProject(edited)), edited);
  const hidden = applyEdit(edited, e => { e.clips[fall.id].hidden = true; });
  assert.ok(projectPlans(hidden).at(-1).events.find(e => e.type === 'king-fall').hidden);
});

test('both piece sets use Chess.com move and capture samples by default', () => {
  for (const chesscom of [false, true]) {
    const p = createProject(parsePgn('1. e4 d5 2. exd5 *'), { chesscom });
    assert.equal(p.assets.find(a => a.id === 'pieces').source.id, chesscom ? 'chesscom-neo' : 'cburnett');
    assert.equal(p.assets.find(a => a.id === 'sound').source.id, 'chesscom');
    assert.deepEqual(projectSounds(p).map(c => [c.kind, c.durationMs]), [['move', 200], ['move', 200], ['capture', 400]]);
    assert.deepEqual(parseProject(serializeProject(p)), p);
  }
});

test('legacy defaults upgrade once without overriding custom sounds, timing or trims', () => {
  const p = createProject(parsePgn('1. e4 d5 2. exd5 *'));
  p.assets.find(a => a.id === 'sound').source.id = 'synth';
  for (const clip of p.clips) if (clip.effect === 'sound') clip.durationMs = 130;
  p.edits.clips['sound:2'] = { startMs: 1100, durationMs: 90 };
  assignPieceAsset(p.edits, ['wp'], 'move', { id: 'custom:pawn', kind: 'audio',
    source: { kind: 'embedded', name: 'pawn.wav', data: 'data:audio/wav;base64,AAAA', durationMs: 250 } });
  const migrated = parseProject(JSON.stringify(p));
  assert.equal(migrated.assets.find(a => a.id === 'sound').source.id, 'chesscom');
  assert.deepEqual(migrated.edits, p.edits);
  const [first, second, third] = projectSounds(migrated);
  assert.equal(first.assetId, 'custom:pawn');
  assert.equal(first.durationMs, 250);
  assert.deepEqual(second, { kind: 'move', at: 1100, durationMs: 90 });
  assert.equal(third.durationMs, 400);
  assert.deepEqual(parseProject(serializeProject(migrated)), migrated);
  assignPieceAsset(migrated.edits, ['wp'], 'move', null);
  assert.equal(projectSounds(parseProject(serializeProject(migrated)))[0].durationMs, 200);
});

test('legacy directors migrate before missing sounds are restored, exactly once', () => {
  for (const schema of [1, 2, 3, 4]) for (const id of ['classic', 'focus', 'lively']) {
    const p = createProject(game);
    p.schemaVersion = schema;
    p.director = { id, version: schema === 1 ? 1 : 2 };
    p.edits.composition = { x: 12, y: 0, scale: 1, rotation: 0, coordinates: true, background: '#111715' };
    p.edits.trackStates = { 'audio:sfx': { locked: true } };
    if (schema < 4) {
      p.objects = p.objects.filter(o => o.kind !== 'audio');
      p.clips = p.clips.filter(c => c.effect !== 'sound');
    }
    if (schema === 1 && id !== 'classic') {
      assert.throws(() => parseProject(JSON.stringify(p)), /预设/);
      continue;
    }
    const migrated = parseProject(JSON.stringify(p));
    assert.equal(migrated.schemaVersion, 4);
    assert.deepEqual(migrated.director, { id: 'classic', version: 2 });
    assert.deepEqual(migrated.edits, p.edits);
    assert.deepEqual(projectSounds(migrated), projectSounds(createProject(game)));
    assert.deepEqual(parseProject(serializeProject(migrated)), migrated);
  }
});

test('legacy migrations preserve existing locked sound positions and reject unknown directors', () => {
  const p = createProject(game);
  p.schemaVersion = 3;
  p.director.id = 'lively';
  p.edits.trackStates = { 'audio:sfx': { locked: true } };
  p.clips.find(c => c.id === 'sound:1').startMs = 123;
  assert.equal(projectSounds(parseProject(JSON.stringify(p)))[0].at, 123);
  p.director.id = 'unknown';
  assert.throws(() => parseProject(JSON.stringify(p)), /预设/);
});

test('deleted copies from older projects cannot extend a segment or override a manual duration', () => {
  const p = createProject(parsePgn('1. e4! e5 *'));
  const nag = p.clips.find(c => c.effect === 'nag');
  const segment = p.segments[0];
  p.edits.copies.push({ id: 'copy:old', sourceId: nag.id, startMs: 3400, durationMs: 320 });
  p.edits.clips['copy:old'] = { hidden: true };
  const reopened = parseProject(serializeProject(p));
  assert.equal(editedProject(reopened).segments[0].durationMs, segment.durationMs);
  const timed = applyEdit(reopened, e => { e.segments[segment.id] = { durationMs: 1500 }; });
  assert.equal(editedProject(timed).segments[0].durationMs, 1500);
});

test('follow camera orders the effective motion starts, resolves ties and survives reload', () => {
  const p = createProject(game);
  p.edits.camera = { keys: [], shakes: [], follow: { enabled: true, moves: {} } };
  p.edits.beats = [800, 1100];
  const aligned = { ...p, edits: alignMovesToBeats(editedProject(p)) };
  const first = p.clips.find(c => c.effect === 'move').id;
  const retime = startMs => {
    const next = structuredClone(aligned);
    next.edits.clips[first] = { startMs };
    return resolveCamera(parseProject(serializeProject(next)));
  };
  const delayed = retime(1000);
  assert.deepEqual(delayed.steps.map(s => s.ply), [2, 1]);
  assert.deepEqual(delayed.camera.keys.map(k => k.time), [0, 640, 1140, 1240, 1740]);
  assert.equal(cameraPose(delayed.camera, 1140).scale, 1.8);
  assert.equal(cameraPose(delayed.camera, 1140).y, -.5);
  assert.equal(cameraPose(delayed.camera, 1740).y, .5);
  const tied = retime(400);
  assert.deepEqual(tied.camera.keys.map(k => k.time), [0, 640, 1140]);
  assert.equal(cameraPose(tied.camera, 1140).y, -.5);
  assert.deepEqual(resolveCamera(aligned).camera.keys.map(k => k.time), [0, 340, 640, 1140]);
});

test('locked assets remain protected through indirect and shared media changes', () => {
  const p = createProject(game);
  const png = { id: 'custom:piece', kind: 'image', source: { kind: 'embedded', name: 'icon.png', data: 'data:image/png;base64,iVBORw0KGgo=' } };
  assignPieceAsset(p.edits, ['wp'], 'icon', png);
  assignBoardStyle(p.edits, 'dark', { texture: png });
  const overlay = newOverlay(0, png.id);
  p.edits.overlays = [overlay];
  const attempt = (lock, change) => {
    const before = structuredClone(p);
    if (lock === 'overlay') before.edits.overlays[0].locked = true;
    else before.edits.trackStates = { [lock]: { locked: true } };
    const after = structuredClone(before);
    change(after.edits);
    validateTrackChanges(before, after);
  };
  const replace = edits => { edits.assets[0].source.data += 'AAAA'; };
  for (const lock of ['piece:w:p:e2', 'group:w', 'board', 'overlay'])
    assert.throws(() => attempt(lock, replace), /锁定/);
  assert.doesNotThrow(() => attempt('group:b', replace));
  const audio = { id: 'custom:move', kind: 'audio', source: { kind: 'embedded', name: 'a.wav', durationMs: 800, data: 'data:audio/wav;base64,AAAA' } };
  for (const lock of ['audio:sfx', 'audio:sfx/effect/sound', 'group:audio'])
    assert.throws(() => attempt(lock, e => assignPieceAsset(e, ['wp'], 'move', audio)), /锁定/);
  assert.doesNotThrow(() => attempt('music', e => assignPieceAsset(e, ['wp'], 'move', audio)));
});

test('preview is unbounded but only videos up to 10 minutes can be encoded', () => {
  const p = createProject(game);
  const schedule = speed => videoSchedule(game.moves, null, { ...p.output, speed }, null, [], 600001);
  assert.equal(schedule(1).duration, 600001);
  assert.match(exportDurationError(schedule(1).duration), /10 分钟/);
  assert.equal(exportDurationError(600000), '');
  assert.equal(exportDurationError(schedule(2).duration), '');
});

test('frame sampling uses the exact settled frame at the end, including fractional speeds', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    for (const speed of [.5, 1, 1.5, 2]) {
      const duration = 1571 / speed;
      assert.equal(previewFrameTime(duration, fps, duration), duration);
      assert.equal(previewFrameTime(duration + 5, fps, duration), duration);
      assert.equal(previewFrameTime(frameTime(7, fps), fps, duration), frameTime(7, fps));
      const between = frameTime(7.5, fps);
      assert.equal(previewFrameTime(between, fps, duration), frameTime(7, fps));
      assert.equal(livePreviewTime(between, true, fps, duration), between);
      assert.equal(livePreviewTime(between, false, fps, duration), frameTime(7, fps));
      assert.equal(livePreviewTime(duration + 5, true, fps, duration), duration);
      assert.equal(livePreviewTime(-1, true, fps, duration), 0);
    }
  }
});

test('non-media edits and undo share assets while replacements validate an isolated draft', () => {
  const p = createProject(game);
  const audio = { id: 'custom:move', kind: 'audio', source: { kind: 'embedded', name: 'a.wav', durationMs: 1000, data: 'data:audio/wav;base64,AAAA' } };
  assignPieceAsset(p.edits, ['wp'], 'move', audio);
  const changed = applyEdit(p, e => { e.beats = [500]; });
  assert.equal(changed.edits.assets, p.edits.assets);
  assert.equal(p.edits.beats, undefined);
  const history = createHistory();
  history.push(p, changed);
  assert.equal(history.undo(changed).edits.assets, p.edits.assets);
  assert.throws(() => applyEdit(changed, e => { e.assets[0].source.data = 'data:audio/wav;base64,????'; }), /素材/);
  assert.equal(p.edits.assets[0].source.data, 'data:audio/wav;base64,AAAA');
  const replaced = applyEdit(changed, e => { e.assets[0].source.name = 'b.wav'; });
  assert.notEqual(replaced.edits.assets, p.edits.assets);
  assert.equal(changed.edits.assets[0].source.name, 'a.wav');
});

test('comments may touch the moves around them, be empty or contain any text', () => {
  for (const text of ['1. e4 {x}e5 2. Nf3 {ok}1-0', '1. e4{x}e5{}2. Nf3{}1-0', '1. e4 {a}{b} e5 2. Nf3;end\n1-0', '1. e4! {50% [%clk 0:01:00]}e5 (1... c5 {x}2. Nf3)2. Nf3 1-0']) {
    const game = parsePgn('[Event "a {b} ; c"]\n[White "W"]\n\n' + text);
    assert.deepEqual(game.moves.map(m => m.san), ['e4', 'e5', 'Nf3'], text);
    assert.equal(game.headers.Event, 'a {b} ; c');
    assert.equal(game.headers.Result, '1-0');
    assert.ok(game.pgn.endsWith(text));
  }
  assert.throws(() => parsePgn('1. e4 {never closed e5 *'));
});

test('brackets, braces and quotes inside comments and tag values never hide a move', () => {
  const moves = pgn => parsePgn(pgn).moves.map(m => m.san + (m.nags.length ? '$' + m.nags : '')).join(' ');
  for (const pgn of [
    '1. e4 { see [diagram } e5 2. Nf3 {[%clk 0:01:00]} Nc6 $1 *',
    '1. e4 {[ } e5 {] } 2. Nf3 Nc6 $1 *',
    '1. e4 { "quote [ } e5 2. Nf3 { ] end" } Nc6 {[%eval 0.2]} $1 *',
    '1. e4 ; an open [ here\n e5 2. Nf3 Nc6 $1 {[%cal Ge2e4]} *',
    '1. e4 {a; b} e5 (1... c5 {[ }) 2. Nf3 {]} Nc6 $1 *',
    '[Event "Open {A; [1]"]\n[Site "a \\"b\\" }"]\n\n1. e4 {[%clk 0:01:00]} e5 2. Nf3 Nc6 $1 *',
  ]) assert.equal(moves(pgn), 'e4 e5 Nf3 Nc6$1', pgn);
});
