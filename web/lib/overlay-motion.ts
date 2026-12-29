import { sampleTrack, validEasing } from './keyframes.ts';
import { overlayKey } from './layers.ts';
import type { Keyframe, MotionAxis, Overlay, SceneObject } from './types.ts';

export const overlayAxes = ['x', 'y', 'scale', 'rotation', 'opacity'] as const;
export const overlayLimits = {
  x: [-2000, 3000], y: [-2000, 3000], scale: [0, 10], rotation: [-3600, 3600], opacity: [0, 1],
} as const;
type Values = Partial<Record<MotionAxis, number>>;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const progress = (o: Overlay, time: number) => clamp((time - o.startMs) / o.durationMs, 0, 1);
const absolute = (o: Overlay, offset: number) => o.startMs + offset * o.durationMs;
const finite = (v: number, [min, max]: readonly number[]) => Number.isFinite(v) && min <= v && v <= max;

export function validateOverlayMotion(o: Overlay, fail: () => never) {
  if (o.scale !== undefined && !finite(o.scale, overlayLimits.scale)) fail();
  if (o.tracks === undefined) return 0;
  if (!o.tracks || typeof o.tracks !== 'object' || Array.isArray(o.tracks)) fail();
  let count = 0;
  for (const [name, keys] of Object.entries(o.tracks)) {
    const axis = name as MotionAxis;
    if (!overlayAxes.includes(axis) || !Array.isArray(keys)) fail();
    count += keys.length;
    let previous = -1;
    for (const k of keys) {
      if (!k || Object.keys(k).some(s => !['time', 'value', 'easing'].includes(s)) ||
        !finite(k.time, [0, 1]) || k.time <= previous || !finite(k.value, overlayLimits[axis]) || !validEasing(k.easing)) fail();
      previous = k.time;
    }
  }
  // One location diamond edits both axes together.
  const xs = o.tracks.x || [], ys = o.tracks.y || [];
  if (xs.length !== ys.length || xs.some((k, i) => k.time !== ys[i].time)) fail();
  return count;
}

// Keep offsets relative to the clip, as with piece motion. The inspector uses
// absolute project milliseconds, including when the clip has moved or resized.
export function overlayObject(o: Overlay): SceneObject {
  const tracks: Record<string, Keyframe[]> = {}, visual: Record<string, number> = {};
  for (const axis of overlayAxes) {
    visual[axis] = o[axis] ?? 1;
    const keys = o.tracks?.[axis];
    if (keys) tracks[axis] = keys.map(k => ({ ...k, time: absolute(o, k.time) }));
  }
  return { id: overlayKey(o.id), kind: 'overlay', group: 'annotations', visual, tracks };
}

export function writeOverlayTracks(o: Overlay, tracks: Record<string, Keyframe[]>) {
  const result = o.tracks ||= {};
  for (const axis of overlayAxes) {
    const keys = tracks[axis];
    if (!keys) continue;
    if (keys.length) result[axis] = keys.map(k => ({ ...k, time: progress(o, k.time) })).sort((a, b) => a.time - b.time);
    else delete result[axis];
  }
  if (!Object.keys(result).length) delete o.tracks;
}

// Reuse the untransformed text layout across all frames of a caption.
const sources = new WeakMap<Overlay, Overlay>();
export const overlaySource = (item: Overlay) => sources.get(item) ?? item;

export function sampleOverlay(o: Overlay, time: number): Overlay {
  if (!o.tracks) return o;
  const offset = progress(o, time), result = { ...o };
  for (const axis of overlayAxes) {
    const frames = o.tracks[axis];
    if (!frames?.length) continue;
    const [min, max] = overlayLimits[axis];
    const v = sampleTrack(frames, offset, o[axis] ?? 1, .0001 / o.durationMs);
    result[axis] = clamp(v, min, max);
  }
  sources.set(result, o);
  return result;
}

// Once a property is animated, changing it writes only that property at the
// playhead. Auto-key starts new tracks, leaving unrelated axes untouched.
export function editOverlayValues(o: Overlay, values: Values, time: number, auto: boolean) {
  const at = progress(o, time);
  const patch = { ...values };
  if (patch.x !== undefined || patch.y !== undefined) {
    const current = sampleOverlay(o, time);
    patch.x ??= current.x;
    patch.y ??= current.y;
  }
  for (const axis of overlayAxes) {
    const value = patch[axis];
    if (value === undefined) continue;
    if (!auto && !o.tracks?.[axis]?.length) { o[axis] = value; continue; }
    const keys = (o.tracks ||= {})[axis] ||= [];
    const here = keys.find(k => Math.abs(k.time - at) * o.durationMs < .0001);
    if (here) here.value = value;
    else {
      keys.push({ time: at, value, easing: 'linear' });
      keys.sort((a, b) => a.time - b.time);
    }
  }
}
