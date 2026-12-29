// What is selected on the board, in the move list and on the timeline.
import { tr } from '../lib/i18n.ts';
import type { Clip } from '../lib/types.ts';
import { editedProject } from '../lib/editing.ts';
import { objectProperties, type PropertySource } from '../lib/object-properties.ts';
import { $ } from './dom.ts';
import { state } from './state.ts';
import { notifyEditor } from './session.ts';

export function timelineClips(ids: string[]) {
  const wanted = new Set(ids);
  return editedProject(state.project).clips.filter(c => wanted.has(c.id) && !c.hidden);
}

export function setClipSelection(clips: Clip[], preferred = state.selectedClipId) {
  state.inspection = null;
  state.annotationRequest = null;
  if (state.selectedMoves.size) {
    state.selectedMoves = new Set();
    for (const button of $('moves').querySelectorAll('.move-button[aria-pressed=true]')) button.setAttribute('aria-pressed', 'false');
  }
  state.overlayRequest = null;
  const active = clips.find(c => c.id === preferred) || clips.at(-1);
  state.selectedClipIds = clips.map(c => c.id); state.selectedClipId = active?.id || null;
  state.selectedObjectId = active?.objectId || null;
  state.selectedProperty = null; state.selectedKeyTime = null; state.selectedPropertySource = active ? { clipId: active.id } : null;
}

export function resetSelection() {
  state.selectedBeatTimes = [];
  setClipSelection([]);
}

export const boardItems = '[data-object-id],[data-motion-object-id],[data-nag-ply]';

export function decorateSelection() {
  for (const el of $('board').querySelectorAll<HTMLElement>(boardItems)) {
    const id = el.dataset.motionObjectId || el.dataset.objectId;
    const selected = String(state.inspection?.kind === 'objects' ? !!id && state.inspection.ids.includes(id) : id === state.selectedObjectId), tab = el.style.visibility === 'hidden' ? -1 : 0;
    if (el.dataset.selected !== selected) el.dataset.selected = selected;
    if (el.style.pointerEvents !== 'auto') el.style.pointerEvents = 'auto';
    if (el.tabIndex !== tab) el.tabIndex = tab;
    if (el.getAttribute('role') !== 'button') el.setAttribute('role', 'button');
    const label = el.dataset.nagPly ? tr('annotation.editMoveNag', { ply: el.dataset.nagPly }) : tr('board.selectPiece', { id });
    if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
  }
}

export function revealProperties() { window.dispatchEvent(new Event('plymotion-inspector')); }

export function presentSelection() {
  decorateSelection();
  notifyEditor();
  revealProperties();
}

function toggleId(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id];
}

export function refreshMoveSelection() {
  for (const button of $('moves').querySelectorAll<HTMLButtonElement>('.move-button')) {
    const segment = state.project.segments[Number(button.dataset.ply)-1];
    button.setAttribute('aria-pressed', String(!!segment && state.selectedMoves.has(segment.id)));
  }
  notifyEditor();
}

export function selectMoveRange(index: number, event: Pick<MouseEvent,'ctrlKey'|'metaKey'|'shiftKey'>) {
  const moves = state.project.segments;
  if (!moves[index] || state.fileBusy || state.editBase) return;
  const additive = event.ctrlKey || event.metaKey;
  const next = additive ? new Set(state.selectedMoves) : new Set<string>();
  if (event.shiftKey) {
    const from = state.moveAnchor ?? Math.max(0,state.ply-1);
    for (let i=Math.min(from,index); i<=Math.max(from,index); i++) next.add(moves[i].id);
    state.moveAnchor = from;
  } else {
    const id = moves[index].id;
    if (!additive || !next.delete(id)) next.add(id);
    state.moveAnchor = index;
  }
  resetSelection();
  state.selectedMoves = next;
  if (next.size) state.inspection = { kind: 'moves' };
  if (next.size === 1) state.selectedObjectId = moves.find(m => next.has(m.id))!.objectId;
  decorateSelection();
  refreshMoveSelection();
  revealProperties();
}

export function selectCamera() {
  resetSelection();
  state.inspection = { kind: 'camera' };
  presentSelection();
}

export function selectShake(id: string, additive = false) {
  const ids = additive && state.inspection?.kind === 'shakes' ? toggleId(state.inspection.ids, id) : [id];
  resetSelection();
  state.inspection = ids.length ? { kind: 'shakes', ids } : null;
  presentSelection();
}

export function selectAudioItem(id: string, sound: boolean, additive: boolean) {
  const music = additive && state.inspection?.kind === 'music' ? state.inspection.ids : [];
  const clips = additive ? state.selectedClipIds : [];
  const ids = sound ? music : toggleId(music, id);
  state.selectedBeatTimes = [];
  setClipSelection(timelineClips(sound ? toggleId(clips, id) : clips), id);
  if (ids.length) state.inspection = { kind: 'music', ids };
  presentSelection();
}

export function selectVisualLayers(ids: string[]) {
  resetSelection();
  if (ids.length) state.inspection = { kind: 'layers', ids };
  presentSelection();
}

export function selectObject(id: string, clipId: string | null = null, additive = false) {
  if (clipId) {
    const ids = additive ? state.selectedClipIds : [];
    const removing = ids.includes(clipId);
    selectTimelineItems(removing ? ids.filter(key => key !== clipId) : [...ids, clipId],
      additive ? state.selectedBeatTimes : [], removing ? state.selectedClipId : clipId);
    return;
  }
  const current = state.inspection?.kind === 'objects' ? state.inspection.ids : state.selectedObjectId ? [state.selectedObjectId] : [];
  const ids = state.project.objects.some(o => o.id === id) ? additive ? toggleId(current, id) : [id] : [];
  resetSelection();
  if (ids.length > 1) state.inspection = { kind: 'objects', ids };
  state.selectedObjectId = ids.at(-1) ?? null;
  presentSelection();
}

export function selectTimelineItems(ids: string[], beatTimes: number[] = [], preferred = state.selectedClipId) {
  const beats = new Set(beatTimes); state.selectedBeatTimes = (state.project.edits.beats || []).filter(time => beats.has(time));
  setClipSelection(timelineClips(ids), preferred);
  decorateSelection(); notifyEditor();
  if (ids.length || beatTimes.length) revealProperties();
}

export function selectBeat(time: number, additive = false) {
  const beats = additive ? state.selectedBeatTimes.includes(time) ? state.selectedBeatTimes.filter(t => t !== time) : [...state.selectedBeatTimes, time] : [time];
  selectTimelineItems(additive ? state.selectedClipIds : [], beats);
}

export function selectPropertySource(source: PropertySource) {
  state.selectedBeatTimes = [];
  state.selectedPropertySource = source; state.selectedProperty = null; state.selectedKeyTime = null;
  if (source && typeof source === 'object') {
    const clip = timelineClips([source.clipId])[0];
    if (clip) {
      state.selectedObjectId = clip.objectId;
      state.selectedClipId = clip.id; state.selectedClipIds = [clip.id];
      decorateSelection();
    }
  }
  notifyEditor();
}

export function selectKey(property: string, time: number | null) {
  state.selectedBeatTimes = [];
  state.selectedProperty = ['x', 'y'].includes(property) ? 'position' : property; state.selectedKeyTime = time;
  if (state.selectedPropertySource === 'moves' && time !== null) {
    const target = objectProperties(state.project, state.selectedObjectId, 'moves', null, time, time);
    if (target?.clip) { state.selectedClipId = target.clip.id; state.selectedClipIds = [target.clip.id]; }
  }
  notifyEditor();
}

export function setAutoKey(value: boolean) { state.autoKey = value; state.selectedKeyTime = null; notifyEditor(); }
export function setFollow(value: boolean) { state.follow = value; notifyEditor(); }
