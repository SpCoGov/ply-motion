import type { AudioEnvelope, Edits, Music, VolumeKey } from './types.ts';

export const SFX = 'audio:sfx', MUSIC = 'music';
export const mixFields = ['trackId', 'gainDb', 'rate', 'preservePitch', 'volumeKeys', 'fadeInMs', 'fadeOutMs', 'fadeStart', 'fadeEnd'] as const;
export const dbGain = (db = 0) => 10 ** (db / 20);
export const toDb = (value: number) => value > 0 ? 20 * Math.log10(value) : -Infinity;
export const audioTrackIds = (edits: Edits) => [SFX, MUSIC, ...(edits.audioTracks || []).map(t => t.id)];
export const audioEnd = (c: { startMs: number; durationMs: number }) => c.startMs + c.durationMs;
export function validMix(m: AudioEnvelope, edits: Edits) {
  const finite = (n: number | undefined, lo: number, hi: number) => n === undefined || Number.isFinite(n) && n >= lo && n <= hi;
  if (m.preservePitch !== undefined && typeof m.preservePitch !== 'boolean') return false;
  if (!finite(m.rate, .1, 8) || !finite(m.gainDb, -60, 36) || !finite(m.volume, 0, 1) ||
      !finite(m.offsetMs, 0, 600000) || !finite(m.fadeInMs, 0, 6000000) || !finite(m.fadeOutMs, 0, 6000000) ||
      !finite(m.fadeStart, 0, 1) || !finite(m.fadeEnd, 0, 1) ||
      (m.trackId !== undefined && !audioTrackIds(edits).includes(m.trackId))) return false;
  if (m.volumeKeys === undefined) return true;
  if (!Array.isArray(m.volumeKeys) || m.volumeKeys.length > 2000) return false;
  let previous = -1;
  for (const k of m.volumeKeys) {
    if (!k || !Number.isFinite(k.time) || !Number.isFinite(k.value) || k.time <= previous || k.time < 0 ||
        k.time > 6000000 || k.value < 0 || k.value > 1 || Object.keys(k).length !== 2) return false;
    previous = k.time;
  }
  return true;
}

// Key times are local to the visible clip, in timeline milliseconds.
export function levelAt(m: AudioEnvelope, time: number) {
  const keys = m.volumeKeys;
  if (!keys?.length) return m.volume ?? 1;
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return keys[0].value;
  if (lo === keys.length) return keys[lo - 1].value;
  const left = keys[lo - 1], right = keys[lo];
  return left.value + (right.value - left.value) * (time - left.time) / (right.time - left.time);
}

export function setVolumeKey(m: AudioEnvelope, key: VolumeKey, replace?: number) {
  const keys = (m.volumeKeys || []).filter(k => k.time !== replace && Math.abs(k.time - key.time) > .001);
  keys.push(key);
  m.volumeKeys = keys.sort((a, b) => a.time - b.time);
}

const ramp = (at: number, length = 0, start = 0) => length > 0 ? start + (1 - start) * Math.min(1, Math.max(0, at / length)) : 1;
export function fadeAt(m: AudioEnvelope, duration: number, time: number) {
  return Math.min(ramp(time, m.fadeInMs, m.fadeStart), ramp(duration - time, m.fadeOutMs, m.fadeEnd));
}
export function fadePoints(m: AudioEnvelope, duration: number) {
  const a = (1 - (m.fadeStart ?? 0)) / (m.fadeInMs || 1);
  const b = (1 - (m.fadeEnd ?? 0)) / (m.fadeOutMs || 1);
  const crossing = ((m.fadeEnd ?? 0) + b * duration - (m.fadeStart ?? 0)) / (a + b);
  return [0, m.fadeInMs || 0, duration - (m.fadeOutMs || 0), duration,
    ...(m.fadeInMs && m.fadeOutMs && m.fadeInMs + m.fadeOutMs > duration ? [crossing] : [])]
    .filter(t => t >= 0 && t <= duration).sort((x, y) => x - y);
}

// Preserve both sides of an edit, even if the playhead cuts through a ramp.
export function sliceMix(m: AudioEnvelope, duration: number, start: number, end: number) {
  const out = { ...m };
  const offset = (m.offsetMs ?? 0) + start * (m.rate ?? 1);
  if (offset || m.offsetMs !== undefined) out.offsetMs = Math.max(0, offset);
  if (m.volumeKeys?.length) {
    const keys = m.volumeKeys.filter(k => k.time >= start && k.time <= end).map(k => ({ ...k, time: k.time - start }));
    if (start > 0 && !keys.some(k => k.time === 0)) keys.unshift({ time: 0, value: levelAt(m, start) });
    if (end < duration && !keys.some(k => k.time === end - start)) keys.push({ time: end - start, value: levelAt(m, end) });
    out.volumeKeys = keys;
  }
  for (const [key, level, delta] of [['fadeInMs', 'fadeStart', start], ['fadeOutMs', 'fadeEnd', duration - end]] as const) {
    const length = m[key];
    if (!length || !delta) continue;
    // A ramp that was cut runs on toward silence when its edge is pulled back
    // out. Once whole it keeps its length and follows the edge.
    const whole = length / (1 - (m[level] ?? 0)), kept = Math.min(whole, length - delta, 6000000);
    delete out[level];
    if (kept <= 0) { delete out[key]; continue; }
    out[key] = kept;
    const reached = 1 - kept / whole;
    if (reached > 1e-9) out[level] = reached;
  }
  return out;
}

export function stretchMix(m: AudioEnvelope, rate: number) {
  const ratio = (m.rate ?? 1) / rate;
  const out = { ...m, rate };
  if (m.fadeInMs) out.fadeInMs = Math.min(6000000, m.fadeInMs * ratio);
  if (m.fadeOutMs) out.fadeOutMs = Math.min(6000000, m.fadeOutMs * ratio);
  if (m.volumeKeys) out.volumeKeys = m.volumeKeys.map(k => ({ ...k, time: k.time * ratio }));
  return out;
}

// A split music clip retains the beat markers in each piece's source range.
// Other tracks and the chess animation never follow audio-only edits.
export function retimeBeats(e: Edits, before: Music, next: Music, primary: boolean) {
  if (!e.beats) return;
  const oldRate = before.rate || 1, rate = next.rate || 1;
  const linked = !primary || e.audioClips?.some(c => c.beatLinked);
  const trimmed = before.offsetMs !== next.offsetMs || before.durationMs !== next.durationMs;
  if (!trimmed && before.startMs === next.startMs && rate === oldRate) return;
  const beats: number[] = [];
  for (const time of e.beats) {
    if (linked && (time < before.startMs || time >= audioEnd(before))) { beats.push(time); continue; }
    const t = next.startMs + ((time - before.startMs) * oldRate + before.offsetMs - next.offsetMs) / rate;
    if (t >= 0 && t <= 120000000 && (!trimmed || t >= next.startMs && t < audioEnd(next))) beats.push(t);
  }
  e.beats = [...new Set(beats)].sort((a, b) => a - b);
}
