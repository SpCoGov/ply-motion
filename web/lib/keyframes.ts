import type { Easing, Keyframe } from './types.ts';

export function validEasing(e: unknown): e is Easing {
  return (e === 'linear' || e === 'hold') || Array.isArray(e) && e.length === 4 && e.every(Number.isFinite) && e[0] >= 0 && e[0] <= 1 && e[2] >= 0 && e[2] <= 1 && Math.abs(e[1]) <= 10 && Math.abs(e[3]) <= 10;
}
export const cssEasing = (e: Easing) => Array.isArray(e) ? `cubic-bezier(${e.join(',')})` : e === 'hold' ? 'steps(1,end)' : e;
const bezier = (a: number, b: number, u: number) => 3 * (1-u) ** 2 * u * a + 3 * (1-u) * u * u * b + u ** 3;
function bezierParameter(t: number, curve: number[]) {
  if (t <= 0 || t >= 1) return Math.max(0, Math.min(1, t));
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (bezier(curve[0], curve[2], mid) < t) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
/** @param {number} t @param {string | number[]} easing */
export function ease(t: number, easing: Easing = 'linear') {
  if (easing === 'hold') return t < 1 ? 0 : 1;
  if (!Array.isArray(easing) || t <= 0 || t >= 1) return t;
  return bezier(easing[1], easing[3], bezierParameter(t, easing));
}
export function easingVelocity(t: number, easing: Easing) {
  if (easing === 'hold') return 0;
  if (!Array.isArray(easing)) return 1;
  const u = bezierParameter(t, easing), derivative = (a: number, b: number) => 3 * ((1-u) ** 2 * a + 2 * (1-u) * u * (b-a) + u * u * (1-b));
  const dx = derivative(easing[0], easing[2]);
  if (dx > 1e-9) return derivative(easing[1], easing[3]) / dx;
  // A vertical time tangent has no finite derivative; sample its finite graph neighborhood.
  const lo = Math.max(0, t - .0001), hi = Math.min(1, t + .0001);
  return (ease(hi, easing) - ease(lo, easing)) / (hi - lo);
}
export function trackIndex(frames: Keyframe[], time: number) {
  let lo = 0, hi = frames.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (frames[m].time <= time) lo = m + 1; else hi = m; }
  return lo - 1;
}
export function sampleTrack(frames: Keyframe[] | undefined, time: number, fallback: number, tolerance = 0): number {
  if (!frames?.length) return fallback;
  if (time <= frames[0].time) return frames[0].value;
  const i = trackIndex(frames, time), a = frames[i], b = frames[i + 1];
  // Relative clip offsets can land a fraction below the same key when
  // converted back from project milliseconds. Hold must switch on that frame.
  if (b && b.time - time < tolerance) return b.value;
  return b ? a.value + (b.value - a.value) * ease((time - a.time) / (b.time - a.time), a.easing) : a.value;
}
export function trackVelocity(frames: Keyframe[] | undefined, time: number, side: 'before' | 'after' = 'after'): number {
  if (!frames?.length) return 0;
  let i = trackIndex(frames, time); if (side === 'before' && frames[i]?.time === time) i--;
  const a = frames[i], b = frames[i + 1]; if (!a || !b || a.easing === 'hold') return 0;
  return (b.value - a.value) * 1000 / (b.time - a.time) * easingVelocity((time - a.time) / (b.time - a.time), a.easing);
}
