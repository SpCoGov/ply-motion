import { tr } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef } from 'react';
import { selectCamera, setFollow, selectBeat } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { beginEdit, editProject, scheduleDrag, finishEdit, deleteTimelineSelection } from '../app/edits.ts';
import type { Edits, Project } from '../lib/types.ts';
import { trackState } from '../lib/editing.ts';
import { CAMERA_DEFAULT, resolveCamera } from '../lib/camera-beats.ts';
import { useEditor } from './store';
import { ShakeClips, shakeRows, type ShakeViewport } from './shake-clips';
import { TrackRow } from './track-row';
import { Button } from './ui/button';
import { Action, showContextMenu } from './ui/context-menu';
import { seconds } from './timeline-menu';
import { KeyframeIcon } from './ui/keyframe-icon';

export const CAMERA_AXES = ['x', 'y', 'scale', 'rotation'] as const;

export function useCameraTimeline(project: Project) {
  return useMemo(() => {
    const { camera } = resolveCamera(project), keys = camera?.keys || [];
    const following = !!project.edits.camera?.follow?.enabled, locked = trackState(project, 'camera').locked;
    // Show both ends of a change, retaining the original index for edits to the full pose.
    const markers = keys.map((key, i) => {
      const before = keys[i - 1] ?? CAMERA_DEFAULT, after = keys[i + 1] ?? key;
      const axes = CAMERA_AXES.filter(axis => key[axis] !== before[axis] || key[axis] !== after[axis]);
      return { time: key.time, i, axes };
    }).filter(marker => !following || marker.axes.length > 0);
    // Explicitly recorded holds remain editable on the main track and via previous/next.
    return { keys, markers, shakes: camera?.shakes || [], following, locked, keyLocked: locked || following };
  }, [project]);
}

export function TimeMarker({ time, label, scale = 1, start, rangeEnd, selected, min = 0, max = 120000000, locked, change, remove, beat = false }:
  { time: number; label: string; scale?: number; start: number; rangeEnd?: number; selected?: boolean; min?: number; max?: number; locked: boolean; change: (edits: Edits, time: number) => void; remove: (edits: Edits) => void; beat?: boolean }) {
  const drag = useRef<{ x: number; time: number; value: number; playhead: number; scroll: number; scale: number; lane: HTMLElement } | null>(null);
  const end = (cancel = false) => { const d = drag.current; if (!d) return; drag.current = null; finishEdit(cancel); if (beat) selectBeat(cancel ? d.time : d.value); seekTime(cancel ? d.playhead : d.value); };
  useEffect(() => () => end(true), []);
  const deleteMarker = () => {
    if (beat) {
      if (!useEditor.getState().selectedBeatTimes.includes(time)) selectBeat(time);
      deleteTimelineSelection();
    } else editProject(remove);
  };
  const bounded = (value: number) => Math.max(min, Math.min(max, Math.round(value * 1000) / 1000));
  const icon = beat ? <svg aria-hidden="true" width="10" height="22" viewBox="0 0 10 22" fill="currentColor"><path d="M1 1h8L6 5v16H4V5z" /></svg>
    : <KeyframeIcon size={12} />;
  return <Button variant="plain" icon={icon} iconSize={14} className={`camera-marker${beat ? ' beat-marker' : ''}`} data-time={time} aria-pressed={selected || (beat && !!drag.current)}
    tabIndex={rangeEnd !== undefined && (time < start || time > rangeEnd) ? -1 : 0}
    style={{ left: rangeEnd === undefined ? (time - start) * scale : `${(time - start) / (rangeEnd - start) * 100}%` }}
    aria-label={tr('unit.msAt', { label, time: time.toFixed(1) })}
    aria-haspopup="menu" onContextMenu={event => {
      const { fileBusy, editing, selectedBeatTimes, selectedClipIds } = useEditor.getState();
      if (fileBusy || editing) return;
      const included = beat && selectedBeatTimes.includes(time);
      const count = included ? selectedBeatTimes.length + selectedClipIds.length : 1;
      showContextMenu(event, label, <>
        <Action icon="timeline" label={tr('timeline.movePlayhead')} run={() => { if (beat && !included) selectBeat(time); seekTime(time); }} />
        <Action icon="delete" label={count > 1 ? tr('common.deleteSelection', { count }) : tr('common.deleteItem', { label })}
          disabled={locked} danger shortcut="Del" run={deleteMarker} />
      </>, seconds(time));
    }}
    onPointerDown={e => {
      if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); e.currentTarget.focus();
      if (beat) { const additive = e.shiftKey || e.ctrlKey || e.metaKey; selectBeat(time, additive); if (additive) { seekTime(time); return; } }
      if (!beat && rangeEnd === undefined) selectCamera();
      if (locked) { seekTime(time); return; }
      const lane = (rangeEnd === undefined ? e.currentTarget.closest('.timeline-scroll') : e.currentTarget.parentElement) as HTMLElement;
      const playhead = useEditor.getState().timeMs;
      beginEdit(); setFollow(false); drag.current = { x: e.clientX, time, value: time, playhead, scroll: lane.scrollLeft, scale: rangeEnd === undefined ? scale : lane.clientWidth / (rangeEnd - start), lane }; e.currentTarget.setPointerCapture(e.pointerId); seekTime(time);
    }}
    onPointerMove={e => {
      const d = drag.current; if (!d) return;
      if (!useEditor.getState().editing) { end(true); return; }
      const value = bounded(d.time + (e.clientX - d.x + d.lane.scrollLeft - d.scroll) / d.scale);
      scheduleDrag(() => { if (!editProject(edits => change(edits, value), true)) { d.value = value; seekTime(value); } });
    }}
    onPointerUp={() => end()} onPointerCancel={() => end(true)} onLostPointerCapture={() => end(true)}
    onClick={e => { if (e.detail === 0) { if (beat) selectBeat(time, e.shiftKey || e.ctrlKey || e.metaKey); else if (rangeEnd === undefined) selectCamera(); seekTime(time); } }}
    onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(true); }
      if (['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault(); e.stopPropagation(); if (locked) return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          deleteMarker();
        } else { const value = bounded(time + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1)); if (!editProject(edits => change(edits, value))) { if (beat) selectBeat(value); seekTime(value); } }
      }
    }} />;
}

export function CameraTracks({ start, scale, left, right, selectedBeats, hold, duration }: ShakeViewport & { selectedBeats: number[] }) {
  const project = useEditor(s => s.project), { beats = [] } = project.edits;
  const { keys, markers, shakes, following, locked, keyLocked } = useCameraTimeline(project);
  const inspection = useEditor(s => s.inspection);
  const layout = useMemo(() => shakeRows(shakes), [shakes]);
  const visible = (time: number) => time >= left && time <= right;
  return <>
    <TrackRow track="camera" label={tr('panel.camera')} rows={layout.rows + 1} header={
      <Button icon="timeline" size="sm" className="track-label" variant="ghost" aria-pressed={inspection?.kind === 'camera'}
        onClick={selectCamera}>{tr('panel.camera')}</Button>}>
      <div className="track-lane camera-lane">
      <ShakeClips {...{ layout, start, scale, left, right, locked, hold, duration }} />
      <div className="camera-keys" style={{ height: 100 / (layout.rows + 1) + '%' }}>
      {markers.map(({ time, i }) => visible(time) && <TimeMarker key={`${following}:${i}`} time={time} label={tr('camera.keys')} start={start} scale={scale} locked={keyLocked}
        min={i ? keys[i - 1].time + .001 : 0} max={keys[i + 1] ? keys[i + 1].time - .001 : 120000000}
        change={(e, time) => { e.camera!.keys[i].time = time; }} remove={e => { e.camera!.keys.splice(i, 1); }} />)}
      </div></div></TrackRow>
    <TrackRow track="beats" label={tr('beat.name')} header={tr('beat.track', { count: beats.length })}><div className="track-lane">
      {!trackState(project, 'beats').hidden && beats.map((time, i) => visible(time) && <TimeMarker key={i} time={time} label={tr('beat.name')} beat selected={selectedBeats.includes(time)} start={start} scale={scale} locked={trackState(project, 'beats').locked}
        min={i ? beats[i - 1] + .001 : 0} max={beats[i + 1] ? beats[i + 1] - .001 : 120000000}
        change={(e, value) => { e.beats![i] = value; }} remove={e => { e.beats!.splice(i, 1); }} />)}
    </div></TrackRow>
  </>;
}
