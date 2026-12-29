import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, serializeProject } from '../web/lib/project.ts';
import { editor } from './editor-fixture.mjs';

const content = serializeProject(createProject(parsePgn('1. e4 e5 *')));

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
    window.__TAURI__ = { ...window.__TAURI__, core: { async invoke(command, args) {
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

test('the native and document titles follow the project path and unsaved edits', async t => {
  const { productName, version } = JSON.parse(await readFile(new URL('../tauri.conf.json', import.meta.url), 'utf8'));
  const page = await editor(t);
  const expectTitle = async suffix => {
    const expected = productName + ' ' + version + ' - ' + suffix;
    await page.waitForFunction(title => document.title === title && window.testWindowTitle === title, expected);
  };
  await expectTitle('示例工程');
  await desktop(page);
  await page.keyboard.press('Control+o');
  await expectTitle('D:\\games\\a.plymotion');
  await page.locator('#flip').click();
  await expectTitle('D:\\games\\a.plymotion *');
  await page.keyboard.press('Control+z');
  await expectTitle('D:\\games\\a.plymotion');
  await page.keyboard.press('Control+Shift+z');
  await expectTitle('D:\\games\\a.plymotion *');
  await page.evaluate(() => { window.testDisk.picked = null; });
  await page.keyboard.press('Control+Shift+s');
  await page.waitForFunction(() => window.testDisk.saves.length === 1);
  await ready(page);
  await expectTitle('D:\\games\\a.plymotion *');
  await page.keyboard.press('Control+s');
  await expectTitle('D:\\games\\a.plymotion');
  // The name and dirty flag stay the same when saving to another folder.
  await page.evaluate(() => { window.testDisk.picked = 'E:\\棋局 存檔\\a.plymotion'; });
  await page.keyboard.press('Control+Shift+s');
  await expectTitle('E:\\棋局 存檔\\a.plymotion');
});

test('saving before reopening the same path keeps the latest edits', async t => {
  const page = await editor(t);
  await desktop(page);
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.endsWith('a.plymotion'));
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
  await page.waitForFunction(() => document.title.endsWith('b.plymotion'));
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
  await page.waitForFunction(() => document.title.endsWith('a.plymotion'));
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
  assert.match(await page.title(), /a\.plymotion$/);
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
  await page.waitForFunction(() => document.title.endsWith('new.plymotion'));
  assert.deepEqual(await page.evaluate(() => window.testDisk.opens), [null, 'D:/new.plymotion']);
});

test('desktop drops ask before replacing edits and read the project through the native command', async t => {
  const page = await editor(t);
  await desktop(page);
  await page.evaluate(() => {
    window.chrome.webview = { postMessageWithAdditionalObjects(message, [file]) {
      const detail = { requestId: JSON.parse(message).requestId, path: 'D:/games/' + file.name };
      window.dispatchEvent(new CustomEvent('plymotion-file-drop', { detail }));
    } };
  });
  await drop(page, 'a.plymotion', 'untrusted drag data');
  await page.waitForFunction(() => document.title.endsWith('a.plymotion'));
  await page.locator('#flip').click();
  await drop(page, 'b.plymotion');
  await choose(page, 'cancel');
  assert.match(await page.title(), /a\.plymotion \*$/);
  await drop(page, 'b.plymotion');
  await choose(page, 'discard');
  await page.waitForFunction(() => document.title.endsWith('b.plymotion'));
  assert.deepEqual(await page.evaluate(() => window.testDisk.opens), ['D:/games/a.plymotion', 'D:/games/b.plymotion', 'D:/games/b.plymotion']);
});
