import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectSounds, serializeProject } from '../web/lib/project.ts';
import { alignMovesToBeats, resolveCamera, cameraPose } from '../web/lib/camera-beats.ts';
import { applyEdit, validateTrackChanges, editedProject, createHistory } from '../web/lib/editing.ts';
import { assignPieceAsset, assignBoardStyle } from '../web/lib/assets.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { previewFrameTime, frameTime } from '../web/lib/playback.ts';
import { videoSchedule } from '../web/lib/video.ts';
import { exportDurationError } from '../web/lib/video-settings.ts';

const game = parsePgn('1. e4 e5 *');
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
      assert.equal(previewFrameTime(frameTime(7.5, fps), fps, duration), frameTime(7, fps));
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
