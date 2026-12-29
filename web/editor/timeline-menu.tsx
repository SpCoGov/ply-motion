import { tr } from '../lib/i18n.ts';
import type { MouseEvent, ReactNode } from 'react';
import { selectKey, selectObject, selectBeat, selectTimelineItems } from '../app/selection.ts';
import { seekTime, playWorkArea } from '../app/transport.ts';
import { openAnnotations } from '../app/annotations.ts';
import { copyClips, deleteTimelineSelection, editProject } from '../app/edits.ts';
import { addBeat, changeWorkArea, setWorkPoint } from '../app/timeline-marks.ts';
import { undoEdit } from '../app/loaded-project.ts';
import { audioItems, audioLocked } from '../lib/audio-edit.ts';
import { copyable, editable, effectTrack, propertyTrack, removable, trackState } from '../lib/editing.ts';
import { motionTargetAt, writePropertyTracks, type PropertyTarget } from '../lib/object-properties.ts';
import type { Clip, Project, SceneObject } from '../lib/types.ts';
import { useEditor } from './store';
import { useShortcuts } from './shortcut-store';
import { Action, Divider, showContextMenu } from './ui/context-menu';
import { AnimationActions } from './animation-actions';

export function selectionActions(project: Project, ids: string[], beats: number[], music: string[] = []) {
  const wanted = new Set(ids);
  const selected = wanted.size ? project.clips.filter(c => wanted.has(c.id) && editable(c, project)) : [];
  return {
    canCopy: selected.some(c => copyable(c.effect)),
    canDelete: (beats.length > 0 && !trackState(project, 'beats').locked) || selected.some(c => removable(c.effect) || c.copied)
      || music.length > 0 && audioItems(project).some(c => music.includes(c.id) && !audioLocked(project, c.track)),
  };
}

export const seconds = (ms: number) => tr('unit.shortSeconds', { value: (ms / 1000).toFixed(3) });

export function showClipMenu(event: MouseEvent, clip: Clip & { at: number }, label: string, extra?: ReactNode) {
  const { project, selectedClipIds, selectedBeatTimes, fileBusy, editing } = useEditor.getState();
  if (fileBusy || editing) return;
  // Keep an existing multi-selection only if the user clicked a member of it.
  const included = selectedClipIds.includes(clip.id);
  const ids = included ? selectedClipIds : [clip.id], beats = included ? selectedBeatTimes : [];
  const withSelection = (run: () => void) => () => {
    selectTimelineItems(ids, beats, clip.id);
    run();
  };
  const { canCopy, canDelete } = selectionActions(project, ids, beats);
  const count = ids.length + beats.length;
  showContextMenu(event, label, <>
    <Action icon="first_page" label={tr('clip.locateStart')} run={withSelection(() => seekTime(clip.at))} />
    <Action icon="tune" label={tr('clip.properties')} run={withSelection(() => window.dispatchEvent(new Event('plymotion-inspector')))} />
    {clip.moveId && <Action icon="dashboard" label={tr('annotation.editBoard')} run={withSelection(() => openAnnotations(clip.moveId))} />}
    <Divider />
    {extra}
    <AnimationActions clip={clip} />
    <Action icon="content_copy" label={tr('clip.duplicate')} shortcut={useShortcuts.getState().bindings.duplicate[0]} disabled={!canCopy} run={withSelection(copyClips)} />
    <Action icon="delete" label={count > 1 ? tr('common.deleteSelected') : tr('clip.delete')} danger shortcut="Del" disabled={!canDelete} run={withSelection(deleteTimelineSelection)} />
  </>, count > 1 ? tr('common.selectionCount', { count }) : seconds(clip.at));
}

export function selectPropertyKey(object: SceneObject, property: string, time: number) {
  if (useEditor.getState().selectedObjectId !== object.id) selectObject(object.id);
  selectKey(property, time);
  seekTime(time);
}

export function propertyKeyActions(object: SceneObject, target: PropertyTarget | undefined, property: string, time: number) {
  const { project } = useEditor.getState();
  const axes = property === 'position' ? ['x', 'y'] : [property];
  const owner = target?.entries ? motionTargetAt(target, time) : target;
  const locked = axes.some(axis => trackState(project, propertyTrack(object.id, axis)).locked)
    || !!owner?.clip && trackState(project, effectTrack(object.id, owner.clip.effect)).locked;
  const remove = () => {
    const tracks = Object.fromEntries(axes.map(axis => [axis, object.tracks?.[axis]?.filter(k => k.time !== time) || []]));
    if (!locked && !editProject(edits => writePropertyTracks(edits, object, owner, tracks))) selectKey(property, null);
  };
  return { locked, remove };
}

export function showPropertyMenu(event: MouseEvent, object: SceneObject, property: string, label: string, time: number) {
  const { propertyTarget, fileBusy, editing } = useEditor.getState();
  if (fileBusy || editing) return;
  const target = propertyTarget?.object.id === object.id ? propertyTarget : undefined;
  const { locked, remove } = propertyKeyActions(object, target, property, time);
  showContextMenu(event, tr('keyframe.forLabel', { label }), <>
    <Action icon="timeline" label={tr('keyframe.locate')} run={() => selectPropertyKey(object, property, time)} />
    <Action icon="tune" label={tr('inspector.view')} run={() => {
      selectPropertyKey(object, property, time);
      window.dispatchEvent(new Event('plymotion-inspector'));
    }} />
    <Divider />
    <Action icon="delete" label={tr('keyframe.delete')} danger disabled={locked} run={remove} />
  </>, seconds(time));
}

export function showTimeMenu(event: MouseEvent, time: number, fit: () => void, scope: 'all' | 'move', toggleScope: () => void) {
  const keys = useShortcuts.getState().bindings;
  const { project, durationMs, canUndo, canRedo, fileBusy, editing } = useEditor.getState();
  if (fileBusy || editing) return;
  const exists = project.edits.beats?.some(t => Math.abs(t - time) < .0001);
  showContextMenu(event, tr('panel.timeline'), <>
    <Action icon="timeline" label={tr('timeline.movePlayhead')} disabled={time > durationMs} run={() => seekTime(time)} />
    <Action icon="add" label={tr('beat.addHere')} disabled={time > durationMs || exists || trackState(project, 'beats').locked} run={() => {
      if (!addBeat(time)) selectBeat(time);
    }} />
    <Action icon="swap_horiz" label={tr('timeline.fit')} shortcut={keys.fit[0]} run={fit} />
    <Action icon="view_quilt" label={scope === 'all' ? tr('timeline.currentMoveOnly') : tr('timeline.fullGame')} run={toggleScope} />
    <Divider />
    <Action icon="first_page" label={tr('range.markInHere')} shortcut={keys.markIn[0]} run={() => setWorkPoint('inMs', time)} />
    <Action icon="last_page" label={tr('range.markOutHere')} shortcut={keys.markOut[0]} run={() => setWorkPoint('outMs', time)} />
    <Action icon="play_arrow" label={tr('range.play')} shortcut={keys.playRange[0]} run={() => playWorkArea()} />
    <Action icon="restart_alt" label={tr('range.clear')} shortcut={keys.clearRange[0]} disabled={!project.edits.workArea} run={() => changeWorkArea()} />
    <Divider />
    <Action icon="undo" label={tr('common.undo')} shortcut={keys.undo[0]} disabled={!canUndo} run={() => undoEdit()} />
    <Action icon="redo" label={tr('common.redo')} shortcut={keys.redo[0]} disabled={!canRedo} run={() => undoEdit(true)} />
  </>, seconds(time));
}
