import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { newOverlay } from '../web/lib/creation.ts';
import { parsePgn, SAMPLE_PGN } from '../web/lib/game.ts';
import { createProject } from '../web/lib/project.ts';
import { editor, load, menu, openMenu, openPreview, save, seekMs, testPage } from './editor-fixture.mjs';

const messages = locale => JSON.parse(readFileSync('web/locales/' + locale + '.json', 'utf8'));
const languageKey = 'plymotion.language.v1';
const languages = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

async function languageMenu(page, checked) {
  const current = messages(await page.locator('html').getAttribute('lang'));
  await openMenu(page, current['menu.settings']);
  await page.getByRole('menuitem', { name: current['language.name'], exact: true }).hover();
  const options = page.getByRole('menuitemradio');
  await options.first().waitFor();
  const names = [current['language.system'], ...languages.map(lang => messages(lang)['language.native'])];
  assert.deepEqual(await options.allTextContents(), names);
  assert.deepEqual(await page.getByRole('menuitemradio', { checked: true }).allTextContents(),
    [names[['system', ...languages].indexOf(checked)]]);
  return options;
}

async function switchLanguage(page, previous, choice, expected = choice) {
  const options = await languageMenu(page, previous);
  await options.nth(['system', ...languages].indexOf(choice)).click();
  await options.first().waitFor({ state: 'detached' });
  await page.waitForFunction(({ lang, value }) =>
    document.documentElement.lang === lang && window.testLanguageChoice === value, { lang: expected, value: choice });
  await page.getByRole('menubar', { name: messages(expected)['menu.main'] }).waitFor();
}

async function checkWorkspace(page, locale) {
  const msg = messages(locale);
  await page.locator('.editor-shell #board .pc').first().waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), locale);
  assert.ok((await page.title()).endsWith(msg['project.sample']));
  for (const key of ['menu.project', 'menu.game', 'menu.playback', 'menu.settings']) {
    assert.ok(await page.getByRole('menubar').getByRole('menuitem', { name: msg[key], exact: true }).isVisible(), key);
  }
  assert.equal(await page.locator('#play').getAttribute('aria-label'), msg['playback.play']);
  assert.equal(await page.locator('#flip').getAttribute('title'), msg['board.flip']);
  assert.equal(await page.locator('#eventName').textContent(), msg['pgn.sampleTitle']);
  assert.equal(await page.locator('#bottomPlayer').textContent(), msg['chess.white']);
  assert.ok(await page.getByRole('tab', { name: msg['panel.timeline'], exact: true }).isVisible());
  const close = msg['dock.closeTab'].replace('{title}', msg['panel.timeline']);
  assert.equal(await page.locator('.dv-default-tab-action').evaluateAll((buttons, label) =>
    buttons.some(button => button.getAttribute('aria-label') === label), close), true);
  assert.doesNotMatch(await page.locator('body').innerText(), /\{\{|\bundefined\b|\{[a-zA-Z]+\}/);
}

test('all five language choices switch in place and relabel existing panels, commands and dialogs', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 900, height: 700 });
  await menu(page, messages('zh-CN')['menu.visual'], messages('zh-CN')['panel.camera']);
  await page.evaluate(() => { window.originalTimeline = document.querySelector('.timeline-ruler'); });
  let previous = 'system';
  for (const language of ['en', 'ja', 'ko', 'zh-TW', 'zh-CN']) {
    const msg = messages(language);
    await switchLanguage(page, previous, language);
    await checkWorkspace(page, language);
    assert.ok(await page.evaluate(() => window.originalTimeline === document.querySelector('.timeline-ruler')));
    assert.equal(await page.getByRole('tab', { name: msg['panel.properties'], exact: true }).getAttribute('aria-selected'), 'true');
    const tabs = await page.locator('.dv-default-tab').evaluateAll(nodes => nodes.map(tab => [
      tab.querySelector('.dv-default-tab-content').textContent, tab.querySelector('.dv-default-tab-action').ariaLabel,
    ]));
    for (const [title, close] of tabs) assert.equal(close, msg['dock.closeTab'].replace('{title}', title));
    assert.equal(await page.locator('[data-camera-property="scale"] .scrub-number').getAttribute('aria-label'),
      msg['camera.axis'].replace('{axis}', msg['transform.zoom']));
    assert.equal(await page.locator('#fileButton').textContent(), msg['pgn.open']);
    assert.equal(await page.locator('#importTitle').textContent(), msg['pgn.import']);
    assert.equal(await page.locator('#pgn').getAttribute('placeholder'), msg['pgn.placeholder']);
    assert.equal(await page.locator('#videoTitle').textContent(), msg['video.title']);
    assert.equal(await page.locator('#progressText').textContent(), msg['review.waiting']);
    assert.equal(await page.locator('#analyze').textContent(), msg['review.start']);
    assert.equal(await page.locator('#depth option:checked').textContent(), msg['review.standard']);
    assert.equal(await page.locator('.editor-topbar > [tabindex="0"]').count(), 1);
    assert.ok((await page.locator('.shortcut-list').textContent()).includes(msg['playback.previousFrame']));
    assert.ok((await page.locator('.shortcut-list').textContent()).includes(msg['audio.splitAtPlayhead']));
    assert.equal(await page.evaluate(key => localStorage.getItem(key), languageKey), language);
    previous = language;
  }
  await switchLanguage(page, previous, 'system', 'zh-CN');
  await languageMenu(page, 'system');
});

test('the selected language survives reopening, including a manual choice matching the current system language', async t => {
  const page = await editor(t, undefined, 'ja-JP');
  await switchLanguage(page, 'system', 'ja');
  await page.context().addInitScript(() => { window.testLocale = 'zh-HK'; });
  await page.reload();
  await checkWorkspace(page, 'ja');
  await switchLanguage(page, 'ja', 'system', 'zh-TW');
  await page.reload();
  await checkWorkspace(page, 'zh-TW');
  await page.evaluate(() => { window.testLocale = 'es-ES'; window.dispatchEvent(new Event('languagechange')); });
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await checkWorkspace(page, 'en');
  await switchLanguage(page, 'system', 'ko');
  await page.evaluate(() => { window.testLocale = 'en-US'; window.dispatchEvent(new Event('languagechange')); });
  await checkWorkspace(page, 'ko');
  await page.reload();
  await checkWorkspace(page, 'ko');
  await languageMenu(page, 'ko');
});

test('changing language leaves unsaved edits, undo, playhead, custom names and a live detached preview intact', async t => {
  const page = await editor(t);
  const project = createProject(parsePgn('[Event "名前 {name}"]\n[White "Jean"]\n[Black "李"]\n\n1. e4 e5 2. Nf3 *'));
  project.edits.overlays = [{ ...newOverlay(0), text: '字幕 {label} · 한글' }];
  await load(page, project, '編集.plymotion');
  await seekMs(page, 321);
  await page.keyboard.press('i');
  await page.waitForFunction(() => document.title.endsWith(' *'));
  const preview = await openPreview(page);
  await preview.locator('canvas').waitFor();
  await preview.evaluate(() => { window.originalCanvas = document.querySelector('canvas'); });
  const en = messages('en');
  await switchLanguage(page, 'system', 'en');
  await preview.waitForFunction(() => document.documentElement.lang === 'en');
  assert.equal(await preview.locator('h1').textContent(), en['preview.detached']);
  assert.equal(await preview.locator('#detachedReturn').textContent(), en['preview.return']);
  assert.equal(await preview.locator('#detachedPlay').textContent(), en['playback.play']);
  assert.equal(await preview.locator('#detachedObject option').first().textContent(), en['common.none']);
  assert.equal(await preview.locator('[role=status]').textContent(), en['preview.mainAudio']);
  assert.ok(await preview.evaluate(() => window.originalCanvas === document.querySelector('canvas')));
  assert.equal(await preview.locator('#detachedSeek').inputValue(), '321');
  assert.equal(await page.getByRole('slider', { name: en['timeline.playheadLabel'] }).getAttribute('aria-valuenow'), '321');
  assert.equal(await page.locator('#eventName').textContent(), '名前 {name}');
  assert.equal(await page.locator('#topPlayer').textContent(), '李');
  assert.equal(await page.locator('#bottomSide').textContent(), en['chess.white']);
  assert.ok((await page.title()).endsWith('編集.plymotion *'));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.title.endsWith('編集.plymotion'));
  assert.deepEqual(await save(page), project);
  await preview.locator('#detachedReturn').click();
});

test('the translated close prompt protects edits made immediately after discard', async t => {
  const page = await editor(t);
  await page.locator('#flip').click();
  await switchLanguage(page, 'system', 'en');
  const en = messages('en');
  await page.evaluate(() => {
    const { invoke } = window.__TAURI__.core;
    window.closeRequested = false;
    window.__TAURI__.core.invoke = async (command, ...args) => {
      if (command === 'close_project_window') { window.closeRequested = true; return; }
      return invoke(command, ...args);
    };
    window.dispatchEvent(new Event('plymotion-close'));
  });
  const dialog = page.locator('#unsavedDialog[open]');
  assert.equal(await dialog.locator('h2').textContent(), en['project.saveChanges']);
  await dialog.getByRole('button', { name: en['project.discard'], exact: true }).evaluate(button => {
    // The dialog is dismissed synchronously. Its close event follows on the next frame.
    button.click();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.closeRequested || !document.querySelector('#message').hidden);
  assert.equal(await page.evaluate(() => window.closeRequested), false);
  assert.equal(await page.locator('#message').textContent(), en['project.closeChanged'].replace(/\.$/, ''));
  assert.deepEqual((await save(page)).edits.beats, [0]);
});

test('invalid stored choices follow the system and blocked storage still allows a session change', async t => {
  const page = await editor(t, () => {
    localStorage.setItem('plymotion.language.v1', '__proto__');
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'plymotion.language.v1') throw new DOMException('Blocked', 'QuotaExceededError');
      set.call(this, key, value);
    };
  }, 'ko-KR');
  await checkWorkspace(page, 'ko');
  await switchLanguage(page, 'system', 'ja');
  await checkWorkspace(page, 'ja');
  assert.equal(await page.locator('#message').textContent(), messages('ja')['language.saveFailed'].replace(/。$/, ''));
  await languageMenu(page, 'ja');
});

test('keyboard language selection keeps a docked preview playing without recreating the canvas', async t => {
  const page = await editor(t);
  const cn = messages('zh-CN'), ko = messages('ko');
  const project = createProject(parsePgn(SAMPLE_PGN));
  Object.assign(project.output, { width: 384, height: 384, sound: false });
  await load(page, project);
  await menu(page, cn['menu.window'], cn['panel.cameraPreview']);
  const canvas = page.locator('.panel-body.camera-preview canvas');
  await canvas.waitFor();
  await canvas.evaluate(element => { window.originalCanvas = element; });
  const play = page.locator('.camera-preview-transport [aria-pressed]');
  await play.click();
  await page.waitForFunction(() => Number(window.originalCanvas.dataset.timeMs) > 0);
  const time = Number(await canvas.getAttribute('data-time-ms'));
  await page.keyboard.press('Alt+s');
  const item = page.getByRole('menuitem', { name: cn['language.name'], exact: true });
  await item.focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemradio', { checked: true }).waitFor();
  await page.keyboard.press('End');
  await page.locator('[role=menuitemradio][lang=ko]:focus').waitFor();
  await page.keyboard.press('Enter');
  await page.getByRole('menubar', { name: ko['menu.main'] }).waitFor();
  assert.equal(await canvas.getAttribute('aria-label'), ko['camera.output']);
  assert.ok(await canvas.evaluate(element => window.originalCanvas === element));
  assert.equal(await play.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#play').getAttribute('aria-label'), ko['playback.pause']);
  await page.waitForFunction(before => Number(window.originalCanvas.dataset.timeMs) > before, time);
  await play.click();
  assert.equal(await play.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#play').getAttribute('aria-label'), ko['playback.play']);
});

test('an export keeps its original captions while progress and completion follow language changes', async t => {
  const page = await editor(t);
  const project = createProject(parsePgn('[White "Kim"]\n\n1. e4 e5 *'));
  Object.assign(project.output, { width: 256, height: 256, fps: 24, sound: false, showNames: true, showMove: false });
  project.edits.workArea = { inMs: 0, outMs: 250 };
  await load(page, project);
  const cn = messages('zh-CN'), en = messages('en'), ja = messages('ja');
  await menu(page, cn['menu.project'], cn['menu.exportVideo']);
  await page.locator('#videoPreview canvas').waitFor();
  await page.evaluate(() => {
    const { invoke } = window.__TAURI__.core;
    const fill = CanvasRenderingContext2D.prototype.fillText, labels = new WeakMap();
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas.width === 256 && !/^[1-8a-h]$/.test(text)) {
        if (!labels.has(this.canvas)) labels.set(this.canvas, []);
        labels.get(this.canvas).push(text);
      }
      return fill.call(this, text, ...args);
    };
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.captions = [];
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      if (labels.has(this)) window.captions.push(labels.get(this).splice(0));
      return encode.apply(this, args);
    };
    window.__TAURI__.core.invoke = async (command, ...args) => {
      if (command === 'start_video_export') return 'language-test';
      if (command === 'write_video_data') {
        if (window.captions.length === 2) await new Promise(resolve => { window.resumeExport = resolve; });
        return;
      }
      if (command === 'finish_video_export') return 'C:/動画/{name}.mp4';
      return invoke(command, ...args);
    };
  });
  await page.locator('#startVideo').click();
  await page.waitForFunction(() => window.resumeExport);
  await switchLanguage(page, 'system', 'en');
  const status = page.locator('#videoStatus');
  assert.equal(await status.textContent(), en['video.frames'].replace('{current}', '1').replace('{total}', '6'));
  assert.equal(await page.locator('#videoRange option:checked').textContent(),
    en['video.range'].replace('{start}', '0.000').replace('{end}', '0.250'));
  assert.match(await page.locator('#videoEstimate').textContent(), /6 frames/);
  await page.evaluate(() => window.resumeExport());
  await page.waitForFunction(() => document.querySelector('#videoStatus').textContent.includes('.mp4'));
  assert.deepEqual(await page.evaluate(() => window.captions), Array(6).fill([cn['chess.black'], 'Kim']));
  await switchLanguage(page, 'en', 'ja');
  assert.equal(await status.textContent(), ja['video.saved'].replace('{path}', 'C:/動画/{name}.mp4'));
  assert.equal(await page.locator('#videoEta').textContent(), ja['common.done']);
  await page.locator('#closeVideo').click();
  assert.deepEqual(await save(page), project);
});

test('an ongoing analysis keeps its worker and can be cancelled after switching language', async t => {
  const page = await editor(t, () => {
    window.workerCount = 0;
    const Worker = window.Worker;
    window.Worker = class extends Worker {
      constructor(...args) { super(...args); window.workerCount++; }
    };
  });
  const analyze = page.locator('#analyze'), en = messages('en');
  await analyze.click();
  await analyze.locator('[data-icon="close"]').waitFor();
  const count = await page.evaluate(() => window.workerCount);
  assert.ok(count > 0);
  await switchLanguage(page, 'system', 'en');
  assert.equal(await analyze.textContent(), en['review.cancel']);
  assert.equal(await page.evaluate(() => window.workerCount), count);
  assert.doesNotMatch(await page.locator('#progressText').textContent(), /\p{Script=Han}/u);
  await analyze.click();
  await analyze.locator('[data-icon="analytics"]').waitFor();
  assert.equal(await analyze.textContent(), en['review.start']);
});

for (const [system, expected] of [
  ['zh-CN', 'zh-CN'], ['zh-HK', 'zh-TW'], ['en-GB', 'en'], ['ja-JP', 'ja'], ['ko-KR', 'ko'], ['fr-FR', 'en'],
]) {
  test('workspace, import dialog and validation for ' + system + ' use ' + expected, async t => {
    const page = await editor(t, undefined, system);
    const msg = messages(expected);
    await checkWorkspace(page, expected);
    await menu(page, msg['menu.project'], msg['menu.loadPgn']);
    assert.equal(await page.locator('#importTitle').textContent(), msg['pgn.import']);
    assert.equal(await page.locator('#pgn').getAttribute('placeholder'), msg['pgn.placeholder']);
    await page.locator('#pgn').fill('1. e5 *');
    await page.locator('#importLoad').click();
    await page.locator('#importError').waitFor();
    assert.equal(await page.locator('#importError').textContent(), msg['pgn.importFailed'].replace('{error}', msg['pgn.invalid']));
    await page.locator('#pgn').fill('[Event "Tournoi {name}"]\n[White "李白"]\n[Black "Yuki"]\n\n1. e4 e5 *');
    await page.locator('#importLoad').click();
    await page.locator('#importDialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#eventName').textContent(), 'Tournoi {name}');
    assert.equal(await page.locator('#topPlayer').textContent(), 'Yuki');
    assert.equal(await page.locator('#bottomPlayer').textContent(), '李白');
    assert.equal(await page.locator('#topSide').textContent(), msg['chess.black']);
  });

  if (system !== 'fr-FR') test('localized panel controls fit normal and minimum window sizes in ' + expected, async t => {
    const page = await editor(t, undefined, system);
    const msg = messages(expected);
    await menu(page, msg['menu.visual'], msg['panel.camera']);
    for (const [property, key] of [['scale', 'transform.zoom'], ['rotation', 'transform.rotation']]) {
      const input = page.locator('[data-camera-property="' + property + '"] .scrub-number');
      assert.equal(await input.getAttribute('aria-label'), msg['camera.axis'].replace('{axis}', msg[key]));
    }
    await menu(page, msg['menu.game'], msg['panel.annotations']);
    await page.locator('.annotation-tabs').waitFor();
    for (const [width, height] of [[1500, 960], [900, 700]]) {
      await page.setViewportSize({ width, height });
      await menu(page, msg['menu.settings'], msg['mcp.settingsDialog']);
      await page.locator('#mcp-settings').waitFor();
      const clipped = await page.locator('.annotation-tabs button, #mcp-settings .mcp-row').evaluateAll(elements =>
        elements.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent));
      assert.deepEqual(clipped, [], expected + ' at ' + width);
      await page.keyboard.press('Escape');
    }
  });
}

test('native display language overrides the webview and relabels a restored workspace and detached preview', async t => {
  const page = await editor(t, undefined, 'en-US');
  const original = messages('en'), translated = messages('ja');
  await checkWorkspace(page, 'en');
  await page.getByRole('tab', { name: original['panel.properties'], exact: true }).click();
  await page.waitForFunction(() => !!localStorage.getItem('plymotion.workspace.v1'));
  await page.context().addInitScript(() => { window.testLocale = 'ja-JP'; });
  await page.reload();
  await checkWorkspace(page, 'ja');
  assert.equal(await page.getByRole('tab', { name: translated['panel.properties'], exact: true }).getAttribute('aria-selected'), 'true');
  const created = page.context().waitForEvent('page');
  await menu(page, translated['menu.window'], translated['preview.detached']);
  const preview = await created;
  await preview.locator('#detachedReturn').waitFor();
  assert.equal(await preview.locator('html').getAttribute('lang'), 'ja');
  assert.equal(await preview.locator('h1').textContent(), translated['preview.detached']);
  assert.equal((await preview.locator('#detachedReturn').textContent()).trim(), translated['preview.return']);
  await preview.locator('#detachedReturn').click();
});

test('an unsupported native display language selects English even with a supported webview language', async t => {
  const page = await editor(t, () => { window.testLocale = 'de-DE'; }, 'ko-KR');
  await checkWorkspace(page, 'en');
});

test('the web-only launch notice also uses language detection', async t => {
  const { page, url } = await testPage(t, 'zh-MO');
  await page.goto(url);
  await page.getByText(messages('zh-TW')['app.desktopOnly'], { exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-TW');
});

test('opening a project in another language preserves captions, notation and player names', async t => {
  const msg = messages('ko');
  const page = await editor(t, undefined, 'ko-KR');
  const game = parsePgn('[Event "大会 {name}"]\n[White "Jean"]\n[Black "李"]\n\n1. e4 e5 *');
  const project = createProject(game);
  project.edits.overlays = [{ ...newOverlay(0), text: '注釈 {label} · 한글 · 100%' }];
  await load(page, project);
  assert.equal(await page.locator('#topPlayer').textContent(), '李');
  assert.equal(await page.locator('#bottomSide').textContent(), msg['chess.white']);
  await menu(page, msg['menu.visual'], msg['overlay.addText']);
  const stored = await save(page);
  assert.equal(stored.pgn, game.pgn);
  assert.equal(stored.edits.overlays[0].text, project.edits.overlays[0].text);
  assert.equal(stored.edits.overlays[1].text, msg['text.placeholder']);
});
