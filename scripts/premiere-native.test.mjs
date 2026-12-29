import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createProject } from '../web/lib/project.ts';
import { parsePgn } from '../web/lib/game.ts';
import { newOverlay } from '../web/lib/creation.ts';
import { premiereAudio, simplifyMotion } from '../web/lib/premiere-layers.ts';
import { editor, load, menu, testPage } from './editor-fixture.mjs';
import '../premiere/project.js';

const { graph, build } = globalThis.PlyMotion;
const folder = 'C:/Example & 中文';
function basic() {
  const placement = [0, 320, 320, 100, 0, 100];
  const common = { width: 120, height: 68, start: 0, end: 50, keys: [placement] };
  return {
    version: 1, detail: 'pieces', width: 640, height: 640, side: 640, frames: 50, fps: 25,
    name: 'Example & test', placement, camera: [placement, [25, 160, 250, 120, -10, 70]],
    audio: [], beats: [{ name: 'Beat', start: 12 }], moves: [{ name: '1. e4', start: 0 }],
    clips: [
      { ...common, group: 'Board', name: 'Board', file: 'Media/Board/1.png', identity: 'grid', z: 0 },
      { ...common, group: 'Text', name: 'Hi <there>', file: 'Media/Text/2.png', identity: 'title', z: 10,
        text: { value: 'Hi <there>', size: 24, color: '#ffffff', font: '' } },
    ],
  };
}

test('native motion reduction preserves hold edges, and audio fades use clip-local time', () => {
  const keys = [10, 10, 10, 20, 30, 30, 30].map((x, frame) => [frame, x, 0, 100, 0, 100]);
  assert.deepEqual(simplifyMotion(keys).map(k => k[0]), [0, 2, 4, 6]);
  const t = { sequence: { audio: [{ name: 'A', clips: [{ start: 1, end: 6 }] }] },
    renders: [{ cue: { at: 240, durationMs: 200, volume: .5, fadeInMs: 80, fadeOutMs: 80 } }] };
  const audio = premiereAudio(t, 200, { speed: 1, fps: 25 });
  assert.deepEqual(audio[0].clips[0].levels.map(k => k[1]), [0, .25, .5, .5, .25]);
});

test('layer plan validates assets and times and keeps interleaved screen layers out of camera motion', () => {
  const p = basic();
  p.clips.push({ ...p.clips[0], group: 'White', file: 'Media/Pieces/3.png', z: 12, identity: 'piece:w:k:e1' });
  const { xml, actions, assets } = build(p, folder);
  assert.match(xml, /Example%20%26%20%E4%B8%AD%E6%96%87/);
  assert.match(xml, /Hi &lt;there&gt;/);
  assert.equal(assets.length, 3);
  assert.equal(actions.filter(a => a.nest?.endsWith(' Board')).length, 2);
  assert.equal(actions.filter(a => a.keys.length === 2).length, 2);
  assert.deepEqual(graph(p).main.tracks.map(t => t.name), ['Scene', 'Text', 'Scene']);
  for (const bad of [{ file: 'Media/../bad.png' }, { start: -1 }, { end: 51 }, { keys: [[0, 1, NaN, 1, 1, 1]] }]) {
    assert.throws(() => build({ ...p, clips: [{ ...p.clips[0], ...bad }] }, folder), /Invalid/);
  }
});

test('native export captures real sprites, separate stems, motion and titles and retries a disconnected panel', async t => {
  const p = createProject(parsePgn('1. e4! e5? 2. Nf3! Nc6? 3. Bb5! a6 *'));
  Object.assign(p.output, { sound: true, width: 384, height: 384, fps: 30 });
  p.edits.beats = [300, 700, 1300];
  p.edits.overlays = [{ ...newOverlay(0), text: 'Test & 测试', strokeWidth: 2, durationMs: 1100, fadeInMs: 250 }];
  p.edits.camera = { keys: [{ x: 0, y: 0, scale: 1, rotation: 0, time: 0, easing: 'linear' },
    { x: 1, y: 1, scale: 1.5, rotation: 30, time: 1400, easing: 'linear' }], shakes: [] };
  const page = await editor(t);
  await load(page, p, 'Demo.plymotion');
  await page.evaluate(() => {
    const call = window.__TAURI__.core.invoke;
    const c = window.capture = { frames: 0, written: [], sends: [], installed: false };
    window.__TAURI__.core.invoke = async (cmd, data, opt) => {
      if (cmd === 'premiere_panel_status') return { installed: c.installed, current: c.installed, hosts: [
        { path: 'G:/PR/Premiere.exe', name: 'Premiere Pro', version: '25.4.1', running: true, compatible: true, online: true }
      ] };
      if (cmd === 'start_premiere') return 'ready';
      if (cmd === 'install_premiere_panel') { c.installed = true; return; }
      if (cmd === 'start_video_export') { c.job = data; return 'test'; }
      if (cmd === 'write_video_data') {
        const kind = opt.headers['x-export-kind'];
        if (kind === 'manifest') c.plan = JSON.parse(new TextDecoder().decode(data));
        else if (kind === 'frame') c.frames++;
        else c.written.push(kind);
        return;
      }
      if (cmd === 'finish_video_export') return 'C:/test/PlyMotion.json';
      if (cmd === 'send_premiere_project') return c.sends.push(data.path) > 1 ?
        { state: 'saved', path: 'C:/test/PlyMotion.prproj' } : { state: 'offline' };
      return call(cmd, data, opt);
    };
  });
  await menu(page, '工程', '导出 Premiere Pro 工程…');
  await page.locator('#installPanel').click();
  await page.locator('#nativeDetail').selectOption('pieces');
  await page.locator('#startVideo').click();
  await page.locator('#sendPremiere').waitFor({ timeout: 60000 });
  assert.match(await page.locator('#videoStatus').innerText(), /PlyMotion\.json/);
  await page.locator('#sendPremiere').click();
  await page.waitForFunction(() => document.querySelector('#videoStatus').innerText.includes('PlyMotion.prproj'));
  const { job, installed, plan, frames, sends, written } = await page.evaluate(() => window.capture);
  assert.ok(installed && job.premiere.native);
  assert.deepEqual(sends, ['C:/test/PlyMotion.json', 'C:/test/PlyMotion.json']);
  assert.equal(frames, plan.frames);
  assert.equal(plan.detail, 'pieces');
  assert.ok(plan.camera.length > 1 && Math.abs(plan.camera.at(-1)[4] + 30) < .01);
  assert.ok(plan.clips.some(c => c.text?.value === p.edits.overlays[0].text && c.keys.length > 1 && c.text.stroke > 0));
  assert.ok(plan.clips.some(c => c.group === 'White' && c.keys.length > 1));
  assert.ok(plan.clips.some(c => c.group === 'NAG'));
  const { seqs, main, assets } = graph(plan);
  const board = seqs.find(s => s.name.endsWith(' Board'));
  assert.equal(board.tracks.filter(t => /^(White|Black) /.test(t.name)).length, 32);
  assert.equal(main.markers.length, 9);
  assert.equal(main.audio[0].clips.length, 6);
  assert.equal(written.filter(k => k === 'audio').length, 6);
  for (const file of assets) assert.ok(written.includes(file.startsWith('Media/Audio/') ?
    file.replace('Media/Audio/', 'stem/').slice(0, -4) : file.replace('Media/', 'png/').slice(0, -4)), file);
  const groups = graph({ ...plan, detail: 'groups' }).seqs;
  for (const color of ['White', 'Black']) assert.equal(groups.find(s => s.name.endsWith(' ' + color)).tracks.length, 16);
  assert.equal(groups.filter(s => s.name.endsWith(' NAG')).length, 1);
  for (const s of [...groups, ...seqs]) for (const t of s.tracks) {
    for (let i = 1; i < t.clips.length; i++) assert.ok(t.clips[i].start >= t.clips[i - 1].end);
  }
});

function simulateHost({ existing = false } = {}) {
  const p = basic(), { main, actions } = build(p, folder);
  const path = folder + '/PlyMotion.prproj';
  const saved = [], keys = [], subtitles = [], bins = [], items = [];
  const collection = a => Object.assign(a, { numItems: a.length, numSequences: a.length, numTracks: a.length });
  function parameter(displayName) {
    return { displayName, setValue(v) { this.value = v; return 0; },
      setTimeVarying() {}, addKey() {}, setValueAtKey(time, value) { keys.push([displayName, time.seconds, value]); return 0; } };
  }
  function clip(projectItem) {
    const components = collection([
      { matchName: 'AE.ADBE Motion', properties: collection(['Position', 'Scale', 'Rotation'].map(parameter)) },
      { matchName: 'AE.ADBE Opacity', properties: collection([parameter('Opacity')]) },
    ]);
    return { projectItem, components, start: { seconds: 0 }, inPoint: { seconds: 2 } };
  }
  function item(c) {
    let file = folder + '/' + c.file;
    const result = { getMediaPath: () => file, changeMediaPath(v) { file = v; }, isSequence: () => false,
      moveBin(name) { bins.push(name); } };
    items.push(result);
    return result;
  }
  const sequences = collection(graph(p).seqs.map((s, i) => {
    const seq = { name: s.name, sequenceID: i, projectItem: { nodeId: String(i) },
      videoTracks: collection(s.tracks.map(t => ({
        clips: collection(t.clips.filter(c => !c.seq).map(c => clip(item(c)))),
        overwriteClip(source, ticks) { assert.equal(ticks, '0'); this.clips = collection([clip(source)]); },
      }))),
      createCaptionTrack() { subtitles.push('created'); return true; },
      getSelection() { return this.videoTracks[1].clips; },
    };
    return seq;
  }));
  function File(name) {
    this.fsName = name;
    this.name = name.split('/').at(-1);
    this.exists = name === path ? existing || saved.length > 0 : !name.endsWith('.srt') && !name.includes('PlyMotion-WIP-');
    this.open = () => true; this.writeln = line => subtitles.push(line); this.close = () => {};
    if (name.includes('/')) this.parent = new File(name.slice(0, name.lastIndexOf('/')));
  }
  const project = { path, sequences, activeSequence: sequences.at(-1),
    rootItem: { children: collection(items), findItemsMatchingMediaPath: () => [{}], createBin: name => name },
    openSequence(i) { this.activeSequence = sequences[i]; },
    importFiles: () => true, saveAs(file) { saved.push(file); this.path = file; return 0; } };
  const context = { File, project, app: { project, newProject(name) { project.path = name; return name.includes('PlyMotion-WIP-'); } },
    ProjectItemType: { BIN: 2 }, Time: function() {} };
  runInNewContext(readFileSync(new URL('../premiere/host.jsx', import.meta.url), 'utf8'), context);
  const run = context.PlyMotionHost.run;
  return { run, project, keys, bins, saved, subtitles, actions, options: { folder, main, fps: 25 } };
}

test('mock Premiere host restores missing nests, writes clip-relative Motion keys, organizes and relinks only selected titles', () => {
  const { run, options, project, actions, keys, saved, bins } = simulateHost();
  assert.equal(run('begin', options), 'ok:');
  assert.equal(run('apply', actions), 'ok:');
  assert.equal(run('finish', options), 'ok:');
  assert.deepEqual(saved, [folder + '/PlyMotion.prproj']);
  assert.deepEqual(bins, ['Board', 'Text']);
  assert.deepEqual(Array.from(keys.find(k => k[0] === 'Position' && k[1] === 3)[2]), [.25, 250/640]);
  assert.ok(keys.some(([prop, time, value]) => prop === 'Rotation' && time === 3 && value === -10));
  const source = folder + '/Media/Text/2.png', next = source.replace('.png', '-123.png');
  assert.equal(run('selected'), 'ok:' + source);
  assert.match(run('replace', { source, next: next.replace('/2-', '/3-') }), /^error:/);
  assert.equal(run('replace', { source, next, name: 'New title' }), 'ok:');
  assert.equal(run('selected'), 'ok:' + next);
  project.path = 'Other.prproj';
  assert.match(run('finish', options), /^error:/);
  assert.equal(saved.length, 1);
  assert.match(simulateHost({ existing: true }).run('begin', options), /already exists/);
});

test('mock Premiere host can emit timecoded editable captions or accept a template with exposed text', () => {
  const { run, actions, options, subtitles } = simulateHost();
  assert.equal(run('begin', { ...options, textMode: 'captions' }), 'ok:');
  assert.equal(run('apply', actions), 'ok:');
  assert.match(run('finish', options), /Caption track/);
  assert.deepEqual(subtitles, ['1', '00:00:00,000 --> 00:00:02,000', 'Hi <there>', '', 'created']);
  const host = simulateHost();
  const seq = host.project.activeSequence, g = seq.getSelection()[0];
  let payload = JSON.stringify({ textEditValue: 'old', other: 1 });
  const prop = { getValue: () => payload, setValue: s => { payload = s; } };
  g.getMGTComponent = () => ({ properties: { 0: prop, numItems: 1 } });
  seq.importMGT = () => g;
  assert.equal(host.run('begin', { ...options, textMode: 'mogrt', template: 'Title.mogrt' }), 'ok:');
  assert.equal(host.run('apply', actions), 'ok:');
  assert.deepEqual(JSON.parse(payload), { textEditValue: 'Hi <there>', other: 1 });
  assert.equal(host.run('finish', options), 'ok:');
  assert.deepEqual(host.subtitles, []);
});

test('CEP panel handles a queued request once, keeps paths as data, and writes edited text to a new PNG', async t => {
  const { page } = await testPage(t);
  await page.addInitScript(({ p, folder }) => {
    const dir = 'C:/user/PlyMotion/PremiereBridge/pr-fd9b9467';
    const fs = window.files = {
      [dir + '/request.json']: JSON.stringify({ version: 2, target: 'c:/adobe/pr 2025', time: Date.now(), id: '10-42', path: folder + '/PlyMotion.json' }),
      [folder + '/PlyMotion.json']: JSON.stringify(p), [folder + '/Media/Board/1.png']: 'img', [folder + '/Media/Text/2.png']: 'initial',
    };
    window.cep = { encoding: { Base64: 'Base64' }, fs: {
      stat: path => ({ err: Object.hasOwn(fs, path) ? 0 : 1 }),
      readFile: path => ({ data: fs[path], err: 0 }),
      writeFile: (path, value) => { fs[path] = value; return { err: 0 }; },
      deleteFile: path => { delete fs[path]; }, makedir() {},
    } };
    window.calls = [];
    window.__adobe_cep__ = {
      getHostEnvironment: () => JSON.stringify({ appUILocale: 'zh_CN' }), getSystemPath: key => key === 'userData' ? 'file:///C:/user' : 'file:///C:/Adobe/PR%202025/Adobe%20Premiere%20Pro.exe',
      evalScript(code, cb) {
        const match = /^PlyMotionHost\.run\("(\w+)",([\s\S]+)\)$/.exec(code);
        const method = match[1], data = JSON.parse(match[2]);
        window.calls.push([method, data]);
        if (method === 'finish') fs[folder + '/PlyMotion.prproj'] = 'mock';
        cb('ok:' + (method === 'selected' ? folder + '/Media/Text/2.png' : ''));
      },
    };
  }, { p: basic(), folder });
  await page.goto(new URL('../premiere/index.html', import.meta.url).href);
  await page.waitForFunction(() => window.files['C:/user/PlyMotion/PremiereBridge/pr-fd9b9467/10-42.reply']);
  assert.deepEqual(await page.evaluate(() => window.calls.map(a => a[0])), ['begin', 'apply', 'finish']);
  await page.locator('#edit').click();
  await page.locator('#content').fill('中文 “quote”\n"create()"');
  await page.locator('#apply').click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'replace'));
  const state = await page.evaluate(() => ({ data: window.calls.at(-1)[1], fs: window.files }));
  assert.equal(state.fs[state.data.source], 'initial');
  assert.match(state.fs[state.data.next], /^iVBOR/);
  assert.equal(JSON.parse(state.fs[state.data.next.replace('.png', '.json')]).value, '中文 “quote”\n"create()"');
  assert.equal(JSON.parse(state.fs['C:/user/PlyMotion/PremiereBridge/pr-fd9b9467/10-42.reply']).ok, true);
  await page.locator('#auto').uncheck();
  assert.equal(await page.evaluate(() => JSON.parse(window.files[window.PlyMotionBridge.dir + '/ready.json']).paused), true);
  await page.locator('#auto').check();
  assert.equal(await page.evaluate(() => window.calls.filter(c => c[0] === 'begin').length), 1);
});

test('invisible CEP listener ignores normal PR starts, expired wakes and other versions', () => {
  const manifest = readFileSync(new URL('../premiere/CSXS/manifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /<Type>Custom<\/Type>/);
  assert.match(manifest, /ApplicationActivate/);
  assert.match(manifest, /ApplicationInitialized/);
  const opened = [], files = {};
  let poll;
  const context = { window: {
    __adobe_cep__: {
      getSystemPath: key => key === 'userData' ? 'file:///C:/user' : 'file:///G:/Program%20Files%20(x86)/Adobe/Adobe%20Premiere%20Pro%202025',
      requestOpenExtension: id => opened.push(id),
    },
    cep: { fs: { stat: p => ({ err: files[p] ? 0 : 1 }), readFile: p => ({ data: JSON.stringify(files[p]), err: 0 }) } },
  }, setInterval: callback => { poll = callback; } };
  for (const name of ['bridge', 'startup']) runInNewContext(readFileSync(new URL('../premiere/' + name + '.js', import.meta.url), 'utf8'), context);
  const { dir, target } = context.window.PlyMotionBridge;
  assert.equal(dir, 'C:/user/PlyMotion/PremiereBridge/pr-a0a465b5');
  assert.equal(opened.length, 0);
  const ticket = { version: 2, time: Date.now(), id: '15-88', target };
  const file = dir + '/open.json';
  files[file] = { ...ticket, time: Date.now() - 121000 }; poll();
  files[file] = { ...ticket, target: 'c:/adobe/pr 2024' }; poll();
  assert.equal(opened.length, 0);
  files[file] = ticket; poll(); poll();
  assert.deepEqual(opened, ['studio.plymotion.bridge.panel']);
  files[dir + '/ready.json'] = { ...ticket, paused: true }; poll();
  delete files[dir + '/ready.json']; poll();
  assert.equal(opened.length, 1);
});

async function hostFixture(t) {
  const p = createProject(parsePgn('1. e4 e5 *'));
  Object.assign(p.output, { sound: false, width: 256, height: 256 });
  p.edits.workArea = { inMs: 0, outMs: 180 };
  const page = await editor(t);
  await load(page, p, 'Select.plymotion');
  await page.evaluate(() => {
    const invoke = window.__TAURI__.core.invoke;
    const state = window.mockPR = { log: [], hosts: [
      { name: 'Adobe Premiere Pro 2025', version: '25.4.1', path: 'G:/PR/Premiere.exe', running: true, online: true, compatible: true },
      { name: 'Adobe Premiere Pro 2024', version: '24.1.0', path: 'F:/PR/Premiere.exe', running: false, online: false, compatible: true },
    ] };
    window.__TAURI__.core.invoke = async (cmd, data, opts) => {
      switch (cmd) {
        case 'premiere_panel_status': return structuredClone({ installed: true, current: true, hosts: state.hosts });
        case 'start_video_export': state.log.push('picker'); return state.cancel ? null : 'capture';
        case 'start_premiere': {
          state.log.push(['start', data.target]);
          const selected = state.hosts.find(h => h.path === data.target);
          return selected.running ? 'ready' : 'launching';
        }
        case 'write_video_data': return;
        case 'finish_video_export': state.log.push('finish'); return 'C:/test/PlyMotion.json';
        case 'send_premiere_project': state.log.push(['send', data.target, data.path]); return { state: 'saved', path: 'C:/test/PlyMotion.prproj' };
        default: return invoke(cmd, data, opts);
      }
    };
  });
  await menu(page, '工程', '导出 Premiere Pro 工程…');
  await page.locator('#premiereTarget:enabled').waitFor();
  return page;
}

test('choosing a stopped version starts it after the picker and waits for its own panel before one automatic send', async t => {
  const page = await hostFixture(t);
  assert.equal(await page.locator('#startVideo').isEnabled(), false);
  assert.match(await page.locator('#premiereTarget').textContent(), /25\.4\.1.*运行中.*24\.1\.0.*未运行/);
  await page.locator('#premiereTarget').selectOption('F:/PR/Premiere.exe');
  assert.equal(await page.locator('#premierePath').textContent(), 'F:/PR/Premiere.exe');
  await page.locator('#startVideo').click();
  await page.locator('#stopPremiere').waitFor();
  assert.deepEqual(await page.evaluate(() => window.mockPR.log), ['picker', ['start', 'F:/PR/Premiere.exe'], 'finish']);
  assert.equal(await page.locator('#startVideo').isEnabled(), false);
  await page.evaluate(() => Object.assign(window.mockPR.hosts[1], { running: true, online: true }));
  await page.waitForFunction(() => document.querySelector('#videoStatus').innerText.includes('PlyMotion.prproj'));
  assert.equal(await page.locator('#startVideo').isEnabled(), true);
  assert.deepEqual(await page.evaluate(() => window.mockPR.log.slice(3)), [['send', 'F:/PR/Premiere.exe', 'C:/test/PlyMotion.json']]);
  await page.locator('#closeVideo').click();
  await menu(page, '工程', '导出 Premiere Pro 工程…');
  await page.locator('#premiereTarget:enabled').waitFor();
  assert.equal(await page.locator('#premiereTarget').inputValue(), 'F:/PR/Premiere.exe');
});

test('cancelled destination and package-only mode never launch Premiere', async t => {
  const page = await hostFixture(t);
  await page.locator('#premiereTarget').selectOption('F:/PR/Premiere.exe');
  await page.evaluate(() => { window.mockPR.cancel = true; });
  await page.locator('#startVideo').click();
  await page.locator('#cancelVideo').waitFor({ state: 'hidden' });
  await page.locator('#closeVideo').click();
  assert.deepEqual(await page.evaluate(() => window.mockPR.log), ['picker']);
  await page.evaluate(() => { window.mockPR.cancel = false; });
  await menu(page, '工程', '导出 Premiere Pro 工程…');
  await page.locator('#premiereTarget').selectOption('package');
  await page.locator('#startVideo').click();
  await page.locator('#copyNativePath').waitFor();
  assert.deepEqual(await page.evaluate(() => window.mockPR.log), ['picker', 'picker', 'finish']);
});

test('stop waiting preserves the package, and a paused panel never receives a project', async t => {
  const page = await hostFixture(t);
  await page.locator('#premiereTarget').selectOption('F:/PR/Premiere.exe');
  await page.locator('#startVideo').click();
  await page.locator('#stopPremiere').click();
  await page.locator('#sendPremiere').waitFor();
  await page.evaluate(() => Object.assign(window.mockPR.hosts[1], { running: true, online: true, paused: true }));
  await page.locator('#sendPremiere').click();
  await page.waitForFunction(() => document.querySelector('#videoStatus').innerText.includes('接收本机'));
  assert.match(await page.locator('#videoStatus').innerText(), /PlyMotion\.json/);
  assert.equal(await page.evaluate(() => window.mockPR.log.some(c => c[0] === 'send')), false);
});

test('a disconnected or incompatible installation can be rescanned and an expired startup never sends', async t => {
  const page = await hostFixture(t);
  await page.locator('#premiereTarget').selectOption('F:/PR/Premiere.exe');
  await page.evaluate(() => { window.mockPR.hosts[1].compatible = false; });
  await page.locator('#refreshPremiere').click();
  await page.waitForFunction(() => document.querySelector('#premiereTarget').textContent.includes('版本不兼容'));
  assert.equal(await page.locator('#startVideo').isEnabled(), false);
  await page.evaluate(() => { window.mockPR.hosts = []; });
  await page.locator('#refreshPremiere').click();
  await page.waitForFunction(() => document.querySelector('#premiereTarget').value === 'package');
  assert.match(await page.locator('#panelState').textContent(), /未检测到兼容/);
  await page.evaluate(() => {
    window.mockPR.hosts = [{ name: 'Premiere Pro', version: '24.1.0', path: 'F:/PR/Premiere.exe', running: false, online: false, compatible: true }];
  });
  await page.locator('#refreshPremiere').click();
  await page.waitForFunction(() => document.querySelector('#premiereTarget').value === 'F:/PR/Premiere.exe');
  await page.locator('#startVideo').click();
  await page.locator('#stopPremiere').waitFor();
  await page.waitForFunction(() => document.querySelector('#videoStatus').textContent.includes('正在启动'));
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 125000; });
  await page.locator('#sendPremiere').waitFor();
  assert.match(await page.locator('#videoStatus').innerText(), /连接超时.*PlyMotion.json/);
  assert.equal(await page.evaluate(() => window.mockPR.log.some(c => c[0] === 'send')), false);
});
