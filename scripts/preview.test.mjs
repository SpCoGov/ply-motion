import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, projectTimeMap } from '../web/lib/project.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { editor, load, menu } from './editor-fixture.mjs';

test('docked, detached and dialog previews match the final PNG sent for encoding', async t => {
  const page = await editor(t);
  const p = createProject(parsePgn('1. e4 e5 *'));
  Object.assign(p.output, { width: 512, height: 512, showNames: false, showMove: false, sound: false, fps: 30 });
  // The penultimate frame contains text that is gone at the end of the project.
  p.edits.overlays = [{ ...newOverlay(1300), text: 'END', y: 7, fontSize: 55, durationMs: 271, color: '#ff00ff' }];
  const { duration } = projectTimeMap(p);
  const capture = (target, selector) => target.locator(selector).evaluate(canvas => canvas.toDataURL());
  const preview = async target => {
    await target.waitForFunction(end => Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs) === end, duration);
    return capture(target, '.camera-preview-frame canvas');
  };
  await load(page, p);
  await page.locator('#last').click();
  await menu(page, '面板', '镜头预览');
  const docked = await preview(page);
  const popup = page.waitForEvent('popup');
  await menu(page, '面板', '独立镜头预览');
  const detached = await popup;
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
  await menu(page, '导出', '导出视频…');
  const dialog = await capture(page, '#videoPreview canvas');
  await page.locator('#startVideo').click();
  await page.waitForFunction(() => document.querySelector('#videoStatus').textContent.includes('mock.mp4'));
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
    return { previous: equalsLast(previous), previews: views.map(equalsLast) };
  }, [docked, separate, dialog]);
  assert.deepEqual(matches, { previous: false, previews: [true, true, true] });
});

test('detached preview receives media once and can still draw subsequent edits', async t => {
  const page = await editor(t, () => {
    window.payloads = [];
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (value) {
      if (value.project) window.payloads.push({ media: !!value.project.edits.assets, reuse: !!value.reuseAssets });
      return post.call(this, value);
    };
  });
  const p = createProject(parsePgn('1. e4 e5 *'));
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 10;
    canvas.getContext('2d').fillRect(0, 0, 10, 10);
    return canvas.toDataURL();
  });
  p.edits.assets = [{ id: 'custom:image', kind: 'image', source: { kind: 'embedded', name: 'logo.png', data } }];
  p.edits.overlays = [{ ...newOverlay(0, 'custom:image'), width: 100 }];
  await load(page, p);
  const popup = page.waitForEvent('popup');
  await menu(page, '面板', '独立镜头预览');
  const detached = await popup;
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
  await detached.close();
});
