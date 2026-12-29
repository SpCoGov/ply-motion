import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { NAG_ICONS } from '../web/lib/glyphs.ts';
import { createProject } from '../web/lib/project.ts';
import { pcmWave } from '../web/lib/video.ts';
import { editor, load, menu, save, assertNoUndo } from './editor-fixture.mjs';

const project = () => createProject(parsePgn('1. e4 e5 2. Nf3 Nc6 *'));
const popup = page => page.locator('.context-menu:not(.context-nags)');
const item = (page, name) => page.getByRole('menuitem', { name, exact: true });
const option = (page, name) => page.getByRole('menuitemradio', { name, exact: true });
const move = (page, ply) => page.locator(`#moves [data-ply="${ply}"]`);
const square = (page, name) => page.locator(`#board [data-sq="${name}"]`);
const right = async (page, locator, options = {}) => {
  await locator.click({ button: 'right', ...options });
  await popup(page).waitFor();
};
const escape = async page => {
  await page.keyboard.press('Escape');
  await popup(page).waitFor({ state: 'hidden' });
};
const choose = async (page, name) => {
  await item(page, name).click();
  await popup(page).waitFor({ state: 'hidden' });
};
const openNags = async page => {
  await item(page, '着法评价').hover();
  await page.locator('.context-nags').waitFor();
};
const time = page => page.locator('[aria-label="时间线播放头"]').getAttribute('aria-valuenow');

test('right-click and keyboard menus are dismissible and never change the current move or project on open', async t => {
  const page = await editor(t);
  await load(page, project());
  const first = move(page, 1), second = move(page, 2);
  await first.click();
  const before = await time(page);
  await right(page, second);
  assert.match(await popup(page).innerText(), /第 2 手 · e5/);
  assert.equal(await page.locator('.annotation-panel').count(), 0);
  await escape(page);
  assert.ok(await second.evaluate(el => el === document.activeElement));
  await second.press('Shift+F10');
  await popup(page).waitFor();
  for (const name of ['定位到此手', '重播此手', '着法评价']) {
    await page.keyboard.press('ArrowDown');
    await popup(page).locator(`[aria-label="${name}"]:focus`).waitFor();
  }
  await page.keyboard.press('ArrowRight');
  await page.locator('.context-nags').waitFor();
  await escape(page);
  assert.ok(await second.evaluate(el => el === document.activeElement));
  await right(page, first);
  await right(page, square(page, 'a2'));
  assert.match(await popup(page).innerText(), /a2 · 白兵/);
  await page.locator('.editor-topbar').click({ position: { x: 620, y: 4 } });
  await popup(page).waitFor({ state: 'hidden' });
  assert.equal(await time(page), before);
  assert.equal(await page.locator('#positionCount').textContent(), '1 / 4');
  await assertNoUndo(page);
  assert.doesNotMatch(await page.title(), / \*$/);
});

test('move menu uses just the 30 supplied SVGs and edits the clicked move, including none and automatic', async t => {
  const page = await editor(t), p = project();
  await load(page, p);
  const first = move(page, 1), second = move(page, 2);
  await second.click();
  await right(page, first);
  await openNags(page);
  const images = page.locator('.context-nag-grid img');
  assert.deepEqual(await images.evaluateAll(els => els.map(el => el.getAttribute('src'))),
    Object.values(NAG_ICONS).map(file => 'assets/icons/' + file));
  assert.equal(await images.count(), 30);
  await images.evaluateAll(els => Promise.all(els.map(el => el.decode())));
  await option(page, '妙手').click();
  assert.equal(await first.getAttribute('data-manual-nag'), 'brilliant');
  assert.equal(await second.getAttribute('data-manual-nag'), null);
  assert.equal(await page.locator('#positionCount').textContent(), '1 / 4');
  assert.ok(await square(page, 'e4').locator('img[src*="Brilliant"]').count());
  await right(page, square(page, 'e4'));
  await openNags(page);
  assert.equal(await option(page, '妙手').getAttribute('aria-checked'), 'true');
  await option(page, '无标记').click();
  assert.equal(await first.getAttribute('data-manual-nag'), 'none');
  await right(page, first);
  await openNags(page);
  await option(page, '自动').click();
  assert.equal(await first.getAttribute('data-manual-nag'), null);
  assert.equal((await save(page)).edits.annotations, undefined);
});

test('board menu targets the clicked square through flips, opens the new item and attaches images to that move', async t => {
  const page = await editor(t), p = project();
  await load(page, p);
  await right(page, square(page, 'e2'));
  await choose(page, '棋子属性');
  await page.locator('.inspector[data-object-id="piece:w:p:e2"]').waitFor();
  await right(page, square(page, 'a5'));
  await choose(page, '翻转棋盘');
  assert.equal(await page.locator('#board [data-sq]').first().getAttribute('data-sq'), 'h1');
  for (const cell of ['a5', 'b7']) {
    await right(page, square(page, cell));
    await choose(page, '添加格子标记');
    await page.locator(`.mark-choices [aria-pressed="true"][aria-label$="${cell}"]`).waitFor();
  }
  await right(page, square(page, 'a5'));
  await choose(page, '编辑此格标记');
  await page.locator('.mark-choices [aria-pressed="true"][aria-label$="a5"]').waitFor();
  await page.locator('.mark-choices [aria-label$="b7"]').click();
  await right(page, square(page, 'a5'));
  await choose(page, '编辑此格标记');
  await page.locator('.mark-choices [aria-pressed="true"][aria-label$="a5"]').waitFor();
  await right(page, square(page, 'd3'));
  await choose(page, '从此格添加路径');
  assert.equal(await page.getByLabel('路径格子', { exact: true }).inputValue(), 'd3');
  await right(page, square(page, 'h3'));
  const file = page.waitForEvent('filechooser');
  await choose(page, '添加格子图片…');
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  await (await file).setFiles({ name: 'tile.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.getByLabel('格子图片尺寸', { exact: true }).waitFor();
  const result = await save(page), a = result.edits.annotations[p.segments[0].id];
  assert.deepEqual(a.marks.map(m => [m.shape, m.square]), [['ring', 'a5'], ['ring', 'b7'], ['image', 'h3']]);
  assert.deepEqual(Object.values(a.paths)[0].squares, ['d3']);
  assert.equal(result.edits.assets.length, 1);
  await page.keyboard.press('Control+z');
  assert.equal((await save(page)).edits.assets, undefined);
});

test('clip menus keep multi-selection for duplicate/delete, support undo and leave it alone on dismissal', async t => {
  const page = await editor(t), p = project();
  await load(page, p);
  const bar = n => page.locator(`[data-clip-id="sound:${n}"]`);
  const selected = () => page.locator('.event-sound[aria-pressed="true"]').evaluateAll(items => items.map(el => el.dataset.clipId));
  await bar(1).click();
  await bar(2).click({ modifiers: ['Control'] });
  assert.deepEqual(await selected(), ['sound:1', 'sound:2']);
  await right(page, bar(3));
  await escape(page);
  assert.deepEqual(await selected(), ['sound:1', 'sound:2']);
  await right(page, bar(2));
  await choose(page, '复制片段');
  assert.equal((await save(page)).edits.copies.length, 2);
  const copies = page.locator('.event-sound[data-clip-id^="copy:"]');
  await right(page, copies.first());
  await choose(page, '删除所选项目');
  assert.equal(await copies.count(), 0);
  await page.keyboard.press('Control+z');
  assert.equal(await copies.count(), 2);
  await right(page, bar(3));
  await choose(page, '定位片段起点');
  assert.deepEqual(await selected(), ['sound:3']);
  await right(page, bar(3));
  await choose(page, '片段属性');
  await page.locator('.inspector[data-object-id="audio:sfx"]').waitFor();
  await right(page, bar(3));
  await choose(page, '删除片段');
  assert.equal(await bar(3).count(), 0);
  assert.equal(await bar(2).count(), 1);
});

test('the move list and context menu load bundled JetBrains Mono without clipping shortcuts', async t => {
  const page = await editor(t);
  await right(page, page.locator('.timeline-ruler .track-lane'), { position: { x: 360, y: 12 } });
  const result = await popup(page).evaluate(async el => {
    const faces = await document.fonts.load('400 13px "JetBrains Mono"', 'Nf3');
    const items = [document.querySelector('#moves .move-san'), el.querySelector('.context-title span'), el.querySelector('kbd')];
    return {
      loaded: faces.some(face => face.status === 'loaded'),
      mono: items.every(item => getComputedStyle(item).fontFamily.startsWith('"JetBrains Mono"')),
      fits: [el, ...el.querySelectorAll('.ui-menu-item')].every(item => item.scrollWidth <= item.clientWidth),
    };
  });
  assert.deepEqual(result, { loaded: true, mono: true, fits: true });
});

test('track menus honor inherited locks and beat commands use the clicked frame without seeking on open', async t => {
  const page = await editor(t), p = project();
  await load(page, p);
  const beats = page.locator('[data-track-id="beats"]');
  const ruler = page.locator('.timeline-ruler .track-lane');
  const timeBefore = await time(page);
  await right(page, ruler, { position: { x: 360, y: 12 } });
  const stamp = Number((await popup(page).locator('.context-title span').innerText()).split(' ')[0]);
  assert.ok(stamp > 0 && stamp < 3);
  await choose(page, '在此添加节拍');
  assert.equal(await time(page), timeBefore);
  const marker = beats.locator('.beat-marker');
  assert.equal((Number(await marker.getAttribute('data-time')) / 1000).toFixed(3), stamp.toFixed(3));
  await right(page, beats.locator('.track-name'));
  await choose(page, '锁定轨道');
  await right(page, marker);
  assert.equal(await item(page, '删除节拍').getAttribute('aria-disabled'), 'true');
  await choose(page, '播放头移到这里');
  assert.equal((Number(await time(page)) / 1000).toFixed(3), stamp.toFixed(3));
  await right(page, beats.locator('.track-name'));
  await choose(page, '解锁轨道');
  await right(page, marker);
  await choose(page, '删除节拍');
  assert.equal(await marker.count(), 0);
  await right(page, ruler, { position: { x: 250, y: 12 } });
  await choose(page, '撤销');
  assert.equal(await marker.count(), 1);
  await right(page, page.locator('[data-track-id="audio:sfx"] .track-name'));
  await choose(page, '锁定轨道');
  await right(page, page.locator('.event-sound').first());
  for (const name of ['复制片段', '删除片段']) assert.equal(await item(page, name).getAttribute('aria-disabled'), 'true');
});

test('locked annotations and automatic camera keys can be inspected without editing them', async t => {
  const page = await editor(t), p = project();
  p.edits.trackStates = { board: { locked: true } };
  p.edits.camera = { keys: [], shakes: [], follow: { enabled: true, moves: {} } };
  await load(page, p);
  await right(page, square(page, 'd3'));
  for (const name of ['添加格子标记', '添加格子图片…', '从此格添加路径', '着法评价']) {
    assert.equal(await item(page, name).getAttribute('aria-disabled'), 'true');
  }
  await choose(page, '编辑棋盘标注');
  await page.locator('.annotation-status').waitFor();
  const key = page.locator('[data-track-id="camera"] .camera-marker').nth(1);
  await right(page, key);
  assert.equal(await item(page, '删除镜头关键帧').getAttribute('aria-disabled'), 'true');
  await choose(page, '播放头移到这里');
  assert.equal(Number(await time(page)), Number(await key.getAttribute('data-time')));
  assert.equal((await save(page)).edits.annotations, undefined);
});

test('music menu and track controls reuse project history and leave beat marks intact', async t => {
  const page = await editor(t), p = project();
  p.edits.assets = [{ id: 'custom:tune', kind: 'audio', source: { kind: 'embedded', name: 'music.wav', durationMs: 1000,
    data: 'data:audio/wav;base64,' + Buffer.from(pcmWave(new Float32Array(48000))).toString('base64') } }];
  p.edits.music = { assetId: 'custom:tune', startMs: 200, durationMs: 1000, offsetMs: 0, volume: .6 };
  p.edits.beats = [550, 900];
  await load(page, p);
  const clip = page.locator('.music-body');
  await right(page, clip);
  await choose(page, '定位音乐起点');
  assert.equal(Number(await time(page)), 200);
  await right(page, clip);
  await choose(page, '音乐与卡点');
  await page.locator('#music-settings').waitFor();
  await right(page, page.locator('[data-track-id="music"] .track-name'));
  await choose(page, '静音');
  await right(page, clip);
  assert.equal(await item(page, '波纹删除').count(), 1);
  await choose(page, '删除');
  const saved = await save(page);
  assert.equal(saved.edits.music, undefined);
  assert.deepEqual(saved.edits.beats, p.edits.beats);
  await page.keyboard.press('Control+z');
  await clip.waitFor();
  assert.equal((await save(page)).edits.trackStates.music.muted, true);
});

test('docked and detached preview menus share frame controls and return to the workspace', async t => {
  const page = await editor(t);
  await load(page, project());
  await menu(page, '面板', '镜头预览');
  const frame = page.locator('.camera-preview-frame canvas');
  await right(page, frame);
  await choose(page, '下一帧');
  assert.ok(Number(await time(page)) > 0);
  await right(page, frame);
  const created = page.context().waitForEvent('page');
  await choose(page, '独立镜头预览');
  const detached = await created;
  const canvas = detached.locator('.camera-preview-frame canvas');
  await right(detached, canvas);
  await choose(detached, '回到开头');
  await page.waitForFunction(() => document.querySelector('[aria-label="时间线播放头"]').getAttribute('aria-valuenow') === '0');
  await right(detached, canvas);
  const closed = detached.waitForEvent('close');
  await item(detached, '返回主窗口').click();
  await closed;
  await frame.waitFor();
});

test('right-clicking a key in a combined piece track edits only the motion containing that key', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('1. e4 a5 2. e5 a4 *'));
  await load(page, p);
  await right(page, square(page, 'e2'));
  await choose(page, '棋子属性');
  await page.locator('.inspector .time-toggle').click();
  const keys = page.locator('.inspector [data-property="position"] .property-key-lane button');
  const original = await keys.count();
  const owner = await keys.last().getAttribute('data-motion-clip');
  assert.notEqual(owner, await keys.first().getAttribute('data-motion-clip'));
  await right(page, keys.last());
  await choose(page, '删除此关键帧');
  assert.equal(await keys.count(), original - 1);
  assert.deepEqual(Object.keys((await save(page)).edits.clips), [owner]);
  await page.keyboard.press('Control+z');
  assert.equal(await keys.count(), original);
  assert.equal(await page.locator('.property-keyframe,[data-track-id*="/property/"]').count(), 0);
  const row = page.locator('.inspector [data-property="position"]');
  const label = row.locator('.property-value > label');
  await right(page, label);
  await choose(page, '锁定属性');
  assert.ok(await row.getByRole('button', { name: '添加坐标关键帧' }).isDisabled());
  await right(page, label);
  await choose(page, '解锁属性');
  await right(page, label);
  await choose(page, '隐藏属性动画');
  assert.equal(await row.getAttribute('data-hidden'), 'true');
  await right(page, label);
  await choose(page, '显示属性动画');
  assert.equal(await row.getAttribute('data-hidden'), 'false');
  await right(page, keys.last());
  await choose(page, '删除此关键帧');
  assert.deepEqual(Object.keys((await save(page)).edits.clips), [owner]);
});

test('the text menu works inside the PGN dialog, reads only on paste, supports undo and does not close the dialog on Escape', async t => {
  const page = await editor(t, () => {
    window.clipboardReads = 0;
    window.clipboardText = '1. d4 d5 *';
    Object.defineProperty(navigator, 'clipboard', { value: {
      readText: async () => { window.clipboardReads++; return window.clipboardText; },
      writeText: async text => { window.clipboardText = text; },
    } });
  });
  await menu(page, '工程', '载入 PGN…');
  const pgn = page.locator('#pgn');
  await pgn.fill('1. e4 e5 *');
  await right(page, pgn);
  await escape(page);
  assert.ok(await pgn.isVisible());
  assert.equal(await page.evaluate(() => window.clipboardReads), 0);
  await right(page, pgn);
  await choose(page, '全选');
  await pgn.press('Shift+F10');
  await choose(page, '粘贴');
  assert.equal(await pgn.inputValue(), '1. d4 d5 *');
  assert.equal(await page.evaluate(() => window.clipboardReads), 1);
  await pgn.press('Control+z');
  assert.equal(await pgn.inputValue(), '1. e4 e5 *');
  await pgn.selectText();
  await pgn.press('Shift+F10');
  await choose(page, '剪切');
  assert.equal(await page.evaluate(() => window.clipboardText), '1. e4 e5 *');
  assert.equal(await pgn.inputValue(), '');
  await right(page, pgn);
  assert.equal(await item(page, '复制').getAttribute('aria-disabled'), 'true');
  await choose(page, '粘贴');
  assert.equal(await pgn.inputValue(), '1. e4 e5 *');
});

test('menus stay inside the viewport and keyboard shortcuts apply to the clicked clip', async t => {
  const page = await editor(t);
  await load(page, project());
  const clip = page.locator('[data-clip-id="sound:2"]');
  await right(page, clip);
  await page.keyboard.press('Control+d');
  await popup(page).waitFor({ state: 'hidden' });
  const saved = await save(page);
  assert.deepEqual(saved.edits.copies.map(c => c.sourceId), ['sound:2']);
  await page.setViewportSize({ width: 960, height: 620 });
  const segment = page.locator('.timeline-segment').last();
  const inView = async locator => {
    const box = await locator.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 960 && box.y + box.height <= 620, JSON.stringify(box));
  };
  // The focused segment can be partly outside the viewport while the dock is resizing.
  await segment.dispatchEvent('contextmenu');
  await popup(page).waitFor();
  await inView(popup(page));
  await escape(page);
  await segment.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: 950, clientY: 609,
  })));
  await openNags(page);
  await inView(popup(page));
  await inView(page.locator('.context-nags'));
  await page.setViewportSize({ width: 1000, height: 690 });
  await popup(page).waitFor({ state: 'hidden' });
});

test('a NAG ring lets a right-click through its transparent center to the visible piece', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('1. e4 d5 2. exd5 Qxd5 3. Nc3 Qd8 *'));
  p.edits.annotations = { [p.segments[4].id]: { nag: 'best' } };
  await load(page, p);
  await move(page, 5).click();
  const cell = square(page, 'c3');
  assert.equal(await cell.locator('.nag-ring').count(), 1);
  await right(page, cell);
  assert.match(await popup(page).innerText(), /c3 · 白马/);
  await choose(page, '棋子属性');
  await page.locator('.inspector[data-object-id="piece:w:n:b1"]').waitFor();
  assert.ok(await page.locator('.inspector .property-key-lane [data-motion-clip^="move:5:"]').count());
});
