import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, serializeProject } from '../web/lib/project.ts';
import { startServer } from './serve.mjs';

const content = serializeProject(createProject(parsePgn('1. e4 e5 *')));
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

async function editor(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.locator('.editor-shell').waitFor();
  return page;
}

async function drop(page, name, text = content) {
  await page.evaluate(({ name, text }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], name));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
  }, { name, text });
}

async function desktop(page) {
  await page.evaluate(content => {
    window.chrome ??= {};
    window.testDisk = { content, picked: 'D:\\games\\a.plymotion', opens: [], saves: [] };
    window.__TAURI__ = { core: { async invoke(command, args) {
      const disk = window.testDisk;
      if (command === 'open_project') {
        disk.opens.push(args.path);
        const path = args.path ?? disk.picked;
        return path ? { path, content: disk.content } : null;
      }
      if (command === 'save_project') {
        disk.savedPath = args.path;
        disk.saves.push(JSON.parse(args.content).output.flip);
        disk.content = args.content;
        return args.path ?? disk.picked;
      }
    } } };
  }, content);
}

const ready = page => page.waitForFunction(() => !document.querySelector('.editor-topbar button').disabled);
const choose = async (page, choice) => {
  await page.locator('#unsavedDialog button[value=' + choice + ']').click();
  await ready(page);
};

test('saving before reopening the same path keeps the latest edits', async t => {
  const page = await editor(t);
  await desktop(page);
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.startsWith('a.plymotion'));
  await page.evaluate(() => {
    window.chrome.webview = { postMessageWithAdditionalObjects(message, [file]) {
      const { requestId } = JSON.parse(message);
      const detail = { requestId, path: 'd:/games/' + file.name };
      window.dispatchEvent(new CustomEvent('plymotion-file-drop', { detail }));
    } };
  });
  await page.locator('#flip').click();
  await drop(page, 'A.PLYMOTION');
  await choose(page, 'save');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.testDisk.saves.length === 2);
  assert.deepEqual(await page.evaluate(() => window.testDisk.saves), [true, true]);
  assert.deepEqual(await page.evaluate(() => window.testDisk.opens), [null, 'd:/games/A.PLYMOTION']);

  await page.locator('#flip').click();
  await drop(page, 'b.plymotion');
  await choose(page, 'save');
  await page.waitForFunction(() => document.title.startsWith('b.plymotion'));
});

test('Ctrl+O keeps a first save made to the file being opened', async t => {
  const page = await editor(t);
  await desktop(page);
  await page.locator('#flip').click();
  await page.keyboard.press('Control+o');
  await choose(page, 'save');
  assert.equal(await page.evaluate(() => window.testDisk.savedPath), null);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.testDisk.saves.length === 2);
  assert.deepEqual(await page.evaluate(() => window.testDisk.saves), [true, true]);
  assert.equal(await page.evaluate(() => window.testDisk.savedPath), 'D:\\games\\a.plymotion');
});

test('desktop drops use the native picker when the file bridge is missing or fails', async t => {
  const page = await editor(t);
  await desktop(page);
  const stored = JSON.parse(content);
  stored.edits.assets = [{ id: 'custom:icon', kind: 'image', source: { kind: 'relative', path: 'a.assets/icon.plyasset' } }];
  await drop(page, 'a.plymotion', JSON.stringify(stored));
  await page.waitForFunction(() => document.title.startsWith('a.plymotion'));
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.testDisk.saves.length === 1);
  assert.equal(await page.evaluate(() => window.testDisk.savedPath), 'D:\\games\\a.plymotion');
  await page.evaluate(() => {
    window.testDisk.picked = null;
    window.chrome.webview = { postMessageWithAdditionalObjects() { throw Error('unsupported'); } };
  });
  await drop(page, 'b.plymotion');
  await ready(page);
  await page.evaluate(() => {
    window.chrome.webview.postMessageWithAdditionalObjects = message => {
      const { requestId } = JSON.parse(message);
      window.dispatchEvent(new CustomEvent('plymotion-file-drop', { detail: { requestId, path: null } }));
    };
  });
  await drop(page, 'c.plymotion');
  await ready(page);
  assert.deepEqual(await page.evaluate(() => window.testDisk.opens), [null, null, null]);
  assert.match(await page.title(), /^a\.plymotion/);
});

test('a late reply after timeout cannot open a file during the next drop', async t => {
  const page = await editor(t);
  await desktop(page);
  await page.evaluate(() => {
    window.requests = [];
    window.testDisk.picked = null;
    window.chrome.webview = { postMessageWithAdditionalObjects(message) {
      window.requests.push(JSON.parse(message).requestId);
    } };
  });
  await drop(page, 'old.plymotion');
  await page.waitForFunction(() => window.testDisk.opens.length === 1);
  await ready(page);
  await drop(page, 'new.plymotion');
  await page.evaluate(() => {
    for (const [index, path] of ['D:/old.plymotion', 'D:/new.plymotion'].entries()) {
      const detail = { requestId: window.requests[index], path };
      window.dispatchEvent(new CustomEvent('plymotion-file-drop', { detail }));
    }
  });
  await page.waitForFunction(() => document.title.startsWith('new.plymotion'));
  assert.deepEqual(await page.evaluate(() => window.testDisk.opens), [null, 'D:/new.plymotion']);
});

test('browser drops retain single-file support and respect cancel and discard', async t => {
  const page = await editor(t);
  await drop(page, 'a.plymotion');
  await page.waitForFunction(() => document.title.startsWith('a.plymotion'));
  await page.locator('#flip').click();
  await drop(page, 'b.plymotion');
  await choose(page, 'cancel');
  assert.match(await page.title(), /^● a\.plymotion/);
  await drop(page, 'a.plymotion');
  await choose(page, 'discard');
  await page.waitForFunction(() => document.title.startsWith('a.plymotion'));
});
