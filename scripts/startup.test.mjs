import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { editor, openPreview, testPage } from './editor-fixture.mjs';

test('the editor and detached preview require the desktop runtime', async t => {
  const { page, url } = await testPage(t);
  for (const route of ['/', '/index.html?preview=12345678-1234-1234-1234-123456789abc']) {
    await page.goto(url + route);
    await page.getByText('请从 PlyMotion 桌面程序启动。').waitFor();
    assert.equal(await page.locator('.editor-shell, .detached-preview, #board').count(), 0);
  }
});

test('the hidden desktop window is revealed with a laid-out workspace even without animation frames', async t => {
  const config = JSON.parse(await readFile(new URL('../tauri.conf.json', import.meta.url), 'utf8'));
  assert.equal(config.app.windows[0].visible, false);
  assert.equal(config.app.windows[0].theme, 'Dark');
  assert.equal(config.app.windows[0].backgroundColor, '#1b1b1b');
  const page = await editor(t, () => {
    Object.defineProperties(document, { hidden: { value: true }, visibilityState: { value: 'hidden' } });
    window.requestAnimationFrame = () => 0;
    window.reveals = [];
    window.__TAURI__ = { core: { async invoke(command, args) {
      if (command !== 'project_ready') return;
      const board = document.querySelector('#root #board');
      window.reveals.push({
        failed: args.failed,
        background: [document.documentElement, document.body].map(el => getComputedStyle(el).backgroundColor),
        toolbar: !!document.querySelector('.editor-topbar'),
        timeline: !!document.querySelector('.timeline-panel'),
        squares: board?.querySelectorAll('.sq').length,
        pieces: [...board?.querySelectorAll('.pc') || []].filter(img => img.complete && img.naturalWidth).length,
        fits: board?.clientHeight > 0 && board.clientHeight < document.querySelector('.dock-container').clientHeight - document.querySelector('.timeline-panel').clientHeight,
      });
    } } };
  });
  await page.waitForFunction(() => window.reveals.length, null, { polling: 25 });
  assert.deepEqual(await page.evaluate(() => window.reveals), [{
    failed: false, background: ['rgb(27, 27, 27)', 'rgb(27, 27, 27)'],
    toolbar: true, timeline: true, squares: 64, pieces: 32, fits: true,
  }]);
});

test('the editor and detached preview suppress browser context menus', async t => {
  const page = await editor(t);
  const observe = target => target.evaluate(() => {
    window.menuRequests = [];
    window.addEventListener('contextmenu', event => window.menuRequests.push(event.defaultPrevented), true);
  });
  await observe(page);
  await page.locator('#board').click({ button: 'right' });
  await page.locator('#play').press('Shift+F10');
  assert.deepEqual(await page.evaluate(() => window.menuRequests), [true, true]);
  const detached = await openPreview(page);
  const canvas = detached.locator('.camera-preview-frame canvas');
  await canvas.waitFor();
  await observe(detached);
  await canvas.click({ button: 'right' });
  assert.deepEqual(await detached.evaluate(() => window.menuRequests), [true]);
  await detached.close();
});

test('a failed workspace import reveals a retry action and a reload can recover', async t => {
  const page = await editor(t, () => {
    window.__TAURI__ = { core: { async invoke(command, args) {
      if (command === 'project_ready') window.startupFailed = args.failed;
    } } };
  });
  await page.waitForFunction(() => window.startupFailed === false);
  // Vite can preload the workspace before import(). Keep the module unavailable
  // for this load, including any browser retry after a failed preload.
  const workspace = /\/workspace(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/;
  await page.route(workspace, route => route.abort());
  await page.reload();
  await page.waitForFunction(() => window.startupFailed === true);
  await page.unroute(workspace);
  await page.getByRole('button', { name: '重新加载' }).click();
  await page.waitForFunction(() => window.startupFailed === false);
  await page.locator('.editor-topbar').waitFor();
});
