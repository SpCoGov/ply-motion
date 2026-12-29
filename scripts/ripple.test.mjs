import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annotationTrack } from '../web/lib/annotation-track.ts';
import { solidPaint } from '../web/lib/annotations.ts';
import { alignMovesToBeats, resolveCamera } from '../web/lib/camera-beats.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { applyEdit, createHistory, editedProject } from '../web/lib/editing.ts';
import { parsePgn } from '../web/lib/game.ts';
import { locateTime, timeMap } from '../web/lib/playback.ts';
import { createProject, parseProject, projectPlans, projectSounds, projectTimeMap, regenerateProject, serializeProject } from '../web/lib/project.ts';
import { prepareRipple } from '../web/lib/ripple.ts';
import { pcmWave, videoSchedule } from '../web/lib/video.ts';
import { editor, load, menu, save, verifyExportFrame, seekMs, playheadMs } from './editor-fixture.mjs';

const game = () => parsePgn('1. e4 e5 2. Nc3 Nc6 3. Nf3 Nf6 *');
function setPause(p, index, duration) {
  const ripple = prepareRipple(p, index);
  return applyEdit(p, edits => ripple.apply(edits, duration));
}
const starts = p => projectTimeMap(p).ranges.map(r => r.start);
const sounds = p => projectSounds(p).filter(c => c.kind !== 'music').map(c => c.at);
const later = (times, cut, ms) => times.map((t, i) => i < cut ? t : t + ms);

test('ripple moves the suffix once, including the first move, and remains relative to later edits', () => {
  const p = createProject(game()), history = createHistory();
  const next = setPause(p, 3, 500);
  assert.deepEqual(starts(next), later(starts(p), 3, 500));
  assert.deepEqual(sounds(next), later(sounds(p), 3, 500));
  assert.equal(locateTime(projectTimeMap(next), starts(p)[3] + 250).index, 2);
  assert.deepEqual(editedProject(next).segments.map(s => s.durationMs), p.segments.map(s => s.durationMs));
  assert.deepEqual(projectPlans(next).map(plan => plan.events), projectPlans(p).map(plan => plan.events));
  assert.deepEqual(timeMap(projectPlans(next)).ranges, projectTimeMap(next).ranges);
  const schedule = videoSchedule(game().moves, null, { ...p.output, speed: 2 }, projectPlans(next), projectSounds(next));
  assert.deepEqual(schedule.clips.map(c => c.start * 2), starts(next));
  assert.deepEqual(schedule.sounds.map(c => c.at * 2), sounds(next));
  assert.deepEqual(parseProject(serializeProject(next)), next);
  history.push(p, next);
  assert.deepEqual(history.undo(next), p);
  assert.deepEqual(history.redo(p), next);
  assert.deepEqual(setPause(next, 3, 0), p);
  const intro = setPause(next, 0, 750);
  assert.deepEqual(starts(intro), later(starts(next), 0, 750));
  assert.deepEqual(sounds(intro), later(sounds(next), 0, 750));
  assert.deepEqual(sounds(regenerateProject(intro)), sounds(intro));
  const shorter = setPause(intro, 3, 125);
  assert.deepEqual(starts(shorter), later(starts(intro), 3, -375));
  const extended = applyEdit(shorter, e => { e.segments[p.segments[1].id] = { durationMs: p.segments[1].durationMs + 50 }; });
  assert.deepEqual(starts(extended), later(starts(shorter), 2, 50));
});

test('absolute and local annotations, camera, animation keys, copies and manual cues follow the cut; beats and music stay put', () => {
  const p = createProject(game()), cut = timeMap(p.segments).ranges[2].start, id = p.segments[2].id;
  const mark = { square: 'e4', shape: 'ring', paint: solidPaint('#ff2100') };
  p.edits.annotations = { [id]: { marks: [
    { ...mark, id: 'custom:local', startMs: 120, durationMs: 200 },
    { ...mark, id: 'custom:global', span: { mode: 'time', timelineStartMs: cut + 275, durationMs: 700 } },
  ], nag: 'good', nagSpan: { mode: 'time', timelineStartMs: cut + 50, durationMs: 800 } } };
  p.edits.overlays = [newOverlay(0), newOverlay(cut + 25)];
  p.edits.camera = { keys: [{ time: cut, x: 0, y: 0, scale: 1, rotation: 0, easing: 'linear' }],
    shakes: [{ id: 'shake', startMs: cut + 500, strength: .1, durationMs: 150 }], follow: { enabled: true, moves: {} } };
  p.edits.objects.board = { tracks: { x: [50, cut].map(time => ({ time, value: 1, easing: 'linear' })) } };
  p.edits.copies = [{ id: 'copy:test', sourceId: 'sound:1', startMs: cut + 400, durationMs: 100 }];
  p.edits.clips['sound:4'] = { startMs: 1999 };
  p.edits.assets = [{ id: 'custom:tune', kind: 'audio', source: { kind: 'embedded', name: 'music.wav', durationMs: 1000,
    data: 'data:audio/wav;base64,' + Buffer.from(pcmWave(new Float32Array(48000))).toString('base64') } }];
  p.edits.music = { assetId: 'custom:tune', startMs: cut + 100, durationMs: 1000, offsetMs: 0, volume: .6 };
  p.edits.beats = [cut, cut + 100, cut + 300];
  p.edits.workArea = { inMs: cut, outMs: cut + 5000 };
  p.edits.trackStates = { music: { locked: true }, beats: { locked: true } };
  const q = setPause(p, 2, 500);
  for (const key of ['music', 'beats', 'workArea']) assert.deepEqual(q.edits[key], p.edits[key]);
  assert.deepEqual(sounds(q), later(sounds(p), 2, 500));
  assert.equal(q.edits.camera.keys[0].time, cut + 500);
  assert.equal(q.edits.camera.shakes[0].startMs, cut + 1000);
  assert.equal(resolveCamera(q).steps[2].startMs, resolveCamera(p).steps[2].startMs + 500);
  assert.deepEqual(q.edits.objects.board.tracks.x.map(k => k.time), [50, cut + 500]);
  const bars = project => annotationTrack(project, projectTimeMap(project)).bars;
  const before = bars(p), after = bars(q);
  assert.equal(before.length, 5);
  for (const bar of before) assert.equal(after.find(b => b.key === bar.key).start, bar.start + (bar.start >= cut ? 500 : 0));
  assert.deepEqual(parseProject(serializeProject(q)), q);
  assert.deepEqual(setPause(q, 2, 0), p);
});

test('beat-aligned overlaps, natural gaps, re-alignment and manual sound offsets are stable', () => {
  const base = createProject(game());
  base.edits.beats = [700, 950, 1200, 2800, 3050, 3300, 3550, 3800];
  base.edits.clips['sound:3'] = { startMs: 1234 };
  const p = { ...base, edits: alignMovesToBeats(base) };
  const after = setPause(p, 1, 125);
  assert.deepEqual(starts(after), later(starts(p), 1, 125));
  assert.deepEqual(sounds(after), later(sounds(p), 1, 125));
  assert.equal(prepareRipple(after, 1).pause, 125);
  assert.deepEqual(setPause(after, 1, 0), p);
  const gap = prepareRipple(after, 3).pause;
  assert.ok(gap > 0);
  const q = setPause(after, 3, 0);
  assert.deepEqual(starts(q), later(starts(after), 3, -gap));
  assert.deepEqual(sounds(q), later(sounds(after), 3, -gap));
  assert.deepEqual(q.edits.beats, p.edits.beats);
  const realigned = { ...q, edits: alignMovesToBeats(q) };
  assert.deepEqual(starts(realigned), starts(p));
  assert.equal(realigned.edits.movePauses, undefined);
  assert.equal(sounds(realigned)[2], 1359);
});

test('a ripple respects locks, invalid times and the project time limit', () => {
  const p = createProject(game());
  for (const track of ['segments', 'audio:sfx', p.segments[3].objectId]) {
    const locked = { ...p, edits: { ...p.edits, trackStates: { [track]: { locked: true } } } };
    assert.throws(() => setPause(locked, 2, 300), /锁定/);
  }
  for (const value of [-1, NaN, Infinity, 120000000]) assert.throws(() => setPause(p, 1, value));
  for (const movePauses of [null, [], { missing: 30 }, { [p.segments[0].id]: -10 }, { [p.segments[0].id]: 120000000 }])
    assert.throws(() => parseProject(JSON.stringify({ ...p, edits: { ...p.edits, movePauses } })));
});

async function drag(page, block, pixels, escape = false) {
  const { x, y, width, height } = await block.boundingBox();
  const from = x + width / 2, row = y + height / 2;
  await page.mouse.move(from, row);
  await page.mouse.down();
  await page.mouse.move(from + pixels, row, { steps: 7 });
  await page.locator('.segment-pause-hint').waitFor();
  if (escape) await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.segment-pause-hint').waitFor({ state: 'hidden' });
}

test('dragging a purple block snaps the landing to a beat, cancels, undoes in one step and closes the gap', async t => {
  const page = await editor(t), p = createProject(game());
  const delay = 512.375;
  p.edits.beats = [sounds(p)[3] + delay];
  await load(page, p);
  await page.getByRole('button', { name: '适应时间线', exact: true }).click();
  const block = page.locator('.timeline-segment').nth(3);
  const scale = (await block.boundingBox()).width / p.segments[3].durationMs;
  await drag(page, block, Math.round(scale * delay));
  const saved = await save(page);
  assert.deepEqual(starts(saved), later(starts(p), 3, delay));
  assert.deepEqual(sounds(saved), later(sounds(p), 3, delay));
  assert.deepEqual(saved.edits.beats, p.edits.beats);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await save(page), p);
  await page.keyboard.press('Control+y');
  await drag(page, block, 45, true);
  assert.deepEqual(await save(page), saved);
  await page.keyboard.down('Alt');
  await drag(page, block, 57);
  await page.keyboard.up('Alt');
  const changed = await save(page);
  assert.ok(Math.abs(starts(changed)[3] - starts(saved)[3] - 57 / scale) < 1);
  await drag(page, block, -205);
  assert.deepEqual(starts(await save(page)), starts(p));
  assert.equal(await page.locator('.segment-gap').count(), 0);
  await block.click();
  assert.equal(await playheadMs(page), starts(p)[3]);
});

test('only the timeline offers pause controls, with exact frames, presets and saved removal', async t => {
  const page = await editor(t), p = createProject(game());
  p.output.fps = 30;
  await load(page, p);
  const block = page.locator('.timeline-segment').nth(1);
  const edit = page.getByRole('menuitem', { name: '设置停顿时间…' });
  await page.locator('#moves [data-ply="2"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '定位到此手' }).waitFor();
  assert.equal(await edit.count(), 0);
  await page.keyboard.press('Escape');
  await block.click({ button: 'right' });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: '设置停顿时间' });
  await dialog.getByLabel('停顿单位').selectOption('frames');
  await dialog.getByLabel('停顿时间', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: '应用' }).click();
  const q = await save(page);
  assert.ok(Math.abs(starts(q)[1] - starts(p)[1] - 1000 / 3) < 1e-7);
  await load(page, q, 'with-pause.plymotion');
  const gap = page.locator('.segment-gap');
  await gap.click();
  await dialog.getByRole('button', { name: '1 秒', exact: true }).click();
  await dialog.getByRole('button', { name: '应用' }).click();
  assert.deepEqual(starts(await save(page)), later(starts(p), 1, 1000));
  await gap.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移除停顿' }).click();
  assert.deepEqual(starts(await save(page)), starts(p));
  await page.getByRole('button', { name: '锁定 走法分段', exact: true }).click();
  await block.click({ button: 'right' });
  assert.ok(await edit.isDisabled());
});

test('a pause holds the previous position across preview and export', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 e5 *'));
  Object.assign(p.output, { width: 256, height: 256, fps: 30, showNames: false, showMove: false, sound: false });
  await load(page, setPause(p, 1, 1000));
  await menu(page, '面板', '镜头预览');
  const at = async ms => {
    await seekMs(page, ms);
    await page.waitForFunction(t => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === t, ms);
    return page.locator('.camera-preview-frame canvas').evaluate(c => c.toDataURL());
  };
  const settled = await at(800), held = await at(1000);
  assert.equal(held, settled);
  assert.equal(await page.locator('#positionCount').textContent(), '1 / 2');
  await verifyExportFrame(page, 30, held);
});
