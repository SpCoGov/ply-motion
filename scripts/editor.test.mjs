import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject } from '../web/lib/project.ts';
import { COMPOSITION } from '../web/lib/creation.ts';
import { pcmWave } from '../web/lib/video.ts';
import { detectBeats } from '../web/lib/beat-detection.ts';
import { editor, menu, load, download } from './editor-fixture.mjs';

const project = () => createProject(parsePgn('1. e4 e5 *'));
const wave = (durationMs = 1000, sample = 0) => ({
  id: 'custom:tune', kind: 'audio',
  source: { kind: 'embedded', name: 'song.wav', durationMs,
    data: 'data:audio/wav;base64,' + Buffer.from(pcmWave(new Float32Array(48000).fill(sample))).toString('base64') },
});
const music = { assetId: 'custom:tune', startMs: 0, durationMs: 1000, offsetMs: 0, volume: .6 };

// Run the production MCP event handler, substituting only the desktop transport.
function desktop() {
  let serial = 0;
  const requests = new Map();
  window.callMcp = (name, args = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => reject(Error('No MCP response')), 5000);
    requests.set(id, { request: { name, arguments: args }, complete: value => { clearTimeout(timeout); resolve(value); } });
    window.dispatchEvent(new CustomEvent('plymotion-mcp', { detail: id }));
  });
  window.__TAURI__ = { core: { async invoke(command, args) {
    switch (command) {
      case 'project_ready': case 'set_mcp_enabled': return;
      case 'take_mcp_request': return { request: requests.get(args.id).request, deadline: Date.now() + 5000 };
      case 'complete_mcp_request': requests.get(args.id).complete(args.response); requests.delete(args.id); return;
      case 'save_project': window.saved = args.content; return 'C:/test/saved.plymotion';
      case 'organize_project_assets':
        (window.scans ??= []).push(args);
        return { files: [{ file: '0123456789abcdef.plyasset', name: '旧配乐.wav', bytes: 123 }], backup: args.confirmed ? 'saved.assets-backup-1' : null };
      case 'open_project': return { path: 'C:/test/reopened.plymotion', content: window.saved };
      default: throw Error(command);
    }
  } } };
}

const mcp = (page, name, args) => page.evaluate(([name, args]) => window.callMcp(name, args), [name, args]);
async function mcpEditor(t) {
  const page = await editor(t, desktop);
  await page.getByRole('button', { name: 'MCP：关' }).click();
  await page.getByRole('button', { name: 'MCP：开' }).waitFor();
  return page;
}

test('media must decode and match metadata before MCP can commit or advance revision', async t => {
  const page = await mcpEditor(t);
  const before = (await mcp(page, 'get_project')).result;
  const update = edits => mcp(page, 'update_animation', { revision: before.revision, edits });
  assert.match((await update({ assets: [wave(2000)], music })).error, /音频时长无效/);
  const image = { id: 'custom:invalid', kind: 'image', source: {
    kind: 'embedded', name: 'bad.png', data: 'data:image/png;base64,iVBORw0KGgo=' } };
  assert.match((await update({ assets: [image] })).error, /无法读取图片/);
  assert.deepEqual((await mcp(page, 'get_project')).result, before);
  const accepted = await update({ assets: [wave()], music });
  assert.equal(accepted.result.revision, before.revision + 1);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.title.startsWith('saved.plymotion'));
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.startsWith('reopened.plymotion'));
  const saved = (await mcp(page, 'get_project', { includeAssetData: true })).result;
  assert.deepEqual(saved.project.edits.assets, [wave()]);
  assert.deepEqual(saved.project.edits.music, music);
  assert.equal(saved.dirty, false);
});

async function holdDecode(page, revision) {
  await page.evaluate(() => {
    const decode = OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData = async function (...args) {
      await new Promise(resolve => { window.resumeDecode = resolve; });
      return decode.apply(this, args);
    };
  });
  const pending = mcp(page, 'update_animation', { revision, edits: { music, assets: [wave()] } });
  await page.waitForFunction(() => window.resumeDecode !== undefined);
  return { pending };
}

test('an edit made while decoding an MCP asset cannot be lost', async t => {
  const page = await mcpEditor(t);
  const { revision } = (await mcp(page, 'get_project')).result;
  const { pending } = await holdDecode(page, revision);
  await page.locator('#flip').click();
  await page.evaluate(() => window.resumeDecode());
  assert.match((await pending).error, /工程已改变/);
  const after = (await mcp(page, 'get_project')).result;
  assert.equal(after.project.output.flip, true);
  assert.equal(after.project.edits.assets, undefined);
});

test('reenabling MCP cannot revive a previous session’s pending media edit', async t => {
  const page = await mcpEditor(t);
  const before = (await mcp(page, 'get_project')).result;
  const { pending } = await holdDecode(page, before.revision);
  await page.getByRole('button', { name: 'MCP：开' }).click();
  await page.getByRole('button', { name: 'MCP：关' }).click();
  await page.getByRole('button', { name: 'MCP：开' }).waitFor();
  await page.evaluate(() => window.resumeDecode());
  assert.match((await pending).error, /已关闭或请求已过期/);
  assert.deepEqual((await mcp(page, 'get_project')).result, before);
});

test('an edit during a pending save stays dirty until undo returns to the saved snapshot', async t => {
  const page = await editor(t, desktop);
  await page.evaluate(() => {
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async (command, args) => {
      if (command === 'save_project') await new Promise(resolve => { window.finishSave = resolve; });
      return invoke(command, args);
    };
  });
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => !!window.finishSave);
  await page.locator('#flip').click();
  await page.evaluate(() => window.finishSave());
  await page.waitForFunction(() => document.title.startsWith('● saved.plymotion'));
  assert.equal(await page.evaluate(() => JSON.parse(window.saved).output.flip), false);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.title.startsWith('saved.plymotion'));
  await page.keyboard.press('Control+y');
  await page.waitForFunction(() => document.title.startsWith('● saved.plymotion'));
});

test('reset and undo restore a clean save point regardless of object key order', async t => {
  const page = await editor(t);
  const original = project();
  original.edits.composition = { ...COMPOSITION, x: 1 };
  original.edits.beats = [500];
  await load(page, original);
  await menu(page, '面板', '构图与叠加');
  await page.getByRole('button', { name: '重置构图' }).click();
  const dirty = value => page.waitForFunction(value => document.title.startsWith('●') === value, value);
  await dirty(true);
  await page.keyboard.press('Control+z');
  await dirty(false);
  await page.keyboard.press('Control+y');
  await dirty(true);
  await page.keyboard.press('Control+z');
  await dirty(false);
  assert.deepEqual(parseProject(JSON.stringify(await download(page))), original);
});

test('the piece library disables sound changes for a locked A1 track', async t => {
  const page = await editor(t);
  const p = project();
  p.edits.trackStates = { 'audio:sfx': { locked: true } };
  await load(page, p);
  await menu(page, '面板', '素材');
  await page.getByRole('button', { name: '设置白兵' }).click();
  for (const name of ['选择白兵走子音效', '选择白兵吃子音效', '走子音效应用到全部棋子'])
    assert.ok(await page.getByRole('button', { name }).isDisabled());
  assert.ok(await page.getByRole('button', { name: '选择白兵棋子图标' }).isEnabled());
});

test('MCP cannot replace audio behind a locked music reference', async t => {
  const page = await mcpEditor(t);
  const p = project();
  p.edits.assets = [wave()];
  p.edits.music = music;
  p.edits.trackStates = { music: { locked: true } };
  await page.evaluate(content => { window.saved = content; }, JSON.stringify(p));
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.startsWith('reopened.plymotion'));
  const read = async () => (await mcp(page, 'get_project', { includeAssetData: true })).result;
  const before = await read();
  const reply = await mcp(page, 'update_animation', { revision: before.revision, edits: { assets: [wave(1000, .2)] } });
  assert.match(reply.error, /已锁定/);
  assert.deepEqual(await read(), before);
});

test('viewing export options preserves a saved speed and changing speed is undoable', async t => {
  const page = await editor(t);
  const p = project();
  p.output.speed = 1.5;
  await load(page, p);
  const open = () => menu(page, '导出', '导出视频…');
  const close = () => page.locator('#closeVideo').click();
  const rate = page.getByRole('combobox', { name: '导出倍速', exact: true });
  await open();
  assert.equal(await rate.inputValue(), '1.5');
  await close();
  assert.doesNotMatch(await page.title(), /●/);
  assert.deepEqual(await download(page), p);
  await open();
  await rate.selectOption('2');
  await close();
  await page.waitForFunction(() => document.title.startsWith('●'));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => !document.title.startsWith('●'));
  assert.deepEqual(await download(page), p);
});

test('a long timeline can be previewed and sped up to fit the export budget', async t => {
  const page = await editor(t);
  const p = project();
  p.edits.camera = { keys: [{ x: 0, y: 0, scale: 1, rotation: 0, time: 600001, easing: 'linear' }], shakes: [] };
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  await page.locator('.camera-preview-frame canvas').waitFor();
  await menu(page, '导出', '导出视频…');
  await page.locator('#videoPreview canvas').waitFor();
  assert.ok(await page.locator('#startVideo').isDisabled());
  assert.match(await page.locator('#videoEstimate').innerText(), /10 分钟/);
  await page.getByRole('combobox', { name: '导出倍速', exact: true }).selectOption('2');
  assert.ok(await page.locator('#startVideo').isEnabled());
  await page.locator('#closeVideo').click();
  assert.equal((await download(page)).output.speed, 2);
});

test('beat detection runs in a worker and preserves the music and detected markers', async t => {
  const page = await editor(t);
  await load(page, project());
  await menu(page, '面板', '镜头与卡点');
  const samples = Float32Array.from({ length: 48000 * 3 }, (_, i) => i % 24000 < 1000 ? Math.sin(i * .04) * .9 : 0);
  const wav = pcmWave(samples);
  const values = new DataView(wav.buffer);
  const decoded = samples.map((_, i) => values.getInt16(44 + i * 2, true) / 32768);
  const expected = detectBeats([decoded], 48000);
  assert.ok(expected.length > 0);
  const worker = page.waitForEvent('worker', w => w.url().includes('beat-worker'));
  await page.getByLabel('导入卡点音乐').setInputFiles({ name: 'beats.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav) });
  await worker;
  await page.getByText(/检测到 .* 个节拍候选/).waitFor();
  const saved = await download(page);
  assert.deepEqual(saved.edits.beats, expected);
  assert.equal(saved.edits.music.durationMs, 3000);
});

test('desktop media cleanup previews the saved project and requires explicit confirmation', async t => {
  const page = await editor(t, desktop);
  const inspect = () => menu(page, '工程', '整理未引用素材…');
  await inspect();
  assert.match(await page.locator('#message').innerText(), /请先保存/);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.title.startsWith('saved.plymotion'));
  await inspect();
  const dialog = page.getByRole('dialog', { name: '整理未引用素材' });
  assert.match(await dialog.innerText(), /旧配乐.wav/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const path = 'C:/test/saved.plymotion';
  assert.deepEqual(await page.evaluate(() => window.scans), [{ path, confirmed: null }]);
  await inspect();
  await dialog.getByRole('button', { name: '移入备份目录' }).click();
  await page.locator('#message').filter({ hasText: 'saved.assets-backup-1' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.scans.at(-1)), { path, confirmed: ['0123456789abcdef.plyasset'] });
  await page.locator('#flip').click();
  await inspect();
  assert.match(await page.locator('#message').innerText(), /请先保存/);
  assert.equal(await page.evaluate(() => window.scans.length), 3);
});

test('MCP can adjust a 45-second WAV by ID without resending its data', async t => {
  const page = await mcpEditor(t);
  await menu(page, '面板', '镜头与卡点');
  const wav = Buffer.from(pcmWave(new Float32Array(48000 * 45)));
  await page.getByLabel('导入卡点音乐').setInputFiles({ name: 'long.wav', mimeType: 'audio/wav', buffer: wav });
  await page.getByText(/检测到 .* 个节拍候选/).waitFor();
  const snapshot = (await mcp(page, 'get_project')).result;
  const { assets, music } = snapshot.project.edits;
  assert.equal(assets[0].source.data, undefined);
  assert.equal(music.assetId, assets[0].id);
  assert.equal(music.durationMs, 45000);
  const result = await mcp(page, 'update_animation', {
    revision: snapshot.revision, edits: { music: { ...music, volume: .4 } },
  });
  assert.equal(result.result?.revision, snapshot.revision + 1, result.error);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.title.startsWith('saved.plymotion'));
  assert.ok(await page.evaluate(base64 => {
    const edits = JSON.parse(window.saved).edits;
    return edits.music.volume === .4 && edits.assets[0].source.data.endsWith(base64);
  }, wav.toString('base64')));
});

test('timeline drag commits the final position once, supports Escape and flushes before saving', async t => {
  const page = await mcpEditor(t);
  const p = project();
  p.edits.assets = [wave()];
  p.edits.music = music;
  p.edits.beats = [500];
  p.edits.camera = { keys: [{ x: 0, y: 0, scale: 1, rotation: 0, time: 45000, easing: 'linear' }], shakes: [] };
  await page.evaluate(value => { window.saved = value; }, JSON.stringify(p));
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.startsWith('reopened.plymotion'));
  await menu(page, '面板', '时间线');
  const read = async () => (await mcp(page, 'get_project')).result;
  async function start(locator) {
    await locator.scrollIntoViewIfNeeded();
    const rect = await locator.boundingBox();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    return { x, y };
  }

  const marker = page.locator('.timeline-scroll .beat-marker').first();
  const beat = await start(marker);
  await page.mouse.move(beat.x + 60, beat.y, { steps: 6 });
  await page.mouse.up();
  assert.deepEqual((await read()).project.edits.beats, [1000]);
  await page.keyboard.press('Control+z');
  const undone = await read();
  assert.equal(undone.canUndo, false);
  assert.equal(undone.dirty, false);
  assert.deepEqual(undone.project.edits.beats, [500]);

  const track = page.getByRole('button', { name: '音乐片段', exact: true });
  const song = await start(track);
  await page.mouse.move(song.x + 60, song.y, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual((await read()).project.edits.music, music);
  const group = page.locator('button.track-label').filter({ hasText: '白方棋子' }).first();
  if (await group.getAttribute('aria-expanded') === 'false') await group.click();
  const move = page.locator('button.event-move[data-clip-id^="move:1:"]').first();
  const id = await move.getAttribute('data-clip-id');
  const clip = await start(move);
  const revision = (await read()).revision;
  // Dispatch a burst and Ctrl+S in one JS task, before the next animation frame.
  await move.evaluate((button, { x, y }) => {
    for (const dx of [12, 36, 60]) button.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, buttons: 1, pointerId: 1, altKey: true, clientX: x + dx, clientY: y,
    }));
    button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 's' }));
  }, clip);
  await page.mouse.up();
  await page.waitForFunction(() => document.title.startsWith('saved.plymotion'));
  const saved = await page.evaluate(() => JSON.parse(window.saved));
  assert.equal(saved.edits.clips[id].startMs, p.clips.find(c => c.id === id).startMs + 500);
  assert.deepEqual(saved.edits.assets, p.edits.assets);
  assert.equal((await read()).revision, revision + 1);
});

test('cancelled or stale beat workers cannot overwrite later edits', async t => {
  const page = await mcpEditor(t);
  await menu(page, '面板', '镜头与卡点');
  // Hold the real worker at the transfer boundary until cancellation or an edit.
  await page.evaluate(() => {
    window.Worker = class extends Worker {
      postMessage(...args) { window.continueWorker = () => super.postMessage(...args); }
      terminate() { window.continueWorker = null; super.terminate(); }
    };
  });
  const begin = async () => {
    await page.getByLabel('导入卡点音乐').setInputFiles({
      name: 'test.wav', mimeType: 'audio/wav', buffer: Buffer.from(pcmWave(new Float32Array(48000))),
    });
    await page.waitForFunction(() => !!window.continueWorker);
  };
  const read = async () => (await mcp(page, 'get_project')).result;
  const before = await read();
  await begin();
  await page.getByRole('button', { name: '取消检测' }).click();
  await page.waitForFunction(() => window.continueWorker === null);
  assert.deepEqual(await read(), before);
  await begin();
  const changed = await mcp(page, 'update_animation', { revision: before.revision, edits: { beats: [400] } });
  await page.evaluate(() => window.continueWorker());
  await page.getByText(/音乐或节拍已修改/).waitFor();
  const after = await read();
  assert.equal(after.revision, changed.result.revision);
  assert.deepEqual(after.project.edits.beats, [400]);
  assert.equal(after.project.edits.music, undefined);
});
