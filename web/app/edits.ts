// Every change of the project goes through these commands.
import { tr } from '../lib/i18n.ts';
import { audioItems, audioLocked, removeAudio } from '../lib/audio-edit.ts';
import type { Edits } from '../lib/types.ts';
import { projectTimeMap, regenerateProject } from '../lib/project.ts';
import { annotationTrack } from '../lib/annotation-track.ts';
import { editedProject, applyEdit, editable, removable, copyable, properties, sampleTrack, trackState, clipTrack } from '../lib/editing.ts';
import { same } from '../lib/value.ts';
import { message } from './dom.ts';
import { state } from './state.ts';
import { history, hasChanges, notifyEditor, updateProject } from './session.ts';
import { timelineClips, setClipSelection, selectTimelineItems } from './selection.ts';
import { playback, stopPlaying, configurePlayback, viewAnnotation } from './transport.ts';
import { displayedNags, manualNags, renderNagSource, renderMoves } from './move-list.ts';

export function beginEdit() { if (!state.editBase) { stopPlaying(); state.editBase = state.project; notifyEditor(); } }
// Each drag computes an absolute change relative to editBase. Only the last
// pointer position in a frame is needed. Save and pointer-up must flush it.
let pendingDrag: { frame: number; apply: () => void } | undefined;

export function scheduleDrag(apply: () => void) {
  if (!state.editBase) return;
  if (pendingDrag) pendingDrag.apply = apply;
  else pendingDrag = { apply, frame: requestAnimationFrame(() => flushDrag()) };
}

export function flushDrag(cancel = false) {
  const update = pendingDrag;
  if (!update) return;
  pendingDrag = undefined;
  cancelAnimationFrame(update.frame);
  if (!cancel && state.editBase) update.apply();
}

export function finishEdit(cancel = false) {
  flushDrag(cancel);
  if (!state.editBase) return;
  const before = state.editBase; state.editBase = null;
  if (cancel || same(before.edits, state.project.edits)) state.project = before;
  else history.push(before, state.project);
  state.dirty = hasChanges();
  if (cancel) rebuildPreview();
  else notifyEditor();
}

export function rebuildPreview() {
  if (state.inspection && 'ids' in state.inspection) {
    const { kind, ids } = state.inspection, e = state.project.edits;
    const valid = new Set(kind === 'shakes' ? e.camera?.shakes.map(s => s.id) :
      kind === 'music' ? [...(e.music ? ['main'] : []), ...e.audioClips?.map(c => 'media:' + c.id) || []] :
      kind === 'layers' ? annotationTrack(state.project, projectTimeMap(state.project)).bars.map(b => b.key) : state.project.objects.map(o => o.id));
    const remaining = ids.filter(id => valid.has(id));
    if (ids.length !== remaining.length) state.inspection = remaining.length ? { kind, ids: remaining } : kind === 'shakes' ? { kind: 'camera' } : null;
  }
  if (state.overlayRequest && !state.project.edits.overlays?.some(o => o.id === state.overlayRequest?.id)) state.overlayRequest = null;
  if (!same(displayedNags, manualNags())) { renderMoves(); renderNagSource(); }
  const beats = new Set(state.project.edits.beats);
  state.selectedBeatTimes = state.selectedBeatTimes.filter(time => beats.has(time));
  if (state.selectedClipIds.length) {
    const remaining = timelineClips(state.selectedClipIds);
    if (remaining.length !== state.selectedClipIds.length) setClipSelection(remaining);
  }
  const time = state.timeMs;
  configurePlayback();
  // A removed path or undo can shorten the move being edited.
  if (state.navigation?.local !== undefined && state.plans[state.navigation.index]) viewAnnotation(state.project.segments[state.navigation.index].id, state.navigation.local);
  else playback.seek(time);
}

export function editProject(change: (edits: Edits) => void, fromStart = false) {
  const own = !state.editBase; if (own) beginEdit();
  const source = fromStart ? state.editBase : state.project;
  try {
    state.project = applyEdit(source!, change);
    state.dirty = true;
    rebuildPreview();
    if (own) finishEdit();
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); if (own) finishEdit(true); message(error.message); return error.message; }
}

export function regenerateAnimation(moveId?: string) {
  finishEdit(); stopPlaying();
  try {
    const project = regenerateProject(state.project, { moveId });
    updateProject(project); rebuildPreview();
    const pending = project.edits.pending?.length || 0;
    message(pending ? tr('animation.regeneratedPending', { count: pending }) : tr('animation.regenerated'));
  } catch (error) { message(error instanceof Error ? error.message : String(error)); }
}

function removeCopies(edits: Edits, ids: Set<string>) {
  if (!ids.size) return;
  edits.copies = edits.copies.filter(copy => !ids.has(copy.id));
  for (const id of ids) {
    delete edits.clips[id];
    if (edits.audio) delete edits.audio[id];
  }
  if (edits.audio && !Object.keys(edits.audio).length) delete edits.audio;
}

export function clearDirectorOverride(kind: 'clips' | 'objects' | 'segments' | 'copies' | 'pending', id: string) {
  editProject(edits => {
    if (kind === 'pending') {
      delete edits.clips[id];
      removeCopies(edits, new Set(edits.copies.filter(c => c.sourceId === id).map(c => c.id)));
    } else if (kind === 'copies') {
      removeCopies(edits, new Set([id]));
    } else delete edits[kind][id];
    if (kind === 'clips' && edits.audio) delete edits.audio[id];
    if (edits.pending) {
      edits.pending = edits.pending.filter(c => edits.clips[c.id] || edits.copies.some(copy => copy.sourceId === c.id));
      if (!edits.pending.length) delete edits.pending;
    }
  });
}

export function editVisual(target: string | string[], property: string, value: number) {
  const p = properties[property]; if (!p || !Number.isFinite(value)) return;
  value = Math.max(p.min, Math.min(p.max, value));
  const position = ['x', 'y'].includes(property), selection = position ? 'position' : property;
  const selected = state.selectedProperty === property || state.selectedProperty === selection;
  const ids = Array.isArray(target) ? target : [target];
  editProject(edits => {
    for (const id of ids) {
      const o = edits.objects[id] ||= { visual: {}, tracks: {} };
      if (selected && state.selectedKeyTime !== null || state.autoKey || ids.length > 1 && o.tracks?.[property]?.length) {
        const time = !state.autoKey && selected && state.selectedKeyTime !== null ? state.selectedKeyTime : state.timeMs;
        if (position) for (const axis of ['x', 'y']) {
          const frames = (o.tracks ||= {})[axis] ||= [];
          if (!frames.some(k => Math.abs(k.time - time) < .0001)) frames.push({ time, value: sampleTrack(frames, time, o.visual?.[axis] ?? editedProject(state.project).objects.find(object => object.id === id)!.visual[axis]), easing: 'linear' });
          frames.sort((a, b) => a.time - b.time);
        }
        const frames = (o.tracks ||= {})[property] ||= [], existing = frames.find(k => Math.abs(k.time - time) < .0001);
        if (existing) existing.value = value; else frames.push({ time, value, easing: 'linear' });
        frames.sort((a, b) => a.time - b.time);
        if (ids.length === 1) { state.selectedProperty = selection; state.selectedKeyTime = time; }
      } else (o.visual ||= {})[property] = value;
    }
  });
}

export function deleteTimelineSelection() {
  if (state.inspection?.kind === 'shakes') {
    if (trackState(state.project, 'camera').locked) return;
    const ids = new Set(state.inspection.ids);
    return editProject(e => { if (e.camera) e.camera.shakes = e.camera.shakes.filter(s => !ids.has(s.id)); });
  }
  const clips = timelineClips(state.selectedClipIds).filter(c =>
    !trackState(state.project, clipTrack(state.project, c)).locked && (removable(c.effect) || c.copied));
  const beats = new Set(trackState(state.project, 'beats').locked ? [] : state.selectedBeatTimes);
  const musicIds = state.inspection?.kind === 'music' ? state.inspection.ids : [];
  const music = musicIds.length ? audioItems(state.project).filter(c => musicIds.includes(c.id) && !audioLocked(state.project, c.track)) : [];
  if (!clips.length && !beats.size && !music.length) return;
  return editProject(edits => {
    for (const c of music) removeAudio(edits, c, [], false, state.project);
    removeCopies(edits, new Set(clips.filter(c => c.copied).map(c => c.id)));
    for (const clip of clips) if (!clip.copied) edits.clips[clip.id] = { ...edits.clips[clip.id], hidden: true };
    if (beats.size) edits.beats = (edits.beats || []).filter(time => !beats.has(time));
  });
}

export function copyClips() {
  const sources = timelineClips(state.selectedClipIds).filter(c => editable(c, state.project) && copyable(c.effect));
  if (!sources.length) return;
  const ids: string[] = [];
  let preferred: string | null = null;
  const error = editProject(edits => {
    for (const clip of sources) {
      const id = `copy:${crypto.randomUUID()}`;
      ids.push(id);
      if (clip.id === state.selectedClipId) preferred = id;
      edits.copies.push({ id, sourceId: clip.sourceId || clip.id, startMs: clip.startMs + clip.durationMs, durationMs: clip.durationMs });
      if (edits.audio?.[clip.id]) edits.audio[id] = { ...edits.audio[clip.id] };
      if (clip.easing) edits.clips[id] = { easing: clip.easing };
      if (clip.motions) edits.clips[id] = { ...edits.clips[id], motions: structuredClone(clip.motions) };
    }
  });
  if (!error) selectTimelineItems(ids, [], preferred ?? ids[0]);
}
