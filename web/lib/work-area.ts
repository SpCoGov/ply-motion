import type { WorkArea } from './types.ts';
import { MAX_TIMELINE_MS } from './annotations.ts';

export type WorkPoint = 'inMs' | 'outMs';

// Stored points are absolute project times. An unmarked edge follows the sequence.
export function workBounds(area: WorkArea | undefined, duration: number) {
  return { start: area?.inMs ?? 0, end: area?.outMs ?? duration };
}

export function markPoint(area: WorkArea | undefined, point: WorkPoint, time: number): WorkArea {
  if (point === 'inMs') {
    const inMs = Math.min(MAX_TIMELINE_MS - 1, Math.max(0, time));
    return area?.outMs !== undefined && area.outMs >= inMs + 1 ? { inMs, outMs: area.outMs } : { inMs };
  }
  const outMs = Math.min(MAX_TIMELINE_MS, Math.max(1, time));
  return area?.inMs !== undefined && outMs >= area.inMs + 1 ? { inMs: area.inMs, outMs } : { outMs };
}

// Video time begins at zero. Scene sampling and audio offsets stay on the project clock.
export function exportSpan(schedule: { duration: number; frames: number }, settings: { fps: number; speed: number }, area?: WorkArea) {
  const { start, end } = workBounds(area, schedule.duration * settings.speed);
  const duration = area ? (end - start) / settings.speed : schedule.duration;
  // The explicit out point is exclusive. Whole-sequence exports keep the original settled frame.
  const frames = area ? Math.max(1, Math.ceil(duration * settings.fps / 1000 - 1e-7)) : schedule.frames;
  return { start, end, duration, frames };
}
