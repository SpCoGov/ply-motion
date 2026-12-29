import { tr } from './i18n.ts';
import { MAX_TIMELINE_MS } from './annotations.ts';
import { editedProject, clipTrack, trackState } from './editing.ts';
import { timeMap, type TimeMap } from './playback.ts';
import type { AnnotationSpan, Edits, Project } from './types.ts';

// Aligned moves may already overlap. Zero removes the wait, without
// cutting into a previous move or losing its original overlap.
export function pauseBefore(project: Project, map: TimeMap, index: number) {
  const gap = map.ranges[index].start - (map.ranges[index - 1]?.end ?? 0);
  return Math.max(gap > 1e-7 ? gap : 0, project.edits.movePauses?.[project.segments[index].id] ?? 0);
}

// Build once at pointer-down. Every update is applied to a fresh copy of
// that same project's edits, so changing direction never compounds a delta.
export function prepareRipple(source: Project, index: number) {
  const project = editedProject(source), segment = project.segments[index];
  if (!segment) throw new Error(tr('chess.moveNotFound'));
  const map = timeMap(project.segments), start = map.ranges[index].start;
  const pause = pauseBefore(project, map, index);
  const nativeGap = Math.max(0, pause - (project.edits.movePauses?.[segment.id] ?? 0));
  const land = project.clips.find(c => c.moveId === segment.id && c.effect === 'land')!.startMs;
  const tail = project.segments.slice(index);
  const sounds = project.clips.filter(c => {
    if (c.effect !== 'sound' || project.edits.trackStates?.[project.edits.audio?.[c.id]?.trackId ?? 'audio:sfx']?.sync === false) return false;
    // An earlier move can land exactly at the cut. Keep its cue with its owner.
    // Independent audio and pasted clips instead belong to their timeline position.
    const ply = /^sound:(\d+)$/.exec(c.id);
    return ply ? Number(ply[1]) >= segment.ply : c.startMs >= start;
  });
  const tailIds = new Set(tail.map(s => s.id));
  const locked = trackState(project, 'segments').locked ? tr('track.unlockSegment')
    : sounds.some(sound => trackState(project, clipTrack(project, sound)).locked) ? tr('audio.unlockEffects')
    : project.edits.visualLayers?.some(row => row.locked && row.keys.some(key => tailIds.has(key.split('/')[0]))) ? tr('layer.unlockAnnotation') : '';
  function apply(edits: Edits, next: number) {
    if (!Number.isFinite(next) || next < 0 || next > MAX_TIMELINE_MS) throw new Error(tr('ripple.pauseRange'));
    const delta = next - pause;
    if (Math.abs(delta) < 1e-7) return;
    if (locked) throw new Error(locked);
    const shift = (at: number, duration = 0) => {
      const t = at + delta;
      if (t < -1e-7 || t + duration > MAX_TIMELINE_MS) throw new Error(tr('ripple.clipRange'));
      return Math.max(0, t);
    };
    const span = (s?: AnnotationSpan) => {
      if (s?.mode === 'time' && s.timelineStartMs !== undefined) s.timelineStartMs = shift(s.timelineStartMs, s.durationMs);
    };
    const extra = next - nativeGap;
    if (extra > 1e-7) (edits.movePauses ??= {})[segment.id] = extra;
    else if (edits.movePauses) {
      delete edits.movePauses[segment.id];
      if (!Object.keys(edits.movePauses).length) delete edits.movePauses;
    }
    for (const { id } of tail) {
      // Only consuming a pre-existing beat gap changes the underlying anchors.
      if (extra < -1e-7 && edits.beatStarts) edits.beatStarts[id] += extra;
      const a = edits.annotations?.[id];
      span(a?.nagSpan);
      for (const mark of a?.marks ?? []) span(mark.span);
    }
    const copies = new Map(edits.copies.map(c => [c.id, c]));
    for (const sound of sounds) {
      const id = sound.id, patch = edits.clips[id], copy = copies.get(id);
      const at = shift(sound.startMs, sound.durationMs);
      if (patch?.startMs !== undefined) patch.startMs = at;
      if (copy) copy.startMs = shift(copy.startMs, copy.durationMs);
      else if (edits.beatSync?.[id] !== undefined) edits.beatSync[id] = shift(edits.beatSync[id]);
      else if (patch?.startMs === undefined && (edits.beatStarts || !/^sound:\d+$/.test(id))) (edits.beatSync ??= {})[id] = at;
      // Unmodified generated cues follow their move in applyEdit.
    }
    for (const o of edits.overlays ?? []) if (o.startMs >= start) o.startMs = shift(o.startMs, o.durationMs);
    for (const shake of edits.camera?.shakes ?? []) if (shake.startMs >= start) shake.startMs = shift(shake.startMs, shake.durationMs);
    const keys = (list: { time: number }[]) => {
      let last = -1;
      for (const k of list) {
        if (k.time >= start) k.time = shift(k.time);
        if (k.time <= last) throw new Error(tr('ripple.overlap'));
        last = k.time;
      }
    };
    keys(edits.camera?.keys ?? []);
    for (const o of Object.values(edits.objects)) for (const list of Object.values(o.tracks ?? {})) keys(list);
  }
  return { index, start, pause, land, locked, apply };
}
