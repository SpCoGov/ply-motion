import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectSounds, projectTimeMap } from '../web/lib/project.ts';
import { pcmWave } from '../web/lib/video.ts';
import { editor, load, menu, openMusic, save, seekMs } from './editor-fixture.mjs';

const wave = seconds => Buffer.from(pcmWave(Float32Array.from({ length: seconds * 48000 },
  (_, i) => i % 24000 < 1000 ? Math.sin(i * .04) * .9 : 0)));
const sound = { name: '配乐.WAV', data: wave(3).toString('base64') };
const picture = { name: '徽标.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="19"/></svg>').toString('base64') };
const project = () => createProject(parsePgn('1. e4 e5 *'));
const status = page => page.locator('#music-settings [role=status]');
const bin = page => page.getByRole('region', { name: '工程素材' });
const tab = page => page.getByRole('tab', { name: '素材', exact: true });

async function drop(target, ...files) {
  const handled = await target.evaluate((el, files) => {
    const dataTransfer = new DataTransfer();
    for (const { name, data } of files) {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      dataTransfer.items.add(new File([bytes], name));
    }
    return ['dragenter', 'dragover', 'drop'].map(type => !el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })));
  }, files);
  assert.deepEqual(handled, [true, true, true]);
}

test('desktop image drops honor CSP, start at the playhead and undo as a batch', async t => {
  const page = await editor(t);
  const { app } = JSON.parse(await readFile(new URL('../tauri.conf.json', import.meta.url), 'utf8'));
  await page.evaluate(csp => {
    const meta = document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy'; meta.content = csp; document.head.append(meta);
  }, app.security.csp);
  await page.getByRole('button', { name: '添加空轨道', exact: true }).click();
  await seekMs(page, 700);
  await drop(page.locator('#board'), picture, { ...picture, name: 'second.SVG' });
  await page.locator('.overlay-inspector').waitFor();
  const saved = await save(page);
  assert.deepEqual(saved.edits.overlays.map(o => o.startMs), [700, 3700]);
  assert.deepEqual(saved.edits.visualLayers[0].keys, saved.edits.overlays.map(o => 'overlay/' + o.id));
  assert.equal(saved.edits.assets.length, 1);
  assert.match(saved.edits.assets[0].source.data, /^data:image\/png;base64,/);
  await page.keyboard.press('Control+z');
  assert.equal((await save(page)).edits.overlays, undefined);
});

async function dragFromBin(page, kind, x, row, locked = false) {
  const item = bin(page).locator('[data-kind=' + kind + '] .media-bin-thumb');
  const a = await item.boundingBox(), b = await row.boundingBox();
  const view = await page.locator('.timeline-scroll').boundingBox();
  const clientX = view.x + 150 + x, clientY = b.y + Math.floor(b.height / 2);
  await page.mouse.move(a.x + 10, a.y + 12);
  await page.mouse.down();
  await page.mouse.move(a.x + 30, a.y + 12, { steps: 4 });
  await page.mouse.move(clientX, clientY, { steps: 8 });
  await page.mouse.move(clientX, clientY);
  const preview = page.locator('.media-drop-guide');
  const label = await preview.innerText();
  assert.equal(await preview.getAttribute('data-invalid'), String(locked));
  await page.mouse.up();
  await preview.waitFor({ state: 'detached' });
  return parseFloat(label) * 1000;
}

test('dropping on the inactive assets tab stores reusable files without placing or analyzing them', async t => {
  const page = await editor(t);
  await drop(tab(page), picture, sound, { ...picture, name: 'copy.svg' });
  await bin(page).getByText(sound.name).waitFor();
  const saved = await save(page), { edits } = saved;
  assert.equal(edits.library.length, 2);
  assert.equal(edits.assets.length, 2);
  for (const key of ['music', 'audioClips', 'overlays', 'beats']) assert.equal(edits[key], undefined);
  await page.keyboard.press('Control+z');
  await bin(page).getByText('拖入图片或音频').waitFor();
  await page.keyboard.press('Control+y');
  await load(page, project(), 'other.plymotion');
  await bin(page).getByText('拖入图片或音频').waitFor();
  await load(page, saved, 'bin.plymotion');
  assert.equal(await bin(page).locator('.media-bin-item').count(), 2);
  await bin(page).getByLabel('从素材库移除 ' + sound.name).click();
  assert.equal((await save(page)).edits.assets.length, 1);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.library, edits.library);
});

test('library images follow the preview on a scrolled, zoomed V track and respect locked targets', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 1500, height: 1450 });
  await tab(page).click();
  await drop(bin(page), picture);
  await bin(page).getByText(picture.name).waitFor();
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: '添加空轨道', exact: true }).click();
  const scroll = page.locator('.timeline-scroll');
  await scroll.evaluate(el => el.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, bubbles: true })));
  await page.waitForFunction(() => parseFloat(document.querySelector('.timeline-ruler .track-lane span:nth-child(2)').style.left) > 120);
  await scroll.evaluate(el => { el.scrollLeft = 500; });
  const visual = page.locator('.visual-row').nth(1);
  const at = await dragFromBin(page, 'image', 292, visual);
  const first = (await save(page)).edits;
  assert.equal(first.overlays[0].startMs, 6000);
  assert.equal(at, 6000);
  assert.deepEqual(first.visualLayers[1].keys, ['overlay/' + first.overlays[0].id]);
  await page.getByRole('button', { name: '锁定 V1' }).click();
  await dragFromBin(page, 'image', 340, visual, true);
  assert.equal((await save(page)).edits.overlays.length, 1);
  await dragFromBin(page, 'image', 490, page.locator('.visual-row').first());
  const next = (await save(page)).edits;
  assert.equal(next.overlays.length, 2);
  assert.equal(next.assets.length, 1);
  await bin(page).getByLabel('从素材库移除 ' + picture.name).click();
  const removed = (await save(page)).edits;
  assert.equal(removed.library, undefined);
  assert.equal(removed.assets.length, 1);
  assert.deepEqual(removed.overlays, next.overlays);
});

test('library audio can overlap, trim, delete, undo, save and contribute to playback without moving beats', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 1500, height: 1650 });
  const p = project();
  p.edits.beats = [250, 750];
  await load(page, p);
  await tab(page).click();
  await drop(page.locator('.assets-panel'), sound);
  const lane = page.locator('[data-track-id=music]');
  await lane.waitFor();
  const start = await dragFromBin(page, 'audio', 420, lane);
  const next = await dragFromBin(page, 'audio', 670, lane);
  const saved = await save(page);
  assert.ok(Math.abs(saved.edits.music.startMs - start) < 1);
  assert.ok(Math.abs(saved.edits.audioClips[0].startMs - next) < 1 && next > start);
  assert.equal(saved.edits.assets.length, 1);
  const reopened = parseProject(JSON.stringify(saved));
  assert.equal(projectSounds(reopened).filter(c => c.kind === 'music').length, 2);
  assert.equal(projectTimeMap(reopened).duration, saved.edits.audioClips[0].startMs + 3000);
  await load(page, saved, 'audio.plymotion');
  await page.getByRole('slider', { name: '裁剪音乐终点 · ' + sound.name }).press('ArrowLeft');
  assert.equal((await save(page)).edits.audioClips[0].durationMs, 2999);
  await page.getByRole('button', { name: '音频片段 · ' + sound.name }).press('Delete');
  const after = (await save(page)).edits;
  assert.equal(after.audioClips, undefined);
  assert.deepEqual(after.beats, p.edits.beats);
  assert.deepEqual(after.music, saved.edits.music);
  await page.keyboard.press('Control+z');
  await page.getByRole('button', { name: '锁定 音乐', exact: true }).click();
  await dragFromBin(page, 'audio', 130, lane, true);
  assert.equal((await save(page)).edits.audioClips.length, 1);
});

test('an unused long track survives a save and can be placed, removed and used again', async t => {
  const page = await editor(t);
  await tab(page).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bin(page).getByLabel('导入素材').click()]);
  await chooser.setFiles({ name: 'long.wav', mimeType: 'audio/wav', buffer: wave(61) });
  await bin(page).getByText('long.wav').waitFor();
  const saved = await save(page);
  assert.equal(saved.edits.music, undefined);
  await load(page, saved, 'unplaced.plymotion');
  const insert = bin(page).getByLabel('在播放头插入 long.wav');
  await seekMs(page, 1250);
  await insert.click();
  const clip = page.getByRole('button', { name: '音乐片段', exact: true });
  await clip.press('Delete');
  await clip.waitFor({ state: 'detached' });
  await insert.click();
  const after = await save(page);
  assert.equal(after.edits.music.durationMs, 61000);
  assert.equal(after.edits.music.startMs, 1250);
  assert.equal(after.edits.music.assetId, saved.edits.library[0]);
});

test('a file dropped directly on the timeline uses the pointer time, including detected beats', async t => {
  const page = await editor(t);
  await page.locator('.timeline-scroll').evaluate((el, sound) => {
    const dataTransfer = new DataTransfer(), rect = el.getBoundingClientRect();
    dataTransfer.items.add(new File([Uint8Array.from(atob(sound.data), c => c.charCodeAt(0))], sound.name));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true,
      clientX: rect.left + 150 + 240, clientY: rect.top + 100 }));
  }, sound);
  await status(page).filter({ hasText: '检测到 6 个节拍' }).waitFor();
  const { edits } = await save(page);
  assert.equal(edits.music.startMs, 2000);
  assert.ok(edits.beats.every(t => t >= 2000 && t < 5000));
});

test('a mixed drop reopens music, analyzes once and can be undone and reopened', async t => {
  const page = await editor(t);
  await openMusic(page);
  await menu(page, '窗口', '关闭当前面板');
  await page.locator('#music-settings').waitFor({ state: 'detached' });
  await drop(page.locator('.editor-shell'), picture, sound);
  await status(page).filter({ hasText: '检测到 6 个节拍' }).waitFor();
  const saved = await save(page);
  assert.equal(saved.edits.music.durationMs, 3000);
  assert.equal(saved.edits.overlays.length, 1);
  assert.equal(saved.edits.assets.length, 2);
  await page.keyboard.press('Control+z');
  const after = (await save(page)).edits;
  for (const key of ['music', 'beats', 'assets', 'overlays']) assert.equal(after[key], undefined);
  await load(page, saved);
  assert.deepEqual((await save(page)).edits, saved.edits);
});

test('bad or ambiguous drops and locked tracks leave the project intact', async t => {
  const page = await editor(t);
  const target = page.locator('.editor-shell');
  await drop(target, picture, { name: 'bad.wav', data: 'YWJj' });
  await status(page).filter({ hasText: '无法解码' }).waitFor();
  await drop(target, sound, sound);
  assert.match(await page.locator('#message').innerText(), /一首音乐/);
  await drop(target, picture, { ...picture, name: 'other.txt' });
  assert.match(await page.locator('#message').innerText(), /不支持.*other.txt/);
  await drop(target, picture, { ...picture, name: 'other.plymotion' });
  assert.match(await page.locator('#message').innerText(), /单独拖入/);
  assert.equal((await save(page)).edits.assets, undefined);
  const p = project();
  p.edits.trackStates = { beats: { locked: true } };
  await load(page, p);
  await drop(target, sound);
  await status(page).filter({ hasText: '节拍轨道已锁定' }).waitFor();
  assert.equal((await save(page)).edits.assets, undefined);
});

test('fixed BPM imports a soundtrack without replacing manual beats', async t => {
  const page = await editor(t);
  const p = project();
  p.edits.beats = [200, 800];
  await load(page, p);
  await openMusic(page);
  await page.getByLabel('检测模式').selectOption('fixed');
  await drop(page.locator('#music-settings'), sound);
  await status(page).filter({ hasText: '保留原有节拍' }).waitFor();
  const { edits } = await save(page);
  assert.deepEqual(edits.beats, p.edits.beats);
  assert.equal(edits.music.durationMs, 3000);
});

test('piece dialog drops target only the chosen icon or sound', async t => {
  const page = await editor(t);
  await menu(page, '窗口', '素材');
  await page.getByRole('button', { name: '设置白兵' }).click();
  const dialog = page.locator('.piece-settings-dialog');
  await drop(dialog.getByLabel('选择白兵棋子图标'), picture);
  await dialog.getByText(picture.name).waitFor();
  await drop(dialog.getByLabel('选择白兵走子音效'), sound);
  await dialog.getByText(sound.name).waitFor();
  await dialog.getByRole('button', { name: '完成' }).click();
  const { edits } = await save(page);
  assert.ok(edits.pieceAssets.wp.icon && edits.pieceAssets.wp.move);
  assert.equal(edits.music, undefined);
  assert.equal(edits.overlays, undefined);
});

test('the music chooser imports a WAV above 16 MiB, saves the compressed samples and redetects', async t => {
  const page = await editor(t);
  const aac = await page.evaluate(async () => typeof AudioEncoder !== 'undefined' && (await AudioEncoder.isConfigSupported({
    codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 96000, aac: { format: 'adts' },
  })).supported);
  if (!aac) return t.skip('AAC encoding unavailable in this browser');
  await openMusic(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '导入音乐并检测节拍' }).click()]);
  const buffer = wave(180);
  assert.ok(buffer.length > 16 * 1024 * 1024);
  await chooser.setFiles({ name: '3分钟.wav', mimeType: 'audio/wav', buffer });
  await status(page).filter({ hasText: /检测到|失败|无法|超过 .* MB/ }).waitFor({ timeout: 30000 });
  assert.match(await status(page).innerText(), /已压缩为 AAC。检测到/);
  const saved = await save(page);
  assert.ok(saved.edits.beats.length >= 355);
  assert.ok(Math.abs(saved.edits.music.durationMs - 180000) < 150);
  assert.ok(saved.edits.assets[0].source.data.startsWith('data:audio/aac;base64,'));
  await load(page, saved);
  await page.getByRole('button', { name: '重新检测节拍' }).click();
  await status(page).filter({ hasText: /检测到/ }).waitFor({ timeout: 15000 });
  assert.deepEqual((await save(page)).edits.beats, saved.edits.beats);
});

test('library audio uses the chosen audio track and blocks a locked destination', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 1500, height: 1650 });
  await load(page, project());
  await tab(page).click();
  await drop(page.locator('.assets-panel'), sound);
  await page.getByRole('button', { name: '添加音轨', exact: true }).click();
  const lane = page.locator('.audio-track').nth(2);
  await lane.scrollIntoViewIfNeeded();
  const at = await dragFromBin(page, 'audio', 300, lane);
  const { edits } = await save(page);
  assert.equal(edits.music.trackId, edits.audioTracks[0].id);
  assert.ok(Math.abs(edits.music.startMs - at) < 1);
  await lane.getByRole('button', { name: /锁定/ }).click();
  await dragFromBin(page, 'audio', 540, lane, true);
  assert.equal((await save(page)).edits.audioClips, undefined);
});
