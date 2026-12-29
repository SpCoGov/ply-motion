import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editor, menu, openPreview } from './editor-fixture.mjs';

function desktop() {
  window.closes = 0;
  window.saves = 0;
  window.__TAURI__ = { core: { async invoke(command) {
    if (command === 'save_project') {
      window.saves++;
      if (window.saveFails) throw Error('disk unavailable');
      return await new Promise(resolve => { window.finishSave = resolve; });
    }
    if (command === 'close_project_window') {
      window.closes++;
      if (window.closeFails) throw Error('runtime error: failed to send message to the webview');
    }
  } } };
}

const close = page => page.evaluate(() => window.dispatchEvent(new Event('plymotion-close')));
async function choice(page, value) {
  // The dialog's close event is queued after the native click.
  await page.evaluate(() => {
    window.dialogClosed = new Promise(resolve => {
      document.querySelector('#unsavedDialog').addEventListener('close', () => resolve(), { once: true });
    });
  });
  await page.locator(`#unsavedDialog button[value="${value}"]`).click();
  await page.evaluate(() => window.dialogClosed);
}
const requestsBrowserPrompt = page => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
const shortcut = (page, key, ctrlKey = true) => page.evaluate(({ key, ctrlKey }) => {
  const event = new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}, { key, ctrlKey });

test('desktop close shortcuts use the editor dialog and refresh cannot bypass it', async t => {
  const page = await editor(t, desktop);
  await page.locator('#flip').click();
  assert.equal(await requestsBrowserPrompt(page), false);
  assert.equal(await shortcut(page, 'F5', false), true);
  assert.equal(await shortcut(page, 'r'), true);
  for (const key of ['w', 'F4']) {
    assert.equal(await shortcut(page, key), true);
    await page.locator('#unsavedDialog[open]').waitFor();
    assert.equal(await requestsBrowserPrompt(page), false);
    await choice(page, 'cancel');
    assert.equal(await page.evaluate(() => window.closes), 0);
    assert.match(await page.title(), / \*$/);
  }
});

test('repeated close requests respect cancel, failed save, cancelled picker and successful save', async t => {
  const page = await editor(t, desktop);
  await page.locator('#flip').click();
  await close(page);
  await close(page);
  await choice(page, 'cancel');
  assert.equal(await requestsBrowserPrompt(page), false);
  assert.equal(await page.evaluate(() => window.closes), 0);
  await page.evaluate(() => { window.saveFails = true; });
  await close(page);
  await choice(page, 'save');
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('保存工程失败'));
  assert.equal(await requestsBrowserPrompt(page), false);
  await page.evaluate(() => { window.saveFails = false; });
  await close(page);
  await choice(page, 'save');
  await page.waitForFunction(() => window.finishSave);
  await close(page);
  await page.evaluate(() => { window.finishSave(null); delete window.finishSave; });
  assert.equal(await page.evaluate(() => window.closes), 0);
  await close(page);
  await choice(page, 'save');
  await page.waitForFunction(() => window.finishSave);
  await page.evaluate(() => window.finishSave('C:/test/test.plymotion'));
  await page.waitForFunction(() => window.closes === 1);
  await close(page);
  assert.deepEqual(await page.evaluate(() => [window.saves, window.closes]), [3, 1]);
  assert.equal(await requestsBrowserPrompt(page), false);
});

test('a rejected close can be retried without losing the unsaved project or double-prompting on discard', async t => {
  const page = await editor(t, desktop);
  await page.locator('#flip').click();
  await page.evaluate(() => { window.closeFails = true; });
  await close(page);
  await choice(page, 'discard');
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('窗口未能关闭'));
  assert.equal(await page.locator('#message').innerText(), '窗口未能关闭，工程仍然打开。请保存修改后重试');
  assert.equal(await requestsBrowserPrompt(page), false);
  assert.match(await page.title(), / \*$/);
  await page.evaluate(() => { window.closeFails = false; });
  await close(page);
  await choice(page, 'discard');
  await page.waitForFunction(() => window.closes === 2);
  assert.equal(await requestsBrowserPrompt(page), false);
  assert.equal(await page.evaluate(() => window.saves), 0);
});

test('closing during a manual save keeps the pending write and any newer edits', async t => {
  const page = await editor(t, desktop);
  await page.locator('#flip').click();
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.finishSave);
  await close(page);
  assert.equal(await requestsBrowserPrompt(page), false);
  assert.equal(await shortcut(page, 'F5', false), true);
  assert.equal(await page.locator('#unsavedDialog').isVisible(), false);
  await page.locator('#flip').click();
  await page.evaluate(() => window.finishSave('C:/test/manual.plymotion'));
  await page.waitForFunction(() => document.title.endsWith('manual.plymotion *'));
  await close(page);
  await choice(page, 'cancel');
  assert.equal(await page.evaluate(() => window.closes), 0);
  assert.equal(await requestsBrowserPrompt(page), false);
  assert.match(await page.title(), / \*$/);
});

test('failing to focus an open preview keeps its controls connected', async t => {
  const page = await editor(t);
  const preview = await openPreview(page);
  await preview.locator('.camera-preview-frame canvas').waitFor();
  await page.evaluate(() => {
    window.__TAURI__ = { core: { async invoke() { throw Error('window went out of focus'); } } };
  });
  await menu(page, '面板', '独立镜头预览');
  await page.getByText(/未能切换到独立预览/).waitFor();
  await preview.locator('#detachedNext').click();
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) > 0);
  await preview.close();
  await page.locator('.camera-preview-frame canvas').waitFor();
});

test('a late open response cannot hide the restored panel after the preview has closed', async t => {
  const page = await editor(t);
  await menu(page, '面板', '镜头预览');
  const canvas = page.locator('.camera-preview-frame canvas');
  await canvas.waitFor();
  await page.evaluate(() => {
    window.opens = 0;
    window.__TAURI__ = { core: { async invoke(command) {
      if (command !== 'open_preview') throw Error(command);
      window.opens++;
      await new Promise(resolve => { window.finishOpen = resolve; });
    } } };
  });
  await menu(page, '面板', '独立镜头预览');
  await menu(page, '面板', '独立镜头预览');
  assert.equal(await page.evaluate(() => window.opens), 1);
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('plymotion-preview-closed'));
    window.finishOpen();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await canvas.isVisible(), true);
});

test('a failed preview close stays connected and restores the docked view only after closing', async t => {
  const page = await editor(t);
  const preview = await openPreview(page);
  await preview.locator('.camera-preview-frame canvas').waitFor();
  await preview.evaluate(() => {
    let fail = true;
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__ = { core: { async invoke(command) {
      if (command !== 'close_preview') throw Error(command);
      if (fail) { fail = false; throw Error('runtime error: failed to send message to the webview'); }
      return invoke(command);
    } } };
  });
  await preview.locator('#detachedReturn').click();
  await preview.getByText(/独立预览未能关闭/).waitFor();
  await preview.locator('#detachedNext').click();
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) > 0);
  assert.equal(await page.locator('.camera-preview-frame canvas').count(), 0);
  await preview.locator('#detachedReturn').click();
  await page.locator('.camera-preview-frame canvas').waitFor();
});
