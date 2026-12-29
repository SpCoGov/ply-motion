import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { applyEdit, createHistory } from '../web/lib/editing.ts';
import { createProject, parseProject, projectSounds, projectTimeMap, serializeProject } from '../web/lib/project.ts';
import { createPlayback } from '../web/lib/playback.ts';
import { exportSpan, markPoint, workBounds } from '../web/lib/work-area.ts';
import { readBindings, defaultBindings } from '../web/lib/shortcuts.ts';
import { editor, load, menu, save, seekMs, playheadMs, assertNoUndo } from './editor-fixture.mjs';

function shortProject() {
  const p = createProject(parsePgn('1. e4 e5 *'));
  Object.assign(p.output, { width: 256, height: 256, fps: 30, sound: false });
  return p;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const bounds = page => page.locator('.work-handle').evaluateAll(els => els.map(el => Number(el.getAttribute('aria-valuenow'))));
const time = playheadMs;
const seek = async (page, ms) => {
  await seekMs(page, ms);
  await page.locator('.timeline-scroll').focus();
};

test('timeline timecode is a single seconds field, supports scrubbing and cancellation, and leaves history alone', async t => {
  const page = await editor(t), p = shortProject();
  p.edits.workArea = { inMs: 0, outMs: 48020 };
  await load(page, p);
  const toolbar = page.locator('.timeline-toolbar'), clock = toolbar.getByRole('group', { name: '时间码' });
  const field = clock.getByLabel('播放时间（秒）');
  assert.equal(await clock.locator('input').count(), 1);
  assert.equal(await clock.locator('output').textContent(), '48.020 s');
  assert.doesNotMatch(await toolbar.innerText(), /ms|视图|吸附|复制|删除/);
  assert.equal(await toolbar.locator('select, button:not(.work-fields button)').count(), 0);
  assert.ok(await toolbar.getByLabel('跟随播放').isVisible());
  await field.click();
  await field.pressSequentially('1.019');
  await field.press('Enter');
  assert.equal(await playheadMs(page), 1019);
  assert.equal(await field.inputValue(), '1.019');
  assert.ok(await field.evaluate(el => el.validity.valid));
  await seekMs(page, 29698 + 2 / 3);
  assert.equal(await field.inputValue(), '29.699');
  const precise = await playheadMs(page);
  assert.ok(Math.abs(precise - (29698 + 2 / 3)) < .00001);
  await field.click();
  await field.fill('2.2');
  assert.equal(await playheadMs(page), 2200);
  await field.press('Escape');
  assert.equal(await playheadMs(page), precise);
  await field.click();
  await field.fill('80');
  await field.press('Enter');
  assert.equal(await playheadMs(page), precise);
  const box = await field.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 5 });
  await page.mouse.up();
  assert.ok(Math.abs(await playheadMs(page) - precise - 500) < .001);
  await assertNoUndo(page);
  assert.deepEqual((await save(page)).edits, p.edits);
});

test('work area extends the clock without retiming moves, round-trips, undoes and rejects malformed points', () => {
  const p = shortProject(), history = createHistory(), map = projectTimeMap(p);
  const marked = applyEdit(p, edits => { edits.workArea = { inMs: 500, outMs: 30000 }; });
  assert.deepEqual(projectTimeMap(marked), { ...map, duration: 30000 });
  assert.equal(projectTimeMap(marked, 2).duration, 15000);
  assert.deepEqual(parseProject(serializeProject(marked)), marked);
  history.push(p, marked);
  const undone = history.undo(marked);
  assert.equal(undone.edits.workArea, undefined);
  assert.deepEqual(history.redo(undone), marked);
  assert.deepEqual(projectTimeMap(applyEdit(p, edits => { edits.workArea = { outMs: 500 }; })), map);
  assert.deepEqual(markPoint({ outMs: 500 }, 'inMs', 600), { inMs: 600 });
  assert.deepEqual(markPoint({ inMs: 600 }, 'outMs', 500), { outMs: 500 });
  assert.deepEqual(workBounds(undefined, 1234), { start: 0, end: 1234 });
  for (const bad of [{}, null, [], { outMs: 0 }, { inMs: -1 }, { inMs: 3, outMs: 3 },
    { inMs: 10, outMs: 9 }, { inMs: '1' }, { outMs: 120000001 }, { start: 0 }]) {
    assert.throws(() => parseProject(JSON.stringify({ ...p, edits: { ...p.edits, workArea: bad } })));
  }
  const { markIn, ...older } = defaultBindings;
  const loaded = readBindings({ ...older, mark: ['I'] });
  assert.deepEqual(loaded.mark, ['I']);
  assert.deepEqual(loaded.markIn, ['Alt+[']);
});

test('the playback clock wraps inside the marked interval and reschedules sound without resetting the play button', () => {
  let now = 0, tick, loop = true;
  const scheduled = [], states = [];
  const clock = createPlayback({ duration: 800, now: () => now,
    sample() {}, requestFrame: cb => { tick = cb; return 1; }, cancelFrame() {},
    onStart: (from, until) => scheduled.push([from, until]), onState: active => states.push(active) });
  clock.seek(200);
  clock.play(500, undefined, () => loop ? 200 : undefined);
  now = 650; tick();
  assert.equal(clock.time, 250);
  assert.deepEqual(scheduled, [[200, 500], [250, 500]]);
  assert.deepEqual(states, [true]);
  loop = false;
  now = 950; tick();
  assert.equal(clock.time, 500);
  assert.deepEqual(states, [true, false]);
  assert.deepEqual(exportSpan({ duration: 15000, frames: 451 }, { fps: 30, speed: 2 }, { inMs: 1000, outMs: 30000 }),
    { start: 1000, end: 30000, duration: 14500, frames: 435 });
});

test('dragging the brackets extends empty time, dragging the band shifts it and double-click restores the content', async t => {
  const page = await editor(t), p = shortProject(), natural = projectTimeMap(p).duration;
  await load(page, p);
  await button(page, '适应时间线').click();
  const drag = async (selector, dx, cancel = false) => {
    const b = await page.locator(selector).boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 6 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  await drag('[data-work-point=inMs]', 200);
  await drag('[data-work-point=outMs]', 75);
  const [a, b] = await bounds(page);
  assert.ok(a > 0 && b > natural);
  assert.equal(Number(await page.locator('#timePosition').getAttribute('max')), Math.ceil(b) / 1000);
  await drag('.work-fill', -60, true);
  assert.deepEqual(await bounds(page), [a, b]);
  await drag('.work-fill', -60);
  const [c, d] = await bounds(page);
  assert.ok(c < a && Math.abs((d - c) - (b - a)) < .001);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await bounds(page), [a, b]);
  const saved = await save(page);
  assert.deepEqual(saved.edits.workArea, { inMs: a, outMs: b });
  await load(page, saved, 'range.plymotion');
  assert.deepEqual(await bounds(page), [a, b]);
  await page.locator('.work-fill').dblclick();
  assert.deepEqual(await bounds(page), [0, natural]);
  assert.equal((await save(page)).edits.workArea, undefined);
});

test('I/O, navigation, individual clears and range playback follow the ruler without cutting the rest of the project', async t => {
  const page = await editor(t), p = shortProject(), natural = projectTimeMap(p).duration;
  await load(page, p);
  await seek(page, 300);
  await page.keyboard.press('i');
  await seek(page, 700);
  await page.keyboard.press('o');
  assert.deepEqual(await bounds(page), [300, 700]);
  assert.equal(Number(await page.locator('#timePosition').getAttribute('max')), natural / 1000);
  await page.keyboard.press('Shift+i');
  assert.equal(await time(page), 300);
  await page.keyboard.press('Shift+o');
  assert.equal(await time(page), 700);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) < .7);
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) === .7);
  await button(page, '循环播放').click();
  await page.locator('.timeline-scroll').focus();
  await page.keyboard.press('Control+Shift+Space');
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) < .7);
  await page.waitForTimeout(550);
  assert.ok(await time(page) >= 300 && await time(page) < 700);
  await page.keyboard.press('Space');
  await page.keyboard.press('Control+Shift+i');
  assert.deepEqual(await bounds(page), [0, 700]);
  await page.keyboard.press('Control+Shift+o');
  assert.deepEqual(await bounds(page), [0, natural]);
  await seek(page, 500);
  await page.keyboard.press('Alt+BracketLeft');
  await seek(page, 900);
  await page.keyboard.press('Alt+BracketRight');
  assert.deepEqual(await bounds(page), [500, 900]);
  await page.keyboard.press('Control+Shift+x');
  assert.deepEqual(await bounds(page), [0, natural]);
});

test('numeric out points extend the ruler, and the duration limit applies to the chosen export only', async t => {
  const page = await editor(t);
  await load(page, shortProject());
  const out = page.getByLabel('出点（秒）');
  await out.click();
  await out.fill('630');
  await out.press('Enter');
  assert.deepEqual(await bounds(page), [0, 630000]);
  await seek(page, 628000);
  await page.keyboard.press('i');
  await menu(page, '工程', '导出视频…');
  assert.match(await page.locator('#videoEstimate').innerText(), /60 帧/);
  assert.equal(await page.locator('#startVideo').isEnabled(), true);
  await page.locator('#videoRange').selectOption('all');
  assert.equal(await page.locator('#startVideo').isDisabled(), true);
  assert.match(await page.locator('#videoEstimate').innerText(), /10 分钟/);
  await page.locator('#videoRange').selectOption('range');
  assert.equal(await page.locator('#startVideo').isEnabled(), true);
});

async function captureOutput(page) {
  await page.evaluate(() => {
    window.captured = { frames: [], audio: [] };
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async (command, data, options) => {
      const captured = window.captured;
      if (command === 'start_video_export') { captured.settings = data.settings; return 'range-test'; }
      if (command === 'write_video_data') {
        if (options.headers['x-export-kind'] === 'audio') {
          const pcm = new Int16Array(data.buffer, data.byteOffset + 44);
          captured.audio = { length: pcm.length, first: pcm.findIndex(v => v !== 0) };
        } else {
          const hash = await crypto.subtle.digest('SHA-256', data);
          captured.frames.push(Array.from(new Uint8Array(hash)).join(','));
        }
        return;
      }
      if (command === 'finish_video_export') return 'range.mp4';
      return invoke(command, data, options);
    };
  });
  await page.locator('#startVideo').click();
  await page.waitForFunction(() => document.querySelector('#videoStatus').textContent.includes('range.mp4'));
  return page.evaluate(() => window.captured);
}

test('trimmed export matches whole-sequence pixels and audio at a non-zero in point, including playback speed', async t => {
  const page = await editor(t), p = shortProject();
  const sound = projectSounds(p)[1];
  const start = Math.floor(sound.at / 100) * 100 - 100;
  p.edits.workArea = { inMs: start, outMs: start + 600 };
  Object.assign(p.output, { sound: true, fps: 30, speed: 1.5 });
  await load(page, p);
  await menu(page, '工程', '导出视频…');
  assert.equal(await page.locator('#videoRange').inputValue(), 'range');
  await page.waitForFunction(() => document.querySelector('#videoPreviewSeek').max === '400');
  assert.match(await page.locator('#videoEstimate').innerText(), /12 帧/);
  await page.locator('#videoRange').selectOption('all');
  await page.waitForFunction(() => Number(document.querySelector('#videoPreviewSeek').max) > 400);
  const full = await captureOutput(page);
  await page.locator('#closeVideo').click();
  await menu(page, '工程', '导出视频…');
  const cut = await captureOutput(page);
  assert.equal(cut.settings.frames, 12);
  assert.equal(cut.audio.length, 19200);
  assert.ok(cut.audio.first > 0);
  assert.ok(Math.abs(cut.audio.first - (sound.at - start) * 48 / p.output.speed) < 256);
  assert.deepEqual(cut.frames, full.frames.slice(start / 50, start / 50 + 12));
});

test('a range wholly beyond the last clip holds the settled position and exports silence', async t => {
  const page = await editor(t), p = shortProject();
  const start = Math.ceil(projectTimeMap(p).duration) + 1000;
  p.edits.workArea = { inMs: start, outMs: start + 500 };
  p.output.sound = true;
  await load(page, p);
  await menu(page, '工程', '导出视频…');
  const tail = await captureOutput(page);
  assert.equal(tail.frames.length, 15);
  assert.equal(new Set(tail.frames).size, 1);
  assert.deepEqual(tail.audio, { length: 24000, first: -1 });
});
