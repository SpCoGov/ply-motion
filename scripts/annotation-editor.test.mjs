import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn, SAMPLE_PGN } from '../web/lib/game.ts';
import { nagImage } from '../web/lib/glyphs.ts';
import { nagInfo } from '../web/lib/nags.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { alignMovesToBeats } from '../web/lib/camera-beats.ts';
import { createProject, parseProject, projectTimeMap } from '../web/lib/project.ts';
import { formatEval } from '../web/lib/review.ts';
import { MOVES_MIN_WIDTH } from '../web/editor/workspace-layout.ts';
import { annotateFromMenu, editor, load, menu, openMusic, openPreview, save, shrinkDock, verifyExportFrame, seekMs, playheadMs } from './editor-fixture.mjs';

const make = () => createProject(parsePgn('1. e4 d5 2. exd5 *'));
const analyze = async page => {
  await menu(page, '面板', '棋局');
  await page.locator('#depth').selectOption('8');
  await page.locator('#analyze').click();
  await page.waitForFunction(() => document.querySelector('#nagSource').textContent.includes('引擎标记'), null, { timeout: 20000 });
};
const controls = page => {
  const panel = page.locator('.annotation-panel');
  const field = label => panel.getByLabel(label, { exact: true });
  const button = name => panel.getByRole('button', { name, exact: true });
  const group = name => panel.getByRole('group', { name, exact: true });
  const paint = (label, name) => group(label + '颜色模式').getByRole('button', { name, exact: true }).click();
  return { panel, field, button, group, paint,
    pick: square => button('选择格子 ' + square).click() };
};
const atSquare = (page, square, selector = '') => page.locator(`#board [data-sq="${square}"] ${selector}`.trim());
const highlight = (page, square) => atSquare(page, square, '.move-highlight:not(.previous-highlight)').evaluate(el => getComputedStyle(el).backgroundColor);
const typeValue = async (field, value) => {
  await field.focus();
  await field.press('Control+a');
  await field.pressSequentially(value);
  await field.press('Enter');
};

test('move list keeps complete single-line notation when dragged to its minimum or shown after a narrower tab', async t => {
  const page = await editor(t);
  await load(page, createProject(parsePgn('[SetUp "1"]\n[FEN "3r3k/4P3/8/8/8/8/8/K7 w - - 0 1000"]\n\n1000. exd8=Q+ Kh7 1/2-1/2')));
  await page.evaluate(() => document.fonts.ready);
  const moves = page.locator('.legacy-moves');
  const checkMoves = async () => {
    assert.equal((await moves.boundingBox()).width, MOVES_MIN_WIDTH - 2); // Dock borders
    assert.deepEqual(await moves.locator('.move-san').allTextContents(), ['exd8=Q+', 'Kh7']);
    assert.ok(await moves.locator('.piece-icon').first().isHidden());
    assert.ok(await moves.locator('.move-list, .move-number, .move-button, .move-san, .move-outcome').evaluateAll(nodes =>
      nodes.every(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el).textOverflow !== 'ellipsis')));
    assert.equal(await moves.locator('.move-row').evaluate(el => el.offsetHeight), 34);
  };
  assert.ok(await moves.locator('.piece-icon').first().isVisible());
  await shrinkDock(page, moves);
  await checkMoves();
  await menu(page, '面板', '素材');
  const assets = page.locator('.assets-panel');
  await shrinkDock(page, assets);
  assert.ok((await assets.boundingBox()).width < MOVES_MIN_WIDTH - 2);
  await menu(page, '面板', '步序');
  await checkMoves();
});

test('manual NAG updates the badge, moves and only automatic highlights before and after analysis', async t => {
  const page = await editor(t), p = make();
  const { field, paint, button } = controls(page);
  await load(page, p);
  const first = page.locator('#moves [data-ply="1"]');
  const panel = page.locator('.legacy-moves');
  const resize = width => panel.evaluate((el, px) => { el.style.width = px + 'px'; }, width);
  assert.deepEqual(await panel.locator('.piece-icon').evaluateAll(icons => icons.map(icon => icon.src.split('/').pop())), ['wP.svg', 'bP.svg', 'wP.svg']);
  await annotateFromMenu(page, first);
  await button('妙手').click();
  assert.equal(await first.getAttribute('data-manual-nag'), 'brilliant');
  assert.equal(await first.locator('.piece-icon').count(), 1);
  assert.match(await atSquare(page, 'e4', '.nag-badge .original-icon').getAttribute('src'), /Brilliant/);
  assert.equal(await highlight(page, 'e2'), 'rgb(38, 194, 163)');
  assert.equal(await highlight(page, 'e4'), 'rgb(38, 194, 163)');
  await paint('起点 e2', '线性渐变');
  await typeValue(field('起点 e2首色色值'), '#284199');
  await button('不精确').click();
  assert.equal(await highlight(page, 'e4'), 'rgb(247, 198, 49)');
  assert.equal(await atSquare(page, 'e2', '.move-highlight').getAttribute('data-paint'), 'linear');
  const manual = await save(page);
  const id = p.segments[0].id;
  assert.equal(manual.edits.annotations[id].from.color, '#284199');
  assert.equal(manual.analysis, null);
  await analyze(page);
  const analyzed = await save(page);
  assert.equal(analyzed.pgn, p.pgn);
  assert.equal(await panel.locator('.move-eval').count(), 0);
  assert.equal(await first.locator('.mini-badge').count(), 0);
  for (const width of [168, 189, 190, 220, 260, 280, 310, 600]) {
    await resize(width);
    assert.equal(await first.innerText(), 'e4');
    assert.equal(await first.locator('.piece-icon').isVisible(), width >= 190);
    assert.ok(await first.locator('.move-san').isVisible());
    assert.ok(await panel.locator('.move-button').evaluateAll(buttons => buttons.every(button =>
      getComputedStyle(button).flexWrap === 'nowrap' && button.offsetHeight <= 34)));
  }
  await panel.evaluate(el => el.style.removeProperty('width'));
  const tooltip = page.getByRole('tooltip');
  await first.hover();
  const details = await tooltip.innerText();
  assert.match(details, /手动标记\s+不精确/);
  assert.match(details, /引擎评价/);
  const review = analyzed.analysis.review.moves[0];
  assert.deepEqual(await tooltip.locator('b:has(img)').allTextContents(), ['不精确', nagInfo(review.cls).label]);
  assert.deepEqual(await tooltip.locator('img').evaluateAll(icons => icons.map(icon => icon.getAttribute('src'))),
    [nagImage('inaccuracy'), nagImage(review.cls)]);
  assert.ok(details.includes(formatEval(review)));
  assert.match(details, /局面评分（白方视角）/);
  assert.match(details, /本手准确率/);
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'detached' });
  await first.focus();
  await page.keyboard.press('Tab');
  assert.match(await tooltip.innerText(), /1\.\.\. d5/);
  await page.keyboard.press('Escape');
  assert.deepEqual(analyzed.edits.annotations, manual.edits.annotations);
  assert.equal(await first.getAttribute('data-manual-nag'), 'inaccuracy');
  await menu(page, '棋局', '棋盘标注');
  await button('无标记').click();
  assert.equal(await atSquare(page, 'e4', '.nag-badge').count(), 0);
  await button('恢复自动评价').click();
  await button('重置起点 e2颜色').click();
  const automatic = await save(page);
  assert.equal(automatic.edits.annotations, undefined);
  assert.deepEqual(automatic.analysis, analyzed.analysis);
  assert.equal(await first.getAttribute('data-manual-nag'), null);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.annotations[id].from, manual.edits.annotations[id].from);
});

test('custom paths support ordered picking, independent square colours, undo, and restoring a generated path', async t => {
  const page = await editor(t), p = make();
  await load(page, p);
  await menu(page, '棋局', '棋盘标注');
  const { field, button, paint, pick, panel } = controls(page);
  await button('标注下一手').click();
  await button('路径').click();
  const text = field('路径格子');
  assert.equal(await text.inputValue(), 'd5 e4');
  await button('反转方向').click();
  assert.equal(await text.inputValue(), 'e4 d5');
  await typeValue(text, 'a1 c3 d4');
  await button('补齐沿途格子').click();
  assert.equal(await text.inputValue(), 'a1 b2 c3 d4');
  await button('恢复自动路径').click();
  assert.equal(await text.inputValue(), 'd5 e4');
  await button('添加路径').click();
  await button('重新选格').click();
  await pick('d3');
  await pick('e4');
  await button('在主棋盘选格').click();
  await atSquare(page, 'f5').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#board').getAttribute('data-picking'), null);
  assert.equal(await text.inputValue(), 'd3 e4 f5');
  await button('反转方向').click();
  await paint('路径', '沿路径渐变');
  await button('d3').click();
  await paint('d3', '纯色');
  assert.equal(await field('d3颜色色值').inputValue(), '#ffd057');
  await paint('d3', '彩虹循环');
  await panel.locator('summary').click();
  await typeValue(field('路径逐格间隔'), '90');
  const saved = parseProject(JSON.stringify(await save(page)));
  const paths = saved.edits.annotations[p.segments[1].id].paths;
  const id = Object.keys(paths).find(id => id.startsWith('custom:'));
  assert.deepEqual(paths[id].squares, ['f5', 'e4', 'd3']);
  assert.equal(paths[id].stepMs, 90);
  assert.equal(paths[id].paint.mode, 'along');
  assert.equal(paths[id].colors.d3.mode, 'rainbow');
  assert.equal(await page.locator('#board .relation-flash[data-paint="along"]').count(), 2);
  assert.equal(await atSquare(page, 'd3', '[data-paint="rainbow"]').count(), 1);
  await button('删除路径').click();
  assert.equal((await save(page)).edits.annotations, undefined);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.annotations, saved.edits.annotations);
});

test('square marks and image assets follow the board flip and survive saving, deletion and undo', async t => {
  const page = await editor(t), p = make();
  Object.assign(p.output, { width: 512, height: 512, showMove: false, showNames: false });
  await load(page, p);
  await menu(page, '棋局', '棋盘标注');
  const { panel, field, paint, button, pick } = controls(page);
  await button('标记与图片').click();
  await button('添加标记').click();
  await button('叉号').click();
  await pick('d4');
  await paint('标记', '旋转渐变');
  await typeValue(field('标记循环周期'), '800');
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fd138a';
    ctx.fillRect(0, 0, 24, 24);
    return canvas.toDataURL().split(',')[1];
  });
  await field('导入格子图片').setInputFiles({ name: 'sticker.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await field('格子图片尺寸').waitFor();
  await pick('h5');
  await typeValue(field('格子图片尺寸'), '0.75');
  await page.locator('#flip').click();
  const current = await save(page);
  assert.equal(current.edits.assets.length, 1);
  await load(page, current, 'reopened.plymotion');
  await page.locator('#next').click();
  assert.equal(await atSquare(page, 'd4', '.square-mark[data-shape="cross"]').count(), 1);
  assert.equal(await atSquare(page, 'h5', '.square-mark img').count(), 1);
  await atSquare(page, 'h5').click();
  await field('格子图片尺寸').waitFor();
  assert.ok(await panel.evaluate(el => el.clientWidth === el.scrollWidth));
  await menu(page, '面板', '镜头预览');
  const canvas = page.locator('.camera-preview-frame canvas');
  await canvas.waitFor();
  // h5 is at file zero, row four when flipped.
  assert.deepEqual(await canvas.evaluate(c => Array.from(c.getContext('2d').getImageData(68, 283, 1, 1).data)), [253, 19, 138, 255]);
  await button('2. 图片 · h5').click();
  await button('删除标记').click();
  assert.equal((await save(page)).edits.assets, undefined);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, current.edits);
});

test('the span controls keep steps, time, to-end and wait modes reversible, including right-click on a later move', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4!! e5? 2. Nf3 Nc6 *'));
  const { field, button, panel } = controls(page), [one, two] = p.segments.map(s => s.id);
  const seek = time => seekMs(page, time);
  await load(page, p);
  await annotateFromMenu(page, page.locator('#moves [data-ply="1"]'));
  const pressed = async name => assert.equal(await button(name).getAttribute('aria-pressed'), 'true');
  await pressed('默认时序');
  assert.match(await button('默认时序').getAttribute('title'), /下一手/);
  assert.equal(await page.locator('.annotation-bar[data-mode="wait"] .annotation-duration').count(), 0);
  await button('按步数').click();
  await typeValue(field('标记持续步数'), '3');
  await button('应用到全部 NAG').click();
  const batch = await save(page);
  assert.deepEqual(batch.edits.annotations, {
    [one]: { nagSpan: { mode: 'moves', steps: 3 } }, [two]: { nagSpan: { mode: 'moves', steps: 3 } },
  });
  await page.keyboard.press('Control+z');
  assert.equal((await save(page)).edits.annotations[two], undefined);
  await page.keyboard.press('Control+y');
  assert.deepEqual((await save(page)).edits.annotations, batch.edits.annotations);
  await typeValue(field('标记持续步数'), '2');
  await button('标记与图片').click();
  await button('添加标记').click();
  await button('按时间').click();
  await typeValue(field('标记持续时间'), '1250');
  assert.ok(await panel.evaluate(el => el.scrollWidth === el.clientWidth));
  const saved = await save(page);
  assert.equal(saved.edits.annotations[one].marks[0].span.durationMs, 1250);
  await load(page, saved, 'spans.plymotion');
  const nag = atSquare(page, 'e4', '.nag-badge'), mark = atSquare(page, 'e4', '.square-mark');
  await seek(800);
  assert.ok(await nag.isVisible());
  assert.ok(await mark.isVisible());
  assert.ok(await atSquare(page, 'e5', '.nag-badge').isVisible());
  assert.equal(await page.locator('#board .pc').count(), 32);
  assert.equal(await page.locator('#board .motion-piece').count(), 1);
  await seek(1120);
  assert.ok(await nag.isHidden());
  assert.ok(await mark.isVisible());
  await seek(1250);
  assert.ok(await mark.isHidden());
  await seek(800);
  await atSquare(page, 'e4').click({ button: 'right' });
  const earlier = name => page.getByRole('menuitem', { name, exact: true });
  assert.ok(await earlier('编辑第 1 步的 NAG').isVisible());
  await earlier('编辑第 1 步的格子标记').click();
  assert.equal(await field('标注走法').inputValue(), '1');
  await pressed('按时间');
  await button('到片尾').click();
  await page.locator('#last').click();
  assert.ok(await mark.isVisible());
  await atSquare(page, 'e4').click({ button: 'right' });
  await earlier('编辑第 1 步的格子标记').click();
  await button('默认时序').click();
  assert.ok(await field('显示整手').isChecked());
  await button('走子与 NAG').click();
  await button('默认时序').click();
  const reset = (await save(page)).edits.annotations[one];
  assert.equal(reset.nagSpan, undefined);
  assert.equal(reset.marks[0].span, undefined);
  await seek(800);
  assert.ok(await mark.isVisible());
  assert.ok(await atSquare(page, 'e5', '.nag-badge').isHidden());
});

async function greenImage(page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 0, 8, 8);
    return c.toDataURL();
  });
  return { id: 'custom:logo', kind: 'image', source: { kind: 'embedded', name: 'logo.png', data } };
}

async function dragBar(page, target, dx, cancel = false) {
  // The default timeline may have room for only one visible sub-row.
  await target.evaluate(el => el.closest('.annotation-bar').scrollIntoView({ block: 'end', inline: 'nearest' }));
  const rect = await target.boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.locator('.annotation-drag-hint').waitFor();
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.annotation-drag-hint').waitFor({ state: 'hidden' });
}

async function dragLayer(page, from, to, cancel = false) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  const x = a.x + Math.min(70, a.width / 2), y = a.y + a.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 4, b.y + b.height / 2, { steps: 8 });
  await page.locator('.layer-guide[data-target=true]').waitFor();
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.annotation-drag-hint').waitFor({ state: 'hidden' });
}

test('timeline insert tools select the new overlay, keep the timeline docked and preserve image assets through undo', async t => {
  const page = await editor(t), p = make();
  await load(page, p);
  const row = page.locator('.annotation-track'), text = row.locator('[data-overlay=text]'), image = row.locator('[data-overlay=image]');
  const textField = page.getByLabel('文字内容', { exact: true });
  await seekMs(page, 300);
  await row.getByRole('button', { name: '在播放头插入成片文字' }).click();
  await textField.fill('开局提示');
  const preview = page.locator('.board-viewport .board-overlay canvas');
  await preview.waitFor();
  assert.ok(await row.isVisible());
  assert.equal(await text.getAttribute('aria-label'), '成片文字 · 开局提示');
  const file = await greenImage(page);
  await seekMs(page, 700);
  await row.getByLabel('导入时间线图片').setInputFiles({
    name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(file.source.data.split(',')[1], 'base64'),
  });
  await image.waitFor();
  const saved = await save(page);
  assert.deepEqual(saved.edits.overlays.map(o => [o.kind, o.startMs]), [['text', 300], ['image', 700]]);
  await preview.nth(1).waitFor();
  assert.equal(await page.locator('.overlay-inspector').getAttribute('data-overlay-id'), saved.edits.overlays[1].id);
  assert.equal(await image.getAttribute('data-lane'), '0');
  await image.press('ArrowDown');
  await image.press('ArrowLeft');
  await image.press('Shift+ArrowRight');
  const edited = (await save(page)).edits.overlays[1];
  assert.ok(Math.abs(edited.startMs - (700 - 1000 / p.output.fps)) < .001);
  assert.ok(Math.abs(edited.durationMs - (3000 + 1000 / p.output.fps)) < .001);
  await image.press('Delete');
  const deleted = await save(page);
  assert.equal(await preview.count(), 1);
  assert.equal(deleted.edits.overlays.length, 1);
  assert.ok(!deleted.edits.assets?.length);
  assert.deepEqual(deleted.edits.visualLayers.flatMap(r => r.keys), ['overlay/' + saved.edits.overlays[0].id]);
  await page.keyboard.press('Control+z');
  const restored = await save(page);
  assert.deepEqual(restored.edits.overlays[1], edited);
  await preview.nth(1).waitFor();
  assert.deepEqual(restored.edits.assets, saved.edits.assets);
  assert.equal(await image.getAttribute('data-lane'), '1');
});

test('vertical drag moves board images, NAG and text without trimming, supports Escape, undo, locks and reopening', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  await page.setViewportSize({ width: 1400, height: 1520 });
  p.edits.assets = [await greenImage(page)];
  p.edits.annotations = { [id]: { nag: 'great', nagSpan: { mode: 'moves', steps: 2 }, marks: [
    { id: 'custom:logo', shape: 'image', square: 'h4', size: 1, opacity: 1, rotation: 0, behind: false,
      assetId: 'custom:logo', span: { mode: 'end' } },
  ] } };
  p.edits.overlays = [{ ...newOverlay(60), id: 'title', text: '第一回合', fadeInMs: 280 }];
  await load(page, p);
  const row = page.locator('.annotation-track');
  const img = row.locator('[data-kind=mark]'), badge = row.locator('[data-kind=nag]'), text = row.locator('[data-overlay=text]');
  const action = name => row.getByRole('button', { name, exact: true });
  const order = async () => Promise.all([text, badge, img].map(b => b.evaluate(el => el.dataset.lane + ':' + el.dataset.slot)));
  assert.deepEqual(await order(), ['0:0', '1:0', '2:0']);
  await dragLayer(page, img, text, true);
  assert.deepEqual(await order(), ['0:0', '1:0', '2:0']);
  assert.equal((await save(page)).edits.visualLayers, undefined);
  await dragLayer(page, img, text);
  assert.deepEqual(await order(), ['0:1', '1:0', '0:0']);
  assert.equal(await row.locator('.layer-heading').count(), 3);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await order(), ['0:0', '1:0', '2:0']);
  await page.keyboard.press('Control+y');
  assert.deepEqual(await order(), ['0:1', '1:0', '0:0']);
  await dragLayer(page, text, badge);
  assert.deepEqual(await order(), ['1:1', '1:0', '0:0']);
  await dragLayer(page, badge, img);
  assert.deepEqual(await order(), ['1:0', '0:0', '0:1']);
  const saved = await save(page);
  assert.deepEqual(saved.edits.annotations, p.edits.annotations);
  assert.deepEqual(saved.edits.overlays, p.edits.overlays);
  assert.deepEqual(projectTimeMap(saved), projectTimeMap(p));
  await load(page, saved, 'layers.plymotion');
  assert.deepEqual(await order(), ['1:0', '0:0', '0:1']);
  await text.click();
  assert.equal(await page.getByLabel('文字内容', { exact: true }).inputValue(), '第一回合');
  assert.ok(await row.isVisible());
  await action('锁定 V2').click();
  assert.ok(await page.getByLabel('文字内容', { exact: true }).isDisabled());
  await text.press('Home');
  assert.deepEqual(await order(), ['1:0', '0:0', '0:1']);
  await action('解锁 V2').click();
  await text.press('ArrowUp');
  assert.deepEqual(await order(), ['0:0', '1:0', '1:1']);
  await img.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '置于顶层', exact: true }).click();
  assert.deepEqual(await order(), ['1:0', '2:0', '0:0']);
  await seekMs(page, 600);
  const logo = atSquare(page, 'h4', '.square-mark');
  assert.ok(await logo.isVisible());
  await action('隐藏 V4').click();
  assert.ok(await logo.isHidden());
  assert.ok(await atSquare(page, 'e4', '.nag-badge').isVisible());
  await action('显示 V4').click();
  await img.press('End');
  await img.click();
  assert.ok(await page.getByLabel('放在棋子下方').isChecked());
  await page.getByLabel('放在棋子下方').uncheck();
  assert.ok(!await page.getByLabel('放在棋子下方').isChecked());
});

async function dragTo(page, from, to, { dx = 0, cancel = false, seam = false, shift = false } = {}) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  const x = a.x + Math.min(50, a.width / 2), y = a.y + a.height / 2;
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Deliberately begin horizontally before crossing tracks.
  if (dx) await page.mouse.move(x + dx / 2, y, { steps: 3 });
  await page.mouse.move(x + dx, b.y + (seam ? 1 : b.height / 2), { steps: 7 });
  if (seam) await page.locator('.layer-drop').waitFor();
  if (await from.evaluate(el => el.matches('.annotation-bar'))) await page.locator('.annotation-drag-hint').waitFor();
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

test('diagonal drops use the exact row and time together, Shift locks time, seams add tracks and a locked target cancels', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4!! e5 2. Nf3 Nc6 3. Bb5 a6 *'));
  await page.setViewportSize({ width: 1450, height: 1630 });
  p.edits.overlays = [{ ...newOverlay(0), id: 'title', durationMs: 1400 }];
  const id = p.segments[0].id;
  p.edits.annotations = { [id]: { marks: [
    { id: 'custom:s', shape: 'fill', square: 'd4', paint: { mode: 'solid', color: '#ffff00', opacity: 1 }, span: { mode: 'moves', steps: 3 } },
  ] } };
  await load(page, p);
  const row = page.locator('.annotation-track');
  const guide = n => row.locator('.layer-guide').nth(n);
  const mark = row.locator('[data-kind=mark]'), badge = row.locator('[data-kind=nag]'), title = row.locator('[data-overlay=text]');
  // The dock and its ResizeObserver settle independently of project loading.
  await page.waitForFunction(() => document.querySelector('.annotation-track').getBoundingClientRect().top > 1000 &&
    Math.abs(document.querySelector('.timeline-content').clientWidth - document.querySelector('.timeline-scroll').clientWidth) <= 1);
  const px = (await title.boundingBox()).width / 1400;
  const trackButton = name => row.getByRole('button', { name, exact: true });
  await dragTo(page, title, guide(2), { dx: 500 * px, cancel: true });
  assert.deepEqual((await save(page)).edits, p.edits);
  await dragTo(page, title, guide(2), { dx: 500 * px });
  const moved = await save(page);
  assert.equal(moved.edits.overlays[0].startMs, 500);
  assert.equal(moved.edits.overlays[0].durationMs, 1400);
  assert.deepEqual(moved.edits.annotations, p.edits.annotations);
  assert.deepEqual(moved.edits.visualLayers.map(r => r.keys), [[], [id + '/nag'], [id + '/custom:s', 'overlay/title']]);
  assert.equal(await title.getAttribute('data-lane'), '2');
  assert.equal(await title.getAttribute('data-slot'), '1');
  assert.equal(await mark.getAttribute('data-slot'), '0');
  await title.press('ArrowUp');
  assert.equal(await title.getAttribute('data-slot'), '0');
  assert.equal(await mark.getAttribute('data-slot'), '1');
  assert.equal(await row.locator('.layer-heading').count(), 3);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, moved.edits);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, p.edits);
  await page.keyboard.press('Control+y');
  assert.deepEqual((await save(page)).edits, moved.edits);
  await trackButton('锁定 V3').click();
  const locked = await save(page);
  await dragTo(page, title, guide(0), { dx: 400 * px });
  assert.deepEqual((await save(page)).edits, locked.edits);
  await trackButton('解锁 V3').click();
  await dragTo(page, mark, guide(0), { dx: 500 * px, shift: true });
  assert.equal(await mark.getAttribute('data-lane'), '0');
  assert.deepEqual((await save(page)).edits.annotations, p.edits.annotations);
  await dragTo(page, badge, guide(1), { seam: true });
  assert.equal(await row.locator('.layer-heading').count(), 4);
  assert.deepEqual((await save(page)).edits.visualLayers.map(r => r.keys), [[id + '/custom:s'], [id + '/nag'], [], ['overlay/title']]);
});

test('dragging a mark and a NAG before their move preserves their authoring panel, the real earlier board and export', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 e5 2. Nf3!! Nc6 3. Bb5 a6 *'));
  await page.setViewportSize({ width: 1450, height: 1630 });
  const id = p.segments[2].id;
  Object.assign(p.output, { width: 384, height: 384, fps: 30, showNames: false, showMove: false, sound: false });
  p.edits.annotations = { [id]: { nagSpan: { mode: 'time', durationMs: 900 }, marks: [
    { id: 'custom:early', shape: 'fill', square: 'd5', paint: { mode: 'solid', color: '#fa1493', opacity: 1 },
      span: { mode: 'time', durationMs: 1000 } },
  ] } };
  await load(page, p);
  await page.waitForFunction(() => document.querySelector('.annotation-track').getBoundingClientRect().top > 1000 &&
    Math.abs(document.querySelector('.timeline-content').clientWidth - document.querySelector('.timeline-scroll').clientWidth) <= 1);
  const mark = page.locator('.annotation-bar[data-kind=mark]'), badge = page.locator('.annotation-bar[data-kind=nag]');
  const px = (await mark.boundingBox()).width / 1000, origin = projectTimeMap(p).ranges[2].start;
  // The tail snaps to the next NAG. Alt lets us place it between boundaries.
  const snapped = origin + p.segments[2].snapshot.nagAt - 1000;
  await dragBar(page, mark, (snapped - 8 - origin) * px);
  assert.equal((await save(page)).edits.annotations[id].marks[0].span.timelineStartMs, snapped);
  await page.keyboard.down('Alt');
  await dragBar(page, mark, (160 - snapped) * px);
  await page.keyboard.up('Alt');
  await dragBar(page, badge, (100 - origin - p.segments[2].snapshot.nagAt) * px);
  const saved = await save(page);
  assert.deepEqual(Object.keys(saved.edits.annotations), [id]);
  const early = saved.edits.annotations[id].marks[0].span.timelineStartMs;
  assert.ok(Math.abs(early - 160) < 1 / px);
  assert.equal(saved.edits.annotations[id].nagSpan.timelineStartMs, 100);
  assert.deepEqual(saved.edits.clips, p.edits.clips);
  await load(page, saved, 'early.plymotion');
  const controlsAt = async (el, t) => {
    await el.click();
    const { field } = controls(page);
    assert.equal(await field('标注走法').inputValue(), '3');
    assert.equal(await field('时间线起点').inputValue(), String(t));
  };
  await controlsAt(mark, early);
  await controlsAt(badge, 100);
  const tile = atSquare(page, 'd5', '.square-mark:visible'), glyph = atSquare(page, 'f3', '.nag-badge:visible');
  for (const reducedMotion of ['reduce', 'no-preference']) {
    await page.emulateMedia({ reducedMotion });
    for (const [time, showTile, showBadge] of [[1300, false, false], [500, true, true], [1010, true, false], [80, false, false], [500, true, true]]) {
      await seekMs(page, time);
      assert.equal(await tile.isVisible(), showTile);
      assert.equal(await glyph.isVisible(), showBadge);
    }
    assert.equal(await glyph.getAttribute('data-source-ply'), '3');
    assert.ok(await atSquare(page, 'g1', '.pc').isVisible());
  }
  await menu(page, '面板', '镜头预览');
  const canvas = page.locator('.camera-preview-frame canvas[data-time-ms="500"]');
  await canvas.waitFor();
  const url = await canvas.evaluate(c => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let pink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 250 && data[i + 1] === 20 && data[i + 2] === 147) pink++;
    return pink > 500 ? c.toDataURL() : null;
  });
  assert.ok(url);
  await verifyExportFrame(page, 15, url);
});

test('track headers add, name, resize, move together with all clips, and keep empty V tracks after reopening', async t => {
  const page = await editor(t), p = make();
  await page.setViewportSize({ width: 1450, height: 1720 });
  await load(page, p);
  const row = page.locator('.annotation-track');
  const button = name => row.getByRole('button', { name, exact: true });
  const grip = n => row.locator('.layer-grip').nth(n);
  const header = n => row.locator('.layer-heading').nth(n);
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const text = row.locator('[data-overlay=text]');
  await button('添加空轨道').click();
  await button('添加空轨道').click();
  await grip(0).dblclick();
  const name = row.getByLabel('重命名 V2', { exact: true });
  await name.fill('片头');
  await name.press('Enter');
  await grip(0).click();
  if (await grip(0).getAttribute('aria-pressed') !== 'true') await grip(0).click();
  for (const at of [0, 450]) {
    await seekMs(page, at);
    await button('在播放头插入成片文字').click();
  }
  assert.equal(await text.count(), 2);
  assert.equal(await text.first().getAttribute('data-lane'), '0');
  assert.equal(await text.last().getAttribute('data-lane'), '0');
  const resize = header(0).getByRole('separator');
  const a = await resize.boundingBox();
  await page.mouse.move(a.x + 42, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 42, a.y + a.height / 2 + 32, { steps: 5 });
  await page.mouse.up();
  assert.equal((await header(0).boundingBox()).height, 104);
  assert.equal((await header(1).boundingBox()).height, 36);
  await button('隐藏 V2').click();
  const before = await save(page);
  const { id, height, keys } = before.edits.visualLayers[0];
  assert.equal(height, 52);
  assert.equal(keys.length, 2);
  await dragTo(page, grip(0), grip(1), { cancel: true });
  assert.deepEqual((await save(page)).edits, before.edits);
  await dragTo(page, grip(0), grip(1));
  const after = await save(page);
  assert.equal(after.edits.visualLayers[1].id, id);
  assert.equal(after.edits.visualLayers[1].name, '片头');
  assert.deepEqual(after.edits.visualLayers[1].keys, keys);
  assert.equal(await row.locator('[data-lane="1"][data-hidden=true]').count(), 2);
  assert.deepEqual(after.edits.overlays, before.edits.overlays);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, before.edits);
  await page.keyboard.press('Control+y');
  assert.deepEqual((await save(page)).edits, after.edits);
  await load(page, after, 'multi.plymotion');
  assert.match(await grip(1).innerText(), /片头/);
  assert.equal((await header(1).boundingBox()).height, 104);
  await grip(1).click({ button: 'right' });
  assert.equal(await item('删除空轨道').getAttribute('aria-disabled'), 'true');
  await item('在上方插入轨道').click();
  assert.equal(await grip(2).getAttribute('aria-label'), 'V1 片头');
  await grip(1).click({ button: 'right' });
  await item('删除空轨道').click();
  assert.deepEqual((await save(page)).edits, after.edits);
  await grip(1).click({ button: 'right' });
  await item('移到棋子下方').click();
  assert.equal(await header(1).getAttribute('data-band'), 'back');
  await grip(1).click({ button: 'right' });
  await item('移到棋子上方').click();
  assert.equal(await header(1).getAttribute('data-band'), 'front');
  assert.deepEqual((await save(page)).edits.overlays, after.edits.overlays);
});

test('in a short timeline, holding the pointer at the edge reaches an offscreen track without losing the drag', async t => {
  const page = await editor(t), p = make();
  p.edits.overlays = [{ ...newOverlay(200), id: 'opening', durationMs: 900 }];
  p.edits.visualLayers = Array.from({ length: 14 }, (_, i) =>
    ({ id: 'v:row' + i, band: 'screen', keys: i === 0 ? ['overlay/opening'] : [], height: i % 2 ? 50 : 32 }));
  await load(page, p);
  const scroller = page.locator('.timeline-scroll'), row = page.locator('.annotation-track');
  const first = row.locator('.annotation-bar'), last = row.locator('.layer-guide').last();
  await first.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const box = await first.boundingBox(), view = await scroller.boundingBox(), x = box.x + 45;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, view.y + view.height - 2);
  await page.waitForFunction(() => {
    const end = document.querySelector('.annotation-track [data-layer-id="v:row13"]').getBoundingClientRect();
    return end.bottom <= document.querySelector('.timeline-scroll').getBoundingClientRect().bottom + 1;
  });
  // Leave the auto-scroll zone before measuring. The scene rows below V1
  // can still scroll the drop target away between Playwright calls.
  await page.mouse.move(x, view.y + view.height / 2);
  const drop = await last.boundingBox();
  await page.mouse.move(x, drop.y + drop.height / 2);
  await page.mouse.up();
  assert.equal(await first.getAttribute('data-lane'), '13');
  const saved = await save(page);
  assert.deepEqual(saved.edits.overlays, p.edits.overlays);
  assert.deepEqual(saved.edits.visualLayers[0].keys, []);
  assert.deepEqual(saved.edits.visualLayers[13].keys, ['overlay/opening']);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, p.edits);
});

test('editing a stacked square uses the upper visible mark after hiding or reordering V tracks', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  await page.setViewportSize({ width: 1400, height: 1500 });
  const common = { square: 'd5', paint: { mode: 'solid', color: '#ffaabb', opacity: 1 }, span: { mode: 'end' } };
  p.edits.annotations = { [id]: { marks: [
    { ...common, id: 'custom:dot', shape: 'dot' }, { ...common, id: 'custom:tile', shape: 'fill' },
  ] } };
  p.edits.visualLayers = [
    { id: 'v:upper', band: 'front', keys: [id + '/custom:dot'] },
    { id: 'v:lower', band: 'back', keys: [id + '/custom:tile'] },
  ];
  await load(page, p);
  const edit = async (time, expected) => {
    await seekMs(page, time);
    await atSquare(page, 'd5').click({ button: 'right' });
    const name = time === 350 ? '编辑此格标记' : '编辑第 1 步的格子标记';
    await page.getByRole('menuitem', { name, exact: true }).click();
    await page.locator('[data-mark-id="custom:' + expected + '"][aria-pressed=true]').waitFor();
  };
  await edit(350, 'dot');
  await edit(1200, 'dot');
  await page.getByRole('button', { name: '隐藏 V2', exact: true }).click();
  await edit(350, 'tile');
  await edit(1200, 'tile');
  await page.getByRole('button', { name: '显示 V2', exact: true }).click();
  const grips = page.locator('.layer-grip');
  await dragTo(page, grips.first(), grips.last());
  await edit(350, 'tile');
  await edit(1200, 'tile');
});

test('automatic NAG rows stay compact on fast beats and a saved staircase can be merged and undone', async t => {
  const page = await editor(t), p = createProject(parsePgn(SAMPLE_PGN));
  const moves = p.segments.slice(0, 26);
  p.edits.annotations = Object.fromEntries(moves.map(s => [s.id, { nag: 'book' }]));
  p.edits.beats = Array.from({ length: 50 }, (_, i) => i * 500);
  p.edits = alignMovesToBeats(p);
  await load(page, p, 'beats.plymotion');
  const track = page.locator('.annotation-track'), heading = track.locator('.layer-heading');
  const badges = track.locator('[data-kind=nag]');
  const fit = () => page.getByRole('button', { name: '适应时间线', exact: true }).click();
  await fit();
  const compact = async () => {
    assert.equal(await heading.count(), 1);
    assert.equal((await heading.boundingBox()).height, 72);
    assert.equal(await badges.count(), moves.length);
    assert.deepEqual(await badges.evaluateAll(nodes => nodes.map(el => +el.dataset.slot)), moves.map((_, i) => i % 2));
    assert.equal(await badges.locator('.clip-edge').count(), moves.length * 2);
  };
  await compact();
  const toggle = track.locator('.layer-stack-toggle');
  const position = await toggle.boundingBox();
  await track.getByRole('button', { name: '按叠放顺序展开 V1', exact: true }).click();
  assert.equal((await heading.boundingBox()).height, 36 * moves.length);
  assert.deepEqual(await toggle.boundingBox(), position);
  await track.getByRole('button', { name: '紧凑显示 V1', exact: true }).click();
  await compact();
  assert.deepEqual((await save(page)).edits, p.edits);

  p.edits.visualLayers = moves.map((s, i) => ({ id: 'v:t' + i, band: 'badge', keys: [s.id + '/nag'] })).reverse();
  await load(page, p, 'old-layout.plymotion');
  await fit();
  assert.equal(await heading.count(), moves.length);
  await heading.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '合并相邻 NAG 轨道' }).click();
  await compact();
  const saved = await save(page);
  assert.deepEqual(saved.edits, { ...p.edits, visualLayers: [{ ...p.edits.visualLayers[0], keys: p.edits.visualLayers.flatMap(r => r.keys) }] });
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, p.edits);
});

test('a long overlap chain stays compact, expands in paint order and keeps both trim edges and precise drop targets', async t => {
  const page = await editor(t), p = make();
  await page.setViewportSize({ width: 1450, height: 1700 });
  p.edits.overlays = Array.from({ length: 8 }, (_, i) =>
    ({ ...newOverlay(i * 600), durationMs: 1000, id: 'c' + i, text: '片段' + i }));
  const keys = p.edits.overlays.map(o => 'overlay/' + o.id);
  p.edits.visualLayers = [{ id: 'v:titles', band: 'screen', keys }];
  await load(page, p);
  const row = page.locator('.annotation-track'), header = row.locator('.layer-heading');
  const clip = n => row.locator('[data-annotation-key="overlay/c' + n + '"]');
  const slots = () => row.locator('.annotation-bar').evaluateAll(bars => bars.map(b => Number(b.dataset.slot)));
  assert.equal(await header.count(), 1);
  assert.equal((await header.boundingBox()).height, 72);
  assert.deepEqual(await slots(), [0, 1, 0, 1, 0, 1, 0, 1]);
  assert.equal(await row.locator('.clip-edge').count(), 16);
  await row.getByRole('button', { name: '按叠放顺序展开 V1', exact: true }).click();
  assert.equal((await header.boundingBox()).height, 288);
  assert.deepEqual(await slots(), [0, 1, 2, 3, 4, 5, 6, 7]);
  await row.getByRole('button', { name: '紧凑显示 V1', exact: true }).click();
  assert.deepEqual((await save(page)).edits, p.edits);
  // c1 and c3 share the lower display line. c2 is originally between them.
  const width = (await clip(2).boundingBox()).width;
  const grip = Math.min(50, width / 2);
  await dragTo(page, clip(2), clip(1), { shift: true, dx: width * .2 - grip });
  assert.deepEqual((await save(page)).edits, p.edits);
  await dragTo(page, clip(2), clip(3), { shift: true, dx: width * .8 - grip });
  const moved = await save(page);
  assert.deepEqual(moved.edits.visualLayers[0].keys, [keys[0], keys[1], keys[3], keys[2], ...keys.slice(4)]);
  assert.deepEqual(moved.edits.overlays, p.edits.overlays);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, p.edits);
  await dragBar(page, clip(2).locator('.right'), -30);
  const trimmed = await save(page);
  assert.ok(trimmed.edits.overlays[2].durationMs < 1000);
  assert.equal(trimmed.edits.overlays[2].startMs, 1200);
  assert.deepEqual(trimmed.edits.visualLayers, p.edits.visualLayers);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, p.edits);
});

test('the armed V track receives panel and board insertions and releases targeting on project change', async t => {
  const page = await editor(t), p = make();
  await load(page, p);
  const row = page.locator('.annotation-track');
  const addTrack = row.getByRole('button', { name: '添加空轨道', exact: true });
  await addTrack.click();
  await addTrack.click();
  const second = row.locator('.layer-grip').nth(1);
  await second.click();
  assert.equal(await second.getAttribute('aria-pressed'), 'true');
  await menu(page, '面板', '构图与叠加');
  await page.getByRole('button', { name: '添加文字', exact: true }).click();
  await menu(page, '棋局', '棋盘标注');
  await controls(page).button('标记与图片').click();
  await controls(page).button('添加标记').click();
  await atSquare(page, 'd5').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '添加格子标记', exact: true }).click();
  const saved = await save(page);
  assert.deepEqual(saved.edits.visualLayers.map(r => r.keys.length), [0, 3]);
  assert.equal(await row.locator('.annotation-bar[data-lane="1"]').count(), 3);
  await load(page, saved, 'target.plymotion');
  assert.equal(await row.locator('.layer-grip[aria-pressed=true]').count(), 0);
  await row.getByRole('button', { name: '在播放头插入成片文字' }).click();
  assert.equal(await row.locator('.layer-heading').count(), 3);
});

async function dragHeader(page, grip, target, { cancel, during, fraction = .5 } = {}) {
  const a = await grip.boundingBox(), b = await target.boundingBox();
  const x = a.x + Math.min(40, a.width / 2);
  await page.mouse.move(x, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, b.y + b.height * fraction, { steps: 10 });
  await page.locator('.layer-drop').waitFor({ timeout: 3000 });
  if (during) await during();
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.layer-drop').waitFor({ state: 'hidden' });
}

test('dragging real side and board headers changes preview and output, with no fixed rows or timing edits', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  await page.setViewportSize({ width: 1450, height: 1650 });
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, showEvaluation: false, sound: false });
  p.edits.assets = [await greenImage(page)];
  p.edits.annotations = { [id]: { marks: [
    { id: 'custom:tile', shape: 'image', square: 'a7', behind: false, assetId: 'custom:logo',
      size: 3, rotation: 0, opacity: 1, span: { mode: 'end' } },
  ] } };
  p.edits.visualLayers = [{ id: 'v:tile', band: 'front', keys: [id + '/custom:tile'] }];
  await load(page, p);
  await seekMs(page, 1000);
  const grip = id => page.locator('.layer-headers [data-track-id="' + id + '"] .scene-grip');
  const board = grip('board'), black = grip('group:b'), white = grip('group:w'), v = page.locator('.layer-grip');
  const order = () => page.locator('.layer-headers .scene-grip,.layer-headers .layer-grip').evaluateAll(
    items => items.map(el => el.closest('.timeline-row').dataset.trackId ?? 'V'));
  assert.equal(await page.locator('.layer-base,.layer-base-guide').count(), 0);
  assert.equal(await page.locator('[data-object-track=board]').count(), 1);
  assert.deepEqual(await order(), ['V', 'group:w', 'group:b', 'board']);
  await menu(page, '面板', '镜头预览');
  const expect = (pawn, empty) => page.waitForFunction(([pawn, empty]) => {
    const c = document.querySelector('.camera-preview-frame canvas');
    if (Number(c?.dataset.timeMs) !== 1000) return false;
    const ctx = new OffscreenCanvas(512, 512).getContext('2d');
    ctx.drawImage(c, 0, 0);
    return [[68, 122, pawn], [68, 175, empty], [28, 176, [0, 255, 0]]].every(([x, y, rgb]) => {
      const pixel = ctx.getImageData(x, y, 1, 1).data;
      return rgb.every((v, k) => v === pixel[k]);
    });
  }, [pawn, empty], { timeout: 4500 });
  const green = [0, 255, 0], ink = [0, 0, 0], light = [235, 236, 208], dark = [119, 149, 86];
  await expect(green, green);
  await dragHeader(page, black, v, { during: () => expect(ink, green) });
  assert.deepEqual(await order(), ['group:b', 'V', 'group:w', 'board']);
  assert.equal(await black.getAttribute('aria-expanded'), 'false');
  await dragHeader(page, board, black, { cancel: true, during: () => expect(dark, light) });
  await expect(ink, green);
  assert.deepEqual(await order(), ['group:b', 'V', 'group:w', 'board']);
  await dragHeader(page, board, black);
  await expect(dark, light);
  assert.deepEqual(await order(), ['board', 'group:b', 'V', 'group:w']);
  const saved = await save(page);
  assert.equal(saved.edits.objectOrder[0], 'board');
  assert.deepEqual(saved.objects, p.objects);
  assert.deepEqual(saved.edits.annotations, p.edits.annotations);
  assert.deepEqual(saved.edits.clips, p.edits.clips);
  await page.keyboard.press('Control+z');
  await expect(ink, green);
  await page.keyboard.press('Control+y');
  await expect(dark, light);
  await page.getByRole('button', { name: '隐藏 棋盘', exact: true }).click();
  await expect(ink, green);
  await save(page);
  await load(page, saved, '棋盘在最上方.plymotion');
  await seekMs(page, 1000);
  await expect(dark, light);
  await verifyExportFrame(page, 30, await page.locator('.camera-preview-frame canvas').evaluate(c => c.toDataURL()));
});

test('an image between the sides has a mixed checkbox, even with the board above the pieces', async t => {
  const page = await editor(t), p = make(), move = p.segments[0].id;
  const white = p.objects.filter(o => o.color === 'w').map(o => o.id);
  const black = p.objects.filter(o => o.color === 'b').map(o => o.id);
  p.edits.objectOrder = ['board', ...white, ...black];
  p.edits.assets = [await greenImage(page)];
  p.edits.annotations = { [move]: { marks: [
    { id: 'custom:tile', shape: 'image', square: 'e4', behind: false, assetId: 'custom:logo',
      size: 1, rotation: 0, opacity: 1, span: { mode: 'end' } },
  ] } };
  p.edits.visualLayers = [{ id: 'v:tile', before: black[0], band: 'underlay', keys: [move + '/custom:tile'] }];
  await load(page, p);
  await page.locator('.annotation-bar[data-kind=mark]').click();
  const below = page.getByLabel('放在棋子下方');
  assert.ok(await below.evaluate(el => el.indeterminate));
  await below.check();
  let saved = await save(page);
  assert.deepEqual(saved.edits.visualLayers, [{ id: 'v:tile', band: 'underlay', keys: [move + '/custom:tile'] }]);
  assert.ok(saved.edits.annotations[move].marks[0].behind);
  await below.uncheck();
  saved = await save(page);
  assert.equal(saved.edits.visualLayers[0].before, white[0]);
  assert.equal(saved.edits.visualLayers[0].band, 'underlay');
  assert.equal(await below.evaluate(el => el.indeterminate), false);
  assert.equal(saved.edits.annotations[move].marks[0].behind, false);
  assert.deepEqual(saved.edits.objectOrder, p.edits.objectOrder);
});

test('an expanded piece can cross V tracks with its own effects and move independently of its neighbours', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].objectId;
  await page.setViewportSize({ width: 1400, height: 2550 });
  const key = p.segments[0].id;
  p.edits.annotations = { [key]: { marks: [
    { id: 'custom:spot', shape: 'dot', square: 'e4', paint: { mode: 'solid', color: '#fa1493', opacity: 1 }, span: { mode: 'end' } },
  ] } };
  await load(page, p);
  await seekMs(page, 180);
  await page.getByRole('button', { name: '白方棋子', exact: true }).click();
  const object = page.locator('[data-object-track="' + id + '"]'), grip = object.locator('.scene-grip');
  await object.getByRole('button', { name: '展开 白兵 · e2', exact: true }).click();
  const names = page.locator('.scene-object .scene-grip > span:not(.material-icon)');
  assert.deepEqual(await names.evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth).map(n => n.textContent)), []);
  const effects = page.locator('.scene-object:has([data-object-track="' + id + '"]) .effect-row');
  const children = await effects.evaluateAll(nodes => nodes.map(n => n.dataset.trackId));
  assert.ok(children.includes(id + '/effect/move'));
  assert.equal(await page.locator('.layer-headers .property-keyframe,.layer-headers [data-track-id*="/property/"]').count(), 0);
  assert.equal(await object.locator('.timeline-clip').count(), 0);
  const onTop = above => page.waitForFunction(([id, above]) => {
    const nodes = selector => Array.from(document.querySelectorAll('#board ' + selector));
    const z = el => Number(getComputedStyle(el).zIndex);
    const mark = nodes('[data-mark="custom:spot"]')[0];
    const pieces = nodes(':is(.pc,.motion-piece)[data-object-id="' + id + '"]');
    const others = nodes(':is(.pc,.motion-piece)[data-object-id]:not([data-object-id="' + id + '"])');
    return mark && pieces.length && pieces.every(el => (z(el) > z(mark)) === above) && others.every(el => z(el) < z(mark));
  }, [id, above], { timeout: 3500 });
  await onTop(false);
  await dragHeader(page, grip, page.locator('.layer-grip'), { during: () => onTop(true) });
  assert.deepEqual(await effects.evaluateAll(nodes => nodes.map(n => n.dataset.trackId)), children);
  assert.equal(await grip.getAttribute('aria-pressed'), 'false');
  assert.ok((await object.boundingBox()).y < (await page.locator('.layer-grip').boundingBox()).y);
  const saved = await save(page);
  assert.equal(saved.edits.objectOrder[0], id);
  assert.equal(saved.edits.visualLayers[0].before, saved.edits.objectOrder[1]);
  await seekMs(page, 950);
  await onTop(true);
  await page.locator('#flip').click();
  await onTop(true);
  await grip.press('ArrowDown');
  await onTop(false);
  await page.keyboard.press('Control+z');
  await onTop(true);
  await save(page);
  await load(page, saved, '单独的棋子.plymotion');
  await seekMs(page, 950);
  await onTop(true);
  await object.getByRole('button', { name: '锁定 白兵 · e2', exact: true }).click();
  await grip.press('End');
  assert.deepEqual((await save(page)).edits.objectOrder, saved.edits.objectOrder);
});

test('dragging one V track across the pieces and grid updates both image spaces live and matches export', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  await page.setViewportSize({ width: 1450, height: 1650 });
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, showEvaluation: false, sound: false });
  p.edits.assets = [await greenImage(page)];
  // One board-relative and one screen-relative image, each spanning a pawn,
  // an empty square and the margin outside the board.
  p.edits.annotations = { [id]: { marks: [
    { id: 'custom:tile', shape: 'image', square: 'a7', behind: false, assetId: 'custom:logo',
      size: 3, rotation: 0, opacity: 1, span: { mode: 'end' } },
  ] } };
  p.edits.overlays = [{ ...newOverlay(0, 'custom:logo'), id: 'picture', x: 867.5, y: 80, width: 315 }];
  p.edits.visualLayers = [{ id: 'v:one', name: '图片', band: 'front', keys: [id + '/custom:tile', 'overlay/picture'] }];
  await load(page, p);
  await seekMs(page, 1000);
  const grip = page.locator('.layer-grip'), base = id => page.locator('.layer-headers [data-track-id="' + id + '"] > .track-name');
  const order = () => page.locator('.layer-headers').evaluate(el => Array.from(el.children,
    r => r.dataset.trackId || r.querySelector('[data-band]')?.dataset.band || r.querySelector('[data-object-track]')?.dataset.objectTrack));
  const beginCross = async plane => {
    const a = await grip.boundingBox(), b = await base(plane).boundingBox();
    await page.mouse.move(a.x + 40, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 40, b.y + b.height / 2, { steps: 7 });
    await page.locator('.layer-drop').waitFor();
  };
  const black = [0, 0, 0], green = [0, 255, 0], light = [235, 236, 208], dark = [119, 149, 86];
  const above = [green, green, green, green, green, green];
  const middle = [black, green, green, black, green, green];
  const bottom = [black, light, green, black, dark, green];
  const expectFrame = async colors => page.waitForFunction(colors => {
    const c = document.querySelector('.camera-preview-frame canvas');
    if (Number(c?.dataset.timeMs) !== 1000) return false;
    const ctx = new OffscreenCanvas(512, 512).getContext('2d');
    ctx.drawImage(c, 0, 0);
    return [[68, 122], [68, 175], [28, 176], [444, 122], [444, 175], [484, 176]].every(([x, y], i) => {
      const pixel = ctx.getImageData(x, y, 1, 1).data;
      return colors[i].every((v, k) => v === pixel[k]);
    });
  }, colors, { timeout: 5000 });
  assert.deepEqual(await order(), ['front', 'group:w', 'group:b', 'board']);
  await menu(page, '面板', '镜头预览');
  await expectFrame(above);
  await beginCross('group:b');
  await expectFrame(middle);
  await page.mouse.up();
  assert.deepEqual(await order(), ['group:w', 'group:b', 'back', 'board']);
  await beginCross('board');
  await expectFrame(bottom);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expectFrame(middle);
  assert.deepEqual(await order(), ['group:w', 'group:b', 'back', 'board']);
  await beginCross('board');
  await page.mouse.up();
  await expectFrame(bottom);
  assert.deepEqual(await order(), ['group:w', 'group:b', 'board', 'underlay']);
  const saved = await save(page);
  assert.deepEqual(saved.edits, { ...p.edits, visualLayers: [{ ...p.edits.visualLayers[0], band: 'underlay' }] });
  await page.keyboard.press('Control+z');
  await expectFrame(middle);
  await page.keyboard.press('Control+y');
  await expectFrame(bottom);
  await base('board').getByRole('button', { name: '隐藏 棋盘', exact: true }).click();
  await expectFrame(middle);
  await base('group:b').getByRole('button', { name: '隐藏 黑方棋子', exact: true }).click();
  await expectFrame(above);
  const hidden = await save(page);
  assert.ok(hidden.edits.trackStates.board.hidden && hidden.edits.trackStates['group:b'].hidden);
  await load(page, saved, '底图.plymotion');
  await seekMs(page, 1000);
  await expectFrame(bottom);
  assert.deepEqual(await order(), ['group:w', 'group:b', 'board', 'underlay']);
  await beginCross('group:w');
  await expectFrame(above);
  await page.mouse.up();
  await grip.press('ArrowDown');
  await expectFrame(above);
  assert.deepEqual(await order(), ['group:w', 'back', 'group:b', 'board']);
  await grip.press('ArrowDown');
  await expectFrame(middle);
  await grip.press('ArrowDown');
  await expectFrame(bottom);
  assert.deepEqual(await order(), ['group:w', 'group:b', 'board', 'underlay']);
  await verifyExportFrame(page, 30, await page.locator('.camera-preview-frame canvas').evaluate(c => c.toDataURL()));
});

test('both sides of existing object tracks accept new tracks and clip drags with no initial V tracks', async t => {
  const page = await editor(t), p = make();
  await page.setViewportSize({ width: 1450, height: 1700 });
  await load(page, p);
  const row = page.locator('.annotation-track'), heading = row.locator('.layer-heading');
  const band = () => heading.evaluateAll(rows => rows.map(r => r.dataset.band));
  const base = id => row.locator('[data-track-id="' + id + '"] > .track-name');
  const guide = id => row.locator('[data-track-id="' + id + '"] > .track-lane');
  const item = name => page.getByRole('menuitem', { name, exact: true });
  assert.equal(await heading.count(), 0);
  await base('board').click({ button: 'right' });
  await item('在下方插入轨道').click();
  assert.deepEqual(await band(), ['underlay']);
  await row.getByRole('button', { name: '在播放头插入成片文字', exact: true }).click();
  const bar = row.locator('[data-overlay=text]');
  assert.equal(await bar.count(), 1);
  const before = await save(page);
  await dragTo(page, bar, guide('board'), { shift: true });
  assert.deepEqual(await band(), ['back', 'underlay']);
  assert.equal(await bar.getAttribute('data-lane'), '0');
  await dragTo(page, bar, guide('group:w'), { shift: true });
  assert.deepEqual(await band(), ['front', 'back', 'underlay']);
  const after = await save(page);
  assert.deepEqual(after.edits.overlays, before.edits.overlays);
  assert.deepEqual(after.edits.visualLayers.map(r => r.keys), [before.edits.visualLayers[0].keys, [], []]);
  await bar.press('End');
  assert.equal((await save(page)).edits.visualLayers.at(-1).band, 'underlay');
  await bar.press('Home');
  assert.equal((await save(page)).edits.visualLayers[0].band, 'screen');
  await heading.first().click({ button: 'right' });
  await item('移到棋盘下方').click();
  assert.deepEqual(await band(), ['back', 'underlay', 'underlay']);
  assert.equal(await bar.getAttribute('data-lane'), '1');
  await heading.nth(1).click({ button: 'right' });
  await item('移到棋盘上方').click();
  assert.deepEqual(await band(), ['back', 'back', 'underlay']);
});

test('interleaved screen text, image and camera-space fill agree in preview and exported pixels', async t => {
  const page = await editor(t), p = make();
  await page.setViewportSize({ width: 1450, height: 1520 });
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, showEvaluation: false, sound: false });
  p.edits.assets = [await greenImage(page)];
  p.edits.camera = { keys: [{ x: -1, y: 0, scale: 1, rotation: 0, time: 0, easing: 'linear' }], shakes: [] };
  p.edits.annotations = { [p.segments[0].id]: { marks: [
    { id: 'custom:tile', shape: 'fill', square: 'a5', span: { mode: 'end' }, paint: { mode: 'solid', color: '#fa1493', opacity: 1 } },
  ] } };
  // The camera moves a5 to b5. Both screen overlays remain at the b5 canvas coordinates.
  const position = { x: 237.5, y: 388, width: 120 };
  p.edits.overlays = [
    { ...newOverlay(0, 'custom:logo'), id: 'picture', ...position },
    { ...newOverlay(0), id: 'caption', ...position, color: '#0000ff', fontSize: 90, text: 'H' },
  ];
  await load(page, p);
  await seekMs(page, 1000);
  await menu(page, '面板', '镜头预览');
  const tile = page.locator('.annotation-bar[data-kind=mark]');
  const picture = page.locator('.annotation-bar[data-overlay=image]'), caption = page.locator('.annotation-bar[data-overlay=text]');
  const frame = async (color, text) => {
    await page.waitForFunction(({ color, text }) => {
      const c = document.querySelector('.camera-preview-frame canvas');
      if (Number(c?.dataset.timeMs) !== 1000) return false;
      const ctx = new OffscreenCanvas(512, 512).getContext('2d');
      ctx.drawImage(c, 0, 0);
      const data = ctx.getImageData(100, 207, 44, 44).data;
      let blue = 0, background = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 255) blue++;
        if (data[i] === color[0] && data[i + 1] === color[1] && data[i + 2] === color[2]) background++;
      }
      return background > 1000 && (text ? blue > 40 : blue === 0);
    }, { color, text });
  };
  const pink = [250, 20, 147], green = [0, 255, 0];
  await frame(green, true);
  await dragLayer(page, tile, picture);
  await frame(pink, true);
  await dragLayer(page, caption, picture);
  await frame(pink, false);
  await dragLayer(page, picture, tile);
  await frame(green, false);
  await page.keyboard.press('Control+z');
  await frame(pink, false);
  const url = await page.locator('.camera-preview-frame canvas').evaluate(c => c.toDataURL());
  await verifyExportFrame(page, 30, url);
});

test('raising an older NAG makes it own a shared corner and hiding its row reveals the lower one', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 *'));
  const [first, , , , fifth] = p.segments;
  p.edits.annotations = {
    [first.id]: { nag: 'brilliant', nagSpan: { mode: 'end' } },
    [fifth.id]: { nag: 'mistake', nagSpan: { mode: 'end' } },
  };
  await load(page, p);
  const firstBar = page.locator('[data-annotation-key="' + first.id + '/nag"]');
  const badge = atSquare(page, 'f3', '.nag-badge:visible');
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    await seekMs(page, 3640);
    assert.equal(await badge.getAttribute('data-source-ply'), '5');
    await firstBar.press('ArrowUp');
    assert.equal(await badge.getAttribute('data-source-ply'), '1');
    await page.getByRole('button', { name: '隐藏 V2', exact: true }).click();
    assert.equal(await badge.getAttribute('data-source-ply'), '5');
    await page.keyboard.press('Control+z');
    assert.equal(await badge.getAttribute('data-source-ply'), '1');
    await page.keyboard.press('Control+z');
  }
});

test('annotation track trims both edges, moves across plies, cancels and undoes one whole drag', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4!! e5 2. Nf3 Nc6 *'));
  const id = p.segments[0].id;
  const mark = { id: 'custom:ring', shape: 'ring', square: 'a5', paint: { mode: 'solid', color: '#ffd057', opacity: 1 } };
  p.edits.annotations = { [id]: { marks: [mark] } };
  await load(page, p);
  const row = page.locator('.annotation-track');
  const ring = row.locator('[data-kind="mark"]'), nag = row.locator('[data-kind="nag"]');
  const px = (await page.locator('.timeline-segment').first().boundingBox()).width / projectTimeMap(p).ranges[1].start;
  const read = async () => (await save(page)).edits.annotations[id];
  const { field } = controls(page);
  assert.notEqual(await ring.getAttribute('data-lane'), await nag.getAttribute('data-lane'));
  assert.equal(await ring.getAttribute('data-mode'), 'wait');
  await dragBar(page, ring.locator('.right'), 500 * px, true);
  assert.deepEqual((await read()).marks, [mark]);
  await dragBar(page, ring.locator('.right'), (1500 - 860) * px);
  const longer = await read();
  assert.equal(longer.marks[0].span.mode, 'time');
  assert.ok(Math.abs(longer.marks[0].span.durationMs - 1500) < .01);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await read()).marks, [mark]);
  await page.keyboard.press('Control+y');
  assert.deepEqual(await read(), longer);
  await dragBar(page, ring.locator('.left'), 200 * px);
  const trimmed = (await read()).marks[0];
  assert.equal(trimmed.startMs, 200);
  assert.equal(trimmed.startMs + trimmed.span.durationMs, 1500);
  await dragBar(page, ring, 1000 * px);
  const shifted = (await read()).marks[0];
  assert.equal(shifted.startMs, 1200);
  assert.equal(shifted.span.durationMs, trimmed.span.durationMs);
  await ring.click();
  assert.equal(await field('标注走法').inputValue(), '1');
  assert.equal(await field('格子标记起点').inputValue(), '1200');
  assert.equal(await field('标记持续时间').inputValue(), '1300');
  assert.ok(await atSquare(page, 'a5', '.square-mark').isVisible());
  const seek = time => seekMs(page, time);
  await seek(1199);
  assert.ok(await atSquare(page, 'a5', '.square-mark').isHidden());
  await seek(1200);
  assert.ok(await atSquare(page, 'a5', '.square-mark').isVisible());
  await seek(2500);
  assert.ok(await atSquare(page, 'a5', '.square-mark').isHidden());

  await dragBar(page, nag.locator('.right'), (1700 - 860) * px);
  const saved = await save(page);
  assert.deepEqual(saved.edits.annotations[id].nagSpan, { mode: 'time', durationMs: 1600 });
  assert.equal(projectTimeMap(saved).ranges[1].start, 560);
  await load(page, saved, 'track.plymotion');
  assert.equal(await nag.getAttribute('data-mode'), 'time');
  await seek(900);
  assert.ok(await atSquare(page, 'e4', '.nag-badge').isVisible());
  await nag.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '恢复默认时序' }).click();
  assert.equal((await read()).nagSpan, undefined);
  assert.equal(projectTimeMap(await save(page)).ranges[1].start, 860);
});

test('a delayed mark remains editable when switching to the end removes its entire tail', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  const clip = p.clips.find(c => c.moveId === id && c.effect === 'nag');
  p.edits.annotations = { [id]: { nag: 'best', nagSpan: { mode: 'time', durationMs: 900 } } };
  p.edits.clips[clip.id] = { startMs: 5400 };
  await load(page, p);
  const bar = page.locator('.annotation-bar');
  await bar.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '持续到片尾', exact: true }).click();
  const { field, panel } = controls(page);
  await panel.getByText(/标记起点已超出片尾/).waitFor();
  assert.equal(await field('标注走法').inputValue(), '1');
  assert.equal(await field('NAG 起点').inputValue(), '5400');
  await typeValue(field('NAG 起点'), '100');
  assert.equal(await panel.getByText(/标记起点已超出片尾/).count(), 0);
  assert.equal(await bar.getAttribute('data-mode'), 'end');
  assert.ok(await atSquare(page, 'e4', '.nag-badge').isVisible());
});

test('offscreen mark ends have no false handles and a scrolled label stays in view', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  p.edits.annotations = { [id]: { marks: [
    { id: 'custom:long', shape: 'ring', square: 'd5', paint: { mode: 'solid', color: '#eeaa55', opacity: 1 },
      span: { mode: 'time', durationMs: 101427 } },
  ] } };
  await load(page, p);
  const bar = page.locator('.annotation-bar'), scroll = page.locator('.timeline-scroll');
  await bar.locator('.left').waitFor();
  assert.equal(await bar.locator('.right').count(), 0);
  await scroll.evaluate(el => { el.scrollLeft = 3000; });
  await page.locator('.annotation-bar[data-cut-left=true][data-cut-right=true]').waitFor();
  assert.equal(await bar.locator('.clip-edge').count(), 0);
  const name = await bar.locator('.annotation-caption').boundingBox();
  const header = await page.locator('.annotation-track .layer-heading').first().boundingBox();
  assert.ok(name.x > header.x + header.width);
  await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await bar.locator('.right').waitFor();
  assert.equal(await bar.locator('.left').count(), 0);
  await dragBar(page, bar.locator('.right'), -140);
  const shorter = (await save(page)).edits.annotations[id].marks[0].span.durationMs;
  assert.ok(shorter < 101000 && shorter > 98000);
  await bar.press('Shift+ArrowRight');
  const longer = (await save(page)).edits.annotations[id].marks[0].span.durationMs;
  assert.ok(Math.abs(longer - shorter - 1000 / p.output.fps) < .001);

  await page.getByRole('slider', { name: '时间线播放头' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '只看当前走法' }).click();
  await bar.locator('.left').waitFor();
  assert.equal(await bar.locator('.right').count(), 0);
  assert.equal(await page.locator('.work-bar').count(), 0);
  await page.getByRole('slider', { name: '时间线播放头' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '显示整盘' }).click();
  await page.locator('.work-bar').waitFor();
});

test('mark track add, lock, visibility, image resize, context actions and removal stay independent', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  p.edits.assets = [await greenImage(page)];
  p.edits.annotations = { [id]: { nag: 'best', marks: [
    { id: 'custom:logo', shape: 'image', square: 'h4', size: .9, opacity: 1, rotation: 0, behind: false, assetId: 'custom:logo' },
  ] } };
  await load(page, p);
  const row = page.locator('.annotation-track'), img = row.locator('[data-annotation-key$="/custom:logo"]');
  const action = name => row.getByRole('button', { name, exact: true });
  const { field, button } = controls(page);
  await img.click();
  await typeValue(field('格子图片尺寸'), '1.35');
  await dragBar(page, img.locator('.right'), 140);
  assert.equal(await img.getAttribute('data-mode'), 'time');
  await img.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '持续到片尾', exact: true }).click();
  const saved = (await save(page)).edits.annotations[id].marks[0];
  assert.equal(saved.size, 1.35);
  assert.deepEqual(saved.span, { mode: 'end' });
  await action('在当前走法添加标记').click();
  assert.equal(await row.locator('.annotation-bar').count(), 3);
  await typeValue(field('格子标记大小'), '125');
  await seekMs(page, 600);
  const shape = atSquare(page, 'e4', '.square-mark'), nag = atSquare(page, 'e4', '.nag-badge');
  assert.equal(await shape.evaluate(el => getComputedStyle(el).scale), '1.25');
  await action('隐藏 标记').click();
  assert.ok(await nag.isHidden());
  assert.ok(await shape.isHidden());
  assert.ok(await atSquare(page, 'e4', '.pc').isVisible());
  await action('显示 标记').click();
  assert.ok(await shape.isVisible());
  assert.ok(await nag.isVisible());
  await action('锁定 标记').click();
  assert.equal(await row.locator('.clip-edge').count(), 0);
  assert.ok(await action('在当前走法添加标记').isDisabled());
  assert.ok(await button('添加标记').isDisabled());
  await action('解锁 标记').click();
  await img.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除标记', exact: true }).click();
  assert.equal(await img.count(), 0);
  assert.ok(!(await save(page)).edits.assets?.length);
  await page.keyboard.press('Control+z');
  assert.equal(await img.count(), 1);
  assert.ok(await atSquare(page, 'h4', '.square-mark img').isVisible());
});

test('badge and shape size follow the source move in normal, reduced and exported frames', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, sound: false });
  p.edits.annotations = { [id]: {
    nag: 'brilliant', nagSpan: { mode: 'time', durationMs: 1900 },
    marks: [{ id: 'custom:small', square: 'a5', shape: 'fill', span: { mode: 'end' },
      paint: { mode: 'solid', color: '#fa1493', opacity: 1 } }],
  } };
  await load(page, p);
  const { field } = controls(page);
  const bars = page.locator('.annotation-track');
  await bars.locator('[data-kind="nag"]').click();
  await typeValue(field('NAG 大小'), '175');
  await typeValue(field('NAG 起点'), '250');
  await bars.locator('[data-kind="mark"]').click();
  await typeValue(field('格子标记大小'), '50');
  const saved = await save(page);
  assert.equal(saved.edits.annotations[id].nagSize, 1.75);
  assert.equal(saved.edits.annotations[id].marks[0].size, .5);
  await load(page, saved, 'size.plymotion');
  const seek = time => seekMs(page, time);
  const badge = atSquare(page, 'e4', '.nag-badge'), fill = atSquare(page, 'a5', '.square-mark');
  for (const reducedMotion of ['reduce', 'no-preference']) {
    await page.emulateMedia({ reducedMotion });
    await seek(200);
    assert.ok(await badge.isHidden());
    await seek(1000);
    assert.ok(await badge.isVisible());
    assert.equal(await badge.evaluate(el => getComputedStyle(el).scale), '1.75');
    assert.equal(await fill.evaluate(el => getComputedStyle(el).scale), '0.5');
  }
  await menu(page, '面板', '镜头预览');
  const canvas = page.locator('.camera-preview-frame canvas');
  await page.waitForFunction(() => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === 1000);
  const frame = await canvas.evaluate(c => {
    const ctx = new OffscreenCanvas(c.width, c.height).getContext('2d');
    ctx.drawImage(c, 0, 0);
    const sample = x => Array.from(ctx.getImageData(x, 229, 1, 1).data);
    return { center: sample(68), edge: sample(48), url: c.toDataURL() };
  });
  assert.deepEqual(frame.center, [250, 20, 147, 255]);
  assert.deepEqual(frame.edge, [119, 149, 86, 255]);
  await verifyExportFrame(page, 30, frame.url);
});

test('foreground marks stay above moving, captured and landed pieces while fills and background images stay below', async t => {
  const page = await editor(t), p = make();
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, sound: false });
  p.edits.assets = [await greenImage(page)];
  const paint = { mode: 'solid', color: '#fa1493', opacity: 1 }, span = { mode: 'end' };
  const image = { shape: 'image', size: 1, rotation: 0, opacity: 1, assetId: 'custom:logo', span };
  p.edits.annotations = { [p.segments[0].id]: {
    nag: 'great', nagSpan: span,
    marks: [
      ...['dot', 'ring', 'border', 'cross', 'fill'].map((shape, i) => ({
        id: 'custom:' + shape, square: ['e2', 'e4', 'a2', 'b2', 'c2'][i], shape, paint, span,
      })),
      { ...image, id: 'custom:front', square: 'd5', behind: false },
      { ...image, id: 'custom:back', square: 'd7', behind: true },
    ],
  } };
  await load(page, p);
  const seek = time => seekMs(page, time);
  const checkBoard = async () => {
    const { highlights, pieces, front, back, badge } = await page.locator('#board').evaluate(board => {
      const z = selector => Array.from(board.querySelectorAll(selector), el => Number(getComputedStyle(el).zIndex));
      return {
        highlights: [Number(getComputedStyle(board.querySelector('.sq.hl'), '::after').zIndex), ...z('.move-highlight,.relation-flash')],
        pieces: z('.pc,.motion-piece'), badge: z('.nag-badge'),
        front: z('[data-mark]:not([data-shape="fill"]):not([data-mark="custom:back"])'),
        back: z('[data-shape="fill"],[data-mark="custom:back"]'),
      };
    });
    assert.equal(front.length, 5);
    assert.equal(back.length, 2);
    assert.equal(badge.length, 1);
    assert.ok(Math.max(...highlights) < Math.min(...back));
    assert.ok(Math.max(...back) < Math.min(...pieces));
    assert.ok(Math.max(...pieces) < Math.min(...front));
    assert.ok(Math.max(...front) < badge[0]);
  };
  await seek(2100);
  assert.ok(await page.locator('#board .motion-victim').isVisible());
  await checkBoard();
  await page.locator('#flip').click();
  await checkBoard();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seek(2000);
  await checkBoard();
  await seek(2700);
  await checkBoard();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#flip').click();
  await menu(page, '面板', '镜头预览');
  const canvas = page.locator('.camera-preview-frame canvas');
  // The source pawn starts on e2. On d5 the victim and attacker swap between
  // moving sprites and stationary pieces. The d7 image appears once its pawn leaves.
  for (const time of [100, 1900, 2000, 2500, 2700, 2100]) {
    await seek(time);
    await page.waitForFunction(ms => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === ms, time);
    const [dot, front, back] = await canvas.evaluate(c => {
      const ctx = new OffscreenCanvas(c.width, c.height).getContext('2d');
      ctx.drawImage(c, 0, 0);
      return [[283, 390], [229, 229], [229, 122]].map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
    });
    assert.deepEqual(dot, [250, 20, 147, 255], 'e2 at ' + time);
    assert.deepEqual(front, [0, 255, 0, 255], 'd5 at ' + time);
    if (time === 100) assert.notDeepEqual(back, front, 'd7 before the pawn moves');
    else assert.deepEqual(back, front, 'd7 at ' + time);
  }
  // The last seek leaves the captured piece on screen under the d5 image.
  await verifyExportFrame(page, 63, await canvas.evaluate(c => c.toDataURL()));
});

test('spanning colours, images and badges survive reverse seeks, reduced motion and output sampling', async t => {
  const page = await editor(t), p = make();
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, sound: false });
  p.edits.assets = [await greenImage(page)];
  p.edits.annotations = { [p.segments[0].id]: {
    nag: 'great', nagSpan: { mode: 'time', durationMs: 1400 },
    marks: [
      { id: 'custom:cycle', shape: 'fill', square: 'a5', span: { mode: 'moves', steps: 2 },
        paint: { mode: 'cycle', color: '#ff0000', endColor: '#0000ff', opacity: 1, periodMs: 1000 } },
      { id: 'custom:image', shape: 'image', square: 'b5', size: 1, opacity: 1, rotation: 0, behind: false,
        assetId: 'custom:logo', span: { mode: 'end' } },
    ],
  } };
  await load(page, p);
  const seek = time => seekMs(page, time);
  const cycle = atSquare(page, 'a5', '.square-mark'), image = atSquare(page, 'b5', '.square-mark img');
  const nag = atSquare(page, 'e4', '.nag-badge:visible');
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    await seek(p.segments[0].durationMs + p.segments[1].durationMs);
    assert.ok(await cycle.isHidden());
    assert.ok(await image.isVisible());
    await seek(1500);
    assert.equal(await nag.count(), 0);
    assert.ok(await cycle.isVisible());
    await seek(1000);
    assert.equal(await cycle.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 0, 0)');
    assert.ok(await image.isVisible());
    assert.equal(await nag.count(), 1);
    await seek(50);
    assert.equal(await nag.count(), 0);
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await seek(1000);
  await menu(page, '面板', '镜头预览');
  async function read(target) {
    await target.waitForFunction(() => document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs === '1000');
    return target.locator('.camera-preview-frame canvas').evaluate(c => {
      const ctx = new OffscreenCanvas(c.width, c.height).getContext('2d');
      ctx.drawImage(c, 0, 0);
      return { url: c.toDataURL(), colors: [68, 122].map(x => Array.from(ctx.getImageData(x, 229, 1, 1).data)) };
    });
  }
  const frame = await read(page);
  assert.deepEqual(frame.colors, [[255, 0, 0, 255], [0, 255, 0, 255]]);
  const detached = await openPreview(page);
  assert.deepEqual((await read(detached)).colors, frame.colors);
  await detached.getByRole('button', { name: '返回主窗口' }).click();
  await page.bringToFront();
  await verifyExportFrame(page, 30, frame.url);
});

test('returning to the same square temporarily replaces an older NAG and restores it on a reverse seek', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 *'));
  const [first, , , , fifth] = p.segments;
  p.edits.annotations = {
    [first.id]: { nag: 'brilliant', nagSpan: { mode: 'end' } },
    [fifth.id]: { nag: 'mistake', nagSpan: { mode: 'time', durationMs: 750 } },
  };
  await load(page, p);
  const badge = atSquare(page, 'f3', '.nag-badge:visible');
  const visit = async (time, expected) => {
    await seekMs(page, time);
    assert.equal(await badge.count(), 1);
    assert.equal(await badge.getAttribute('data-source-ply'), String(expected));
  };
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    await visit(2300, 1);
    await visit(2640, 5);
    await visit(2890, 5);
    await visit(3090, 1);
    await visit(2700, 5);
    await visit(1750, 1);
  }
});

test('a beat overlap mounts one copy of each carried annotation on the active board', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 e5 2. Nf3 Nc6 *'));
  p.edits.beats = [600, 850, 1250, 2000];
  p.edits.annotations = { [p.segments[0].id]: {
    nag: 'best', nagSpan: { mode: 'moves', steps: 2 },
    marks: [{ id: 'custom:dot', shape: 'dot', square: 'e4', paint: { mode: 'solid', color: '#7722ff', opacity: 1 }, span: { mode: 'end' } }],
  } };
  await load(page, { ...p, edits: alignMovesToBeats(p) });
  for (const time of [289, 290, 420, 600, 690, 350]) {
    await seekMs(page, time);
    assert.equal(await atSquare(page, 'e4', '.square-mark:visible').count(), 1);
    assert.equal(await atSquare(page, 'e4', '.nag-badge:visible').count(), time >= 690 ? 0 : 1);
  }
});

test('gradient endpoints, per-cell overrides and cycling colours agree on seeks, separate previews and export', async t => {
  const page = await editor(t), p = make(), id = p.segments[0].id;
  Object.assign(p.output, { width: 512, height: 512, fps: 30, showNames: false, showMove: false, sound: false });
  const paint = mode => ({ mode, color: '#ff0000', endColor: '#0000ff', opacity: 1, periodMs: 1000 });
  p.edits.annotations = { [id]: {
    paths: { 'custom:row': { squares: ['a5', 'b5', 'c5'], paint: paint('along'), startMs: 0, holdMs: 700,
      colors: { b5: { mode: 'solid', color: '#00ff00', opacity: 1 } } } },
    marks: ['cycle', 'linear', 'radial', 'flow'].map((mode, i) => ({
      id: 'custom:' + mode, square: 'defg'[i] + '5', shape: 'fill', paint: paint(mode),
    })),
  } };
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  const read = async (target, time) => {
    await target.waitForFunction(ms => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === ms, time);
    return target.locator('.camera-preview-frame canvas').evaluate(canvas => {
      // Repeated reads on the live canvas can switch its raster backend mid-test.
      const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0);
      return [68, 122, 175, 229, 265, 301, 336, 360, 372, 407].map(x => Array.from(ctx.getImageData(x, 229, 1, 1).data).slice(0, 3));
    });
  };
  const seek = async ms => {
    await seekMs(page, ms);
    return read(page, ms);
  };
  const early = await seek(100);
  const sample = await seek(500);
  assert.deepEqual(sample.slice(0, 4), [[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 0, 255]]);
  assert.ok(sample[4][0] > sample[5][0] && sample[6][0] > sample[7][0] && sample[8][0] < sample[9][0]);
  assert.notDeepEqual(early[3], sample[3]);
  assert.deepEqual(await seek(100), early);
  assert.deepEqual(await seek(500), sample);
  const docked = await page.locator('.camera-preview-frame canvas').evaluate(canvas => canvas.toDataURL());
  const detached = await openPreview(page);
  assert.deepEqual(await read(detached, 500), sample);
  await detached.getByRole('button', { name: '返回主窗口' }).click();
  await page.bringToFront();
  await verifyExportFrame(page, 15, docked);
});

// Compare the full paused preview with the same sample before the native encoder runs.
test('board annotations stay on the chosen move when reopening Properties and using the game menu', async t => {
  const page = await editor(t), p = make();
  const { field, button, panel } = controls(page);
  await load(page, p);
  const segments = page.locator('.timeline-segment');
  await annotateFromMenu(page, segments.nth(1));
  assert.equal(await field('标注走法').inputValue(), '2');
  await button('路径').click();
  await button('添加路径').click();
  assert.equal(await field('路径格子').inputValue(), 'd5');
  await panel.locator('summary').click();
  assert.equal(Number(await field('路径起点').inputValue()), p.clips.find(c => c.moveId === p.segments[1].id && c.effect === 'settle').startMs);
  await typeValue(field('路径停留时间'), '3500');
  assert.equal(await segments.nth(1).getAttribute('data-annotated'), 'true');
  const end = p.segments[0].durationMs + p.segments[1].durationMs;
  assert.ok(await playheadMs(page) > end);
  await button('删除路径').click();
  assert.equal(await segments.nth(1).getAttribute('data-annotated'), 'false');
  assert.equal(await field('标注走法').inputValue(), '2');
  assert.equal(await playheadMs(page), end);
  await menu(page, '面板', '属性');
  const inspector = page.locator('.inspector');
  await inspector.waitFor();
  assert.equal(await inspector.getByRole('button', { name: '编辑棋盘标注' }).count(), 0);
  await menu(page, '棋局', '棋盘标注');
  await panel.waitFor();
  assert.equal(await field('标注走法').inputValue(), '2');
  await page.keyboard.press('Control+z');
  assert.equal(await segments.nth(1).getAttribute('data-annotated'), 'true');
});

test('hidden impacts cannot take ownership of a later piece in overlapping moves', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 d5 2. Nf3 *'));
  p.edits.beatStarts = Object.fromEntries(p.segments.map((s, i) => [s.id, [0, 560, 1200][i]]));
  p.edits.annotations = { [p.segments[1].id]: { paths: { 'attack:d5:-:e4': { hidden: true } } } };
  await load(page, p);
  await seekMs(page, 1270);
  assert.equal(await atSquare(page, 'e4', '.pc:visible').getAttribute('data-scene-ply'), '3');
});

test('overlapping moves fade the earlier highlight once and leave its paths uncovered', async t => {
  const page = await editor(t), p = make();
  p.edits.beatStarts = Object.fromEntries(p.segments.map((s, i) => [s.id, [0, 400, 1040][i]]));
  await load(page, p);
  const highlights = async (time, square) => {
    await seekMs(page, time);
    return atSquare(page, square, '.move-highlight').evaluateAll(tiles => tiles
      .map(el => ({ ply: el.dataset.scenePly, previous: el.matches('.previous-highlight'), opacity: Number(getComputedStyle(el).opacity) }))
      .filter(tile => tile.opacity > 0));
  };
  const [before] = await highlights(380, 'e2');
  assert.equal(before.previous, false);
  const [fading, ...copies] = await highlights(500, 'e2');
  assert.deepEqual(copies, []);
  assert.equal(fading.ply, '2');
  assert.ok(fading.previous && fading.opacity < before.opacity);
  assert.deepEqual(await highlights(700, 'e2'), []);
  assert.deepEqual(await highlights(380, 'e2'), [before]);
  // The second move still shows its attack on e4 when the third one starts there.
  assert.deepEqual((await highlights(1100, 'e4')).map(tile => tile.ply), ['3']);
  assert.ok(await atSquare(page, 'e4').evaluate(square => {
    const tiles = [...square.querySelectorAll('.move-highlight,.relation-flash')];
    const path = tiles.findIndex(el => el.matches('.relation-flash') && getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity) > 0);
    return path > 0 && tiles.slice(path).every(el => !el.matches('.move-highlight'));
  }));
});

test('fading previous paths is optional, saved and undoable, and ends them when the next move starts', async t => {
  const page = await editor(t), p = make();
  p.edits.beatStarts = Object.fromEntries(p.segments.map((s, i) => [s.id, [0, 400, 1040][i]]));
  await load(page, p);
  await openMusic(page);
  const option = page.locator('#music-settings').getByRole('checkbox', { name: '下一步开始时淡出上一步的路径' });
  const path = async (time, square = 'e4') => {
    await seekMs(page, time);
    return atSquare(page, square, '.relation-flash').evaluateAll(tiles => Math.max(0, ...tiles
      .filter(el => getComputedStyle(el).display !== 'none').map(el => Number(getComputedStyle(el).opacity))));
  };
  assert.equal(await option.isChecked(), false);
  const lit = await path(1039);
  assert.ok(lit > .7);
  assert.ok(await path(1330) > .4);
  assert.ok(await path(1200, 'd6') > .9);
  await option.check();
  assert.equal(await path(1039), lit);
  assert.ok(Math.abs(await path(1041) - lit) < .05);
  const fading = await path(1180);
  assert.ok(fading > 0 && fading < lit);
  assert.equal(await path(1330), 0);
  // This square would first light up after the next move has started.
  assert.equal(await path(1200, 'd6'), 0);
  assert.equal(await path(1180), fading);
  assert.equal((await save(page)).edits.fadePreviousPaths, true);
  await page.keyboard.press('Control+z');
  assert.equal(await option.isChecked(), false);
  assert.ok(await path(1330) > .4);
  assert.equal('fadePreviousPaths' in (await save(page)).edits, false);
});

test('reduced motion preserves manual badges, highlights, non-animated paths and timed markers', async t => {
  const page = await editor(t), p = make();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const paint = { mode: 'solid', color: '#19abc9', opacity: 1 };
  p.edits.annotations = { [p.segments[0].id]: {
    nag: 'great', from: paint, paths: { 'custom:row': { squares: ['a4', 'b4'], paint } },
    marks: [{ shape: 'border', square: 'd5', id: 'custom:box', paint, startMs: 500, durationMs: 200 }],
  } };
  await load(page, p);
  await page.locator('#next').click();
  assert.equal(await atSquare(page, 'e4', '.badge').count(), 1);
  assert.equal(await atSquare(page, 'e2').getAttribute('data-custom-highlight'), 'true');
  assert.equal(await highlight(page, 'e2'), 'rgb(25, 171, 201)');
  assert.equal(await page.locator('#board .relation-flash[data-paint="solid"]:visible').count(), 2);
  const border = atSquare(page, 'd5', '.square-mark');
  assert.ok(await border.isVisible());
  await seekMs(page, 730);
  assert.ok(await border.isHidden());
  await seekMs(page, 595);
  assert.ok(await border.isVisible());
  await page.locator('#first').click();
  assert.equal(await page.locator('#board [data-mark],#board [data-paint]').count(), 0);
});

test('right-click on a relation opens its path and replay stays on that move at a shared or overlapping boundary', async t => {
  const page = await editor(t);
  const { field, button } = controls(page);
  for (const overlap of [false, true]) {
    const p = make();
    p.output.sound = false;
    if (overlap) p.edits.beatStarts = Object.fromEntries(p.segments.map((s, i) => [s.id, [0, 560, 1230][i]]));
    await load(page, p, 'replay-' + overlap + '.plymotion');
    await annotateFromMenu(page, page.locator('.timeline-segment').nth(1));
    const clip = p.clips.find(c => c.effect === 'relation-square' && c.params.relation.kind === 'attack');
    const bar = page.locator('.effect-row [data-clip-id="' + clip.id + '"]');
    await bar.scrollIntoViewIfNeeded();
    await annotateFromMenu(page, bar);
    assert.equal(await field('路径格子').inputValue(), 'd5 e4');
    await button('重播标注走法').click();
    await page.waitForFunction(() => !document.querySelector('[aria-label="重播标注走法"]').disabled);
    assert.equal(await page.locator('#positionCount').textContent(), '2 / 3');
    assert.equal(await field('标注走法').inputValue(), '2');
    assert.equal(await field('路径格子').inputValue(), 'd5 e4');
    await page.locator('#flip').click();
    assert.equal(await page.locator('#positionCount').textContent(), '2 / 3');
    await seekMs(page, 560 + p.segments[1].durationMs + 10);
    assert.equal(await page.locator('#positionCount').textContent(), '3 / 3');
    if (!overlap) await save(page); // Flipping the board changes the saved output.
  }
});

test('the board keeps all 30 SVGs and only four key evaluations replace pieces in the reviewed move list', async t => {
  const page = await editor(t), p = make();
  await load(page, p);
  await analyze(page);
  const { panel, button } = controls(page);
  const first = page.locator('#moves [data-ply="1"]');
  await annotateFromMenu(page, first);
  const tiles = panel.locator('button[data-nag]');
  await tiles.first().waitFor();
  assert.deepEqual(await tiles.allTextContents(), [
    '备选着法', '最佳着', '严重失误', '理论着', '妙手', '将死', '偏离', '关键局面', '落败', '和棋',
    '优秀', '快速获胜', '挂子', '双向标记', '关键着', '强制着', '好棋', '不精确', '错失胜机', '失误',
    '认输', '尖锐局面', '威胁', '超时', '陷阱', '重复局面', '获胜', '警告', '均势', '错失机会',
  ]);
  await tiles.evaluateAll(tiles => Promise.all(tiles.map(el => el.querySelector('img').decode())));
  assert.ok(await panel.evaluate(el => el.clientWidth === el.scrollWidth));
  const options = await tiles.evaluateAll(items => items.map(e => ({ id: e.dataset.nag, image: e.querySelector('img').src })));
  assert.equal(new Set(options.map(o => o.image)).size, 30);
  assert.ok(options.every(o => new URL(o.image).pathname.startsWith('/assets/icons/') && o.image.endsWith('.svg')));
  for (const { id, image } of options) {
    const tile = panel.locator('[data-nag="' + id + '"]');
    await tile.click();
    assert.equal(await tile.getAttribute('aria-pressed'), 'true');
    assert.equal(await panel.locator('.nag-picker img').count(), 30);
    assert.equal(await panel.locator('.nag-picker button').count(), 34); // 30 tiles, expand, auto, clear, locate.
    assert.equal(await panel.locator('.nag-picker :is(input,select,.nag-variants,.show-pgn)').count(), 0);
    assert.doesNotMatch(await panel.locator('.nag-picker').textContent(), /PGN|\$\d+/);
    assert.equal(await first.getAttribute('data-manual-nag'), id);
    if (['brilliant', 'great', 'mistake', 'blunder'].includes(id)) {
      assert.equal(await first.locator('.mini-badge img').evaluate(el => el.src), image);
      assert.equal(await first.locator('.piece-icon').count(), 0);
    } else {
      assert.equal(await first.locator('.mini-badge').count(), 0);
      assert.equal(await first.locator('.piece-icon').count(), 1);
    }
    assert.equal(await atSquare(page, 'e4', '.nag-badge img').evaluate(el => el.src), image);
    assert.equal(await highlight(page, 'e4'), await highlight(page, 'e2'));
  }
  await button('双向标记').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.nag), 'great');
  await page.keyboard.press('Enter');
  assert.equal(await first.getAttribute('data-manual-nag'), 'great');
  await menu(page, '面板', '棋局');
  await first.locator('.mini-badge').hover();
  assert.match(await page.getByRole('tooltip').innerText(), /手动标记\s+关键着/);
  assert.equal(await page.getByRole('tooltip').locator('img').first().getAttribute('src'),
    await first.locator('.mini-badge img').getAttribute('src'));
  await first.locator('.mini-badge').click();
  assert.ok(await panel.isVisible());
  assert.equal(await page.getByRole('tooltip').count(), 0);
  await button('恢复自动评价').click();
  assert.equal((await save(page)).edits.annotations, undefined);
  // The unreviewed move has no automatic badge animation selectors.
  await load(page, p, 'without-analysis.plymotion');
  await annotateFromMenu(page, first);
  for (const tab of ['走子与 NAG', '路径', '标记与图片']) {
    await button(tab).click();
    if (tab === '路径') await button('添加路径').click();
    if (tab === '标记与图片') await button('添加标记').click();
    assert.equal(await panel.locator('select,[role="listbox"],[role="combobox"]').count(), 0);
    assert.ok(await panel.evaluate(el => el.clientWidth === el.scrollWidth));
  }
});

test('old PGN codes do not open a second palette or add text badges to moves, board or video', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4!? e5 $16 2. Nf3 $12 Nc6 $255 *'));
  Object.assign(p.output, { width: 384, height: 384, sound: false, showMove: false, showNames: false });
  p.edits.annotations = { [p.segments[0].id]: { nag: '$139' }, [p.segments[1].id]: { nag: 'mate-b' } };
  const { panel, button } = controls(page);
  await load(page, p);
  const first = page.locator('#moves [data-ply="1"]');
  await annotateFromMenu(page, first);
  await panel.locator('.nag-main').waitFor();
  assert.equal(await panel.locator('.nag-picker button[data-nag]').count(), 30);
  assert.equal(await panel.locator('.nag-picker input,.nag-picker .pgn-grid,.nag-picker .show-pgn').count(), 0);
  assert.equal(await button('无标记').getAttribute('aria-pressed'), 'true');
  assert.equal(await first.locator('.mini-badge').count(), 0);
  assert.equal(await page.locator('#moves .original-nag').count(), 0);
  assert.doesNotMatch(await page.locator('#moves').textContent(), /\$\d+/);
  assert.equal(await page.locator('#moves .mini-badge').count(), 0);
  assert.equal(await page.locator('#moves .piece-icon').count(), 4);
  assert.match(await page.locator('#moves [data-ply="2"]').getAttribute('aria-description'), /手动标记 将死/);
  const equal = page.locator('#moves [data-ply="3"]');
  assert.match(await equal.getAttribute('aria-description'), /棋谱标记 均势/);
  await equal.hover();
  const tooltip = page.getByRole('tooltip');
  assert.equal(await tooltip.locator('img').getAttribute('src'), nagImage('$10'));
  assert.equal(await tooltip.locator('b').textContent(), '均势');
  await button('定位标记').click();
  assert.equal(await atSquare(page, 'e4', '.nag-badge,.nag-notation').count(), 0);
  await menu(page, '面板', '镜头预览');
  await page.locator('.camera-preview-frame canvas').waitFor();
  assert.equal(await page.locator('.export-board :is(.nag-badge,.nag-notation)').count(), 0);
  await menu(page, '面板', '棋盘预览');
  await button('恢复自动评价').click();
  assert.equal(await button('陷阱').getAttribute('aria-pressed'), 'true');
  assert.match(await first.getAttribute('aria-description'), /棋谱标记 陷阱/);
  await page.keyboard.press('Control+z');
  assert.equal(await button('无标记').getAttribute('aria-pressed'), 'true');
  const saved = await save(page);
  assert.equal(saved.pgn, p.pgn);
  assert.deepEqual(saved.edits.annotations, p.edits.annotations);
  await button('均势').click();
  assert.match(await first.getAttribute('aria-description'), /手动标记 均势/);
  assert.equal((await save(page)).edits.annotations[p.segments[0].id].nag, '$10');
});

test('a manual badge shares the final king square with the real result, even after flip and in reduced motion', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 e5 2. Ke2 0-1'));
  const { button } = controls(page);
  await load(page, p);
  await annotateFromMenu(page, page.locator('#moves [data-ply="3"]'));
  await button('认输').click();
  assert.equal(await button('白方认输').count(), 0);
  await seekMs(page, p.segments[0].durationMs + p.segments[1].durationMs + 900);
  const at = selector => atSquare(page, 'e2', selector);
  const distinct = async () => {
    assert.match(await at('.nag-opposite img').getAttribute('src'), /resign_black/);
    assert.match(await at('.outcome-badge img').getAttribute('src'), /defeat_white/);
    const a = await at('.nag-opposite').boundingBox(), b = await at('.outcome-badge').boundingBox();
    assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x);
  };
  await distinct();
  await page.locator('#flip').click();
  await distinct();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#last').click();
  await distinct();
  const saved = await save(page);
  assert.deepEqual(saved.segments[2].snapshot.outcome, p.segments[2].snapshot.outcome);
  assert.equal(saved.pgn, p.pgn);
});

test('the large 10 by 3 SVG palette follows the current choice, closes on selection and respects Escape', async t => {
  const page = await editor(t);
  await load(page, make());
  const { panel, button } = controls(page);
  const first = page.locator('#moves [data-ply="1"]');
  await annotateFromMenu(page, first);
  const dialog = panel.getByRole('dialog', { name: '全部标记' });
  const sources = root => root.locator('.nag-main img').evaluateAll(imgs => imgs.map(img => img.getAttribute('src')));
  const dockIcons = await sources(panel);
  await button('展开全部标记').click();
  assert.deepEqual(await sources(dialog), dockIcons);
  const grid = dialog.getByRole('group', { name: '着法图标' });
  assert.deepEqual(await grid.evaluate(el => ['gridTemplateColumns', 'gridTemplateRows'].map(k =>
    getComputedStyle(el)[k].split(' ').length)), [10, 3]);
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.nag), 'excellent');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await first.getAttribute('data-manual-nag'), null);
  await button('展开全部标记').click();
  await dialog.getByRole('button', { name: '关键局面' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await button('关键局面').getAttribute('aria-pressed'), 'true');
  assert.match(await first.getAttribute('aria-description'), /手动标记 关键局面/);
  assert.equal(await first.locator('.piece-icon').count(), 1);
  await button('展开全部标记').click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.nag), 'critical');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+z');
  assert.equal(await first.getAttribute('data-manual-nag'), null);
});

test('384 × 384 grid edges keep exact square, path and fill colours on repeated seeks', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('[SetUp "1"]\n[FEN "7k/7p/8/8/8/8/P7/K7 w - - 0 1"]\n\n1. a3 h6 *'));
  Object.assign(p.output, { width: 384, height: 384, showNames: false, showMove: false, sound: false });
  p.edits.composition = { x: 0, y: 0, scale: 1, rotation: 0, background: '#1b1b1b', coordinates: false };
  const solid = color => ({ mode: 'solid', color, opacity: 1 });
  p.edits.annotations = { [p.segments[0].id]: {
    nag: 'critical',
    paths: { 'custom:line': { squares: ['e5', 'f5'], stepMs: 0, startMs: 0, holdMs: 800, paint: solid('#0000ff') } },
    marks: ['c5', 'd5', 'c4', 'd4'].map((square, i) => ({
      id: 'custom:' + square, square, shape: 'fill',
      paint: i % 2 ? solid('#ff0000') : { ...solid('#00ff00'), mode: 'linear', endColor: '#00ff00' },
    })),
  } };
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  const sample = async time => {
    await seekMs(page, time);
    await page.waitForFunction(ms => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === ms, time);
    const result = await page.locator('.camera-preview-frame canvas').evaluate((canvas, marked) => {
      const ctx = new OffscreenCanvas(384, 384).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0);
      const pixels = ctx.getImageData(0, 0, 384, 384).data;
      // The board spans 322.56 pixels. Both sides of every internal edge must
      // belong to one square, including intersections of four different fills.
      const cell = n => Math.floor(((n + .5) / 384 - .08) * 8 / .84);
      for (let y = 32; y < 352; y++) for (let x = 32; x < 352; x++) {
        const col = cell(x), row = cell(y);
        if (col < 2 || col > 6) continue; // Pieces and the badge are on the outer files.
        let expected = (row + col) % 2 ? 0x779556 : 0xebecd0;
        if (marked && (row === 3 || row === 4) && col < 4) expected = col === 2 ? 0x00ff00 : 0xff0000;
        if (marked && row === 3 && (col === 4 || col === 5)) expected = 0x0000ff;
        const i = (384 * y + x) * 4, actual = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
        if (expected !== actual) return { mismatch: { x, y, expected, actual } };
      }
      return { png: canvas.toDataURL() };
    }, time > 0);
    assert.equal(result.mismatch, undefined, JSON.stringify(result.mismatch));
    return result.png;
  };
  // Use frame boundaries at 30 fps. Compare PNG bytes without logging the full image on failure.
  const initial = await sample(0), active = await sample(500);
  await sample(600);
  assert.ok(await sample(500) === active);
  assert.ok(await sample(0) === initial);
});

test('squares keep an even size on every frame while the camera zooms slowly', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('[SetUp "1"]\n[FEN "7k/7p/8/8/8/8/P7/K7 w - - 0 1"]\n\n1. a3 h6 *'));
  Object.assign(p.output, { width: 512, height: 512, fps: 60, showNames: false, showMove: false, sound: false });
  p.edits.composition = { x: 0, y: 0, scale: 1, rotation: 0, background: '#1b1b1b', coordinates: false };
  p.edits.camera = { shakes: [], keys: [
    { time: 0, x: 0, y: 0, scale: 1, rotation: 0, easing: 'linear' },
    { time: 1000, x: 0, y: 0, scale: 1.2, rotation: 0, easing: 'linear' },
  ] };
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  for (const time of [150, 200, 250, 300, 350, 400, 450, 500, 550, 600]) {
    await seekMs(page, time);
    await page.waitForFunction(ms => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === ms, time);
    const borders = await page.locator('.camera-preview-frame canvas').evaluate(canvas => {
      const ctx = new OffscreenCanvas(512, 512).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0);
      // An empty rank below the centre. Mixed pixels tell where between them a border lies.
      const row = ctx.getImageData(0, 280, 512, 1).data;
      const light = x => (row[x * 4] - 119) / (235 - 119);
      const found = [];
      for (let x = 60; x < 452; x++) if ((light(x - 1) < .5) !== (light(x) < .5)) {
        let sum = 0;
        for (let k = -3; k < 3; k++) sum += light(x + k);
        found.push(light(x - 3) > .5 ? x + sum - 3 : x + 3 - sum);
      }
      return found;
    });
    assert.ok(borders.length >= 5, 'borders at ' + time + ': ' + borders);
    const widths = borders.slice(1).map((x, i) => x - borders[i]);
    assert.ok(Math.max(...widths) - Math.min(...widths) < .3, 'widths at ' + time + ': ' + widths);
  }
});
