import { tr, localizedTable } from './i18n.ts';
import { clipTrack, editedProject, propertyTrack, trackState } from './editing.ts';
import { nagKey, overlayKey } from './layers.ts';
import { timeMap } from './playback.ts';
import type { AnnotationSpan, Edits, Project } from './types.ts';

export const rippleScopes = localizedTable(() => ({ track: tr('ripple.current'), linked: tr('ripple.linked'), sequence: tr('ripple.entire') } as const));
export type RippleScope = keyof typeof rippleScopes;

// A move is indivisible. Recover unused time before later moves without
// removing a ply or pushing two moves of the same piece through each other.
function closeMoveGap(p: Project, e: Edits, from: number, until: number, locked: Set<string>) {
  const project = editedProject(p);
  const { ranges } = timeMap(project.segments);
  const first = ranges.findIndex(r => r.start >= until);
  if (first < 0 || trackState(p, 'segments').locked) return;
  const tail = new Set(project.segments.slice(first).map(s => s.id));
  if (project.clips.some(c => c.moveId && tail.has(c.moveId) && trackState(p, clipTrack(p, c)).locked) ||
      Array.from(locked).some(key => tail.has(key.split('/')[0]))) return;
  const previousEnd = ranges.slice(0, first).reduce((t, r) => Math.max(t, r.end), 0);
  const shift = Math.min(until - from, ranges[first].start - previousEnd);
  if (shift <= 1e-7) return;
  const id = project.segments[first].id;
  const pause = e.movePauses?.[id] || 0;
  const extra = Math.min(pause, shift);
  if (extra && e.movePauses) {
    if (pause === extra) delete e.movePauses[id]; else e.movePauses[id] = pause - extra;
    if (!Object.keys(e.movePauses).length) delete e.movePauses;
  }
  if (e.beatStarts && shift > extra) {
    for (const move of tail) e.beatStarts[move] -= shift - extra;
  }
  return { first, shift };
}

export function closeSequenceGap(p: Project, e: Edits, from: number, until: number) {
  const locked = new Set(e.visualLayers?.filter(r => r.locked).flatMap(r => r.keys));
  const next = (time: number) => time >= until ? from + (time - until) : time;
  const moveSpan = (span?: AnnotationSpan) => {
    if (span?.mode === 'time' && span.timelineStartMs !== undefined) span.timelineStartMs = next(span.timelineStartMs);
  };
  if (!trackState(p, 'annotations').locked) {
    for (const o of e.overlays || []) if (!o.locked && !locked.has(overlayKey(o.id))) o.startMs = next(o.startMs);
    for (const [id, annotation] of Object.entries(e.annotations || {})) {
      if (!locked.has(nagKey(id))) moveSpan(annotation.nagSpan);
      for (const mark of annotation.marks || []) if (!locked.has(id + '/' + mark.id)) moveSpan(mark.span);
    }
  }
  function keys(list: { time: number }[]) {
    let previous = -1;
    for (const key of list) {
      key.time = next(key.time);
      if (key.time <= previous) throw new Error(tr('ripple.deleteOverlap'));
      previous = key.time;
    }
  }
  if (e.camera && !trackState(p, 'camera').locked) {
    keys(e.camera.keys);
    for (const s of e.camera.shakes) s.startMs = next(s.startMs);
  }
  for (const [id, object] of Object.entries(e.objects)) {
    for (const [axis, points] of Object.entries(object.tracks || {}))
      if (!trackState(p, propertyTrack(id, axis)).locked) keys(points);
  }
  if (e.workArea) {
    const area = e.workArea;
    if (area.inMs !== undefined) area.inMs = next(area.inMs);
    if (area.outMs !== undefined) area.outMs = Math.max((area.inMs ?? 0) + 1, next(area.outMs));
  }
  return closeMoveGap(p, e, from, until, locked);
}
