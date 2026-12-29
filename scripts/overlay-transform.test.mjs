import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject } from '../web/lib/project.ts';
import { editor, load, menu, openPreview, save, verifyExportFrame, seekMs } from './editor-fixture.mjs';

const project = () => createProject(parsePgn('1. e4 d5 2. exd5 *'));
const board = page => page.locator('.board-viewport:visible');
const camera = page => page.locator('.camera-preview-frame canvas[data-time-ms]');
const outline = page => page.locator('.preview-selection:visible');
const field = (page, name) => page.getByLabel(name, { exact: true });
const handle = (page, key) => outline(page).locator('[data-handle="' + key + '"]');
const close = (a, b, tol = 1) => assert.ok(Math.abs(a - b) <= tol, a + ' expected within ' + tol + ' of ' + b);
const mid = async el => {
  const r = await el.boundingBox();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
const press = async (page, { x, y }, dx, dy) => {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
};
const drag = async (...args) => { await press(...args); await args[0].mouse.up(); };
const select = async (page, id) => {
  await page.locator('[data-annotation-key="overlay/' + id + '"]').click();
  await outline(page).waitFor();
};

// The preview can still be fitting itself after a layout change.
async function frame(view) {
  await view.waitFor();
  return view.evaluate(async el => {
    let r = el.getBoundingClientRect();
    for (let stable = 0; stable < 4;) {
      await new Promise(requestAnimationFrame);
      const next = el.getBoundingClientRect();
      stable = ['x', 'y', 'width', 'height'].every(k => next[k] === r[k]) ? stable + 1 : 0;
      r = next;
    }
    const w = el.width ?? r.width, h = el.height ?? r.height;
    const scale = Math.min(r.width / w, r.height / h);
    return { x: r.x + (r.width - w * scale) / 2, y: r.y + (r.height - h * scale) / 2,
      width: w * scale, height: h * scale };
  });
}

async function imageAsset(page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 200; c.height = 100;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#22bb66'; ctx.fillRect(100, 0, 100, 100);
    return c.toDataURL();
  });
  return { id: 'custom:logo', kind: 'image', source: { kind: 'embedded', name: 'logo.png', data } };
}

test('board text keeps its selection after leaving the inspector, drags live, cancels and undoes in one step', async t => {
  const page = await editor(t), p = project();
  const item = { ...newOverlay(0), id: 'caption', text: '中路突破', y: 450, fontSize: 66 };
  p.edits.overlays = [item];
  await load(page, p);
  await board(page).locator('.board-overlay canvas').waitFor();
  const r = await frame(board(page));
  await page.mouse.click(r.x + r.width / 2, r.y + r.height * .48);
  await page.locator('.overlay-inspector textarea:focus').waitFor();
  assert.equal(await field(page, '文字内容').inputValue(), item.text);
  const at = await mid(outline(page)), box = await frame(board(page));
  await press(page, at, .12 * box.width, -.08 * box.height);
  await page.waitForFunction(() => +document.querySelector('[aria-label="叠加横坐标"]')?.value > 600);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  close((await mid(outline(page))).x, at.x);
  assert.equal(await field(page, '叠加横坐标').inputValue(), '500');
  await field(page, '文字内容').focus();
  await drag(page, at, .12 * box.width, -.08 * box.height);
  close(+await field(page, '叠加横坐标').inputValue(), 620);
  close(+await field(page, '叠加纵坐标').inputValue(), 370);
  await page.keyboard.press('Control+z');
  assert.equal(await field(page, '叠加横坐标').inputValue(), '500');
  assert.equal(await field(page, '叠加纵坐标').inputValue(), '450');
  await page.keyboard.press('Control+y');
  const saved = (await save(page)).edits.overlays[0];
  close(saved.x, 620); close(saved.y, 370);
  assert.deepEqual({ ...saved, x: item.x, y: item.y }, item);
  assert.equal(await page.locator('#timePosition').inputValue(), '0.000');
  // The numeric input stays in edit mode right up to pointerdown.
  const size = field(page, '文字字号');
  await size.click(); await size.fill('54');
  await page.keyboard.down('Shift');
  await drag(page, await mid(outline(page)), .10 * box.width, .04 * box.height);
  await page.keyboard.up('Shift');
  close(+await field(page, '叠加横坐标').inputValue(), 720);
  close(+await field(page, '叠加纵坐标').inputValue(), 370);
  assert.equal(await size.inputValue(), '54');
  await page.keyboard.press('Control+z');
  assert.equal(await size.inputValue(), '54');
  close(+await field(page, '叠加横坐标').inputValue(), 620);
});

test('all four rotated corners pin the opposite corner, scale rich text and snap rotation about the centre', async t => {
  const page = await editor(t), p = project();
  p.output.width = 1280; p.output.height = 720;
  const item = { ...newOverlay(0), id: 'rich', text: '进攻！\ne4', align: 'right', x: 600, y: 390, rotation: 20,
    fontSize: 40, letterSpacing: 2, strokeWidth: 2, runs: [{ start: 0, end: 2, style: { fontSize: 55, color: '#ffee44' } }] };
  p.edits.overlays = [item];
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  await frame(camera(page));
  await select(page, item.id);
  for (const [key, opposite] of [['se', 'nw'], ['nw', 'se'], ['ne', 'sw'], ['sw', 'ne']]) {
    const corner = await mid(handle(page, key)), pin = await mid(handle(page, opposite));
    const size = +await field(page, '文字字号').inputValue();
    const prev = await camera(page).elementHandle();
    await drag(page, corner, (corner.x - pin.x) * .12, (corner.y - pin.y) * .12);
    await prev.waitForElementState('hidden');
    await outline(page).waitFor();
    const other = await mid(handle(page, opposite));
    close(other.x, pin.x); close(other.y, pin.y);
    assert.ok(+await field(page, '文字字号').inputValue() > size * 1.09);
  }
  const center = await mid(outline(page)), rotation = await mid(handle(page, 'rotate'));
  await page.keyboard.down('Shift');
  await drag(page, rotation, center.x + 65 - rotation.x, center.y - rotation.y);
  await page.keyboard.up('Shift');
  await outline(page).waitFor();
  const result = await mid(outline(page));
  close(result.x, center.x); close(result.y, center.y);
  const saved = parseProject(JSON.stringify(await save(page))).edits.overlays[0];
  assert.equal(saved.rotation, 90);
  const factor = saved.fontSize / item.fontSize;
  assert.ok(factor > 1.4);
  close(saved.runs[0].style.fontSize, 55 * factor, .001);
  close(saved.letterSpacing, factor * 2, .001);
  close(saved.strokeWidth, factor * 2, .001);
  assert.equal(saved.runs[0].style.color, '#ffee44');
});

test('board layers pass through transparent pixels, respect locks and timing, and allow image transforms', async t => {
  const page = await editor(t), p = project(), asset = await imageAsset(page);
  const logo = { ...newOverlay(0, asset.id), id: 'logo', y: 430, width: 300, durationMs: 700 };
  const label = { ...newOverlay(0), id: 'label', text: '文字在这里', y: 440, fontSize: 65 };
  p.edits.assets = [asset];
  p.edits.overlays = [logo, label, { ...label, id: 'hidden' }, { ...label, id: 'covered', y: 290 }];
  p.edits.visualLayers = [
    { id: 'v:off', band: 'screen', keys: ['overlay/hidden'], hidden: true },
    { id: 'v:logo', band: 'screen', keys: ['overlay/logo'] },
    { id: 'v:text', band: 'screen', keys: ['overlay/label'], locked: true },
    { id: 'v:low', band: 'underlay', keys: ['overlay/covered'] },
  ];
  await load(page, p);
  await board(page).locator('[data-overlay-id=logo] canvas').waitFor();
  const r = await frame(board(page));
  assert.equal(await board(page).locator('.board-overlay').count(), 3);
  await page.mouse.click(r.x + .5 * r.width, r.y + .32 * r.height);
  assert.equal(await page.locator('.overlay-inspector').count(), 0);
  await page.mouse.click(r.x + .43 * r.width, r.y + .48 * r.height);
  await page.locator('.overlay-inspector[data-overlay-id=label]').waitFor();
  assert.ok(await field(page, '文字内容').isDisabled());
  assert.ok(await handle(page, 'se').isHidden());
  await drag(page, { x: r.x + .58 * r.width, y: r.y + .48 * r.height }, r.width * .10, r.height * .08);
  await page.locator('.overlay-inspector[data-overlay-id=logo]').waitFor();
  await handle(page, 'nw').waitFor();
  close(+await field(page, '叠加横坐标').inputValue(), 600);
  close(+await field(page, '叠加纵坐标').inputValue(), 510);
  const pin = await mid(handle(page, 'se'));
  await drag(page, await mid(handle(page, 'nw')), -32, -16);
  const other = await mid(handle(page, 'se'));
  close(other.x, pin.x); close(other.y, pin.y);
  const rect = await outline(page).boundingBox();
  close(rect.width, 2 * rect.height);
  await drag(page, await mid(handle(page, 'rotate')), 30, 10);
  const saved = await save(page);
  assert.ok(saved.edits.overlays[0].width > logo.width);
  assert.ok(saved.edits.overlays[0].rotation > 10);
  assert.deepEqual(saved.edits.overlays[1], label);
  await seekMs(page, 700);
  await board(page).locator('.board-overlay[data-overlay-id=logo]').waitFor({ state: 'detached' });
  assert.ok(await outline(page).isHidden());
});

test('fading the native board reveals an image beneath it and never fades the caption above it', async t => {
  const page = await editor(t), p = project(), asset = await imageAsset(page);
  p.edits.assets = [asset];
  p.edits.objects.board = { tracks: { opacity: [
    { time: 0, value: 0, easing: 'linear' }, { time: 1000, value: 1, easing: 'linear' },
  ] } };
  p.edits.overlays = [
    { ...newOverlay(0, asset.id), width: 400, y: 200, id: 'under' },
    { ...newOverlay(0), text: '保留文字', y: 520, id: 'text', color: '#ff20d0', fontSize: 80 },
  ];
  p.edits.visualLayers = [{ id: 'v:low', band: 'underlay', keys: ['overlay/under'] }];
  await load(page, p);
  const composite = board(page).locator('.board-composite');
  await composite.waitFor();
  const r = await frame(board(page));
  const pixel = (x, y) => composite.evaluate((c, [x, y]) =>
    [...c.getContext('2d').getImageData(x * c.width, y * c.height, 1, 1).data], [x, y]);
  await page.waitForFunction(() => {
    const c = document.querySelector('.board-composite');
    return c?.getContext('2d').getImageData(.6 * c.width, .3 * c.height, 1, 1).data[3] === 255;
  });
  assert.deepEqual(await pixel(.6, .3), [34, 187, 102, 255]);
  assert.equal((await pixel(.48, .43))[3], 0);
  await seekMs(page, 500);
  close((await pixel(.48, .43))[3], 128);
  assert.equal((await pixel(.6, .3))[3], 255);
  assert.ok(await composite.evaluate(c => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] === 255 && data[i + 1] === 32 && data[i + 2] === 208 && data[i + 3] === 255) return true;
    return false;
  }));
  await page.mouse.click(r.x + r.width * .5, r.y + r.height * .55);
  await page.locator('.overlay-inspector[data-overlay-id=text]').waitFor();
  await seekMs(page, 1000);
  await composite.waitFor({ state: 'detached' });
  await board(page).locator('[data-overlay-id=text] canvas').waitFor();
  assert.ok(!await page.locator('#board').evaluate(el => el.classList.contains('board-composite-source')));
});

test('a detached view commits in output coordinates and the board follows undo in the main editor', async t => {
  const page = await editor(t), p = project();
  p.output.width = 720; p.output.height = 1280;
  p.edits.overlays = [{ ...newOverlay(0), text: '落子', id: 'title', y: 450, fontSize: 65 }];
  await load(page, p);
  const other = await openPreview(page);
  const r = await frame(camera(other));
  const start = { x: r.x + .5 * r.width, y: r.y + .46 * r.height };
  // Simulate a stale frame: the host must reject this version and the child
  // must roll back its draft even when the host's time and revision stay put.
  await other.evaluate(() => {
    const send = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (value) {
      if (value?.action === 'commit-transform') {
        BroadcastChannel.prototype.postMessage = send;
        value = { ...value, revision: value.revision - 1 };
      }
      return send.call(this, value);
    };
  });
  await drag(other, start, r.width * .12, -r.height * .06);
  await other.waitForFunction(x => {
    const rect = document.querySelector('.preview-selection')?.getBoundingClientRect();
    return rect?.width && Math.abs(rect.x + rect.width / 2 - x) < 1;
  }, start.x);
  assert.equal(await field(page, '叠加横坐标').inputValue(), '500');
  await drag(other, start, r.width * .15, r.height * .08);
  await page.waitForFunction(() => +document.querySelector('[aria-label="叠加横坐标"]')?.value > 630);
  await outline(other).waitFor();
  close(+await field(page, '叠加横坐标').inputValue(), 650);
  close(+await field(page, '叠加纵坐标').inputValue(), 530);
  await page.bringToFront();
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelector('[aria-label="叠加横坐标"]')?.value === '500');
  const boardBox = await frame(board(page));
  close((await mid(outline(page))).x, boardBox.x + boardBox.width / 2);
  await other.bringToFront();
  await outline(other).waitFor();
  close((await mid(outline(other))).x, start.x);
  await other.close();
});

test('mixing styles on a selection, inserting text and reloading preserve the same pixels in preview and export', async t => {
  const page = await editor(t), p = project();
  p.output.width = 640; p.output.height = 360; p.output.sound = false;
  const item = { ...newOverlay(0), id: 'rich', text: '中路突破\n1. e4', x: 700, y: 270, fontSize: 48, rotation: -12 };
  p.edits.overlays = [item];
  await load(page, p);
  await board(page).locator('.board-overlay canvas').waitFor();
  await select(page, item.id);
  const text = field(page, '文字内容');
  const button = name => page.getByRole('button', { name, exact: true });
  const set = async (key, value) => {
    const input = field(page, key);
    await input.click();
    await input.fill(String(value));
    await input.press('Enter');
  };
  const selectText = async (start, end) => {
    await text.focus();
    await text.evaluate((el, args) => el.setSelectionRange(...args), [start, end]);
    await page.locator('.text-toolbar[data-scope=selection]').waitFor();
  };
  await selectText(0, 2);
  await text.press('Control+b');
  await text.press('Control+u');
  await button('斜体').click();
  await field(page, '文字颜色').fill('#ffd338');
  await set('文字字号', 64);
  await set('文字字距', 3);
  await set('描边宽度', 2.5);
  await field(page, '描边颜色').fill('#102030');
  await set('文字字体', 'Microsoft YaHei');
  await set('文字行距', 1.6);
  await field(page, '叠加对齐').selectOption('right');
  await text.focus();
  await text.evaluate(el => el.setSelectionRange(1, 1));
  await page.keyboard.insertText('间');
  await page.locator('.text-toolbar[data-scope=all]').waitFor();
  assert.equal(await button('粗体').getAttribute('aria-pressed'), 'mixed');
  const rich = await save(page);
  const expected = { ...item, text: '中间路突破\n1. e4', lineHeight: 1.6, align: 'right',
    runs: [{ start: 0, end: 3, style: { fontWeight: 700, italic: true, underline: true, fontFamily: 'Microsoft YaHei',
      color: '#ffd338', fontSize: 64, letterSpacing: 3, strokeWidth: 2.5, strokeColor: '#102030' } }] };
  assert.deepEqual(rich.edits.overlays[0], expected);
  await selectText(0, 3);
  await button('清除局部格式').click();
  assert.ok(await button('清除局部格式').isDisabled());
  await text.press('Control+z');
  assert.deepEqual((await save(page)).edits.overlays[0], expected);
  await load(page, rich, 'reloaded.plymotion');
  const pixels = c => {
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let yellow = 0, white = 0, border = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 255 && data[i + 1] === 211 && data[i + 2] === 56) yellow++;
      if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) white++;
      if (data[i] === 16 && data[i + 1] === 32 && data[i + 2] === 48) border++;
    }
    return [yellow, white, border];
  };
  const painted = await board(page).locator('.board-overlay canvas').evaluate(pixels);
  assert.ok(painted.every(count => count > 20), painted.join());
  await menu(page, '面板', '镜头预览');
  await camera(page).waitFor();
  await select(page, item.id);
  assert.ok((await camera(page).evaluate(pixels)).every(count => count > 20));
  await verifyExportFrame(page, 0, await camera(page).evaluate(c => c.toDataURL()));
});
