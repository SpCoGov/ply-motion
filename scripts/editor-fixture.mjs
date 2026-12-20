import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { startServer } from './serve.mjs';

let server, browser;
before(async () => {
  process.env.TEST_DIST = '1';
  server = await startServer(0);
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
});
after(async () => {
  await browser?.close();
  server?.close();
});

export async function editor(t, init) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 960 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(8000);
  if (init) await page.addInitScript(init);
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.locator('.editor-shell').waitFor();
  return page;
}

export async function menu(page, button, item) {
  await page.locator('.editor-topbar button').filter({ hasText: button }).first().click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

export async function load(page, project, name = 'test.plymotion') {
  await page.locator('#projectFile').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
  await page.waitForFunction(name => document.title.startsWith(name), name);
}

export async function download(page) {
  const pending = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  return JSON.parse(await readFile(await (await pending).path(), 'utf8'));
}
