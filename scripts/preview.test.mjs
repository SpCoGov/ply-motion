import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, projectTimeMap } from '../web/lib/project.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { PREVIEW_MIN_WIDTH } from '../web/editor/workspace-layout.ts';
import { editor, load, menu, openPreview, shrinkDock, seekMs } from './editor-fixture.mjs';

test('both preview tabs keep the frame, settings and playback controls inside the narrowest dock', async t => {
  const page = await editor(t);
  await menu(page, '面板', '镜头预览');
  const preview = page.locator('.panel-body.camera-preview');
  await preview.locator('canvas').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const heading = preview.locator('.camera-preview-heading > span');
  const lineHeight = (await heading.boundingBox()).height;
  await shrinkDock(page, preview);
  assert.equal((await preview.boundingBox()).width, PREVIEW_MIN_WIDTH - 2);
  assert.equal((await heading.boundingBox()).height, lineHeight);
  assert.match(await heading.innerText(), /1080 × 1080 · 输出 30 fps/);
  assert.ok(await preview.getByRole('button', { name: '输出设置' }).isVisible());
  assert.ok(await preview.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await preview.locator('.camera-preview-transport').evaluate(bar => {
    const playRow = bar.querySelector('button').getBoundingClientRect();
    return [...bar.children].every(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= playRow.top && rect.bottom <= playRow.bottom;
    });
  }));
  await menu(page, '面板', '棋盘预览');
  const board = page.locator('.pane-preview');
  await shrinkDock(page, board);
  assert.equal((await board.boundingBox()).width, PREVIEW_MIN_WIDTH - 2);
  assert.ok(await board.evaluate(el => el.scrollWidth <= el.clientWidth));
  await menu(page, '面板', '镜头预览');
  await preview.locator('canvas').waitFor();
  assert.equal((await heading.boundingBox()).height, lineHeight);
});

test('audition, playback, video preview and export play the bundled Chess.com samples with cburnett pieces', async t => {
  const page = await editor(t, () => {
    const originalFetch = window.fetch;
    window.fetch = (resource, options) => {
      if (/\.mp3(?:[?#]|$)/i.test(resource.url || resource)) throw Error('Unexpected MP3 request');
      return originalFetch(resource, options);
    };
    window.played = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.played.push({ buffer: this.buffer, duration: args[2], offline: this.context instanceof OfflineAudioContext });
      return start.apply(this, args);
    };
  });
  const p = createProject(parsePgn('1. e4 d5 2. exd5 *'));
  Object.assign(p.output, { width: 512, height: 512, fps: 24 });
  await load(page, p);
  const samples = {};
  for (const kind of ['move', 'capture'])
    samples[kind] = Array.from(await readFile(new URL(`../web/assets/chesscom/sounds/${kind}.mp3`, import.meta.url)));
  await page.evaluate(async samples => {
    const ctx = new OfflineAudioContext(1, 1, 48000);
    window.samples = {};
    for (const [kind, bytes] of Object.entries(samples))
      window.samples[kind] = await ctx.decodeAudioData(Uint8Array.from(bytes).buffer);
  }, samples);
  const check = async (expected, offline = false) => {
    await page.waitForFunction(n => window.played.length >= n, expected.length);
    const actual = await page.evaluate(() => window.played.splice(0).map(({ buffer, duration, offline }) => {
      const kind = Object.keys(window.samples).find(key => {
        const ref = window.samples[key].getChannelData(0);
        return buffer.length === ref.length && buffer.getChannelData(0).every((v, i) => v === ref[i]);
      });
      return { kind, full: duration === buffer.duration, offline };
    }));
    assert.deepEqual(actual, expected.map(kind => ({ kind, full: true, offline })));
  };
  await menu(page, '面板', '素材');
  await page.getByRole('button', { name: '设置白兵' }).click();
  for (const [label, kind] of [['走子', 'move'], ['吃子', 'capture']]) {
    await page.getByRole('button', { name: `试听${label}音效` }).click();
    await check([kind]);
  }
  await page.getByRole('button', { name: '关闭棋子设置' }).click();
  const moves = ['move', 'move', 'capture'];
  await page.locator('#play').click();
  await check(moves);
  await page.locator('#first').click();
  await menu(page, '工程', '导出视频…');
  await page.locator('#videoPreviewPlay').click();
  await check(moves);
  await page.evaluate(() => {
    window.__TAURI__ = { core: { async invoke(command, data, options) {
      if (command === 'start_video_export') return 'sound-test';
      if (command === 'write_video_data' && options.headers['x-export-kind'] === 'audio')
        window.hasAudio = new Int16Array(data.buffer, data.byteOffset + 44).some(sample => sample !== 0);
      if (command === 'finish_video_export') return 'mock.mp4';
    } } };
  });
  await page.locator('#startVideo').click();
  await check(moves, true);
  await page.waitForFunction(() => window.hasAudio);
});

test('live previews can show intermediate samples, pauses land on output frames and repeated selection is stable', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4!! e5 2. Nf3 Nc6 *'));
  Object.assign(p.output, { width: 512, height: 512, fps: 24, sound: false });
  await load(page, p);
  await page.locator('#moves [data-ply="1"]').click();
  await seekMs(page, 225);
  await page.evaluate(() => {
    window.rewrites = [];
    const observer = new MutationObserver(records => window.rewrites.push(...records.map(r => r.attributeName)));
    observer.observe(document.querySelector('#board'), { subtree: true, attributes: true,
      attributeFilter: ['data-selected', 'data-track-hidden', 'data-motion-clip-id', 'aria-label', 'tabindex', 'role'] });
    window.endTracking = () => { observer.disconnect(); return window.rewrites; };
  });
  await seekMs(page, 270);
  assert.deepEqual(await page.evaluate(() => window.endTracking()), []);
  await menu(page, '面板', '镜头预览');
  const canvas = page.locator('.camera-preview-frame canvas');
  await canvas.waitFor();
  await page.getByRole('button', { name: '播放镜头预览', exact: true }).click();
  await page.waitForFunction(() => {
    const frame = Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) * 24 / 1000;
    return Math.abs(frame - Math.round(frame)) > .01;
  });
  await page.getByRole('button', { name: '暂停镜头预览', exact: true }).click();
  const displayed = await canvas.evaluate(el => Number(el.dataset.timeMs) * 24 / 1000);
  assert.ok(Math.abs(displayed - Math.round(displayed)) < 1e-6);
});

test('the king tips, rebounds and stays down on seek, flip and reduced motion', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('1. f3 e5 2. g4 Qh4# 0-1'));
  const fall = p.clips.find(c => c.effect === 'king-fall');
  const start = projectTimeMap(p).ranges.at(-1).start + fall.startMs;
  await load(page, p);
  const angle = square => page.locator(`#board [data-sq="${square}"] .pc`).evaluate(el => {
    const transform = getComputedStyle(el).transform;
    const m = new DOMMatrix(transform === 'none' ? undefined : transform);
    return Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI);
  });
  for (const [progress, rotation] of [[0, 0], [.13, -6], [.45, 45], [.57, 90], [.66, 81], [1, 90], [.45, 45]]) {
    await seekMs(page, start + fall.durationMs * progress);
    assert.equal(await angle('e1'), rotation);
    assert.equal(await angle('e8'), 0);
  }
  await page.locator('#last').click();
  await page.locator('#flip').click();
  assert.equal(await angle('e1'), 90);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#board [data-sq="e1"] .fallen-king').waitFor();
  assert.equal(await angle('e1'), 90);
  await page.locator('#first').click();
  assert.equal(await angle('e1'), 0);
});

test('camera preview steps one output frame at every speed, including from between frames', async t => {
  const page = await editor(t);
  const canvas = page.locator('.camera-preview-frame canvas');
  for (const speed of [2, .5, 1.5, 1]) {
    const p = createProject(parsePgn('1. e4 e5 *'));
    Object.assign(p.output, { width: 256, height: 256, fps: 30, speed });
    await load(page, p, speed + '.plymotion');
    if (speed === 2) await menu(page, '面板', '镜头预览');
    await canvas.waitFor();
    const step = async (direction, expected) => {
      await page.getByRole('button', { name: '镜头预览' + direction + '一帧' }).click();
      const sourceMs = Number(await canvas.getAttribute('data-time-ms'));
      assert.ok(Math.abs(sourceMs - expected * speed * 1000 / 30) < .001, `${speed}x frame ${expected} at ${sourceMs} ms`);
    };
    await step('下', 1);
    await step('下', 2);
    await step('上', 1);
    await seekMs(page, 180 * speed);
    await step('上', 4);
    const duration = projectTimeMap(p).duration;
    await seekMs(page, duration);
    await step('上', Math.ceil(duration * 30 / speed / 1000) - 1);
  }
});

test('names and move captions stay inside the smallest allowed video frame', async t => {
  const page = await editor(t, () => {
    window.captionBounds = {};
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...args) {
      if (this.canvas.width === 256 && ['Black', 'White', '1... e5'].includes(text)) {
        const m = this.measureText(text), transform = this.getTransform();
        window.captionBounds[text] = [y - m.actualBoundingBoxAscent, y + m.actualBoundingBoxDescent]
          .map(y => transform.transformPoint({ x, y }).y);
      }
      return fill.call(this, text, x, y, ...args);
    };
  });
  const p = createProject(parsePgn('[White "White"]\n[Black "Black"]\n\n1. e4 e5 *'));
  Object.assign(p.output, { width: 256, height: 256, showNames: true, showMove: true });
  await load(page, p);
  await page.locator('#last').click();
  await menu(page, '面板', '镜头预览');
  await page.locator('.camera-preview-frame canvas').waitFor();
  const bounds = await page.evaluate(() => window.captionBounds);
  for (const text of ['Black', 'White', '1... e5']) {
    const [top, bottom] = bounds[text];
    assert.ok(top >= 0 && bottom <= 256, `${text} extends from ${top} to ${bottom}`);
  }
});

test('docked, detached and dialog previews match the final PNG sent for encoding', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('1. e4 e5 1-0'));
  Object.assign(p.output, { width: 512, height: 512, showNames: false, showMove: false, sound: false, fps: 30 });
  // The penultimate frame contains text that is gone at the end of the project.
  const { duration } = projectTimeMap(p);
  p.edits.overlays = [{ ...newOverlay(duration - 300), text: 'END', y: 7, fontSize: 55, durationMs: 299, color: '#ff00ff' }];
  const capture = (target, selector) => target.locator(selector).evaluate(canvas => canvas.toDataURL());
  const preview = async target => {
    await target.waitForFunction(end => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === end, duration);
    return capture(target, '.camera-preview-frame canvas');
  };
  await load(page, p);
  await page.locator('#last').click();
  await menu(page, '面板', '镜头预览');
  const docked = await preview(page);
  const king = page.locator('.export-board [data-sq="e8"] .pc');
  assert.equal(await king.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).b), 1);
  const detached = await openPreview(page);
  const separate = await preview(detached);
  await detached.getByRole('button', { name: '返回主窗口' }).click();
  await page.bringToFront();

  // Capture only the last two encoded PNG buffers. No FFmpeg installation required.
  await page.evaluate(() => {
    window.framesSent = [];
    window.__TAURI__ = { core: { async invoke(command, data) {
      if (command === 'start_video_export') return 'preview-test';
      if (command === 'write_video_data') {
        window.framesSent.push(data);
        if (window.framesSent.length > 2) window.framesSent.shift();
        return;
      }
      if (command === 'finish_video_export') return 'mock.mp4';
      throw Error(command);
    } } };
  });
  await menu(page, '工程', '导出视频…');
  const dialog = await capture(page, '#videoPreview canvas');
  await page.locator('#startVideo').click();
  // Encoding PNG frames can take longer than the normal UI action timeout on software GPUs.
  await page.waitForFunction(() => {
    const status = document.querySelector('#videoStatus');
    return status.classList.contains('error') || status.textContent.includes('mock.mp4');
  }, undefined, { timeout: 60000 });
  assert.match(await page.locator('#videoStatus').textContent(), /mock\.mp4/);
  const matches = await page.evaluate(async images => {
    async function pixels(data) {
      const blob = typeof data === 'string' ? await (await fetch(data)).blob() : new Blob([data], { type: 'image/png' });
      const image = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      image.close();
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    }
    const [previous, last, ...views] = await Promise.all([...window.framesSent, ...images].map(pixels));
    const equalsLast = value => value.length === last.length && value.every((v, i) => v === last[i]);
    return { previous: equalsLast(previous), previews: views.map(equalsLast), background: Array.from(last.slice(0, 4)) };
  }, [docked, separate, dialog]);
  assert.deepEqual(matches, { previous: false, previews: [true, true, true], background: [27, 27, 27, 255] });
});

test('detached preview reuses media during edits and reconnects after reload until the window closes', async t => {
  const page = await editor(t, () => {
    window.payloads = [];
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (value) {
      if (value.project) window.payloads.push({ media: !!value.project.edits.assets, reuse: !!value.reuseAssets });
      return post.call(this, value);
    };
  });
  const p = createProject(parsePgn('1. e4 e5 *'));
  Object.assign(p.output, { fps: 30, speed: 2 });
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 10;
    canvas.getContext('2d').fillRect(0, 0, 10, 10);
    return canvas.toDataURL();
  });
  p.edits.assets = [{ id: 'custom:image', kind: 'image', source: { kind: 'embedded', name: 'logo.png', data } }];
  p.edits.overlays = [{ ...newOverlay(0, 'custom:image'), width: 100 }];
  await load(page, p);
  const detached = await openPreview(page);
  const canvas = detached.locator('.camera-preview-frame canvas');
  const first = await canvas.elementHandle();
  assert.ok((await page.evaluate(() => window.payloads)).some(p => p.media));
  await page.bringToFront();
  await page.evaluate(() => { window.payloads.length = 0; });
  await page.locator('#flip').click();
  await first.waitForElementState('hidden');
  await canvas.waitFor();
  const updates = await page.evaluate(() => window.payloads);
  assert.ok(updates.length && updates.every(p => p.reuse && !p.media));
  assert.equal(await detached.locator('[role="status"]').textContent(), '音频由主窗口播放');
  await detached.reload();
  await canvas.waitFor();
  assert.equal(await page.locator('.camera-preview-frame canvas').count(), 0);
  assert.ok(await page.evaluate(() => window.payloads.some(p => p.media && !p.reuse)));
  await detached.locator('#detachedNext').click();
  await detached.waitForFunction(() => Number(document.querySelector('.camera-preview-frame canvas').dataset.timeMs) > 0);
  assert.ok(Math.abs(Number(await canvas.getAttribute('data-time-ms')) - 2000 / 30) < .001);
  await detached.close();
  await page.locator('.camera-preview-frame canvas').waitFor();
});
