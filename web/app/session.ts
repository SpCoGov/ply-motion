// Undo history, autosave and the snapshot the panels read.
import type { Project } from '../lib/types.ts';
import { createAutosave } from '../editor/autosave.ts';
import { projectPlans } from '../lib/project.ts';
import { editedProject, createHistory } from '../lib/editing.ts';
import { objectProperties } from '../lib/object-properties.ts';
import { same } from '../lib/value.ts';
import { message } from './dom.ts';
import { state, rows, current } from './state.ts';

export const history = createHistory();
export const autosave = createAutosave(message);
export const hasChanges = () => !same(state.project, state.savedProject);
let mcpProject = state.project, mcpRevision = 0;

export function currentMcpRevision() {
  if (mcpProject !== state.project) { mcpProject = state.project; mcpRevision++; }
  return mcpRevision;
}

export const editorSnapshot = () => {
  const propertyTarget = objectProperties(state.project, state.selectedObjectId, state.selectedPropertySource, state.selectedClipId, state.timeMs, state.selectedKeyTime);
  // A badge can enter before its move or exit several moves later. Scrubbing
  // the selected animation must keep its controls on the authoring move.
  const clip = propertyTarget?.clip;
  const badgePly = !state.playing && clip && (clip.effect === 'nag' || clip.effect === 'nag-exit')
    ? state.project.segments.find(s => s.id === clip.moveId)?.ply : undefined;
  return {
    moves: state.game ? rows() : [], move: state.game ? current() : null,
    inspection: state.inspection, propertyTarget, annotationRequest: state.annotationRequest, overlayRequest: state.overlayRequest, annotationPly: badgePly ?? (state.navigation?.carried ? state.navigation.index + 1 : state.ply),
    ply: state.ply, flip: state.flip, chesscom: state.chesscom, game: state.game, project: state.project && editedProject(state.project),
    plan: state.project && state.ply ? projectPlans(state.project)[state.ply - 1] : null,
    timeMs: state.timeMs, durationMs: state.timeMap.duration, playing: !!state.playing, loopPlayback: state.loopPlayback, selectedObjectId: state.selectedObjectId, selectedClipId: state.selectedClipId, follow: state.follow,
    selectedMoves: state.selectedMoves, selectedClipIds: state.selectedClipIds, selectedBeatTimes: state.selectedBeatTimes, selectedProperty: state.selectedProperty, selectedKeyTime: state.selectedKeyTime,
    autoKey: state.autoKey, canUndo: history.canUndo, canRedo: history.canRedo, editing: !!state.editBase,
    dirty: state.dirty, projectName: state.projectName, projectPath: state.projectPath, fileBusy: state.fileBusy,
  };
};

const editorListeners = new Set<(snapshot: ReturnType<typeof editorSnapshot>) => void>();
export function subscribeEditor(listener: (snapshot: ReturnType<typeof editorSnapshot>) => void) { editorListeners.add(listener); return () => editorListeners.delete(listener); }

export function notifyEditor() {
  if (!state.editBase && !state.fileBusy) autosave.observe(state);
  currentMcpRevision();
  const snapshot = editorSnapshot();
  for (const listener of editorListeners) listener(snapshot);
}

export function updateProject(project: Project) { history.push(state.project, project); state.project = project; state.dirty = hasChanges(); notifyEditor(); }
