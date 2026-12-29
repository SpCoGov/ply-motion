import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectBeats } from '../web/lib/beat-detection.ts';
import { alignMovesToBeats, beatsFromTempo } from '../web/lib/camera-beats.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, projectSounds, projectTimeMap, parseProject, serializeProject } from '../web/lib/project.ts';
import { editedProject } from '../web/lib/editing.ts';
import { createPlayback, snapToBoundary } from '../web/lib/playback.ts';
import { defaultBindings, classicBindings, readBindings, shortcutKey } from '../web/lib/shortcuts.ts';

function drumTrack(rate, bpm, delay, length) {
  const channel = new Float32Array(rate * length), hits = [];
  for (let n = 0; ; n++) {
    const time = delay + n * 30000 / bpm;
    if (time >= length * 1000 - 60) break;
    if (time > 6100 && time < 7300) continue;
    if (!(n % 2)) hits.push(time);
    const start = Math.round(time * rate / 1000);
    for (let i = 0; i < rate * .06; i++) {
      const t = i / rate;
      channel[start + i] = (n % 2 ? .3 : .9) * Math.exp(-t / .02) * Math.sin(2 * Math.PI * t * (n % 2 ? 2800 : 80));
    }
  }
  return { channel, hits };
}

test('pulse detection keeps attacks, ignores quieter subdivisions and leaves gaps silent', () => {
  for (const [rate, bpm, delay] of [[44100, 90, 137], [48000, 120, 0], [48000, 180, 137]]) {
    const { channel, hits } = drumTrack(rate, bpm, delay, 14);
    const stereo = [channel, channel.map(x => -x)];
    const points = detectBeats(stereo, rate);
    assert.equal(points.length, hits.length, bpm + ' BPM');
    hits.forEach((time, i) => assert.ok(Math.abs(time - points[i]) <= 2, [bpm, time, points[i]].join(' ')));
    const raw = detectBeats(stereo, rate, 'onsets');
    assert.ok(raw.length > hits.length * 1.8);
    assert.ok(points.every(time => raw.includes(time)));
  }
  assert.deepEqual(detectBeats([new Float32Array(44100)], 44100), []);
  const clicks = Float32Array.from({ length: 96000 }, (_, i) => i % 24000 < 48 ? .8 * Math.cos(i * .2) : 0);
  assert.deepEqual(detectBeats([clicks], 48000), [0, 500, 1000, 1500]);
});

test('the choice to fade previous paths survives saving and beat alignment, and must be a boolean', () => {
  const project = createProject(parsePgn('1. e4 d5 2. exd5 *'));
  assert.equal('fadePreviousPaths' in project.edits, false);
  project.edits.fadePreviousPaths = true;
  project.edits.beats = Array.from({ length: 20 }, (_, i) => 600 + i * 480);
  const aligned = { ...project, edits: alignMovesToBeats(project, { every: 1 }) };
  assert.equal(parseProject(serializeProject(aligned)).edits.fadePreviousPaths, true);
  assert.throws(() => serializeProject({ ...project, edits: { ...project.edits, fadePreviousPaths: 1 } }));
});

test('timeline snapping preserves sub-frame beat times at both clip edges', () => {
  assert.equal(snapToBoundary(453, 30, .5, [456.25, 460]), 456.25);
  assert.equal(snapToBoundary(403, 30, .5, [456.25], 50), 406.25);
  assert.equal(snapToBoundary(403, 30, .5, [456.25]), 400);
});

test('alternating kick and snare at high tempo do not fall back to half time', () => {
  const rate = 44100, bpm = 170, track = Float32Array.from({ length: rate * 12 }, (_, i) =>
    .07 * Math.cos(i * 440 / rate * Math.PI * 2) + .09 * Math.sin(i * 220 / rate * Math.PI * 2));
  const hits = [];
  for (let n = 0; ; n++) {
    const t = 300 + n * 15000 / bpm + Math.round(Math.sin(n * 35) * 12);
    if (t > 11800) break;
    if (!(n % 4)) hits.push(t);
    const start = Math.round(t * rate / 1000);
    for (let j = 0; j < rate * .17; j++) {
      const s = j / rate, angle = 2 * Math.PI * s;
      const kick = .85 * Math.sin(angle * (100 - 200 * s)) * Math.exp(-s / .042);
      const snare = .5 * (Math.sin(angle * 245) + Math.cos(angle * 1844) * Math.sin(angle * 642)) * Math.exp(-s / .026);
      const hat = (n % 2 ? .12 : .27) * Math.cos(angle * 2525) * Math.sin(angle * 1312) * Math.exp(-s / .018);
      track[start + j] += n % 4 ? hat : n % 8 ? snare : kick;
    }
  }
  const beats = detectBeats([track], rate);
  assert.equal(beats.length, hits.length);
  hits.forEach((time, i) => assert.ok(Math.abs(time - beats[i]) < 18));
});

test('fixed BPM uses the playhead as phase and never accumulates rounding error', () => {
  const points = beatsFromTempo(125.25, 120000, 123);
  assert.equal(points[0], 125.25);
  assert.equal(points.at(-1), 125.25 + (points.length - 1) * 60000 / 123);
  assert.deepEqual(beatsFromTempo(25, 1025, 120), [25, 525]);
  assert.throws(() => beatsFromTempo(10, 10, 120));
  assert.throws(() => beatsFromTempo(0, 10000, 0));
});

test('beat compensation shifts actual landings and sounds once and preserves manually timed sounds', () => {
  const base = createProject(parsePgn('1. e4 e5 2. Nf3 *'));
  base.edits.beats = [100, 600, 850, 1100, 1350, 1600];
  const options = { every: 2, offsetMs: -25 };
  const aligned = parseProject(serializeProject({ ...base, edits: alignMovesToBeats(base, options) }));
  const map = projectTimeMap(aligned);
  const landings = editedProject(aligned).segments.map((s, i) =>
    map.ranges[i].start + editedProject(aligned).clips.find(c => c.moveId === s.id && c.effect === 'land').startMs);
  assert.deepEqual(landings, [575, 1075, 1575]);
  assert.deepEqual(projectSounds(aligned).map(c => c.at), landings);
  assert.deepEqual(aligned.edits.beats, base.edits.beats);
  assert.deepEqual(alignMovesToBeats(aligned, options), aligned.edits);
  assert.deepEqual(Object.values(alignMovesToBeats(base, { fromMs: 1100 }).beatSync), [1100, 1350, 1600]);
  const manual = structuredClone(base);
  manual.edits.clips['sound:2'] = { startMs: 980 };
  assert.deepEqual(projectSounds({ ...manual, edits: alignMovesToBeats(manual, options) }).map(c => c.at), [575, 980, 1575]);
  assert.throws(() => alignMovesToBeats(base, { every: 4 }), /节拍不足/);
  assert.throws(() => alignMovesToBeats(base, { offsetMs: -300 }), /提前/);
});

test('tap clock advances between paints and an interrupted audition does not snap back', () => {
  let now = 0, tick, ended = 0;
  const clock = createPlayback({ duration: 2000, now: () => now, requestFrame: f => { tick = f; return 1; }, cancelFrame() {}, sample() {} });
  clock.play(500, () => ended++);
  now = 125.25;
  assert.equal(clock.currentTime, 125.25);
  assert.equal(clock.time, 0);
  clock.seek(50);
  clock.play(500);
  now = 700;
  tick();
  assert.equal(ended, 0);
  assert.equal(clock.currentTime, 500);
  clock.play(1000, () => ended++);
  now = 1400;
  tick();
  assert.equal(ended, 1);
});

test('keyboard presets have unique, persistable bindings and reject invalid overrides', () => {
  assert.deepEqual(readBindings(classicBindings), classicBindings);
  assert.notEqual(readBindings(defaultBindings), defaultBindings);
  assert.equal(readBindings({ mark: ['Ctrl+S'] }), defaultBindings);
  assert.equal(readBindings({ mark: ['Ctrl+W'] }), defaultBindings);
  assert.deepEqual(readBindings({ mark: [] }).mark, []);
  assert.equal(shortcutKey({ key: 'M', ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+M');
  assert.equal(shortcutKey({ key: '+', code: 'Equal', shiftKey: true }), 'Shift+=');
});
