import { timeStretch } from '../web/lib/audio-stretch.ts';
import { newOverlay } from '../web/lib/creation.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { applyEdit } from '../web/lib/editing.ts';
import { createProject, parseProject, projectTimeMap, projectSounds, serializeProject } from '../web/lib/project.ts';
import { audioItems, changeAudioRate, duplicateAudio, newAudioTrack, removeAudio, removeAudioItems, splitAudio, trimAudio, writeAudio } from '../web/lib/audio-edit.ts';
import { fadeAt, levelAt, MUSIC, SFX } from '../web/lib/audio-envelope.ts';
import { pcmWave } from '../web/lib/video.ts';
import { editor, load, menu, openMenu, save, seekMs } from './editor-fixture.mjs';

const assetId = 'custom:audio';
function fixture() {
  const p = createProject(parsePgn('1. e4 e5 *'));
  p.edits.assets = [{ id: assetId, kind: 'audio', source: { kind: 'embedded', name: 'test.wav', durationMs: 4000,
    data: 'data:audio/wav;base64,' + Buffer.from(pcmWave(new Float32Array(192000))).toString('base64') } }];
  p.edits.music = { assetId, startMs: 0, durationMs: 4000, volume: .6, offsetMs: 0 };
  return p;
}
const main = p => audioItems(p).find(c => c.id === 'main');
const roundTrip = p => parseProject(serializeProject(p));
const near = (actual, expected, tolerance = .00001) => assert.ok(Math.abs(actual - expected) < tolerance, actual + ' ≠ ' + expected);
const level = (c, t) => levelAt(c.mix, t) * fadeAt(c.mix, c.durationMs, t);

test('split and trim preserve source offsets, partial fades and level automation at any rate', () => {
  const p = fixture();
  Object.assign(p.edits.music, { rate: 2, durationMs: 2000, gainDb: -2, fadeInMs: 800, fadeOutMs: 600,
    volumeKeys: [{ time: 0, value: .2 }, { time: 350, value: .8 }, { time: 1750, value: .4 }] });
  p.edits.beats = [100, 400, 500, 1000, 1750];
  const c = main(p);
  for (const t of [310, 875, 1600]) {
    const cut = roundTrip(applyEdit(p, e => splitAudio(e, c, t)));
    const [a, b] = audioItems(cut).filter(x => !x.sound);
    assert.equal(a.durationMs, t);
    assert.equal(b.mix.offsetMs, t * 2);
    assert.equal(b.mix.gainDb, -2);
    assert.deepEqual(cut.edits.beats, p.edits.beats);
    for (let time = 0; time < 2000; time += 7)
      near(time < t ? level(a, time) : level(b, time - t), level(c, time));
  }
  const trim = trimAudio(c, 250, 1800);
  assert.equal(trim.mix.offsetMs, 500);
  const next = changeAudioRate(trim, 1);
  assert.equal(next.durationMs, 3100);
  for (let i = 0; i < 3100; i += 7) near(level(next, i), level(c, 250 + i / 2));
  const changed = roundTrip(applyEdit(p, e => writeAudio(e, next, c)));
  assert.deepEqual(changed.edits.beats, [550, 750, 1750, 3250]);
});

test('pulling a trimmed edge back restores its fade, and a longer clip keeps the fade it had', () => {
  const p = fixture();
  Object.assign(p.edits.music, { startMs: 1000, offsetMs: 1000, durationMs: 2000, fadeInMs: 500, fadeOutMs: 400 });
  const c = main(p);
  const same = (a, b) => {
    assert.deepEqual(Object.keys(a.mix).sort(), Object.keys(b.mix).sort());
    for (const key of ['fadeInMs', 'fadeOutMs', 'fadeStart', 'fadeEnd']) if (key in b.mix) near(a.mix[key], b.mix[key]);
  };
  let cut = trimAudio(c, 1200, 2700);
  near(cut.mix.fadeStart, .4); near(cut.mix.fadeEnd, .75);
  same(trimAudio(cut, 1000, 3000), c);
  // The same edit, one millisecond at a time from the keyboard.
  for (let i = 0; i < 100; i++) cut = trimAudio(cut, cut.startMs - 1, cut.startMs + cut.durationMs + 1);
  near(cut.mix.fadeStart, .2); near(cut.mix.fadeEnd, .5);
  for (let i = 0; i < 300; i++) cut = trimAudio(cut, cut.startMs - 1, cut.startMs + cut.durationMs + 1);
  near(cut.startMs, 800); near(cut.durationMs, 2300);
  same(cut, c);
  const longer = trimAudio(c, 500, 4000);
  same(longer, c);
  assert.equal(fadeAt(longer.mix, longer.durationMs, 0), 0);
  assert.equal(fadeAt(longer.mix, longer.durationMs, longer.durationMs), 0);
});

test('track routing, locks and mix switches survive an edit, split and save', () => {
  let p = fixture();
  let track;
  const sound = audioItems(p)[0];
  p = applyEdit(p, e => {
    track = newAudioTrack(e);
    writeAudio(e, { ...sound, track, mix: { gainDb: 3 } }, sound);
    e.trackStates = { [SFX]: { locked: true }, [track]: { solo: true } };
  });
  const s = audioItems(p)[0];
  p = roundTrip(applyEdit(p, e => splitAudio(e, s, s.startMs + 65)));
  const audible = projectSounds(p).filter(c => !c.muted);
  assert.equal(audible.length, 2);
  assert.ok(audible.every(c => c.trackId === track && c.gainDb === 3));
  assert.equal(audible[1].offsetMs, 65);
  p = applyEdit(p, e => { e.trackStates[track] = { locked: true, muted: true }; });
  assert.deepEqual(projectSounds(p).filter(c => !c.muted).map(c => c.kind), ['music', 'move']);
  assert.throws(() => applyEdit(p, e => writeAudio(e, { ...s, startMs: 100 }, s)), /锁定/);
  assert.throws(() => applyEdit(p, e => writeAudio(e, duplicateAudio(main(p), 550, track))), /锁定/);
  assert.throws(() => applyEdit(p, e => { e.music.rate = 100; }));
  assert.throws(() => applyEdit(p, e => { e.music.trackId = 'missing'; }));
});

test('a new audio track never repeats the name of an existing one', () => {
  const edits = structuredClone(fixture().edits), names = () => edits.audioTracks.map(t => t.name);
  newAudioTrack(edits); newAudioTrack(edits);
  const first = names();
  edits.audioTracks.shift();
  newAudioTrack(edits); newAudioTrack(edits);
  assert.equal(new Set(names()).size, 3);
  assert.equal(names()[0], first[1]);
  newAudioTrack(edits, first[1]);
  assert.equal(names().at(-1), first[1]);
});

test('current-track ripple only closes unoccupied time on this track and leaves independent audio in place', () => {
  let p = fixture();
  const c = main(p);
  p = applyEdit(p, e => {
    writeAudio(e, trimAudio(c, 1000, 2500), c);
    writeAudio(e, duplicateAudio(trimAudio(c, 0, 1300), 0));
    writeAudio(e, duplicateAudio(trimAudio(c, 0, 500), 2700));
    writeAudio(e, duplicateAudio(c, 2700, newAudioTrack(e)));
  });
  const sounds = audioItems(p).filter(c => c.sound);
  const after = roundTrip(applyEdit(p, e => removeAudio(e, main(p), audioItems(p), 'track', p)));
  assert.deepEqual(after.edits.audioClips.map(c => c.startMs), [0, 1500, 2700]);
  assert.deepEqual(audioItems(after).filter(c => c.sound), sounds);
});

async function open(t, p = fixture()) {
  const page = await editor(t);
  await page.setViewportSize({ width: 1500, height: 1650 });
  await load(page, p);
  await page.locator('[data-audio-id="main"]').scrollIntoViewIfNeeded();
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function drag(page, x, y, dx, dy, mod) {
  if (mod) await page.keyboard.down(mod);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
  if (mod) await page.keyboard.up(mod);
}

test('timeline commands split, change gain and speed, copy, paste and ripple delete in one undo step', async t => {
  const page = await open(t);
  await seekMs(page, 1500);
  await button(page, '音乐片段').click();
  await page.keyboard.press('Control+k');
  const other = page.locator('[data-audio-id^="media:"]');
  await other.waitFor();
  await page.keyboard.press('g');
  await page.locator('dialog.audio-dialog').getByRole('spinbutton', { name: '增益 (dB)' }).fill('6');
  await button(page, '应用').click();
  await page.locator('.audio-dialog').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+r');
  await page.locator('dialog.audio-dialog').getByRole('spinbutton', { name: '速度 (%)' }).fill('200');
  await button(page, '应用').click();
  await page.locator('.audio-dialog').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+d');
  const before = (await save(page)).edits;
  assert.equal(before.music.durationMs, 1500);
  assert.deepEqual([before.audioClips[0].gainDb, before.audioClips[0].rate, before.audioClips[0].durationMs,
    before.audioClips[0].offsetMs, before.audioClips[0].fadeOutMs], [6, 2, 1250, 1500, 500]);
  await other.click();
  await page.keyboard.press('Control+c');
  await seekMs(page, 800);
  await page.locator('.timeline-scroll').press('Control+v');
  const saved = await save(page);
  assert.equal(saved.edits.audioClips[1].startMs, 800);
  assert.equal(saved.edits.audioClips[1].gainDb, 6);
  await page.keyboard.press('Control+z');
  await button(page, '音乐片段').click();
  await page.keyboard.press('Shift+Delete');
  const after = (await save(page)).edits;
  assert.equal(after.music, undefined);
  assert.equal(after.audioClips[0].startMs, 0);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, before);
});

test('drag audio across independent tracks, cancel on a locked target, Alt-copy and trim', async t => {
  const page = await open(t);
  await button(page, '添加音轨').click();
  const lane = page.locator('.audio-track').nth(2);
  await lane.scrollIntoViewIfNeeded();
  const dst = await lane.boundingBox();
  const src = await button(page, '音乐片段').boundingBox();
  const x = src.x + 120, y = src.y + src.height * .72, dy = dst.y + dst.height / 2 - y;
  await lane.getByRole('button', { name: /锁定/ }).click();
  await drag(page, x, y, 10, dy);
  assert.equal((await save(page)).edits.music.trackId, undefined);
  await lane.getByRole('button', { name: /解锁/ }).click();
  await drag(page, x, y, 25, dy, 'Shift');
  let e = (await save(page)).edits;
  assert.equal(e.music.trackId, e.audioTracks[0].id);
  assert.equal(e.music.startMs, 0);
  await drag(page, x, y + dy, 40, -dy, 'Alt');
  e = (await save(page)).edits;
  assert.equal(e.audioClips.length, 1);
  assert.ok(e.audioClips[0].startMs > 0);
  assert.equal(e.audioClips[0].trackId, undefined);
  await page.getByRole('slider', { name: '裁剪音乐起点', exact: true }).press('ArrowRight');
  assert.equal((await save(page)).edits.music.offsetMs, 1);
  await lane.getByRole('button', { name: /独奏/ }).click();
  await button(page, '静音 音乐').click();
  const mix = roundTrip(await save(page));
  assert.equal(mix.edits.trackStates[MUSIC].muted, true);
  assert.equal(projectSounds(mix).filter(c => !c.muted).length, 1);
});

test('volume line, draggable keyframes and both fade handles edit automation and undo independently', async t => {
  const page = await open(t);
  const clip = page.locator('[data-audio-id=main]');
  const { x, y, width, height } = await clip.boundingBox();
  const line = () => clip.locator('.volume-hit').evaluate(el => el.getBoundingClientRect().top);
  await drag(page, x + .3 * width, await line(), 0, 6);
  let music = (await save(page)).edits.music;
  near(music.volume, .6 - 6 / (.76 * height), .03);
  for (const frac of [.2, .7]) {
    await page.keyboard.down('Control');
    await page.mouse.click(x + width * frac, await line());
    await page.keyboard.up('Control');
  }
  const key = clip.locator('.audio-key').nth(1);
  const r = await key.boundingBox();
  await drag(page, r.x + 5, r.y + 5, 18, -10);
  music = (await save(page)).edits.music;
  assert.equal(music.volumeKeys.length, 2);
  assert.ok(music.volumeKeys[1].time > 2800);
  assert.ok(music.volumeKeys[1].value > music.volumeKeys[0].value);
  for (const [side, delta] of [['fadeInMs', 65], ['fadeOutMs', -44]]) {
    const box = await clip.locator('[data-audio-action=' + side + ']').boundingBox();
    await drag(page, box.x + 5, box.y + 5, delta, 0);
    near((await save(page)).edits.music[side], Math.abs(delta) * 4000 / width, 4);
  }
  await page.keyboard.press('Control+z');
  assert.equal((await save(page)).edits.music.fadeOutMs, undefined);
  await key.dblclick();
  assert.equal((await save(page)).edits.music.volumeKeys.length, 1);
  const edge = await clip.locator('[data-edge=left]').boundingBox();
  await drag(page, edge.x + 2, edge.y + 14, 75, 0);
  const trimmed = (await save(page)).edits.music;
  assert.ok(trimmed.offsetMs > 0);
  near(trimmed.startMs, trimmed.offsetMs);
  near(trimmed.durationMs + trimmed.startMs, 4000);
});

test('live meters follow the actual output, muting and solo while playback continues', async t => {
  const page = await open(t);
  await button(page, '静音 A1').click();
  await page.locator('#play').click();
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) > .76);
  assert.equal(await page.locator('.master-meter').getAttribute('aria-valuenow'), '-60');
  await button(page, '取消静音 A1').click();
  await page.waitForFunction(() => Number(document.querySelector('.master-meter').getAttribute('aria-valuenow')) > -60);
  assert.ok(Number(await page.locator('.audio-meter:not(.master-meter)').first().getAttribute('aria-valuenow')) > -60);
  await button(page, '独奏 音乐').click();
  await page.waitForFunction(() => Number(document.querySelector('#timePosition').value) > 1.6);
  assert.equal(await page.locator('.master-meter').getAttribute('aria-valuenow'), '-60');
});

test('offline export preserves stereo and the product of rate, gain, automation and fades', async t => {
  const p = fixture();
  Object.assign(p.output, { width: 512, height: 512, fps: 24 });
  p.edits.trackStates = { music: { solo: true } };
  const left = new Float32Array(192000).fill(.25), right = new Float32Array(192000).fill(.125);
  p.edits.assets[0].source.data = 'data:audio/wav;base64,' + Buffer.from(pcmWave(left, 48000, right)).toString('base64');
  Object.assign(p.edits.music, { rate: 2, gainDb: 6.020599913, durationMs: 2000, fadeInMs: 500, fadeOutMs: 500,
    volumeKeys: [{ time: 0, value: .2 }, { time: 2000, value: 1 }] });
  const page = await open(t, p);
  await menu(page, '工程', '导出视频…');
  await page.evaluate(() => {
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async (command, data, options) => {
      if (command === 'start_video_export') return 'audio-check';
      if (command === 'write_video_data') {
        if (options.headers['x-export-kind'] === 'audio') {
          const wav = new DataView(data.buffer, data.byteOffset, data.byteLength);
          window.audioCheck = [wav.getUint16(22, true), ...[250, 1000, 1750].flatMap(time =>
            [0, 1].map(ch => wav.getInt16(44 + time * 48 * 4 + ch * 2, true) / 32767))];
        }
        return;
      }
      if (command === 'finish_video_export') return 'mock.mp4';
      return invoke(command, data, options);
    };
  });
  await page.locator('#startVideo').click();
  await page.waitForFunction(() => !!window.audioCheck);
  const got = await page.evaluate(() => window.audioCheck);
  assert.equal(got[0], 2);
  [ .075, .0375, .3, .15, .225, .1125 ].forEach((n, i) => near(got[i + 1], n, .002));
});

test('waveform alignment preserves period, stereo phase and sample-accurate seeks while changing duration', () => {
  // Numeric pattern with a known 210-sample period. No audio output.
  const pattern = [2, 4, 5, 6, 9, 8, 5, 4, 2, 1, 3, 2, 1, 0, -1, -5, -8, -6, -5, -2, -1];
  const data = Float32Array.from({ length: 96000 }, (_, i) => pattern[Math.floor(i / 10) % pattern.length] / 16);
  const channels = [data, data.map(n => -n / 2)];
  for (const rate of [.1, .5, 1.25, 2, 8]) {
    const segment = timeStretch(channels, 48000, rate, 0, data.length);
    const out = [new Float32Array(segment.length), new Float32Array(segment.length)];
    assert.equal(segment.length, data.length / rate);
    segment.render(0, out);
    let cycles = 0;
    for (let i = 1; i < segment.length; i++) {
      if (out[0][i] > 0 && out[0][i - 1] <= 0) cycles++;
      if (Math.abs(out[0][i] + out[1][i] * 2) > 1e-6) assert.fail('stereo phase mismatch');
    }
    near(cycles, segment.length / 210, 2);
    const skip = Math.floor(segment.length * .7);
    const part = [new Float32Array(1000), new Float32Array(1000)];
    timeStretch(channels, 48000, rate, 0, data.length).render(skip, part);
    assert.deepEqual(part[0], out[0].slice(skip, skip + 1000));
  }
});

test('linked ripple closes later audio across tracks but respects opt-outs, locks, and spanning clips', () => {
  const p = fixture();
  let live, off, locked;
  const before = applyEdit(p, e => {
    live = newAudioTrack(e); off = newAudioTrack(e); locked = newAudioTrack(e);
    e.trackStates = { [off]: { sync: false }, [locked]: { locked: true }, beats: { locked: true } };
    e.music.durationMs = 400;
    e.beats = [200, 600];
    for (const id of [live, off, locked]) writeAudio(e, duplicateAudio(main(p), 800, id));
    writeAudio(e, duplicateAudio(main(p), 100, live));
  });
  const after = roundTrip(applyEdit(before, e => removeAudio(e, main(before), audioItems(before), 'linked', before)));
  assert.deepEqual(after.edits.audioClips.map(c => c.startMs), [400, 800, 800, 100]);
  assert.deepEqual(after.edits.beats, [200, 600]);
  near(audioItems(after)[0].startMs, audioItems(before)[0].startMs - 400);
  assert.deepEqual(after.segments, before.segments);
});

test('a ripple over several clips closes every gap and leaves locked tracks alone', () => {
  const p = fixture();
  const before = applyEdit(p, e => {
    e.music.durationMs = 400;
    for (const [at, durationMs] of [[400, 300], [900, 200], [1500, 100]])
      writeAudio(e, { ...duplicateAudio(main(p), at), durationMs });
  });
  const music = audioItems(before).filter(c => !c.sound);
  const one = applyEdit(before, e => removeAudio(e, music[1], audioItems(before), 'track', before));
  assert.deepEqual(applyEdit(before, e => removeAudioItems(e, [music[1]], 'track', before)).edits, one.edits);
  for (const picked of [[music[0], music[2]], [music[2], music[0]]]) {
    const after = roundTrip(applyEdit(before, e => removeAudioItems(e, picked, 'track', before)));
    assert.equal(after.edits.music, undefined);
    assert.deepEqual(after.edits.audioClips.map(c => [c.startMs, c.durationMs]), [[0, 300], [900, 100]]);
  }
  assert.throws(() => applyEdit({ ...before, edits: { ...before.edits, trackStates: { [MUSIC]: { locked: true } } } },
    e => removeAudioItems(e, [music[0]], 'track', { ...before, edits: { ...before.edits, trackStates: { [MUSIC]: { locked: true } } } })));
});

test('sequence ripple shortens a move pause once and realigns visuals, work markers, beats and audio', () => {
  const p = fixture(), id = p.segments[1].id;
  const setup = applyEdit(p, e => { e.movePauses = { [id]: 800 }; });
  const cut = projectTimeMap(setup).ranges[1].start - 400;
  const before = applyEdit(setup, e => {
    e.music.startMs = cut; e.music.durationMs = 400;
    e.overlays = [newOverlay(cut + 525), { ...newOverlay(cut + 550), locked: true }];
    e.annotations = { [id]: { nag: 'good', nagSpan: { mode: 'time', timelineStartMs: cut + 450, durationMs: 400 } } };
    e.camera = { keys: [{ time: cut + 580, x: 0, y: 0, scale: 1, rotation: 0, easing: 'linear' }],
      shakes: [{ id: 'shake', startMs: cut + 620, strength: .1, durationMs: 150 }], follow: { enabled: true, moves: {} } };
    e.objects.board = { tracks: { x: [{ time: cut + 440, value: 1, easing: 'linear' }] } };
    e.workArea = { inMs: 10, outMs: cut + 2000 };
    e.beats = [80, cut + 20, cut + 400, cut + 600];
    writeAudio(e, duplicateAudio(main(p), cut + 700, newAudioTrack(e)));
  });
  const after = roundTrip(applyEdit(before, e => removeAudio(e, main(before), audioItems(before), 'sequence', before)));
  assert.equal(after.pgn, p.pgn);
  near(projectTimeMap(after).ranges[1].start, cut);
  near(after.edits.movePauses[id], 400);
  near(audioItems(after)[1].startMs, audioItems(before)[1].startMs - 400);
  assert.deepEqual(after.edits.overlays.map(o => o.startMs), [cut + 125, cut + 550]);
  assert.deepEqual(after.edits.beats, [80, cut, cut + 200]);
  assert.equal(after.edits.annotations[id].nagSpan.timelineStartMs, cut + 50);
  assert.equal(after.edits.workArea.outMs, cut + 1600);
  assert.equal(after.edits.camera.keys[0].time, cut + 180);
  assert.equal(after.edits.camera.shakes[0].startMs, cut + 220);
  assert.equal(after.edits.objects.board.tracks.x[0].time, cut + 40);
  assert.equal(after.edits.audioClips[0].startMs, cut + 300);
});

test('pitch switch, track sync and ripple scope work in the editor, including undo', async t => {
  const p = fixture();
  p.edits.music.durationMs = 500;
  const page = await open(t, applyEdit(p, e => writeAudio(e, duplicateAudio(main(p), 800, newAudioTrack(e)))));
  const clip = button(page, '音乐片段');
  await clip.click(); await page.keyboard.press('Control+r');
  const pitch = page.locator('dialog.audio-dialog').getByRole('checkbox', { name: '保持音调' });
  assert.equal(await pitch.isChecked(), true);
  await pitch.uncheck();
  await page.locator('dialog.audio-dialog').getByRole('spinbutton', { name: '速度 (%)' }).fill('200');
  await button(page, '应用').click();
  await page.locator('.audio-dialog').waitFor({ state: 'detached' });
  const saved = await save(page);
  assert.equal(saved.edits.music.preservePitch, false);
  await load(page, saved, 'pitch.plymotion');
  await clip.click(); await page.keyboard.press('Control+r');
  assert.equal(await pitch.isChecked(), false);
  await pitch.check();
  await button(page, '应用').click();
  await page.locator('.audio-dialog').waitFor({ state: 'detached' });
  assert.equal((await save(page)).edits.music.preservePitch, true);
  await clip.click(); await page.keyboard.press('Shift+Delete');
  assert.equal((await save(page)).edits.audioClips[0].startMs, 550);
  await page.keyboard.press('Control+z');
  const track = page.locator('.audio-track').nth(2);
  await track.locator('.track-name').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '参与波纹联动', exact: true }).click();
  assert.equal(await track.getAttribute('data-sync'), 'false');
  await clip.click(); await page.keyboard.press('Alt+Backspace');
  assert.equal((await save(page)).edits.audioClips[0].startMs, 800);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  await openMenu(page, '时间线');
  await page.getByRole('menuitem', { name: '波纹删除范围' }).hover();
  await page.getByRole('menuitem', { name: '当前音轨', exact: true }).click();
  await clip.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '波纹删除', exact: true }).click();
  const after = (await save(page)).edits;
  assert.equal(after.music, undefined);
  assert.equal(after.audioClips[0].startMs, 800);
});

test('live preview schedules pitch-preserved blocks at normal pitch, retains the opt-out and cancels the queue on stop', async t => {
  const p = fixture();
  p.edits.music = { ...p.edits.music, rate: 2, preservePitch: true, durationMs: 2000 };
  p.edits.audioClips = [{ ...p.edits.music, id: 'pitched', preservePitch: false }];
  p.edits.trackStates = { [SFX]: { muted: true } };
  const page = await open(t, p);
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start;
    window.pitchBlocks = [];
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.context instanceof AudioContext)
        window.pitchBlocks.push([this.playbackRate.value, this.buffer.duration, args[0]]);
      return start.apply(this, args);
    };
  });
  await page.locator('#play').click();
  await page.waitForFunction(() => window.pitchBlocks.filter(([r, d]) => r === 1 && d === .5).length >= 3);
  await page.locator('#first').click();
  const blocks = await page.evaluate(() => window.pitchBlocks);
  assert.ok(blocks.some(([r, d]) => r === 2 && d === 4));
  const kept = blocks.filter(([r, d]) => r === 1 && d === .5);
  near(kept[1][2] - kept[0][2], .5);
  near(kept[2][2] - kept[1][2], .5);
  await page.waitForTimeout(650);
  assert.equal(await page.evaluate(() => window.pitchBlocks.length), blocks.length);
});

test('selecting audio on two tracks exposes shared levels and leaves both timings intact on a gain edit', async t => {
  const p = fixture();
  const project = applyEdit(p, e => {
    const other = duplicateAudio(main(p), 800, newAudioTrack(e));
    other.mix.gainDb = -5;
    writeAudio(e, other);
  });
  const page = await open(t, project);
  await page.locator('[data-audio-id="main"] .audio-body').click();
  await page.locator('[data-audio-id^="media:"] .audio-body').click({ modifiers: ['Control'] });
  const gain = page.locator('.inspector').getByLabel('增益 (dB)', { exact: true });
  assert.equal(await gain.getAttribute('placeholder'), '—');
  await gain.focus();
  await gain.fill('-3');
  await gain.press('Enter');
  const { edits } = await save(page);
  assert.deepEqual([edits.music.gainDb, edits.audioClips[0].gainDb], [-3, -3]);
  assert.deepEqual([edits.music.startMs, edits.audioClips[0].startMs], [0, 800]);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits, project.edits);
});

test('deleting a mixed audio selection removes every clip in one undo step, from the keyboard and both menus', async t => {
  const p = fixture();
  const project = applyEdit(p, e => {
    e.music.durationMs = 1500;
    writeAudio(e, { ...duplicateAudio(main(p), 2000), durationMs: 1000 });
  });
  const page = await open(t, project);
  const first = page.locator('[data-audio-id="main"] .audio-body'), other = page.locator('[data-audio-id^="media:"] .audio-body');
  const both = async () => {
    await first.click();
    await other.click({ modifiers: ['Control'] });
  };
  const restored = async () => {
    await page.keyboard.press('Control+z');
    assert.deepEqual((await save(page)).edits, project.edits);
  };
  await both();
  await page.keyboard.press('Delete');
  let { edits } = await save(page);
  assert.deepEqual([edits.music, edits.audioClips], [undefined, undefined]);
  await restored();

  await both();
  await page.locator('[data-audio-id="sound:1"]').click({ modifiers: ['Control'] });
  await page.keyboard.press('Delete');
  ({ edits } = await save(page));
  assert.deepEqual([edits.music, edits.audioClips, edits.clips['sound:1'].hidden], [undefined, undefined, true]);
  await restored();

  await first.click();
  await menu(page, '编辑', '删除所选片段或节拍');
  ({ edits } = await save(page));
  assert.deepEqual([edits.music, edits.audioClips.length], [undefined, 1]);
  await restored();

  await both();
  await first.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除所选项目' }).click();
  ({ edits } = await save(page));
  assert.deepEqual([edits.music, edits.audioClips], [undefined, undefined]);
  await restored();
});
