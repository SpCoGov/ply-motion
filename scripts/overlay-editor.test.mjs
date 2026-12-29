import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject } from '../web/lib/project.ts';
import { editor, load, menu, openPreview, save, seekMs, playheadMs } from './editor-fixture.mjs';

const project = () => createProject(parsePgn('1. e4 d5 2. exd5 *'));
const canvas = page => page.locator('.camera-preview-frame canvas[data-time-ms]');
const inspector = page => page.locator('.overlay-inspector:visible');
const outline = page => page.locator('.camera-preview-frame .preview-selection');
const textField = page => inspector(page).getByLabel('文字内容', { exact: true });
const selected = (page, id) => page.locator(`.overlay-inspector[data-overlay-id="${id}"]`).waitFor();
const show = async (page, p) => {
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  await canvas(page).waitFor();
};

// Positions below are expressed relative to the finished image, excluding bars.
async function clickAt(page, x, y) {
  const view = canvas(page);
  const { width, height } = await view.evaluate(c => ({ width: c.width, height: c.height }));
  const r = await view.boundingBox(), scale = Math.min(r.width / width, r.height / height);
  await page.mouse.click(r.x + r.width / 2 + (x - .5) * width * scale, r.y + r.height / 2 + (y - .5) * height * scale);
}

// The test caption is magenta. Compare the selection to rendered pixels without
// reusing any font metrics from the layout implementation.
async function textBounds(page) {
  await outline(page).waitFor();
  const { ink, box } = await canvas(page).evaluate(c => {
    const { width, height } = c;
    const rgba = c.getContext('2d').getImageData(0, 0, width, height).data;
    let left = width, top = height, right = 0, bottom = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] < 190 || rgba[i + 1] > 85 || rgba[i + 2] < 180) continue;
      const x = i / 4 % width, y = Math.floor(i / 4 / width);
      left = Math.min(left, x); right = Math.max(right, x + 1);
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
    const r = c.getBoundingClientRect(), scale = Math.min(r.width / width, r.height / height);
    const x = r.left + (r.width - width * scale) / 2, y = r.top + (r.height - height * scale) / 2;
    const s = c.closest('.camera-preview-frame').querySelector('.preview-selection').getBoundingClientRect();
    return { ink: [left, top, right, bottom],
      box: [(s.left - x) / scale, (s.top - y) / scale, (s.right - x) / scale, (s.bottom - y) / scale] };
  });
  assert.ok(ink[2] > ink[0] && ink[3] > ink[1]);
  for (const [i, edge] of ink.entries()) {
    assert.ok(Math.abs(box[i] - edge) < 2, 'selection ' + box + ' vs rendered text ' + ink);
  }
  return { left: box[0], top: box[1], width: box[2] - box[0], height: box[3] - box[1] };
}

test('text selection follows the ink and only spaces adjacent characters and lines', async t => {
  const page = await editor(t), p = project();
  p.output.width = p.output.height = 1000;
  let n = 0;
  const render = async props => {
    const id = 'caption-' + ++n;
    p.edits.overlays = [{ ...newOverlay(0), id, text: '16', x: 500, y: 250, width: 2497.37,
      color: '#ff00ff', fontSize: 100, strokeColor: '#ff00ff', strokeWidth: 3, ...props }];
    await load(page, p, id + '.plymotion');
    if (n === 1) await menu(page, '面板', '镜头预览');
    await page.locator('[data-annotation-key="overlay/' + id + '"]').click();
    await selected(page, id);
    return textBounds(page);
  };
  const base = await render({});
  const spaced = await render({ letterSpacing: 119.6667, lineHeight: 3.9667 });
  assert.ok(Math.abs(spaced.width - base.width - 119.6667) < 1);
  assert.ok(Math.abs(spaced.left - base.left + 119.6667 / 2) < 1);
  assert.ok(Math.abs(spaced.height - base.height) < 1);
  const split = await render({ text: '16\n\n', letterSpacing: 119.6667,
    runs: [{ start: 1, end: 2, style: { color: '#ff00ef', letterSpacing: 40 } }] });
  for (const key of Object.keys(base)) assert.ok(Math.abs(split[key] - spaced[key]) < 1);
  const tight = await render({ letterSpacing: -15 });
  assert.ok(Math.abs(tight.width - base.width + 15) < 1);
  const normal = await render({ text: '1', underline: true });
  const tracked = await render({ text: '1', underline: true, letterSpacing: 120, lineHeight: 5 });
  for (const key of Object.keys(normal)) assert.ok(Math.abs(tracked[key] - normal[key]) < 1);
  const single = await render({ text: '1', underline: true, width: 40 });
  const multiple = await render({ text: '1\n1', underline: true, width: 40, letterSpacing: 120, lineHeight: 3 });
  assert.ok(Math.abs(multiple.width - single.width) < 1);
  assert.ok(Math.abs(multiple.height - single.height - 300) < 1);
  await clickAt(page, .5, .45);
  await inspector(page).waitFor({ state: 'hidden' });
});

test('clicking visible text between pawns opens only text properties, edits in place and leaves canvas pixels untouched', async t => {
  const page = await editor(t), p = project();
  p.edits.overlays = [{ ...newOverlay(0), id: 'title', text: '输入文字', y: 745, color: '#942424' }];
  p.edits.visualLayers = [{ id: 'v:caption', band: 'back', keys: ['overlay/title'] }];
  await show(page, p);
  await menu(page, '面板', '构图与叠加');
  const pixels = await canvas(page).evaluate(c => c.toDataURL());
  await clickAt(page, .4475, .77); // The white d2 pawn hides this part.
  assert.equal(await inspector(page).count(), 0);
  await clickAt(page, .5, .765);
  await selected(page, 'title');
  await outline(page).waitFor();
  assert.ok(await canvas(page).evaluate((c, before) => c.toDataURL() === before, pixels));
  assert.equal(await page.locator('.creation-panel:visible').count(), 0);
  assert.equal(await inspector(page).getByLabel('构图预设').count(), 0);
  assert.equal(await inspector(page).getByLabel('叠加元素', { exact: true }).count(), 0);
  assert.equal(await page.locator('#timePosition').inputValue(), '0.000');
  assert.equal(await page.locator('.annotation-bar[aria-pressed=true]').getAttribute('data-annotation-key'), 'overlay/title');
  await page.locator('.overlay-inspector textarea:focus').waitFor();
  assert.deepEqual(await textField(page).evaluate(el => [el.selectionStart, el.selectionEnd]), [0, 4]);
  assert.ok(await textField(page).evaluate(el => el.clientHeight < 120));
  assert.ok(await inspector(page).evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.keyboard.insertText('中路');
  await page.keyboard.insertText('突破');
  assert.equal(await textField(page).inputValue(), '中路突破');
  await inspector(page).getByLabel('叠加对齐').selectOption('left');
  const saved = await save(page);
  assert.deepEqual(saved.edits.overlays[0], { ...p.edits.overlays[0], text: '中路突破', align: 'left' });
  assert.deepEqual(saved.edits.composition, p.edits.composition);
  await clickAt(page, .2, .765); // Far inside maxWidth, but outside the visible words.
  await inspector(page).waitFor({ state: 'hidden' });
  assert.ok(await outline(page).isHidden());
  await page.locator('[data-annotation-key="overlay/title"]').click();
  await selected(page, 'title');
  await page.locator('.timeline-segment').first().click();
  assert.equal(await inspector(page).count(), 0);
  assert.ok(await page.locator('.inspector').getByLabel('走子前停顿', { exact: true }).isVisible());
});

test('rotated and compressed multi-line text uses the visible line widths in a letterboxed frame and survives resizing', async t => {
  const page = await editor(t), p = project();
  p.output.width = 1280; p.output.height = 720;
  p.edits.overlays = [{ ...newOverlay(100), x: 700, y: 610, fontSize: 50, width: 120, align: 'right',
    rotation: 90, id: 'side', text: '字\n比较长的一行', color: '#ff00ff', durationMs: 900 }];
  await show(page, p);
  await seekMs(page, 500);
  await page.locator('.camera-preview-frame canvas[data-time-ms="500"]').waitFor();
  await canvas(page).evaluate(c => { c.style.width = '100%'; c.style.height = '100%'; });
  await clickAt(page, .67, .47); // Beyond the short first line.
  assert.equal(await inspector(page).count(), 0);
  await clickAt(page, .61, .30); // Beyond the compressed width of the second line.
  assert.equal(await inspector(page).count(), 0);
  await clickAt(page, .61, .47);
  await selected(page, 'side');
  assert.equal(await textField(page).inputValue(), '字\n比较长的一行');
  assert.equal(await page.locator('#timePosition').inputValue(), '0.500');
  await outline(page).waitFor();
  const first = await outline(page).boundingBox();
  await textBounds(page);
  await page.setViewportSize({ width: 1140, height: 850 });
  await page.waitForFunction(initial => document.querySelector('.preview-selection').getBoundingClientRect().width < initial - 10, first.width);
  await clickAt(page, .04, .04);
  await inspector(page).waitFor({ state: 'hidden' });
  await clickAt(page, .61, .47);
  await selected(page, 'side');
  await textBounds(page);
  await seekMs(page, 1100);
  await outline(page).waitFor({ state: 'hidden' });
  await clickAt(page, .61, .47);
  await inspector(page).waitFor({ state: 'hidden' });
  await page.locator('[data-annotation-key="overlay/side"]').click();
  await selected(page, 'side');
  await outline(page).waitFor();
  assert.equal(await page.locator('#timePosition').inputValue(), '0.550');
});

test('the top visible object wins, transparent image pixels pass through and locked text stays read only', async t => {
  const page = await editor(t), p = project();
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 200; c.height = 100;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#22bb66'; ctx.fillRect(100, 0, 100, 100);
    return c.toDataURL();
  });
  p.edits.assets = [{ id: 'custom:banner', kind: 'image', source: { kind: 'embedded', name: 'banner.png', data } }];
  const base = { ...newOverlay(0), id: 'caption', text: '文字在这里', y: 400, fontSize: 70 };
  p.edits.overlays = [
    { ...newOverlay(0, 'custom:banner'), id: 'photo', y: 400, width: 300 }, base,
    { ...base, id: 'hidden', hidden: true }, { ...base, id: 'muted', opacity: 0 }, { ...base, id: 'later', startMs: 500 },
    { ...base, id: 'hidden-track' },
  ];
  p.edits.visualLayers = [
    { id: 'v:hidden', band: 'screen', keys: ['overlay/hidden-track'], hidden: true },
    { id: 'v:photo', band: 'screen', keys: ['overlay/photo'] },
    { id: 'v:text', band: 'screen', keys: ['overlay/caption'], locked: true },
  ];
  await show(page, p);
  await clickAt(page, .46, .44);
  await selected(page, 'caption');
  assert.ok(await textField(page).isDisabled());
  assert.ok(await inspector(page).getByRole('button', { name: '锁定叠加元素' }).isDisabled());
  await clickAt(page, .54, .44);
  await selected(page, 'photo');
  assert.equal(await textField(page).count(), 0);
  assert.equal(await inspector(page).locator('.overlay-image').textContent(), 'banner.png');
  assert.equal(await inspector(page).getByLabel('叠加宽度').inputValue(), '300');
  await clickAt(page, .54, .57); // The wide image is only half as tall as it is wide.
  await inspector(page).waitFor({ state: 'hidden' });
  await clickAt(page, .54, .44);
  await selected(page, 'photo');
  await inspector(page).getByRole('button', { name: '隐藏元素' }).click();
  await outline(page).waitFor({ state: 'hidden' });
  await clickAt(page, .54, .44);
  await selected(page, 'caption');
  await page.locator('[data-annotation-key="overlay/photo"]').click();
  await selected(page, 'photo');
  await inspector(page).getByRole('button', { name: '删除元素' }).click();
  assert.equal(await inspector(page).count(), 0);
  const after = await save(page);
  assert.ok(!after.edits.assets?.length);
  assert.ok(!after.edits.overlays.some(o => o.id === 'photo'));
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.assets, p.edits.assets);
});

test('underlays are selectable outside the opaque board, and a closed inspector reopens beside the preview', async t => {
  const page = await editor(t), p = project();
  p.edits.overlays = [{ ...newOverlay(0), x: 100, y: 450, fontSize: 60, text: '遮挡部分', id: 'behind' }];
  p.edits.visualLayers = [{ id: 'v:under', band: 'underlay', keys: ['overlay/behind'] }];
  await show(page, p);
  await menu(page, '面板', '属性');
  await menu(page, '面板', '关闭当前面板');
  assert.equal(await page.locator('.inspector').count(), 0);
  await clickAt(page, .14, .48);
  assert.equal(await inspector(page).count(), 0);
  await clickAt(page, .045, .48);
  await selected(page, 'behind');
  assert.ok(await canvas(page).isVisible());
  assert.ok((await inspector(page).boundingBox()).x > (await canvas(page).boundingBox()).x);
  await inspector(page).getByRole('button', { name: '锁定叠加元素' }).click();
  assert.ok(await textField(page).isDisabled());
  await inspector(page).getByRole('button', { name: '锁定叠加元素' }).click();
  await inspector(page).getByRole('button', { name: '复制元素' }).click();
  const copyId = await inspector(page).getAttribute('data-overlay-id');
  assert.ok(copyId && copyId !== 'behind');
  await textField(page).fill('第二段');
  assert.deepEqual((await save(page)).edits.overlays.map(o => o.text), ['遮挡部分', '第二段']);
});

test('a detached preview selects the matching caption in the main inspector and follows edits without jumping', async t => {
  const page = await editor(t), p = project();
  p.edits.overlays = [{ ...newOverlay(0), text: '旧标题', id: 'one', y: 300 }, { ...newOverlay(0), text: '第二段', id: 'two', y: 600 }];
  await load(page, p);
  await seekMs(page, 600);
  const other = await openPreview(page);
  await other.locator('.camera-preview-frame canvas[data-time-ms="600"]').waitFor();
  await clickAt(other, .5, .62);
  await selected(page, 'two');
  await outline(other).waitFor();
  assert.equal(await other.locator('#detachedObject').inputValue(), 'overlay/two');
  assert.equal(await page.locator('#timePosition').inputValue(), '0.600');
  await page.bringToFront();
  await textField(page).fill('新标题');
  await other.locator('#detachedObject option', { hasText: '新标题' }).waitFor({ state: 'attached' });
  await other.bringToFront();
  await outline(other).waitFor();
  await clickAt(other, .5, .32);
  await selected(page, 'one');
  await clickAt(other, .1, .5);
  await inspector(page).waitFor({ state: 'hidden' });
  await outline(other).waitFor({ state: 'hidden' });
  await other.close();
  await canvas(page).waitFor();
  assert.deepEqual((await save(page)).edits.overlays.map(o => o.text), ['旧标题', '新标题']);
});

test('clicking during playback pauses on the displayed sample and reselecting reveals a scrolled-away text field', async t => {
  const page = await editor(t), p = project();
  Object.assign(p.output, { sound: false, width: 512, height: 512 });
  p.edits.overlays = [{ ...newOverlay(0), id: 'long', text: '说明文字', durationMs: 30000, y: 200 }];
  await show(page, p);
  await canvas(page).evaluate(el => {
    el.addEventListener('click', () => { window.clickedTime = Number(el.dataset.timeMs); }, { once: true });
  });
  await page.getByRole('button', { name: '播放镜头预览', exact: true }).click();
  await page.waitForFunction(() => Number(document.querySelector('.camera-preview-frame canvas').dataset.timeMs) > 50);
  await clickAt(page, .5, .22);
  await selected(page, 'long');
  await page.getByRole('button', { name: '播放镜头预览', exact: true }).waitFor();
  const time = await page.evaluate(() => window.clickedTime);
  assert.ok(time > 0 && Math.abs(await playheadMs(page) - time) < .001);
  await page.locator('.overlay-inspector textarea:focus').waitFor();
  assert.ok(await inspector(page).evaluate(el => {
    el.querySelector('textarea').style.height = '750px';
    el.scrollTop = el.scrollHeight;
    return el.scrollTop > 100;
  }));
  await clickAt(page, .5, .22);
  await page.waitForFunction(() => document.querySelector('.overlay-inspector')?.scrollTop === 0);
  await page.locator('.overlay-inspector textarea:focus').waitFor();
  assert.ok(Math.abs(await playheadMs(page) - time) < .001);
});
