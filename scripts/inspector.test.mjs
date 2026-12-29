import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { cameraPose } from '../web/lib/camera-beats.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject } from '../web/lib/project.ts';
import { editor, load, menu, save, seekMs } from './editor-fixture.mjs';

const example = () => createProject(parsePgn('1. e4! e5? 2. Nf3! Nc6? 3. Bb5! a6 *'));
const panel = page => page.locator('.inspector:visible');
const field = (page, name) => panel(page).getByLabel(name, { exact: true });
async function setNumber(page, name, value) {
  const input = field(page, name);
  await input.focus();
  await input.fill(String(value));
  await input.press('Enter');
}

test('camera, annotations, board, pieces and moves follow the selection in one Properties tab', async t => {
  const page = await editor(t);
  await load(page, example());
  for (const name of ['棋盘标注', '镜头']) assert.equal(await page.getByRole('tab', { name, exact: true }).count(), 0);
  await menu(page, '窗口', '属性');
  await panel(page).getByRole('button', { name: '输出设置' }).waitFor();
  await page.locator('[data-track-id="camera"] .track-label').click();
  await field(page, '镜头 x').waitFor();
  assert.equal(await page.locator('.camera-keyframe-lane:visible').count(), 0);
  await panel(page).locator('.time-toggle').click();
  assert.equal(await page.locator('.camera-keyframe-lane:visible').count(), 4);
  await page.locator('#board [data-sq=a3]').click();
  await field(page, '显示棋盘坐标').waitFor();
  const piece = sq => page.locator('#board [data-sq=' + sq + '] .pc');
  await piece('e2').click();
  assert.equal(await panel(page).getAttribute('data-object-id'), 'piece:w:p:e2');
  assert.equal(await panel(page).locator('.property-key-lane:visible').count(), 0);
  assert.ok(await panel(page).locator('.keyframe-navigation').first().isVisible());
  await piece('d2').click({ modifiers: ['Control'] });
  assert.match(await panel(page).innerText(), /已选 2 项/);
  await setNumber(page, '透明度', .65);
  const saved = await save(page);
  for (const square of ['e2', 'd2']) assert.equal(saved.edits.objects['piece:w:p:' + square].visual.opacity, .65);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.objects, {});
  await page.locator('.timeline-segment').first().click();
  await field(page, '走子前停顿').waitFor();
  await page.locator('.timeline-segment').nth(2).click({ modifiers: ['Shift'] });
  assert.match(await panel(page).innerText(), /已选 3 项/);
  assert.equal(await field(page, '走子前停顿').count(), 0);
  await field(page, 'NAG 图标').uncheck();
  assert.equal(Object.keys((await save(page)).edits.effectSwitches).length, 3);
  await page.keyboard.press('Control+z');
  const badges = page.locator('.annotation-bar[data-kind=nag]');
  await badges.first().click();
  await field(page, '标注走法').waitFor();
  await badges.nth(1).click({ modifiers: ['Control'] });
  assert.equal(await field(page, '起点').getAttribute('placeholder'), '—');
  await setNumber(page, 'NAG 大小', 120);
  const annotated = await save(page);
  for (const s of annotated.segments.slice(0, 2)) assert.equal(annotated.edits.annotations[s.id].nagSize, 1.2);
  await page.keyboard.press('Control+z');
  await setNumber(page, '时长', .325);
  const after = await save(page);
  for (const s of after.segments.slice(0, 2)) assert.equal(after.edits.annotations[s.id].nagSpan.durationMs, 325);
  await page.keyboard.press('Control+z');
  assert.equal((await save(page)).edits.annotations, undefined);
});

test('a new camera shake is revealed, can move and trim either edge, and supports cancel, undo, locks and Delete', async t => {
  const page = await editor(t), p = example();
  await load(page, p);
  await menu(page, '画面', '镜头');
  await seekMs(page, 500);
  await page.locator('#camera-settings summary').filter({ hasText: '镜头震动' }).click();
  await page.getByRole('button', { name: '添加镜头震动', exact: true }).click();
  const clip = page.locator('.shake-marker');
  await clip.waitFor();
  const box = await clip.boundingBox(), view = await page.locator('.timeline-scroll').boundingBox();
  assert.ok(box.y >= view.y && box.y + box.height <= view.y + view.height);
  assert.equal(await field(page, '震动频率').inputValue(), '12');
  await setNumber(page, '震动频率', 18);
  const read = async () => (await save(page)).edits.camera.shakes[0];
  const start = await read();
  assert.deepEqual([start.startMs, start.durationMs, start.frequencyHz], [500, 350, 18]);
  const drag = async (edge, dx, cancel = false) => {
    const b = await (edge ? clip.locator('[data-edge=' + edge + ']') : clip).boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 5 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Alt');
    return read();
  };
  const moved = await drag(null, 63);
  assert.ok(moved.startMs > start.startMs);
  assert.equal(moved.durationMs, start.durationMs);
  assert.deepEqual(await drag('right', 30, true), moved);
  const head = await drag('left', 15);
  assert.ok(head.startMs > moved.startMs && head.durationMs < moved.durationMs);
  assert.ok(Math.abs(head.startMs + head.durationMs - moved.startMs - moved.durationMs) < .001);
  const tail = await drag('right', 30);
  assert.equal(tail.startMs, head.startMs);
  assert.ok(tail.durationMs > head.durationMs);
  assert.equal(tail.id, start.id);
  assert.equal(tail.frequencyHz, 18);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await read(), head);
  await page.keyboard.press('Control+y');
  assert.deepEqual(await read(), tail);
  await clip.press('Delete');
  assert.equal(await clip.count(), 0);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await read(), tail);
  const saved = await save(page);
  saved.edits.trackStates = { camera: { locked: true } };
  await load(page, saved, 'locked.plymotion');
  await clip.click();
  assert.ok(await field(page, '震动幅度').isDisabled());
  assert.deepEqual(await drag('left', 12), tail);
  await clip.press('Delete');
  assert.deepEqual(await read(), tail);
});

test('overlapping shakes remain selectable, with a shared editable value and no change to camera keys', async t => {
  const page = await editor(t), p = example();
  p.edits.camera = { keys: [{ time: 0, x: 1, y: 0, rotation: 0, scale: 1, easing: 'linear' }], shakes: [
    { id: 'first', startMs: 100, durationMs: 600, strength: .15 },
    { id: 'second', startMs: 200, durationMs: 350, strength: .3 },
  ] };
  await load(page, p);
  const clips = page.locator('.shake-marker');
  await clips.first().click();
  await clips.last().click({ modifiers: ['Control'] });
  assert.equal(await field(page, '震动幅度').getAttribute('placeholder'), '—');
  await setNumber(page, '震动幅度', .2);
  const { camera } = (await save(page)).edits;
  assert.deepEqual(camera.shakes.map(s => s.strength), [.2, .2]);
  assert.deepEqual(camera.keys, p.edits.camera.keys);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.camera, p.edits.camera);
});

test('legacy shakes default to 12 Hz, and frequency is validated and affects sampled camera motion', () => {
  const p = example();
  const shake = { id: 'a', startMs: 20, durationMs: 700, strength: .2 };
  p.edits.camera = { keys: [], shakes: [shake] };
  const sample = () => cameraPose(parseProject(JSON.stringify(p)).edits.camera, 270);
  const legacy = sample();
  shake.frequencyHz = 12;
  assert.deepEqual(sample(), legacy);
  shake.frequencyHz = 7;
  assert.notDeepEqual(sample(), legacy);
  for (const value of [0, -1, 61, 'bad']) {
    shake.frequencyHz = value;
    assert.throws(sample);
  }
});

test('multi-selecting text shares style and transform controls, protects locks and never replaces text', async t => {
  const page = await editor(t), p = example();
  p.edits.overlays = [{ ...newOverlay(0), text: 'A', durationMs: 1200 }, { ...newOverlay(1300), text: 'B', fontSize: 32, durationMs: 1200 }];
  await load(page, p);
  const clips = page.locator('.annotation-bar[data-overlay=text]');
  const both = async () => {
    await clips.first().click();
    await clips.last().click({ modifiers: ['Control'] });
  };
  await both();
  assert.equal(await field(page, '文字字号').getAttribute('placeholder'), '—');
  assert.equal(await panel(page).locator('textarea').count(), 0);
  await setNumber(page, '文字字号', 48);
  await setNumber(page, '透明度', .4);
  const { edits } = await save(page);
  assert.deepEqual(edits.overlays.map(o => [o.text, o.fontSize, o.opacity]), [['A', 48, .4], ['B', 48, .4]]);
  assert.ok(await panel(page).evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.overlays, p.edits.overlays);
  p.edits.overlays[1].locked = true;
  await load(page, p, 'locked-text.plymotion');
  await both();
  assert.ok(await field(page, '文字字号').isDisabled());
});
