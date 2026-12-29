import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject } from '../web/lib/project.ts';
import { editor, load, menu } from './editor-fixture.mjs';

const project = createProject(parsePgn('1. e4 e5 *'));
const history = page => menu(page, '工程', '恢复与历史版本…');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const draftCount = page => page.evaluate(() => window.events.filter(event => event === 'save_project_draft').length);

// Preserve the desktop store across reloads to simulate a process disappearing
// without a normal close, while avoiding writes to the user's project directory.
function desktop() {
  window.events = [];
  window.__TAURI__ = { core: { async invoke(command, args) {
    window.events.push(command);
    const entries = JSON.parse(localStorage.entries ?? '{}');
    switch (command) {
      case 'list_project_snapshots': return Object.values(entries);
      case 'read_project_snapshot': return entries[args.id].content;
      case 'save_project_draft':
        if (window.slowDraft) await new Promise(resolve => { window.releaseDraft = resolve; });
        if (window.failDraft) throw Error('disk full');
        entries[args.id] = { ...args, time: Date.now() };
        localStorage.entries = JSON.stringify(entries);
        return;
      case 'remove_project_snapshot':
        if (args.archive) entries['history-1'] = { ...entries[args.id], id: 'history-1' };
        delete entries[args.id];
        localStorage.entries = JSON.stringify(entries);
        return;
      case 'save_project':
        window.saved = args;
        return { path: args.path ?? 'D:/copy.plymotion', warning: window.warning };
      case 'open_project': return window.testProject;
    }
  } } };
}

test('autosave captures committed edits at 15 s and 2 min, then recovers to a new path on restart', async t => {
  const page = await editor(t, desktop);
  await load(page, project);
  await page.clock.install();
  await page.locator('#flip').click();
  await page.clock.fastForward(14_000);
  assert.equal(await draftCount(page), 0);
  await page.clock.fastForward(1_100);
  assert.equal(await draftCount(page), 1);
  assert.match(await page.title(), / \*$/);
  await page.clock.fastForward(120_000);
  assert.equal(await draftCount(page), 1);
  await page.keyboard.press('m');
  await page.clock.fastForward(120_000);
  assert.equal(await draftCount(page), 2);
  const drafts = await page.evaluate(() => Object.values(JSON.parse(localStorage.entries)));
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].path, 'C:/test/test.plymotion');
  assert.equal(JSON.parse(drafts[0].content).output.flip, true);
  await page.reload();
  await page.getByRole('heading', { name: '发现未保存的工程' }).waitFor();
  await button(page, '恢复为副本').click();
  await page.waitForFunction(() => document.title.endsWith('test.plymotion（恢复副本） *'));
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.saved);
  const saved = await page.evaluate(() => window.saved);
  assert.equal(saved.path, null);
  assert.deepEqual(JSON.parse(saved.content), JSON.parse(drafts[0].content));
  await page.reload();
  await page.locator('.editor-shell').waitFor();
  await history(page);
  assert.match(await page.locator('.recovery-list').innerText(), /历史版本/);
  await button(page, '删除记录 test.plymotion').click();
  assert.equal(await page.evaluate(() => Object.keys(JSON.parse(localStorage.entries)).length), 1);
  await button(page, '确认删除副本').click();
  await page.getByText('本机暂无恢复记录。').waitFor();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.entries)), {});
});

test('restore validates the snapshot and respects cancel before replacing a dirty project', async t => {
  const page = await editor(t, desktop);
  await page.locator('#flip').click();
  const title = await page.title();
  await page.evaluate(() => {
    localStorage.entries = JSON.stringify({ 'draft-2': { id: 'draft-2', name: '旧工程', time: Date.now(), content: '{' } });
  });
  await history(page);
  await button(page, '恢复为副本').click();
  assert.match(await page.locator('.recovery-dialog [role=alert]').innerText(), /恢复失败/);
  assert.equal(await page.title(), title);
  await page.evaluate(project => {
    const entries = JSON.parse(localStorage.entries);
    entries['draft-2'].content = JSON.stringify(project);
    localStorage.entries = JSON.stringify(entries);
  }, project);
  await button(page, '恢复为副本').click();
  await page.locator('#unsavedDialog button[value="cancel"]').click();
  await button(page, '关闭').click();
  assert.equal(await page.title(), title);
  assert.equal(await page.evaluate(() => window.events.includes('remove_project_snapshot')), false);
});

test('close waits for an in-flight draft before cleaning it up after discard', async t => {
  const page = await editor(t, desktop);
  await page.clock.install();
  await page.evaluate(() => { window.slowDraft = true; });
  await page.locator('#flip').click();
  await page.clock.fastForward(15_100);
  await page.waitForFunction(() => window.releaseDraft);
  await page.evaluate(() => window.dispatchEvent(new Event('plymotion-close')));
  await page.locator('#unsavedDialog button[value="discard"]').click();
  assert.equal(await page.evaluate(() => window.events.includes('close_project_window')), false);
  await page.evaluate(() => window.releaseDraft());
  await page.waitForFunction(() => window.events.includes('close_project_window'));
  assert.deepEqual(await page.evaluate(() => window.events.slice(-2)), ['remove_project_snapshot', 'close_project_window']);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.entries)), {});
});

test('automatic save retries after failure and undo to the saved state drops the draft', async t => {
  const page = await editor(t, desktop);
  await page.clock.install();
  await page.evaluate(() => { window.failDraft = true; });
  await page.locator('#flip').click();
  await page.clock.fastForward(15_100);
  assert.match(await page.locator('#message').innerText(), /自动保存失败/);
  await page.evaluate(() => { window.failDraft = false; });
  await page.clock.fastForward(120_100);
  assert.equal(await draftCount(page), 2);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.events.includes('remove_project_snapshot'));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.entries)), {});
  assert.doesNotMatch(await page.title(), / \*$/);
});

test('a new edit during close cleanup stays open and a successful manual save clears the next draft', async t => {
  const page = await editor(t, desktop);
  await page.clock.install();
  await page.evaluate(() => { window.slowDraft = true; });
  await page.locator('#flip').click();
  await page.clock.fastForward(15_100);
  await page.waitForFunction(() => window.releaseDraft);
  await page.evaluate(() => window.dispatchEvent(new Event('plymotion-close')));
  await page.locator('#unsavedDialog button[value="discard"]').click();
  await page.keyboard.press('m');
  await page.evaluate(() => { window.slowDraft = false; window.releaseDraft(); });
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('关闭期间工程有新修改'));
  await page.clock.fastForward(15_100);
  assert.equal(await draftCount(page), 2);
  assert.equal(await page.evaluate(() => window.events.includes('close_project_window')), false);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.saved && !Object.keys(JSON.parse(localStorage.entries)).length);
});

test('relinked projects remain dirty until saved and backup warnings preserve save success', async t => {
  const page = await editor(t, desktop);
  await page.evaluate(project => {
    window.testProject = { content: JSON.stringify(project), path: 'C:/test/linked.plymotion', relocated: 2 };
    window.warning = '历史版本保存失败';
  }, project);
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.endsWith('linked.plymotion *'));
  assert.match(await page.locator('#message').innerText(), /已重新定位 2 个素材/);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.title.endsWith('linked.plymotion'));
  assert.equal(await page.evaluate(() => window.saved.path), 'C:/test/linked.plymotion');
  assert.match(await page.locator('#message').innerText(), /工程已保存。历史版本保存失败/);
});
