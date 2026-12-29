import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, projectPlans, projectSounds, projectTimeMap } from '../web/lib/project.ts';
import { videoSchedule } from '../web/lib/video.ts';
import { exportSpan } from '../web/lib/work-area.ts';
import { premiereTimeline } from '../web/lib/premiere.ts';
import { editor, load, menu, openMenu } from './editor-fixture.mjs';

function game() {
  const p = createProject(parsePgn('1. e4 e5 2. Nf3 Nc6 *'));
  Object.assign(p.output, { width: 256, height: 256, fps: 30, sound: true, speed: 1.5 });
  return p;
}
function timeline(p, area) {
  const plans = projectPlans(p);
  const s = videoSchedule(plans.map(plan => plan.move), null, p.output, plans, projectSounds(p), projectTimeMap(p).duration);
  return premiereTimeline('A & B.plymotion', p, s, exportSpan(s, p.output, area), p.output);
}

test('Premiere cuts use absolute frame sampling, exclusive out and the move at a partial in point', () => {
  const p = game(), boundary = projectTimeMap(p).ranges[1].start;
  const area = { inMs: boundary - 151, outMs: boundary + 449 };
  p.edits.beats = [area.inMs - 20, area.inMs, boundary, area.outMs - 1, area.outMs];
  const { sequence, renders } = timeline(p, area);
  assert.equal(sequence.name, 'A & B');
  assert.equal(sequence.script, false);
  assert.deepEqual(sequence.video, [{ start: 0, name: '1. e4' }, { start: 4, name: '1... e5' }]);
  assert.deepEqual(sequence.beats.map(b => b.start), [0, 3, 11]);
  assert.deepEqual(renders.map(r => [r.start, r.end]), [[3, 8]]);
  assert.equal(timeline(p, { inMs: boundary, outMs: boundary + 1 }).sequence.video[0].name, '1... e5');
  assert.equal(timeline(p, { inMs: 0, outMs: boundary }).sequence.video.length, 1);
  p.output.sound = false;
  assert.deepEqual(timeline(p, area).sequence.audio, []);
  assert.deepEqual(timeline(p, area).sequence.video, sequence.video);
});

test('Premiere export splits overlapping audio, preserves source track order and honors solo', () => {
  const p = game();
  p.edits.audioTracks = [{ id: 'a:test', name: 'Voice' }];
  const clip = { assetId: 'custom', durationMs: 300, offsetMs: 0, volume: 1 };
  p.edits.audioClips = [
    { ...clip, id: 'a', startMs: 0 }, { ...clip, id: 'b', startMs: 200 },
    { ...clip, id: 'c', startMs: 500 }, { ...clip, id: 'd', startMs: 500, trackId: 'a:test' },
  ];
  const { sequence, renders } = timeline(p);
  assert.deepEqual(sequence.audio.map(t => t.clips.length), [4, 2, 1, 1]);
  assert.deepEqual(renders.map(c => c.cue.at).slice(-4), [0, 500, 200, 500]);
  assert.equal(sequence.audio.at(-1).name, 'Voice');
  const solo = { ...p, edits: { ...p.edits, trackStates: { 'a:test': { solo: true } } } };
  assert.deepEqual(timeline(solo).sequence.audio, sequence.audio.slice(-1));
});

test('Premiere export writes a silent video and clip-length stereo WAVs, ordinary export remains available', async t => {
  const p = game(), page = await editor(t);
  const start = projectTimeMap(p).ranges[1].start - 151;
  p.edits.workArea = { inMs: start, outMs: start + 600 };
  p.edits.beats = [start + 50, start + 450];
  await load(page, p, 'A & B.plymotion');
  await page.evaluate(() => {
    const call = window.__TAURI__.core.invoke;
    window.capture = { frames: 0, wav: [] };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async path => { window.copiedPath = path; } } });
    window.__TAURI__.core.invoke = async (command, data, options) => {
      const c = window.capture;
      if (command === 'premiere_panel_status') return { installed: false, current: false, hosts: [] };
      if (command === 'start_video_export') { c.job = data; return 'test-export'; }
      if (command === 'write_video_data') {
        const kind = options.headers['x-export-kind'];
        if (kind === 'frame') c.frames++;
        else if (kind === 'audio') {
          const header = new DataView(data.buffer, data.byteOffset);
          c.wav.push([header.getUint16(22, true), header.getUint32(24, true), header.getUint32(40, true)]);
        }
        return;
      }
      if (command === 'finish_video_export') return c.job.premiere ? 'C:/Test/PlyMotion.json' : 'output.mp4';
      return call(command, data, options);
    };
  });
  await openMenu(page, '工程');
  const items = page.getByRole('menu').getByRole('menuitem', { name: /Premiere Pro/ });
  assert.equal(await items.count(), 1);
  assert.match(await items.innerText(), /\.prproj/);
  assert.doesNotMatch(await page.getByRole('menu').innerText(), /XML/);
  await items.click();
  assert.equal(await page.locator('#videoRange').inputValue(), 'range');
  assert.match(await page.locator('#videoEstimate').innerText(), /分轨工程.*1 个音频片段.*2 个节拍标记/);
  await page.locator('#videoSound').uncheck();
  assert.match(await page.locator('#videoEstimate').innerText(), /0 个音频片段/);
  await page.locator('#videoSound').check();
  assert.equal(await page.locator('#premiereTarget').inputValue(), 'package');
  await page.locator('#startVideo').click();
  await page.locator('#copyNativePath').click();
  const { job, frames, wav } = await page.evaluate(() => window.capture);
  assert.equal(await page.evaluate(() => window.copiedPath), 'C:/Test/PlyMotion.json');
  assert.equal(job.settings.sound, false);
  assert.equal(frames, 12);
  assert.deepEqual(job.premiere, { ...timeline(p, p.edits.workArea).sequence, native: true });
  assert.deepEqual(wav, [[2, 48000, 5 * 1600 * 4]]);
  await page.locator('#closeVideo').click();
  await menu(page, '工程', '导出视频…');
  assert.equal(await page.locator('#nativePanel').isVisible(), false);
  assert.equal(await page.locator('#copyNativePath').isVisible(), false);
  await page.locator('#startVideo').click();
  await page.waitForFunction(() => document.querySelector('#videoStatus').textContent.includes('output.mp4'));
  const next = await page.evaluate(() => window.capture.job);
  assert.equal(next.settings.sound, true);
  assert.equal(next.premiere, undefined);
});

test('Premiere helper never overwrites, imports into an unrelated project or reports empty sequences as saved', () => {
  const script = readFileSync(new URL('./PlyMotion.jsx', import.meta.url), 'utf8').replace(/^#target premierepro/, '');
  function run({ exists, previous, failed } = {}) {
    const calls = [], path = 'C:/sample/PlyMotion.prproj';
    function File(file) {
      this.fsName = file;
      this.parent = { fullName: 'C:/sample' };
      this.exists = file !== path || !!exists;
    }
    const project = { path: previous ? 'other.prproj' : path, rootItem: {}, sequences: { numSequences: 0 },
      importFiles(files) { calls.push(files[0]); if (!failed) this.sequences.numSequences++; return true; },
      save() { calls.push('save'); return 0; },
    };
    const app = { project, newProject(name) { calls.push(name); return true; } };
    runInNewContext(script, { app, File, $: { fileName: 'C:/sample/PlyMotion.jsx', locale: 'en' }, alert() { calls.push('alert'); } });
    return calls;
  }
  assert.deepEqual(run(), ['C:/sample/PlyMotion.prproj', 'C:/sample/PlyMotion.xml', 'save']);
  assert.deepEqual(run({ exists: true }), ['alert']);
  assert.deepEqual(run({ previous: true }), ['C:/sample/PlyMotion.prproj', 'alert']);
  assert.deepEqual(run({ failed: true }), ['C:/sample/PlyMotion.prproj', 'C:/sample/PlyMotion.xml', 'alert']);
});
