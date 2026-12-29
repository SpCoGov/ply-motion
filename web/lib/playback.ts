import { tr } from './i18n.ts';
export type TimeMap = ReturnType<typeof timeMap>;
export type { SoundCue } from './types.ts';
// Milliseconds are never rounded per segment. Preview and export share this map.
/** @param {{ durationMs?: number, duration?: number }[]} segments */
export function timeMap(segments: (({ durationMs: number; duration?: number } | { duration: number; durationMs?: number }) & { startMs?: number; overlayEndMs?: number })[], speed = 1, endTimeMs = 0) {
  let duration = 0, cursor = 0;
  const ranges = segments.map((segment, index) => {
    const start = segment.startMs === undefined ? cursor : segment.startMs / speed;
    cursor = start + (segment.durationMs ?? segment.duration!) / speed;
    // Persistent annotations may extend the tail without pushing the next move.
    duration = Math.max(duration, cursor, start + (segment.overlayEndMs ?? 0) / speed);
    return { index, start, end: cursor };
  });
  return { ranges, duration: Math.max(duration, endTimeMs / speed) };
}

export function locateTime(map: TimeMap, time: number) {
  if (!Number.isFinite(time)) throw new Error(tr('time.notFinite'));
  time = Math.max(0, Math.min(map.duration, time));
  let low = 0, high = map.ranges.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (map.ranges[mid].start <= time) low = mid; else high = mid - 1;
  }
  const range = map.ranges[low];
  return { time, index: range ? low : -1, local: range ? time - range.start : 0 };
}

export const frameTime = (frame: number, fps: number) => frame * 1000 / fps;
// Export includes the settled end position even when it falls between frame boundaries.
export function previewFrameTime(time: number, fps: number, duration: number) {
  if (time >= duration - 1e-7) return duration;
  return frameTime(Math.max(0, Math.floor(time * fps / 1000 + 1e-7)), fps);
}
// During playback the screen refreshes independently of the export frame rate.
// Stopped previews and frame stepping still show an exact output frame.
export function livePreviewTime(time: number, playing: boolean, fps: number, duration: number) {
  return playing ? Math.max(0, Math.min(time, duration)) : previewFrameTime(time, fps, duration);
}
export const snapTime = (time: number, fps: number) => frameTime(Math.round(time * fps / 1000), fps);
// Compare the unrounded pointer time with both edges before falling back to
// the frame grid. Beat markers can fall between two video frames.
export function snapToBoundary(time: number, fps: number, scale: number, boundaries: readonly number[], length = 0) {
  let target = snapTime(time, fps), distance = 5 / scale;
  for (const offset of length ? [0, length] : [0]) for (const boundary of boundaries) {
    const delta = Math.abs(time + offset - boundary);
    if (delta < distance) { distance = delta; target = boundary - offset; }
  }
  return target;
}
export function adjacentFrame(time: number, direction: number, fps: number) {
  const frame = time * fps / 1000;
  return frameTime(direction > 0 ? Math.floor(frame + 1e-7) + 1 : Math.ceil(frame - 1e-7) - 1, fps);
}

// Prepare sound on play and each loop. Seeking and frame stepping only sample the picture.
export function createPlayback({ duration, sample, onStart = (_time: number, _end: number, _speed: number, _anchor: number) => {}, onState = (_playing: boolean) => {},
  now = () => performance.now(), requestFrame = requestAnimationFrame, cancelFrame = cancelAnimationFrame }: { duration: number; sample: (time: number) => void; onStart?: (time: number, end: number, speed: number, anchor: number) => void; onState?: (playing: boolean) => void; now?: () => number; requestFrame?: (callback: FrameRequestCallback) => number; cancelFrame?: (id: number) => void }) {
  let time = 0, speed = 1, playing = false, frame = 0, anchor = 0, origin = 0, end = duration;
  let onEnd: (() => void) | undefined;
  let loopFrom: (() => number | undefined) | undefined;
  const at = (timestamp: number) => Math.min(end, origin + Math.max(0, timestamp - anchor) * speed);
  const advance = (timestamp: number) => {
    time = at(timestamp);
    sample(time);
  };
  const tick = () => {
    if (!playing) return;
    // RAF only requests a repaint; its timestamp may use a different clock origin.
    const timestamp = now();
    const from = at(timestamp) >= end ? loopFrom?.() : undefined;
    if (from !== undefined && from >= 0 && from < end) {
      // Carry overshoot through the wrap so the loop doesn't drift by one repaint each time.
      origin = from + (origin + (timestamp - anchor) * speed - end) % (end - from);
      anchor = timestamp;
      onStart(origin, end, speed, anchor);
    }
    advance(timestamp);
    if (time >= end) { playing = false; onState(false); onEnd?.(); }
    else if (playing) frame = requestFrame(tick);
  };
  return {
    get time() { return time; }, get playing() { return playing; },
    get currentTime() { return playing ? at(now()) : time; },
    seek(value: number) {
      if (!Number.isFinite(value)) return;
      this.pause(); time = Math.max(0, Math.min(duration, value)); sample(time);
    },
    play(until = duration, completed?: () => void, loop?: () => number | undefined) {
      if (playing || time >= duration) return;
      onEnd = completed; loopFrom = loop;
      end = Math.max(time, Math.min(duration, until)); origin = time; anchor = now();
      playing = true; onStart(time, end, speed, anchor); onState(true); frame = requestFrame(tick);
    },
    pause() { cancelFrame(frame); if (playing) { const timestamp = now(); playing = false; onState(false); advance(timestamp); } },
    setSpeed(value: number) {
      if (!Number.isFinite(value) || value <= 0) return;
      if (playing) advance(now());
      speed = value; origin = time; anchor = now();
      if (playing) onStart(time, end, speed, anchor);
    },
  };
}
