import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject } from '../web/lib/project.ts';
import { editor, load, menu, openPreview, save, assertNoUndo } from './editor-fixture.mjs';

const field = (page, name) => page.getByLabel(name, { exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tile = page => page.locator('.board-viewport [data-overlay-id=title] canvas');
const canvas = page => page.locator('.camera-preview-frame canvas[data-time-ms]');
const show = async page => {
  const p = createProject(parsePgn('1. e4 d5 2. exd5 *'));
  p.output.width = 640; p.output.height = 360;
  p.edits.overlays = [{ ...newOverlay(0), id: 'title', text: '中路突破', fontSize: 72, y: 330, strokeWidth: 6,
    tracks: { rotation: [{ time: 0, value: 10, easing: 'linear' }, { time: 1, value: 30, easing: 'linear' }] } }];
  await load(page, p);
  await page.locator('[data-annotation-key="overlay/title"]').click();
  await field(page, '文字内容').waitFor();
};
const read = el => {
  const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
  let n = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 255 && pixels[i + 1] === 17 && pixels[i + 2] === 102) n++;
  return n;
};
const burst = (control, end = '#ff1166') => control.evaluate(async (el, end) => {
  for (let i = 0; i < 250; i++) {
    el.value = i === 249 ? end : '#' + (i * 30313).toString(16).padStart(6, '0');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}, end);

test('hundreds of inputs paint only one draft per frame, cancellation and undo keep the original text styles', async t => {
  const page = await editor(t);
  await show(page);
  const color = field(page, '文字颜色');
  const text = field(page, '文字内容');
  await text.focus();
  await text.evaluate(el => el.setSelectionRange(0, 2));
  await page.locator('.text-toolbar[data-scope=selection]').waitFor();
  const original = await tile(page).elementHandle();
  await original.evaluate(c => {
    window.draws = 0;
    const ctx = c.getContext('2d'), clear = ctx.clearRect.bind(ctx);
    ctx.clearRect = (...args) => { window.draws++; clear(...args); };
  });
  await burst(color);
  assert.ok(await original.evaluate(el => el.isConnected));
  assert.ok((await original.evaluate(read)) > 10);
  assert.equal(await page.evaluate(() => window.draws), 1);
  await assertNoUndo(page);
  await burst(color, '#ffffff');
  assert.equal(await original.evaluate(read), 0);
  await assertNoUndo(page);
  await burst(color, '#1234aa');
  await burst(color);
  await color.dispatchEvent('change');
  const result = (await save(page)).edits.overlays[0];
  assert.equal(result.color, '#ffffff');
  assert.deepEqual(result.runs, [{ start: 0, end: 2, style: { color: '#ff1166' } }]);
  assert.ok((await tile(page).evaluate(read)) > 10);
  await page.keyboard.press('Control+z');
  await assertNoUndo(page);
  assert.equal(await tile(page).evaluate(read), 0);
  assert.equal((await save(page)).edits.overlays[0].runs, undefined);
});

test('docked, independent and board previews receive live colors without replacing their canvases', async t => {
  const page = await editor(t);
  await show(page);
  await menu(page, '面板', '镜头预览');
  const docked = await canvas(page).elementHandle();
  const outline = field(page, '描边颜色');
  await burst(outline);
  assert.ok(await docked.evaluate(c => c.isConnected));
  assert.ok((await docked.evaluate(read)) > 10);
  await burst(outline, '#000000');
  assert.equal(await docked.evaluate(read), 0);
  const other = await openPreview(page);
  const detached = await canvas(other).elementHandle();
  await page.bringToFront();
  await burst(field(page, '文字颜色'));
  await other.waitForFunction(read, detached);
  assert.ok(await detached.evaluate(c => c.isConnected));
  await assertNoUndo(page);
  await field(page, '文字颜色').dispatchEvent('change');
  assert.equal((await save(page)).edits.overlays[0].color, '#ff1166');
  await other.close();
});

test('board and background colors also preview and cancel without document edits', async t => {
  const page = await editor(t);
  await show(page);
  await menu(page, '面板', '素材');
  await button(page, '设置棋盘').click();
  const color = field(page, '浅色格颜色');
  const old = await color.inputValue();
  const square = page.locator('#board .sq.l').first();
  const background = () => square.evaluate(el => getComputedStyle(el).backgroundColor);
  const before = await background();
  await burst(color);
  assert.equal(await background(), 'rgb(255, 17, 102)');
  assert.equal(await page.locator('.board-settings-preview .sq.l').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 17, 102)');
  await burst(color, old);
  assert.equal(await background(), before);
  await button(page, '关闭棋盘设置').click();
  await menu(page, '面板', '镜头预览');
  await menu(page, '面板', '构图与叠加');
  const c = await canvas(page).elementHandle();
  const pixel = () => c.evaluate(el => [...el.getContext('2d').getImageData(0, 0, 1, 1).data]);
  const original = await pixel();
  await burst(field(page, '画面背景'));
  assert.deepEqual(await pixel(), [255, 17, 102, 255]);
  await burst(field(page, '画面背景'), '#1b1b1b');
  assert.deepEqual(await pixel(), original);
  await assertNoUndo(page);
});

test('highlight, path and mark drafts repaint only their target and keep the existing scene', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 d5 2. exd5 *'));
  await load(page, p);
  const panel = page.locator('.annotation-panel');
  const click = label => button(panel, label).click();
  const paint = (target, mode) => button(field(panel, target + '颜色模式'), mode).click();
  await page.locator('#moves [data-ply="1"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '编辑棋盘标注', exact: true }).click();
  await paint('起点 e2', '纯色');
  const start = await page.locator('#board [data-sq=e2] .move-highlight').elementHandle();
  const end = await page.locator('#board [data-sq=e4] .move-highlight').elementHandle();
  const background = el => getComputedStyle(el).backgroundColor;
  const unchanged = await end.evaluate(background);
  await burst(field(panel, '起点 e2颜色'));
  assert.match(await start.evaluate(background), /255, 17, 102/);
  assert.equal(await end.evaluate(background), unchanged);
  await field(panel, '起点 e2颜色').dispatchEvent('change');
  assert.equal((await save(page)).edits.annotations[p.segments[0].id].from.color, '#ff1166');
  await click('标注下一手');
  await click('路径');
  await paint('路径', '沿路径渐变');
  const path = await page.locator('#board [data-sq=d5] .relation-flash[data-paint=along]').first().elementHandle();
  const first = field(panel, '路径首色'), before = await first.inputValue();
  const original = await path.evaluate(background);
  await burst(first);
  assert.match(await path.evaluate(background), /255, 17, 102/);
  await burst(first, before);
  assert.equal(await path.evaluate(background), original);
  await click('标记与图片');
  await click('添加标记');
  await click('叉号');
  await paint('标记', '纯色');
  const ring = await page.locator('#board .square-mark canvas').first().elementHandle();
  const mark = field(panel, '标记颜色'), initial = await mark.inputValue();
  await burst(mark);
  assert.ok((await ring.evaluate(read)) > 10);
  await burst(mark, initial);
  assert.equal(await ring.evaluate(read), 0);
  assert.ok(await ring.evaluate(c => c.isConnected));
});

test('system fonts use a windowed list, match aliases and support keyboard and manual family entry', async t => {
  const page = await editor(t);
  await page.evaluate(() => {
    window.testFonts = Array.from({ length: 2400 }, (_, i) => ['Example ' + (i + 1)])
      .concat([['微软雅黑', 'Microsoft YaHei'], ['微软雅黑'], ['@宋体'], ['Bad"Name'], ['宋体（常规）']]);
  });
  await show(page);
  const input = field(page, '文字字体'), list = field(page, '系统字体');
  await button(page, '选择字体').click();
  await list.waitFor();
  await page.waitForFunction(() => document.querySelector('.font-list')?.scrollHeight === 2403 * 32);
  assert.ok(await list.getByRole('option').count() <= 10);
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await list.getByRole('option', { name: 'Example 2400', exact: true }).waitFor();
  await input.fill('Microsoft Y');
  const match = list.getByRole('option', { name: '微软雅黑', exact: true });
  await match.click();
  assert.equal(await input.inputValue(), '微软雅黑');
  await input.click();
  await input.fill('Example 900');
  await input.press('Escape');
  assert.equal(await input.inputValue(), '微软雅黑');
  await input.click();
  await input.fill('Example 10');
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'Example 10');
  await input.click();
  await input.fill('Custom Family');
  await input.press('Enter');
  assert.equal((await save(page)).edits.overlays[0].fontFamily, 'Custom Family');
  // Leaving the field discards an unfinished search but accepts an installed font.
  for (const [typed, expected] of [['Example 9', 'Example 9'], ['Exam', 'Example 9'], ['microsoft yahei', 'Microsoft YaHei'], ['Nothing', 'Microsoft YaHei']]) {
    await input.click();
    await input.fill(typed);
    await input.blur();
    assert.equal(await input.inputValue(), expected);
    assert.equal((await save(page)).edits.overlays[0].fontFamily, expected);
  }
});
