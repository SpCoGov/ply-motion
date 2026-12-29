import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { parsePgn } from '../web/lib/game.ts';
import { parseProject, createProject } from '../web/lib/project.ts';
import { editor, load, menu, openPreview, save, verifyExportFrame, seekMs } from './editor-fixture.mjs';

const properties = ['位置', '缩放', '旋转', '透明度'];
const project = () => {
  const p = createProject(parsePgn('1. e4 d5 2. exd5 *'));
  Object.assign(p.output, { width: 640, height: 360, fps: 30, sound: false });
  p.edits.overlays = [{ ...newOverlay(0), id: 'caption', text: '中路突破', y: 410, durationMs: 4000 }];
  return p;
};
const field = (page, name) => page.getByLabel(name, { exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const diamonds = page => page.locator('.overlay-inspector .keyframe-navigation [aria-pressed=true]');
const lane = (page, name) => field(page, name + '关键帧时间轴').locator('button');
const go = (page, ms) => seekMs(page, ms);
const select = async (page, id = 'caption') => {
  await page.locator('[data-annotation-key="overlay/' + id + '"]').click();
  await page.locator('.overlay-inspector[data-overlay-id="' + id + '"]').waitFor();
};
const set = async (page, key, value) => {
  const input = field(page, key);
  await input.click();
  await input.fill(String(value));
  await input.press('Enter');
};
const center = async el => {
  const { x, y, width, height } = await el.boundingBox();
  return { x: x + width / 2, y: y + height / 2 };
};
async function drag(page, start, dx, dy) {
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 5 });
  await page.mouse.up();
}

test('text keys follow the playhead, move with the clip, support easing and keep preview and export identical', async t => {
  const page = await editor(t);
  await load(page, project());
  await select(page);
  assert.equal(await diamonds(page).count(), 0);
  for (const prop of properties) await button(page, '添加' + prop + '关键帧').click();
  assert.equal(await diamonds(page).count(), 4);
  await go(page, 1000);
  assert.equal(await diamonds(page).count(), 0);
  for (const [key, value] of [['横坐标', 700], ['纵坐标', 550], ['缩放', 1.5], ['旋转', 30], ['透明度', .5]]) {
    await set(page, '叠加' + key, value);
  }
  assert.equal(await diamonds(page).count(), 4);
  await button(page, '添加位置关键帧').click();
  for (const prop of properties) assert.equal(await lane(page, prop).count(), 2);
  await go(page, 999);
  assert.equal(await diamonds(page).count(), 0);
  await go(page, 500);
  const values = () => page.locator('.overlay-inspector .property-numbers input').evaluateAll(fields => fields.map(i => +i.value));
  assert.deepEqual(await values(), [600, 480, 1.25, 15, .75]);
  await button(page, '旋转下一个关键帧').click();
  assert.equal(await diamonds(page).count(), 4);
  await button(page, '旋转上一个关键帧').click();
  await button(page, '展开旋转曲线').click();
  await field(page, '旋转插值').selectOption('hold');
  await go(page, 500);
  assert.equal(+await field(page, '叠加旋转').inputValue(), 0);
  await field(page, '旋转插值').selectOption('bezier');
  await field(page, '旋转离开手柄').press('ArrowRight');
  const drift = await page.locator('.property-graph').evaluate(graph => {
    const marker = graph.querySelector('.property-point').getBoundingClientRect();
    const line = graph.querySelector('polyline');
    const start = line.points.getItem(0).matrixTransform(line.getScreenCTM());
    return Math.hypot(marker.x + marker.width / 2 - start.x, marker.y + marker.height / 2 - start.y);
  });
  assert.ok(drift < 1, 'marker offset ' + drift);
  const p = parseProject(JSON.stringify(await save(page)));
  const { tracks } = p.edits.overlays[0];
  assert.deepEqual(tracks.x.map(k => k.time), [0, .25]);
  assert.deepEqual(tracks.y.map(k => k.time), [0, .25]);
  assert.equal(tracks.rotation[0].easing[0], .27);
  await load(page, p, 'animated.plymotion');
  await select(page);
  await button(page, '展开旋转曲线').click();
  const markers = page.locator('.overlay-inspector .property-point svg');
  for (const width of [1350, 2720]) {
    await page.setViewportSize({ width, height: 1050 });
    assert.equal(await markers.count(), 10);
    const sizes = await markers.evaluateAll(nodes => nodes.map(el => {
      const r = el.getBoundingClientRect();
      return [r.width, r.height];
    }));
    assert.ok(sizes.every(([w, h]) => w === 12 && h === 12), JSON.stringify(sizes));
  }
  await page.setViewportSize({ width: 1550, height: 1010 });
  await set(page, '叠加起点', 200);
  await set(page, '叠加时长', 2400);
  assert.deepEqual(await lane(page, '位置').evaluateAll(list => list.map(el => +el.dataset.time)), [200, 800]);
  await go(page, 0);
  assert.equal(await diamonds(page).count(), 0);
  assert.ok(await button(page, '添加位置关键帧').isDisabled());
  await go(page, 500);
  await menu(page, '面板', '镜头预览');
  const camera = page.locator('.camera-preview-frame canvas[data-time-ms="500"]');
  await camera.waitFor();
  await verifyExportFrame(page, 15, await camera.evaluate(c => c.toDataURL()));
});

test('auto-key from board image transforms preserves the source and edits only changed channels', async t => {
  const page = await editor(t), p = project();
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 200; c.height = 100;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2277dd'; ctx.fillRect(0, 0, c.width, c.height);
    return c.toDataURL();
  });
  p.edits.assets = [{ id: 'custom:logo', kind: 'image', source: { kind: 'embedded', name: 'logo.png', data } }];
  p.edits.overlays = [{ ...newOverlay(0, 'custom:logo'), id: 'photo', x: 450, y: 400, width: 180, durationMs: 4000 }];
  await load(page, p);
  await select(page, 'photo');
  const outline = page.locator('.board-viewport .preview-selection:visible');
  const handle = key => outline.locator('[data-handle="' + key + '"]');
  await outline.waitFor();
  await field(page, '自动关键帧').check();
  const start = await center(outline);
  await drag(page, start, 15, -6);
  assert.equal(await diamonds(page).count(), 1);
  assert.equal(await lane(page, '位置').count(), 1);
  for (const prop of properties.slice(1)) await button(page, '添加' + prop + '关键帧').click();
  await go(page, 1000);
  await outline.waitFor();
  // The corner grips sit 3 CSS pixels outside each edge. Scale the actual
  // image by 30%, keeping the opposite grip fixed throughout the gesture.
  const corner = await center(handle('se')), pin = await center(handle('nw')), image = await outline.boundingBox();
  await drag(page, corner, image.width * .3, image.height * .3);
  await outline.waitFor();
  const still = await center(handle('nw'));
  assert.ok(Math.hypot(still.x - pin.x, still.y - pin.y) < 1);
  const rotation = await center(handle('rotate')), mid = await center(outline);
  await page.keyboard.down('Shift');
  await drag(page, rotation, mid.x + 60 - rotation.x, mid.y - rotation.y);
  await page.keyboard.up('Shift');
  await set(page, '叠加透明度', .5);
  assert.equal(await diamonds(page).count(), 4);
  const saved = parseProject(JSON.stringify(await save(page))).edits.overlays[0];
  assert.equal(saved.width, 180);
  assert.equal(saved.assetId, 'custom:logo');
  for (const frames of Object.values(saved.tracks)) assert.deepEqual(frames.map(k => k.time), [0, .25]);
  assert.ok(Math.abs(saved.tracks.scale[1].value - 1.3) < .003);
  assert.equal(saved.tracks.rotation[1].value, 90);
  await go(page, 500);
  assert.equal(+await field(page, '叠加旋转').inputValue(), 45);
  assert.equal(+await field(page, '叠加透明度').inputValue(), .75);
  assert.equal(await page.locator('.board-overlay[data-overlay-id=photo]').evaluate(el => +el.style.opacity), .75);
  await page.locator('.inspector .time-toggle').click();
  const size = await field(page, '位置关键帧时间轴').boundingBox();
  const second = lane(page, '位置').last();
  await drag(page, await center(second), size.width * .92 / 4, 0);
  const moved = (await save(page)).edits.overlays[0].tracks;
  assert.deepEqual(moved.x.map(k => k.time), [0, .5]);
  assert.deepEqual(moved.y.map(k => k.time), [0, .5]);
  assert.deepEqual(moved.scale, saved.tracks.scale);
  await second.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除此关键帧' }).click();
  assert.equal(await lane(page, '位置').count(), 1);
  await page.keyboard.press('Control+z');
  assert.equal(await lane(page, '位置').count(), 2);
  await button(page, '锁定叠加元素').click();
  assert.ok(await button(page, '添加旋转关键帧').isDisabled());
  await go(page, 500);
  await menu(page, '面板', '镜头预览');
  const preview = page.locator('.camera-preview-frame canvas[data-time-ms="500"]');
  await preview.waitFor();
  await verifyExportFrame(page, 15, await preview.evaluate(c => c.toDataURL()));
});

test('moving a rotating caption between output frames cannot insert an unintended rotation key', async t => {
  const page = await editor(t), p = project(), o = p.edits.overlays[0];
  const rotation = [{ time: 0, value: 0, easing: 'linear' }, { time: 1, value: 40, easing: 'linear' }];
  Object.assign(o, { durationMs: 2000, fontSize: 60, tracks: { rotation } });
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  await select(page);
  await field(page, '自动关键帧').check();
  for (const time of [1000, 1500]) {
    const view = time === 1000 ? page : await openPreview(page);
    await go(page, time + 10);
    await view.bringToFront();
    await view.locator('.camera-preview-frame canvas[data-time-ms="' + time + '"]').waitFor();
    const outline = view.locator('.camera-preview-frame .preview-selection:visible');
    await outline.waitFor();
    await drag(view, await center(outline), 25, 15);
    await page.bringToFront();
    await page.waitForFunction(t => +document.querySelector('#timePosition').value === t / 1000, time);
    await page.waitForFunction(n => document.querySelectorAll('.overlay-inspector [data-property=position] .property-point').length === n, time === 1000 ? 1 : 2);
    const saved = (await save(page)).edits.overlays[0];
    assert.deepEqual(saved.tracks.rotation, rotation);
    assert.equal(saved.tracks.x.at(-1).time, time / o.durationMs);
    assert.equal(saved.tracks.y.at(-1).time, time / o.durationMs);
    assert.equal(await diamonds(page).count(), 1);
    if (view !== page) await view.close();
  }
});

test('piece diamond indicators are off after landing, between motions and a millisecond off a key', async t => {
  const page = await editor(t);
  await load(page, createProject(parsePgn('1. e4 a5 2. e5 a4 *')));
  await page.locator('#board [data-sq=e2]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '棋子属性', exact: true }).click();
  const row = page.locator('.inspector [data-property=position]');
  const add = button(page, '添加坐标关键帧');
  await page.locator('.inspector .time-toggle').click();
  const markers = row.locator('.property-key-lane button');
  const times = await markers.evaluateAll(list => list.map(el => +el.dataset.time));
  assert.ok(times.length >= 4);
  await markers.first().click();
  assert.equal(await add.getAttribute('aria-pressed'), 'true');
  await go(page, Math.round(times[0]) + 1);
  assert.equal(await add.getAttribute('aria-pressed'), 'false');
  await go(page, Math.round(times.at(-1)) + 100);
  assert.equal(await page.locator('.inspector .keyframe-navigation [aria-pressed=true]').count(), 0);
  assert.equal(await add.locator('svg').evaluate(svg => getComputedStyle(svg).fill), 'none');
  await markers.last().click();
  assert.equal(await add.getAttribute('aria-pressed'), 'true');
  await go(page, Math.round((times[1] + times.at(-2)) / 2) + 1);
  assert.equal(await add.getAttribute('aria-pressed'), 'false');
});
