import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { chromium } from 'playwright';
import { startServer } from './serve.mjs';

let server, browser;
before(async () => {
  process.env.TEST_DIST ??= '1';
  server = await startServer(0);
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
});
after(async () => {
  await browser?.close();
  server?.close();
});

// Exercise the desktop command paths without access to the user's files or windows.
function installDesktop() {
  window.__TAURI__ ??= { core: { async invoke(command, args) {
    switch (command) {
      case 'application_locale':
        window.testLanguageChoice = args.preference;
        return args.preference === 'system' ? window.testLocale ?? args.browserLocale : args.preference;
      case 'list_project_snapshots': return [];
      case 'component_catalog': return { supported: false, directory: '', entries: [] };
      case 'save_project_draft': case 'remove_project_snapshot': return;
      case 'project_ready': case 'set_mcp_enabled': return;
      case 'system_fonts': return window.testFonts ?? [['微软雅黑', 'Microsoft YaHei'], ['Arial'], ['Georgia'], ['Consolas']];
      case 'open_project': return window.testProject ?? null;
      case 'save_project':
        window.testSaved = args.content;
        return args.path ?? 'C:/test/saved.plymotion';
      case 'open_preview': case 'close_preview':
        return window.testPreviewCommand(command, args?.session);
      default: throw Error(`Unexpected desktop command: ${command}`);
    }
  } } };
  window.__TAURI__.window ??= {
    getCurrentWindow: () => ({ async setTitle(title) { window.testWindowTitle = title; } }),
  };
}

export async function testPage(t, locale = 'zh-CN') {
  const context = await browser.newContext({ locale, viewport: { width: 1500, height: 960 } });
  context.setDefaultTimeout(8000);
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  let closing = false;
  t.after(async () => { closing = true; await context.close(); assert.deepEqual(errors, []); });
  const page = await context.newPage();
  // Mirror WindowEvent::Destroyed in src/preview.rs. Reload and app shutdown don't restore the panel.
  const previewClosed = async () => {
    if (closing || page.isClosed()) return;
    try { await page.evaluate(() => window.dispatchEvent(new Event('plymotion-preview-closed'))); }
    catch (error) { if (!closing) errors.push(error.message); }
  };
  return { page, previewClosed, url: 'http://127.0.0.1:' + server.address().port };
}

export async function editor(t, init, locale) {
  const { page, previewClosed, url } = await testPage(t, locale);
  const context = page.context();
  let preview;
  await context.exposeBinding('testPreviewCommand', async ({ page: sender }, command, session) => {
    if (command === 'close_preview') {
      assert.equal(sender, preview);
      await preview.close();
      return;
    }
    assert.equal(sender, page);
    if (preview && !preview.isClosed()) return preview.bringToFront();
    preview = await context.newPage();
    preview.once('close', previewClosed);
    await preview.goto(`${url}/index.html?preview=${session}`);
  });
  await context.addInitScript(installDesktop);
  if (init) await page.addInitScript(init);
  await page.goto(url);
  await page.locator('.editor-shell').waitFor();
  return page;
}

export async function openMenu(page, group) {
  const parent = { '引擎': '棋局', '节拍': '时间线', '工作区': '窗口' }[group];
  const heading = parent ?? (group === '面板' ? '窗口' : group);
  await page.getByRole('menubar').getByRole('menuitem', { name: heading, exact: true }).click();
  if (parent) await page.getByRole('menu').getByRole('menuitem', { name: group, exact: true }).hover();
}

export async function menu(page, group, item) {
  await openMenu(page, group);
  await page.getByRole('menu').getByRole('menuitem', { name: item, exact: true }).click();
}

export async function openMusic(page) {
  await menu(page, '时间线', '音乐与卡点');
  await page.locator('#music-settings').waitFor();
}

export async function annotateFromMenu(page, locator) {
  await locator.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '编辑棋盘标注', exact: true }).click();
}

// Project fixtures use milliseconds. The timecode displays seconds rounded to three decimals.
export async function seekMs(page, ms) {
  const field = page.getByLabel('播放时间（秒）', { exact: true });
  await field.focus();
  await field.fill(String(ms / 1000));
  await field.press('Enter');
}

export const playheadMs = page => page.getByRole('slider', { name: '时间线播放头' })
  .evaluate(el => Number(el.getAttribute('aria-valuenow')));

export async function assertNoUndo(page) {
  await page.getByRole('slider', { name: '时间线播放头' }).click({ button: 'right', position: { x: 22, y: 10 } });
  const undo = page.getByRole('menuitem', { name: '撤销', exact: true });
  assert.equal(await undo.getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  await undo.waitFor({ state: 'detached' });
}

export async function shrinkDock(page, panel) {
  const { x, y, width } = await panel.boundingBox();
  await page.mouse.move(x + width + 1, y + 60);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 60, { steps: 6 });
  await page.mouse.up();
}

export async function load(page, project, name = 'test.plymotion') {
  await page.evaluate(file => { window.testProject = file; }, { path: 'C:/test/' + name, content: JSON.stringify(project) });
  await page.keyboard.press('Control+o');
  await page.waitForFunction(name => document.title.endsWith('C:/test/' + name), name);
}

export async function save(page) {
  await page.evaluate(() => { window.testSaved = null; });
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => typeof window.testSaved === 'string');
  return page.evaluate(() => JSON.parse(window.testSaved));
}

export async function openPreview(page) {
  const created = page.context().waitForEvent('page');
  await menu(page, '窗口', '独立镜头预览');
  const preview = await created;
  await preview.locator('#detachedReturn').waitFor();
  return preview;
}

export async function verifyExportFrame(page, index, docked) {
  await page.evaluate(index => {
    let frame = 0;
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async (command, data) => {
      if (command === 'start_video_export') return 'annotation-test';
      if (command === 'write_video_data') {
        if (frame++ === index) window.annotationFrame = data;
        return;
      }
      if (command === 'finish_video_export') return 'annotations.mp4';
      return invoke(command, data);
    };
  }, index);
  await menu(page, '工程', '导出视频…');
  await page.locator('#startVideo').click();
  // Rendering all frames can take longer than the normal UI action timeout on software GPUs.
  await page.waitForFunction(() => {
    const status = document.querySelector('#videoStatus');
    return status.classList.contains('error') || status.textContent.includes('annotations.mp4');
  }, undefined, { timeout: 60000 });
  assert.match(await page.locator('#videoStatus').textContent(), /annotations\.mp4/);
  const identical = await page.evaluate(async preview => {
    async function pixels(blob) {
      const img = await createImageBitmap(blob);
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
      ctx.drawImage(img, 0, 0);
      img.close();
      return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
    }
    const expected = await pixels(await (await fetch(preview)).blob());
    const sent = await pixels(new Blob([window.annotationFrame], { type: 'image/png' }));
    return sent.length === expected.length && sent.every((value, i) => value === expected[i]);
  }, docked);
  assert.ok(identical);
}
