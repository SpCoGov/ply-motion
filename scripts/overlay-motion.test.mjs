import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeOverlays, newOverlay } from '../web/lib/creation.ts';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, serializeProject } from '../web/lib/project.ts';
import { editOverlayValues, overlayObject, overlaySource, sampleOverlay, writeOverlayTracks } from '../web/lib/overlay-motion.ts';
import { commitPose } from '../web/lib/overlay-transform.ts';
import { validFontFamily } from '../web/lib/text-format.ts';

const key = (time, value, easing = 'linear') => ({ time, value, easing });
const clip = () => ({ ...newOverlay(500), x: 100, y: 300, durationMs: 4000, opacity: .8 });
const project = () => createProject(parsePgn('1. e4 d5 2. exd5 *'));
const near = (a, b) => assert.ok(Math.abs(a - b) < .000001, a + ' vs ' + b);

test('static captions stay compatible, xy shares one key, independent axes interpolate and hold', () => {
  const p = project(), o = clip();
  const original = structuredClone(o);
  assert.equal(sampleOverlay(o, 1000), o);
  editOverlayValues(o, { rotation: 15 }, 500, false);
  assert.deepEqual(o, { ...original, rotation: 15 });
  editOverlayValues(o, { x: 100 }, 500, true);
  assert.deepEqual(o.tracks, { x: [key(0, 100)], y: [key(0, 300)] });
  editOverlayValues(o, { y: 100, x: 500 }, 2500, false);
  editOverlayValues(o, { y: 200 }, 1500, false);
  assert.deepEqual(o.tracks.x, [key(0, 100), key(.25, 300), key(.5, 500)]);
  assert.deepEqual(o.tracks.y, [key(0, 300), key(.25, 200), key(.5, 100)]);
  writeOverlayTracks(o, {
    rotation: [key(2500, 60), key(500, 20, 'hold')],
    opacity: [key(500, .8), key(2500, .2)],
    scale: [key(500, 1, [.1, 0, .9, 1]), key(2500, 3)],
  });
  const mid = sampleOverlay(o, 1500);
  assert.equal(mid.rotation, 20);
  assert.equal(sampleOverlay(o, 2500).rotation, 60);
  near(mid.scale, 2);
  near(mid.opacity, .5);
  assert.equal(overlaySource(mid), o);
  assert.equal(o.scale, undefined);
  assert.equal(o.rotation, 15);
  p.edits.overlays = [original, { ...o, id: 'animated' }];
  assert.deepEqual(parseProject(serializeProject(p)).edits.overlays, p.edits.overlays);
  writeOverlayTracks(o, { x: [], y: [], rotation: [], opacity: [], scale: [] });
  assert.equal('tracks' in o, false);
});

test('retiming, fractional clip boundaries, custom easing, fades and visibility compose without drift', () => {
  const p = project(), o = clip();
  o.tracks = { rotation: [key(0, 0, 'hold'), key(.2, 30)], opacity: [key(0, 1), key(1, 0)] };
  o.fadeInMs = 1000;
  p.edits.overlays = [o];
  assert.equal(activeOverlays(p, 499).length, 0);
  near(activeOverlays(p, 1000)[0].alpha, .4375);
  assert.equal(activeOverlays(p, 4500).length, 0);
  o.startMs = 2000;
  o.durationMs = 1500;
  assert.deepEqual(overlayObject(o).tracks.rotation, [key(2000, 0, 'hold'), key(2300, 30)]);
  assert.equal(sampleOverlay(o, 2299.99).rotation, 0);
  assert.equal(sampleOverlay(o, 2300).rotation, 30);
  near(sampleOverlay(o, 2750).opacity, .5);
  o.startMs = 133.3333333333;
  o.durationMs = 833.3333333333;
  const target = overlayObject(o).tracks.rotation[1].time;
  assert.equal(sampleOverlay(o, target).rotation, 30);
  editOverlayValues(o, { rotation: 42 }, target, true);
  assert.equal(o.tracks.rotation.length, 2);
  o.hidden = true;
  assert.equal(activeOverlays(p, 450).length, 0);
});

test('preview autokey does not change font metrics, rich styles or the original width of an image', () => {
  for (const o of [clip(), newOverlay(500, 'logo')]) {
    if (o.kind === 'text') o.runs = [{ start: 0, end: 2, style: { fontSize: 80, underline: true } }];
    const before = structuredClone(o);
    const moved = commitPose(o, { x: 420, y: 340, rotation: 0, scale: 1 }, 500, true);
    assert.deepEqual(Object.keys(moved.tracks), ['x', 'y']);
    const scaled = commitPose(moved, { x: 420, y: 340, rotation: 21, scale: 1.5 }, 500, true);
    assert.equal(scaled.fontSize, before.fontSize);
    assert.deepEqual(scaled.runs, before.runs);
    assert.equal(scaled.width, before.width);
    assert.equal(scaled.tracks.opacity, undefined);
    const next = commitPose(scaled, { x: 420, y: 340, rotation: 61, scale: 2 }, 1500, false);
    assert.equal(next.tracks.x.length, 1);
    assert.equal(next.tracks.scale.length, 2);
    near(sampleOverlay(next, 1000).scale, 2.25);
    near(sampleOverlay(next, 1000).rotation, 41);
  }
});

test('zero scale hides the element only until its entrance begins', () => {
  const p = project(), o = clip();
  o.tracks = { scale: [key(0, 0), key(.5, 1)] };
  p.edits.overlays = [o];
  assert.equal(activeOverlays(p, 500).length, 0);
  near(activeOverlays(p, 1500)[0].o.scale, .5);
  assert.deepEqual(parseProject(serializeProject(p)).edits.overlays, [o]);
});

test('overshooting curves clamp for rendering, malformed overlay keyframes fail project import', () => {
  const p = project(), o = clip();
  o.tracks = { opacity: [key(0, 1, [.1, -3, .9, -3]), key(1, 0)] };
  assert.equal(sampleOverlay(o, 2500).opacity, 1);
  for (const bad of [
    { scale: -1 }, { scale: 11 }, { tracks: [] }, { tracks: null }, { tracks: { stretch: [] } },
    { tracks: { x: [key(.5, 1)] } }, { tracks: { x: [key(.5, 1)], y: [key(.7, 100)] } },
    { tracks: { opacity: [key(0, 1.01)] } }, { tracks: { scale: [key(.5, -.1)] } },
    { tracks: { rotation: [key(0, 0), key(0, 10)] } }, { tracks: { rotation: [key(-.1, 0)] } },
    { tracks: { scale: [key(1.1, 1)] } }, { tracks: { rotation: [key(.3, 9, [2, 2, 2, 2])] } },
    { tracks: { scale: [{ ...key(1, 1), unexpected: true }] } },
  ]) {
    p.edits.overlays = [{ ...o, ...bad }];
    assert.throws(() => parseProject(JSON.stringify(p)), /叠加元素/);
  }
});

test('localized family names allow real punctuation and reject escapes and embedded controls', () => {
  for (const name of ['微软雅黑', '宋体（常规）', "Rock'n Roll & Co.", 'A'.repeat(100)]) assert.ok(validFontFamily(name));
  for (const name of ['A\\B', '"Arial", url(x)', 'A\u0000B', 'Bad\nfont', 'A'.repeat(257)]) assert.ok(!validFontFamily(name));
});
