// Opening move annotations and overlays in the properties panel.
import { editedProject } from '../lib/editing.ts';
import { type AnnotationTarget, type OverlayRequest, state } from './state.ts';
import { editorSnapshot, notifyEditor } from './session.ts';
import { timelineClips, setClipSelection, resetSelection, decorateSelection, revealProperties, presentSelection } from './selection.ts';
import { stopPlaying, moveStop, seekTime, viewAnnotation } from './transport.ts';

export function openAnnotations(moveId?: string | null, target?: AnnotationTarget) {
  const index = moveId ? state.project.segments.findIndex(s => s.id === moveId) : Math.max(0, state.ply - 1);
  const segment = state.project.segments[index];
  if (!segment) return;
  const selected = editedProject(state.project).clips.find(c => c.id === state.selectedClipId && c.moveId === segment.id);
  if (target?.fromTrack) resetSelection();
  else if (!selected || state.selectedClipIds.length > 1) { resetSelection(); state.selectedObjectId = segment.objectId; }
  state.inspection = { kind: 'annotations' };
  state.annotationRequest = { moveId: segment.id, ...target };
  viewAnnotation(segment.id, target?.at ?? moveStop(index).local);
  revealProperties();
}

export function showAnnotations() {
  if (!state.project.segments.length) return;
  const move = state.inspection?.kind === 'moves' && state.selectedMoves.size === 1
    ? state.project.segments.find(s => state.selectedMoves.has(s.id))
    : state.project.segments[Math.max(0, editorSnapshot().annotationPly - 1)];
  if (!move) return;
  if (state.inspection?.kind === 'moves') return openAnnotations(move.id, { fromTrack: true });
  if (state.inspection?.kind !== 'annotations') {
    if (state.selectedClipIds.length !== 1 || !timelineClips(state.selectedClipIds).some(c => c.moveId === move.id)) resetSelection();
    state.annotationRequest = { moveId: move.id };
    state.inspection = { kind: 'annotations' };
  }
  presentSelection();
}

export function openOverlay(id: string, source: OverlayRequest['source'] = 'timeline', frameTime?: number) {
  const overlay = state.project.edits.overlays?.find(o => o.id === id);
  if (!overlay || state.fileBusy || state.editBase) return;
  // pause() normally advances to the current clock. Picking a playing preview
  // should stop on the image that was clicked, even across the window bridge.
  const clickedAt = source === 'preview' || source === 'transform' ? frameTime ?? (state.playing ? state.timeMs : undefined) : undefined;
  stopPlaying();
  state.selectedBeatTimes = [];
  setClipSelection([]);
  state.overlayRequest = { id, source };
  decorateSelection();
  // Only seek when opening a clip outside its interval. Selecting an item
  // in the rendered frame must keep that exact frame under the pointer.
  if (clickedAt !== undefined) seekTime(clickedAt);
  else if (source === 'timeline' && (state.timeMs < overlay.startMs || state.timeMs >= overlay.startMs + overlay.durationMs))
    seekTime(overlay.startMs + overlay.durationMs / 2);
  else notifyEditor();
  window.dispatchEvent(new Event('plymotion-inspector'));
}

export function clearOverlaySelection() {
  if (!state.overlayRequest || state.editBase) return;
  state.overlayRequest = null;
  notifyEditor();
}
