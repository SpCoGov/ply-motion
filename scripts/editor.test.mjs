import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectTimeMap } from '../web/lib/project.ts';
import { COMPOSITION } from '../web/lib/creation.ts';
import { alignMovesToBeats, resolveCamera } from '../web/lib/camera-beats.ts';
import { pcmWave } from '../web/lib/video.ts';
import { detectBeats } from '../web/lib/beat-detection.ts';
import zhCN from '../web/locales/zh-CN.json' with { type: 'json' };
import { editor, menu, openMusic, load, save, seekMs } from './editor-fixture.mjs';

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
      case 'list_project_snapshots': return [];
      case 'component_catalog': return { supported: false, directory: '', entries: [] };
      case 'save_project_draft': case 'remove_project_snapshot': return;
      case 'project_ready': return;
      case 'set_mcp_enabled':
        if (args.enabled && args.port === window.busyPort) throw Error('端口已占用');
        window.mcpPort = args.enabled ? args.port : null;
        return;
      case 'mcp_status': return { port: window.mcpPort, clients: window.testClients ?? 0, pending: requests.size };
      case 'mcp_client_script': return 'C:\\Program Files\\PlyMotion\\scripts\\mcp.mjs';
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
const mcpSwitch = page => page.getByRole('switch', { name: '启用 MCP' });
async function mcpEditor(t) {
  const page = await editor(t, desktop);
  await menu(page, '设置', 'MCP 设置…');
  await mcpSwitch(page).click();
  await page.getByRole('switch', { name: '启用 MCP', checked: true }).waitFor();
  await page.keyboard.press('Escape');
  // Chrome may still route the next shortcut to the closing popover.
  await page.waitForFunction(() => !document.querySelector('#mcp-settings:focus-within, #mcp-settings:popover-open'));
  return page;
}

test('MCP menu applies a port, reflects real client status, copies both formats and never restores an enabled server', async t => {
  const page = await editor(t, desktop);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.evaluate(() => {
    window.busyPort = 9101;
    navigator.clipboard.writeText = async value => { window.copied = value; };
  });
  const panel = page.getByRole('dialog', { name: 'MCP 设置' });
  const port = panel.getByLabel('本机端口'), apply = panel.getByRole('button', { name: '应用' });
  const copy = panel.getByRole('button', { name: '复制客户端配置' }), toast = page.locator('#message');
  await menu(page, '设置', 'MCP 设置…');
  assert.equal(await mcpSwitch(page).isChecked(), false);
  assert.equal(await port.inputValue(), '4174');
  assert.equal(await page.locator('.workspace-status').count(), 0);
  assert.ok(await panel.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
  for (const invalid of ['0', '-1', '123.5', '65536', '1e4', '']) {
    await port.fill(invalid);
    assert.equal(await apply.isDisabled(), true);
    assert.equal(await copy.isDisabled(), true);
    assert.equal(await mcpSwitch(page).isDisabled(), true);
  }
  await port.fill('9100');
  await port.press('Enter');
  await mcpSwitch(page).click();
  await panel.getByText('等待客户端连接').waitFor();
  await page.evaluate(() => { window.testClients = 2; });
  await panel.getByText('已连接 · 2 个客户端').waitFor();
  await port.fill('9101');
  await apply.click();
  await toast.filter({ hasText: '端口已占用' }).waitFor();
  assert.equal(await page.evaluate(() => window.mcpPort), 9100);
  assert.ok((await mcp(page, 'get_project')).result);
  await port.fill('9102');
  await apply.click();
  await copy.click();
  const expected = { command: 'node', args: ['C:\\Program Files\\PlyMotion\\scripts\\mcp.mjs', '--port', '9102'] };
  assert.deepEqual(JSON.parse(await page.evaluate(() => window.copied)), { mcpServers: { plymotion: expected } });
  await panel.getByLabel('客户端配置格式').selectOption('toml');
  await copy.click();
  assert.equal(await page.evaluate(() => window.copied), `[mcp_servers.plymotion]\ncommand = "node"\nargs = ${JSON.stringify(expected.args)}\n`);
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error('Clipboard denied'); }; });
  await copy.click();
  assert.equal(await panel.getByLabel('客户端配置内容').inputValue(), await page.evaluate(() => window.copied));
  await panel.getByRole('button', { name: '设为只读' }).click();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.reload();
  await menu(page, '设置', 'MCP 设置…');
  assert.equal(await mcpSwitch(page).isChecked(), false);
  assert.equal(await port.inputValue(), '9102');
  assert.equal(await panel.getByLabel('修改动画和素材').isChecked(), false);
  await mcpSwitch(page).click();
  await toast.filter({ hasText: 'MCP 已开启' }).waitFor();
  await toast.waitFor({ state: 'hidden' });
  assert.equal(await mcpSwitch(page).isChecked(), true);
});

test('MCP permissions reject unauthorized reads, edits and playback even for direct requests', async t => {
  const page = await mcpEditor(t);
  const before = (await mcp(page, 'get_project')).result;
  const { revision } = before;
  await menu(page, '设置', 'MCP 设置…');
  await page.getByRole('button', { name: '设为只读' }).click();
  for (const [name, args] of [
    ['get_project', { includeAssetData: true }], ['set_pgn', { revision, pgn: '1. e4 *' }],
    ['update_animation', { revision, edits: { beats: [100] } }], ['seek_timeline', { timeMs: 100 }],
    ['undo', { revision }], ['redo', { revision }],
  ]) assert.match((await mcp(page, name, args)).error, /未授权/);
  assert.deepEqual((await mcp(page, 'get_project')).result, before);
  await page.getByRole('checkbox', { name: '读取工程' }).uncheck();
  assert.match((await mcp(page, 'get_project')).error, /未授权读取工程/);
  assert.ok(await page.getByRole('checkbox', { name: '读取素材原文件' }).isDisabled());
  await page.getByRole('checkbox', { name: '定位时间线' }).check();
  assert.equal((await mcp(page, 'seek_timeline', { timeMs: 100 })).result.timeMs, 100);
});

test('removing marks through MCP honors layer locks and leaves a valid undoable layout', async t => {
  const page = await mcpEditor(t);
  const initial = (await mcp(page, 'get_project')).result;
  const id = initial.project.segments[0].id;
  const mark = { square: 'e4', shape: 'ring', id: 'custom:ring', paint: { mode: 'solid', color: '#ff0000', opacity: 1 } };
  const update = (revision, annotations) => mcp(page, 'update_animation', { revision, edits: { annotations } });
  const added = await update(initial.revision, { [id]: { marks: [mark] } });
  assert.ok(!added.error, added.error);
  const bar = page.locator('.annotation-bar[data-kind=mark]');
  await bar.press('End');
  await page.getByRole('button', { name: '锁定 V1', exact: true }).click();
  const locked = (await mcp(page, 'get_project')).result;
  assert.match((await update(locked.revision, {})).error, /锁定/);
  assert.deepEqual((await mcp(page, 'get_project')).result, locked);
  await page.getByRole('button', { name: '解锁 V1', exact: true }).click();
  const before = (await mcp(page, 'get_project')).result;
  const removed = await update(before.revision, {});
  assert.ok(!removed.error, removed.error);
  const after = (await mcp(page, 'get_project')).result;
  assert.ok(!after.project.edits.visualLayers?.some(row => row.keys.includes(id + '/' + mark.id)));
  await page.keyboard.press('Control+z');
  assert.deepEqual((await mcp(page, 'get_project')).result.project.edits, before.project.edits);
});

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
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion'));
  await page.keyboard.press('Control+o');
  await page.waitForFunction(() => document.title.endsWith('reopened.plymotion'));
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

test('revoking and granting an MCP permission cannot resurrect a pending update', async t => {
  const page = await mcpEditor(t);
  const before = (await mcp(page, 'get_project')).result;
  const { pending } = await holdDecode(page, before.revision);
  await menu(page, '设置', 'MCP 设置…');
  const allowed = page.getByRole('checkbox', { name: '修改动画和素材' });
  await allowed.uncheck();
  await allowed.check();
  await page.evaluate(() => window.resumeDecode());
  assert.match((await pending).error, /已关闭或请求已过期/);
  assert.deepEqual((await mcp(page, 'get_project')).result, before);
});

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
  await menu(page, '设置', 'MCP 设置…');
  await mcpSwitch(page).click();
  await page.getByRole('switch', { name: '启用 MCP', checked: false }).waitFor();
  await mcpSwitch(page).click();
  await page.getByRole('switch', { name: '启用 MCP', checked: true }).waitFor();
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
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion *'));
  assert.equal(await page.evaluate(() => JSON.parse(window.saved).output.flip), false);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion'));
  await page.keyboard.press('Control+y');
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion *'));
});

test('reset and undo restore a clean save point regardless of object key order', async t => {
  const page = await editor(t);
  const original = project();
  original.edits.composition = { ...COMPOSITION, x: 1 };
  original.edits.beats = [500];
  await load(page, original);
  await menu(page, '面板', '构图与叠加');
  await page.getByRole('button', { name: '重置构图' }).click();
  const dirty = value => page.waitForFunction(value => document.title.endsWith(' *') === value, value);
  await dirty(true);
  await page.keyboard.press('Control+z');
  await dirty(false);
  await page.keyboard.press('Control+y');
  await dirty(true);
  await page.keyboard.press('Control+z');
  await dirty(false);
  assert.deepEqual(parseProject(JSON.stringify(await save(page))), original);
});

async function typeNumber(page, label, value, finish = 'Enter') {
  const field = page.getByLabel(label, { exact: true });
  await field.focus();
  await field.press('Control+a');
  await field.pressSequentially(String(value));
  await field.press(finish);
}

test('typing a music trim keeps beats inside the final interval and undoes in one step', async t => {
  const page = await editor(t), p = project();
  p.edits.assets = [wave()];
  p.edits.music = music;
  p.edits.beats = [100, 400, 749, 750, 900];
  await load(page, p);
  await openMusic(page);
  await page.locator('summary').filter({ hasText: '音乐设置' }).click();
  await typeNumber(page, '音乐时长', 0.750);
  const trimmed = await save(page);
  assert.equal(trimmed.edits.music.durationMs, 750);
  assert.deepEqual(trimmed.edits.beats, [100, 400, 749]);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, p.edits);
  await page.keyboard.press('Control+y');
  await typeNumber(page, '音乐素材起点', 0.600, 'Escape');
  assert.deepEqual((await save(page)).edits, trimmed.edits);
});

test('dragging the music offset out and back preserves the beat at zero', async t => {
  const page = await editor(t), p = project();
  p.edits.assets = [wave()];
  p.edits.music = music;
  p.edits.beats = [0, 100, 600];
  await load(page, p);
  await openMusic(page);
  await page.locator('summary').filter({ hasText: '音乐设置' }).click();
  const input = page.getByLabel('音乐素材起点', { exact: true });
  await input.scrollIntoViewIfNeeded();
  const box = await input.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 11, y, { steps: 7 });
  assert.equal(await input.inputValue(), '0.0275');
  await page.mouse.move(x, y);
  await page.mouse.up();
  assert.deepEqual((await save(page)).edits, p.edits);
});

test('a copied animation owns its property edits and deleting it removes the extra duration', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4! e5 *'));
  await load(page, p);
  await menu(page, '面板', '属性');
  await page.locator('.track-group .track-label').filter({ hasText: '白方棋子' }).click();
  await page.getByRole('button', { name: '展开 白兵 · e2', exact: true }).click();
  const bars = page.locator('[data-clip-effect="nag"] .timeline-clip.event-nag');
  await bars.first().click();
  await page.keyboard.press('Control+d');
  const id = await page.locator('[data-clip-effect="nag"] .timeline-clip.selected').getAttribute('data-clip-id');
  assert.match(id, /^copy:/);
  await typeNumber(page, '片段起点', 3400);
  const extended = await save(page);
  assert.deepEqual(extended.edits.clips, { [id]: { startMs: 3400 } });
  assert.ok(projectTimeMap(extended).duration > projectTimeMap(p).duration);
  await page.locator('.timeline-scroll').press('Delete');
  const restored = parseProject(JSON.stringify(await save(page)));
  assert.deepEqual(restored.edits, p.edits);
  assert.deepEqual(projectTimeMap(restored), projectTimeMap(p));
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, extended.edits);
  await page.keyboard.press('Control+y');
  assert.deepEqual((await save(page)).edits, p.edits);
});

test('a late annotation stays selected when the same pawn moves again during its segment', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4! a6 2. e5 *'));
  const nag = p.clips.find(c => c.effect === 'nag' && c.durationMs);
  p.edits.copies = [{ id: 'copy:late', sourceId: nag.id, startMs: 1800, durationMs: 320 }];
  p.edits.beats = [600, 850, 1200];
  p.edits = alignMovesToBeats(p);
  await load(page, p);
  await menu(page, '面板', '属性');
  await page.locator('.track-group .track-label').filter({ hasText: '白方棋子' }).click();
  await page.getByRole('button', { name: '展开 白兵 · e2', exact: true }).click();
  const clip = page.locator('[data-clip-effect="nag"] [data-clip-id="copy:late"]');
  await clip.click();
  assert.equal(await page.locator('#positionCount').textContent(), '3 / 3');
  assert.equal(await clip.getAttribute('aria-pressed'), 'true');
  await typeNumber(page, '片段起点', 1750);
  assert.deepEqual((await save(page)).edits.clips, { 'copy:late': { startMs: 1750 } });
});

test('copying several sounds edits the shared start and deleting copies cleans up their audio edits', async t => {
  const page = await editor(t), p = project();
  p.edits.audio = { 'sound:1': { volume: .35, fadeInMs: 10 }, 'sound:2': { offsetMs: 5 } };
  await load(page, p);
  await menu(page, '面板', '属性');
  const clips = page.locator('.timeline-clip.event-sound');
  await clips.nth(1).click();
  await clips.first().click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+d');
  await typeNumber(page, '片段起点', 850);
  const { edits } = await save(page);
  assert.equal(edits.copies.length, 2);
  const active = edits.copies.find(c => c.sourceId === 'sound:1');
  assert.ok(active);
  assert.deepEqual(edits.clips, Object.fromEntries(edits.copies.map(c => [c.id, { startMs: 850 }])));
  for (const c of edits.copies) assert.deepEqual(edits.audio[c.id], p.edits.audio[c.sourceId]);
  await page.locator('.timeline-scroll').press('Delete');
  assert.deepEqual((await save(page)).edits, p.edits);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, edits);
});

test('deselecting the active clip keeps the inspector on the remaining selection', async t => {
  const page = await editor(t);
  await load(page, project());
  await menu(page, '面板', '属性');
  const clips = page.locator('.timeline-clip.event-sound');
  await clips.first().click();
  await clips.nth(1).click({ modifiers: ['Control'] });
  await clips.nth(1).click({ modifiers: ['Control'] });
  assert.equal(await page.locator('.timeline-clip.selected').getAttribute('data-clip-id'), 'sound:1');
  await typeNumber(page, '片段起点', 888);
  assert.deepEqual((await save(page)).edits.clips, { 'sound:1': { startMs: 888 } });
  await clips.first().click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('.timeline-clip.selected').count(), 0);
  assert.equal(await page.getByLabel('片段起点').count(), 0);
});

test('move navigation stays on the requested ply across overlapping segments and redraws', async t => {
  const page = await editor(t), p = createProject(parsePgn('1. e4 e5 2. Nf3 Nc6 *'));
  p.edits.beats = [600, 800, 1000, 1200];
  p.edits = alignMovesToBeats(p);
  await load(page, p);
  const current = () => page.locator('#positionCount').textContent();
  for (const [button, ply] of [['next', 1], ['flip', 1], ['next', 2], ['first', 0], ['last', 4], ['prev', 3], ['prev', 2]]) {
    await page.locator('#' + button).click();
    assert.equal(await current(), ply + ' / 4');
  }
  await page.locator('#moves [data-ply="1"]').click();
  assert.equal(await current(), '1 / 4');
  assert.equal(await page.locator('#timePosition').inputValue(), '0.600');
  await seekMs(page, 601);
  assert.equal(await current(), '3 / 4');
});

test('reduced motion shows the landed position at an exact segment boundary', async t => {
  const page = await editor(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await load(page, createProject(parsePgn('1. e4 e5 2. Nf3 Nc6 *')));
  const square = id => page.locator(`#board .pc[data-object-id="${id}"]`).evaluate(el => el.closest('[data-sq]').dataset.sq);
  await page.locator('#next').click();
  assert.equal(await square('piece:w:p:e2'), 'e4');
  await page.locator('#next').click();
  assert.equal(await square('piece:b:p:e7'), 'e5');
  await page.locator('#prev').click();
  assert.equal(await square('piece:b:p:e7'), 'e7');
});

test('undo and redo of the first analysis restore its opening, tooltip and source', async t => {
  const page = await editor(t);
  await load(page, project());
  const status = () => page.evaluate(() => {
    const opening = document.querySelector('#opening');
    return [opening.textContent, opening.title, document.querySelector('#nagSource').textContent];
  });
  const initial = await status();
  await page.locator('#depth').selectOption('8');
  await page.locator('#analyze').click();
  await page.waitForFunction(() => document.querySelector('#nagSource').textContent === '引擎标记', null, { timeout: 20000 });
  assert.equal(await page.locator('#message').innerText(), '分析完成');
  const analyzed = await status();
  await page.keyboard.press('Control+z');
  assert.deepEqual(await status(), initial);
  assert.equal((await save(page)).analysis, null);
  await page.keyboard.press('Control+y');
  assert.deepEqual(await status(), analyzed);
});

test('selecting a pawn keeps its move and attack highlights square', async t => {
  const page = await editor(t);
  await load(page, createProject(parsePgn('1. e4 Nc6 2. d4 d5 3. exd5 e6 *')));
  await page.locator('#moves [data-ply="5"]').evaluate(button => button.click());
  const attack = page.locator('#board [data-sq="c6"] .relation-flash.under-attack');
  const origin = page.locator('#board [data-sq="e4"] .move-highlight');
  const pawn = page.locator('#board [data-sq="d5"] .pc');
  const radius = locator => locator.evaluate(el => getComputedStyle(el).borderRadius);
  for (const tile of [attack, origin]) {
    assert.equal(await tile.getAttribute('data-selected'), 'true');
    assert.equal(await radius(tile), '0px');
  }
  assert.equal(await radius(pawn), '20%');
  await page.locator('#board [data-sq="a2"] .pc').click();
  assert.equal(await attack.getAttribute('data-selected'), 'false');
  assert.equal(await radius(attack), '0px');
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
  await page.waitForFunction(() => document.title.endsWith('reopened.plymotion'));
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
  const open = () => menu(page, '工程', '导出视频…');
  const close = () => page.locator('#closeVideo').click();
  const rate = page.getByRole('combobox', { name: '导出倍速', exact: true });
  await open();
  assert.equal(await rate.inputValue(), '1.5');
  await close();
  assert.doesNotMatch(await page.title(), / \*$/);
  assert.deepEqual(await save(page), p);
  await open();
  await rate.selectOption('2');
  await close();
  await page.waitForFunction(() => document.title.endsWith(' *'));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => !document.title.endsWith(' *'));
  assert.deepEqual(await save(page), p);
});

test('camera properties preserve an unrecorded pose at a nonzero playhead until the next seek', async t => {
  const page = await editor(t);
  await load(page, project());
  await menu(page, '画面', '镜头');
  await seekMs(page, 500);
  const field = page.getByLabel('镜头 x', { exact: true });
  await field.focus();
  await field.fill('1.375');
  await field.press('Enter');
  assert.equal(await field.inputValue(), '1.375');
  await page.getByRole('tab', { name: '音乐与卡点', exact: true }).click();
  await page.locator('#music-settings').waitFor();
  await page.getByRole('tab', { name: '属性', exact: true }).click();
  await field.waitFor();
  assert.equal(await field.inputValue(), '1.375');
  await seekMs(page, 700);
  await page.waitForFunction(() => document.querySelector('[aria-label="镜头 x"]').value === '0');
  assert.equal((await save(page)).edits.camera, undefined);
});

test('camera properties preserve focus drafts, fold state and timing in seconds without changing project units', async t => {
  const page = await editor(t);
  await load(page, project());
  await menu(page, '画面', '镜头');
  const panel = page.locator('#camera-settings');
  const action = name => page.locator('.camera-page').getByRole('button', { name, exact: true });
  const camera = page.getByRole('tab', { name: '属性', exact: true });
  const music = page.getByRole('tab', { name: '音乐与卡点', exact: true });
  assert.equal(await camera.getAttribute('aria-selected'), 'true');
  assert.ok(await action('添加镜头震动').isHidden());
  assert.ok(await action('删除镜头关键帧').isHidden());
  assert.ok(await panel.locator('.camera-keyframe-lane').first().isHidden());
  assert.ok(await panel.getByLabel('镜头 x', { exact: true }).isVisible());
  await action('镜头关键帧').click();
  assert.ok(await panel.locator('.camera-keyframe-lane').first().isVisible());
  await action('镜头关键帧').click();
  await panel.getByLabel('对焦格子').fill('c3');
  await typeNumber(page, '运镜时长', 0.675);
  await camera.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.locator('#music-settings').waitFor();
  assert.ok(await action('试听当前拍').isHidden());
  assert.ok(await action('删除全部节拍').isHidden());
  assert.ok(await action('重新检测节拍').isHidden());
  await page.keyboard.press('m');
  await action('试听当前拍').waitFor();
  await page.keyboard.press('Control+z');
  await action('试听当前拍').waitFor({ state: 'hidden' });
  await music.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await panel.waitFor();
  assert.equal(await action('镜头关键帧').getAttribute('aria-expanded'), 'false');
  assert.equal(await panel.getByLabel('对焦格子').inputValue(), 'c3');
  assert.equal(await panel.getByLabel('运镜时长').inputValue(), '0.675');
  await action('对焦').click();
  assert.ok(await action('删除镜头关键帧').isVisible());
  await panel.locator('summary').filter({ hasText: '镜头震动' }).click();
  await typeNumber(page, '震动时长', 0.125);
  await action('添加镜头震动').click();
  const saved = (await save(page)).edits.camera;
  assert.deepEqual(saved.keys.map(k => k.time), [0, 675]);
  assert.equal(saved.shakes[0].durationMs, 125);
  await page.locator('[data-track-id="camera"] .track-label').click();
  await panel.getByLabel('跟随走子自动对焦').check();
  await typeNumber(page, '本步运镜时长', 0.425);
  assert.equal(Object.values((await save(page)).edits.camera.follow.moves)[0].durationMs, 425);
});

test('camera lanes show only changing axes and keep the original manual key indices', async t => {
  const page = await editor(t);
  const p = project();
  const keys = [0, 250, 500, 750, 1000, 1250].map(time => ({
    time, x: time ? 1 : 0, y: 0, scale: 1, rotation: time >= 1000 ? 15 : 0, easing: 'linear',
  }));
  p.edits.camera = { keys, shakes: [], follow: { enabled: true, moves: {} } };
  const [first, second] = resolveCamera(p).steps.map(s => [s.startMs, s.startMs + s.durationMs]);
  await load(page, p);
  await menu(page, '画面', '镜头');
  await page.locator('.camera-keyframes .time-toggle').click();
  const lane = axis => page.locator(`[data-camera-property="${axis}"] .camera-marker`);
  const times = locator => locator.evaluateAll(nodes => nodes.map(el => Number(el.dataset.time)));
  const main = page.locator('[data-track-id="camera"] .camera-marker');
  // e4 and e5 share a file and zoom. Only the vertical position changes on the second move.
  const rowControls = axis => page.locator(`[data-camera-property="${axis}"] .keyframe-navigation button`);
  assert.equal(await page.locator('.camera-keyframes .keyframe-navigation [aria-pressed]:disabled').count(), 5);
  assert.deepEqual(await times(lane('rotation')), []);
  assert.deepEqual(await times(lane('scale')), first);
  assert.deepEqual(await times(lane('x')), first);
  assert.deepEqual(await times(lane('y')), [...first, ...second]);
  assert.deepEqual(await times(main), [...first, ...second]);
  await page.getByRole('checkbox', { name: '跟随走子自动对焦' }).uncheck();
  assert.deepEqual(await times(lane('rotation')), [750, 1000]);
  assert.deepEqual(await times(lane('scale')), []);
  assert.deepEqual(await times(lane('x')), [0, 250]);
  assert.deepEqual(await times(main), keys.map(key => key.time));
  await rowControls('x').last().click();
  assert.equal(await page.locator('#timePosition').inputValue(), '0.250');
  assert.equal(await rowControls('x').nth(1).getAttribute('aria-pressed'), 'true');
  assert.ok(await rowControls('x').last().isDisabled());
  await rowControls('rotation').last().click();
  assert.equal(await page.locator('#timePosition').inputValue(), '0.750');
  await page.getByRole('button', { name: '上一个镜头关键帧', exact: true }).click();
  assert.equal(await page.locator('#timePosition').inputValue(), '0.500');
  assert.equal(await rowControls('rotation').nth(1).getAttribute('aria-pressed'), 'false');
  assert.equal(await page.getByRole('button', { name: '记录镜头关键帧' }).getAttribute('aria-pressed'), 'true');
  await lane('rotation').last().press('ArrowRight');
  assert.deepEqual(await times(lane('rotation')), [750, 1001]);
  keys[4].time = 1001;
  assert.deepEqual((await save(page)).edits.camera.keys, keys);
});

test('camera keyframe controls sit beside each value and record the whole pose, respecting locks', async t => {
  const page = await editor(t), p = project();
  await load(page, p);
  await menu(page, '画面', '镜头');
  const camera = page.locator('.camera-keyframes');
  const rows = camera.locator('[data-camera-property] .property-value');
  assert.equal(await rows.count(), 4);
  assert.ok(await rows.evaluateAll(nodes => nodes.every(row => {
    const field = row.querySelector('.scrub-number').getBoundingClientRect();
    const nav = row.querySelector('.keyframe-navigation').getBoundingClientRect();
    return row.querySelectorAll('.keyframe-navigation button').length === 3 && nav.left >= field.right &&
      nav.top < field.bottom && nav.bottom > field.top && nav.right <= row.getBoundingClientRect().right;
  })));
  await seekMs(page, 500);
  for (const [axis, value] of [['x', '1.25'], [zhCN['transform.zoom'], '1.8']]) {
    const field = camera.getByLabel(zhCN['camera.axis'].replace('{axis}', axis), { exact: true });
    await field.focus();
    await field.fill(value);
    await field.press('Enter');
  }
  const record = camera.getByRole('button', { name: '添加镜头缩放关键帧', exact: true });
  await record.click();
  assert.equal(await record.getAttribute('aria-pressed'), 'true');
  const saved = await save(page);
  const key = saved.edits.camera.keys.at(-1);
  assert.deepEqual([key.time, key.x, key.y, key.scale, key.rotation], [500, 1.25, 0, 1.8, 0]);
  saved.edits.trackStates = { camera: { locked: true } };
  await load(page, saved, 'locked-camera.plymotion');
  await menu(page, '画面', '镜头');
  assert.equal(await rows.locator('.scrub-number:disabled').count(), 4);
  assert.equal(await camera.locator('.keyframe-navigation [aria-pressed]:disabled').count(), 5);
});

test('a long timeline can be previewed and sped up to fit the export budget', async t => {
  const page = await editor(t);
  const p = project();
  p.edits.camera = { keys: [{ x: 0, y: 0, scale: 1, rotation: 0, time: 600001, easing: 'linear' }], shakes: [] };
  await load(page, p);
  await menu(page, '面板', '镜头预览');
  await page.locator('.camera-preview-frame canvas').waitFor();
  await menu(page, '工程', '导出视频…');
  await page.locator('#videoPreview canvas').waitFor();
  assert.ok(await page.locator('#startVideo').isDisabled());
  assert.match(await page.locator('#videoEstimate').innerText(), /10 分钟/);
  await page.getByRole('combobox', { name: '导出倍速', exact: true }).selectOption('2');
  assert.ok(await page.locator('#startVideo').isEnabled());
  await page.locator('#closeVideo').click();
  assert.equal((await save(page)).output.speed, 2);
});

test('beat detection runs in a worker and preserves the music and detected markers', async t => {
  const page = await editor(t);
  await load(page, project());
  await openMusic(page);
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
  const saved = await save(page);
  assert.deepEqual(saved.edits.beats, expected);
  assert.equal(saved.edits.music.durationMs, 3000);
});

test('desktop media cleanup previews the saved project and requires explicit confirmation', async t => {
  const page = await editor(t, desktop);
  const inspect = () => menu(page, '工程', '整理未引用素材…');
  await inspect();
  assert.match(await page.locator('#message').innerText(), /请先保存/);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion'));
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
  await openMusic(page);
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
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion'));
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
  await page.waitForFunction(() => document.title.endsWith('reopened.plymotion'));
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
  await page.waitForFunction(() => document.title.endsWith('saved.plymotion'));
  const saved = await page.evaluate(() => JSON.parse(window.saved));
  assert.equal(saved.edits.clips[id].startMs, p.clips.find(c => c.id === id).startMs + 500);
  assert.deepEqual(saved.edits.assets, p.edits.assets);
  assert.equal((await read()).revision, revision + 1);
});

test('cancelled or stale beat workers cannot overwrite later edits', async t => {
  const page = await mcpEditor(t);
  await openMusic(page);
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
