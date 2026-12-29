import { tr } from '../lib/i18n.ts';
import { AudioLevelField } from './audio-controls';
import { useEffect, useState } from 'react';
import { selectPropertySource } from '../app/selection.ts';
import { finishEdit, editProject, clearDirectorOverride } from '../app/edits.ts';
import { properties, editable, trackState, effectTrack, clipTrack, propertyTrack } from '../lib/editing.ts';
import type { IDockviewPanelProps } from 'dockview-react';
import { useEditor, type SceneObject } from './store';
import { objectName, effectNames as names } from '../lib/chess-labels.ts';
import { TransformTracks } from './transform-tracks';
import { NumberField } from './ui/number-field';
import { ClipTiming } from './clip-timing';
import type { PropertyTarget } from '../lib/object-properties.ts';
import { MOVE_PRESETS, movePreset, motionPreset, type MovePreset } from '../lib/move-presets.ts';
import { NagEffects } from './nag-effects';
import { Button } from './ui/button';
import { CameraPanel } from './camera-panel';
import { AnnotationPanel } from './annotation-panel';
import { MoveProperties } from './move-properties';
import { AudioProperties, ProjectProperties, PropertyGroup, SharedClips, SharedLayers, SharedObjects, ShakeProperties } from './selection-properties';
import { BoardProperties } from './creation-panel';
import { OverlayInspector } from './overlay-inspector';

export function Inspector(props: IDockviewPanelProps) {
  const { api } = props;
  const selected = useEditor(s => s.inspection), clipIds = useEditor(s => s.selectedClipIds), beats = useEditor(s => s.selectedBeatTimes);
  const project = useEditor(s => s.project)!, id = useEditor(s => s.selectedObjectId), selectedClip = useEditor(s => s.selectedClipId);
  const target = useEditor(s => s.propertyTarget), request = useEditor(s => s.overlayRequest);
  if (selected?.kind === 'camera') return <CameraPanel {...props} />;
  if (selected?.kind === 'annotations' && project.segments.length) return <AnnotationPanel {...props} />;
  if (selected?.kind === 'moves') return <MoveProperties />;
  if (selected?.kind === 'shakes') return <ShakeProperties items={project.edits.camera!.shakes.filter(s => selected.ids.includes(s.id))} />;
  if (selected?.kind === 'objects') return <SharedObjects objects={project.objects.filter(o => selected.ids.includes(o.id))} />;
  if (selected?.kind === 'layers') return <SharedLayers ids={selected.ids} />;
  if (beats.length) return <PropertyGroup title={clipIds.length ? tr('properties.common') : tr('beat.name')} count={beats.length + clipIds.length}>
    {clipIds.length ? <p className="muted">{tr('properties.noCommon')}</p> : <div className="selection-summary">
      {beats.map(time => tr('unit.shortSeconds', { value: (time / 1000).toFixed(3) })).join(' · ')}
    </div>}
  </PropertyGroup>;
  if (clipIds.length > 1 || selected?.kind === 'music') {
    const clips = project.clips.filter(c => clipIds.includes(c.id));
    if (clips.every(c => c.effect === 'sound'))
      return <AudioProperties ids={selected?.kind === 'music' ? [...clipIds, ...selected.ids] : clipIds} />;
    if (selected?.kind === 'music') return <PropertyGroup title={tr('properties.common')} count={clipIds.length + selected.ids.length}>
      <p className="muted">{tr('properties.noCommon')}</p>
    </PropertyGroup>;
    return <SharedClips clips={clips} />;
  }
  const overlay = request && project.edits.overlays?.find(o => o.id === request.id);
  if (overlay) return <OverlayInspector api={api} key={overlay.id} overlay={overlay} request={request} />;
  const object = target?.object || project.objects.find(o => o.id === id), clip = target?.clip || project.clips.find(c => c.id === selectedClip);
  if (!object) return <ProjectProperties />;
  return <div className="panel-body inspector" data-object-id={object.id} aria-label={tr('inspector.object', { name: objectName(object) })}>
    <h3>{objectName(object)}</h3>
    {object.kind === 'board' && <BoardProperties />}
    {object.kind !== 'audio' && <ObjectProperties api={api} key={target?.key || id} object={object} target={target || undefined} />}
    {clip && <fieldset className="clip-properties" aria-label={tr('inspector.clip', { name: names[clip.effect] })} disabled={trackState(project, clipTrack(project, clip)).locked}>
      <p className="muted">{clip.copied ? tr('inspector.userCopy') : project.edits.clips[clip.id]?.animationSource
        ? tr('motion.applied') : project.edits.clips[clip.id] || project.edits.audio?.[clip.id] ? tr('inspector.overridden') : tr('inspector.generated')}</p>
      <Button icon="restart_alt" size="sm" disabled={(!project.edits.clips[clip.id] && !project.edits.audio?.[clip.id]) || Object.keys(properties).some(p => trackState(project, propertyTrack(clip.objectId, p)).locked)} onClick={() => clearDirectorOverride('clips', clip.id)}>{tr('inspector.resetClip')}</Button>
      <ClipTiming clip={clip} />
      {editable(clip) && clip.effect === 'sound' && <AudioLevelField mix={project.edits.audio?.[clip.id]} start={clip.startMs} duration={clip.durationMs} id={clip.id} />}
      {editable(clip) && clip.effect === 'sound' && <AudioProperties ids={[clip.id]} singleSound />}
      {editable(clip) && clip.effect === 'sound' && (['offsetMs', 'fadeInMs', 'fadeOutMs'] as const).map(key => {
        const label = { offsetMs: tr('audio.sourceStart'), fadeInMs: tr('audio.sfxFadeIn'), fadeOutMs: tr('audio.sfxFadeOut') }[key];
        return <label key={key}>{label}<NumberField label={label} value={project.edits.audio?.[clip.id]?.[key] ?? 0} min={0} max={60000} step={10} change={value => editProject(e => {
          const mix = ((e.audio ||= {})[clip.id] ||= {});
          mix[key] = value;
          if (key === 'fadeInMs') delete mix.fadeStart;
          if (key === 'fadeOutMs') delete mix.fadeEnd;
        })} /></label>;
      })}
    </fieldset>}
    {object.kind === 'piece' && clip?.moveId && <SegmentTiming />}
  </div>;
}

function ObjectProperties({ api, object, target }: { api: IDockviewPanelProps['api']; object: SceneObject; target?: PropertyTarget }) {
  const project = useEditor(s => s.project!);
  const locked = useEditor(s => trackState(s.project!, target?.clip ? effectTrack(object.id, target.clip.effect) : object.id).locked);
  const resetLocked = useEditor(s => Object.keys(properties).some(axis => trackState(s.project!, propertyTrack(object.id, axis)).locked) || !!target?.entries?.some(e => trackState(s.project!, effectTrack(object.id, e.clip.effect)).locked));
  const moveEntries = target?.motion && target.clip?.effect === 'move' ? target.entries || [target] : [];
  const presets = moveEntries.map(entry => motionPreset(project.edits.clips[entry.clip!.id]?.motions?.[entry.motion!.id], entry.clip!.params.piece!));
  const preset = new Set(presets).size === 1 ? presets[0] : 'mixed';
  const nagPhase = target?.clip?.effect === 'nag' || target?.clip?.effect === 'nag-exit';
  return <>{target && target.actions.length > 0 && <div className="clip-properties property-source">
      <label>{tr('inspector.animation')}<select aria-label={tr('inspector.animation')} value={target.entries ? 'moves' : target.clip?.id || 'object'} onChange={e => selectPropertySource(e.target.value === 'object' || e.target.value === 'moves' ? e.target.value : { clipId: e.target.value })}>
        <option value="object">{tr('inspector.transform')}</option>{object.kind === 'piece' && target.actions.some(c => c.effect === 'move') && <option value="moves">{tr('inspector.allMoves')}</option>}{target.actions.map(c => <option key={c.id} value={c.id}>{tr('inspector.moveEffect', { ply: c.moveId?.split(':')[1], effect: names[c.effect], copy: c.copied ? tr('common.copyNote') : '' })}</option>)}</select></label>
      {target.parts.length > 1 && <label>{tr('inspector.part')}<select aria-label={tr('inspector.part')} value={target.motion!.id} onChange={e => selectPropertySource({ clipId: target.clip!.id, motionId: e.target.value })}>{target.parts.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>}
      {moveEntries.length > 0 && <label>{tr('inspector.movePreset')}<select aria-label={tr('inspector.movePreset')} title={target.entries ? tr('inspector.applyToPiece') : tr('inspector.applyToMove')} value={preset} disabled={locked || resetLocked} onChange={event => {
        const value = event.target.value; finishEdit();
        editProject(edits => {
          for (const entry of moveEntries) {
            if (value === 'default') delete edits.clips[entry.clip!.id]?.motions?.[entry.motion!.id];
            else {
              const clip = edits.clips[entry.clip!.id] ||= {};
              (clip.motions ||= {})[entry.motion!.id] = movePreset(value as MovePreset, entry.clip!.params.piece!);
            }
          }
        });
      }}><option value="default">{tr('inspector.tilt')}</option>
        {preset === 'custom' && <option value="custom" disabled>{tr('common.custom')}</option>}{preset === 'mixed' && <option value="mixed" disabled>{tr('inspector.mixedPresets')}</option>}
        {Object.entries(MOVE_PRESETS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
      {nagPhase && <NagEffects current={target.clip!} parts={target.parts} />}
      {target.motion && !moveEntries.length && (!nagPhase || !target.motion.id.startsWith('badge:')) && <Button icon="restart_alt" size="sm" disabled={locked || resetLocked} onClick={() => editProject(e => { delete e.clips[target.clip!.id]?.motions?.[target.motion!.id]; })}>{tr('inspector.resetMotion')}</Button>}
    </div>}<TransformTracks api={api} object={object} target={target} locked={locked} /></>;
}

function SegmentTiming() {
  const project = useEditor(s => s.project)!, ply = useEditor(s => s.ply), clipId = useEditor(s => s.selectedClipId);
  const target = useEditor(s => s.propertyTarget);
  const clip = target?.clip || project.clips.find(c => c.id === clipId), segment = clip ? project.segments.find(s => s.id === clip.moveId) : project.segments[Math.max(0, ply - 1)];
  const [duration, setDuration] = useState('');
  useEffect(() => { setDuration(String(segment?.durationMs || 0)); }, [segment]);
  if (!segment) return null;
  const locked = trackState(project, 'segments').locked || trackState(project, segment.objectId).locked;
  const scaleLocked = project.clips.filter(c => c.moveId === segment.id).some(c => trackState(project, effectTrack(c.objectId, c.effect)).locked);
  const apply = (scale: boolean) => {
    const target = Number(duration); if (!Number.isFinite(target) || target < 1 || target > 60000) return;
    editProject(edits => {
      if (scale) for (const c of project.clips.filter(c => c.moveId === segment.id && !c.spanControlled)) {
        edits.clips[c.id] = { ...edits.clips[c.id], startMs: c.startMs * target / segment.durationMs, ...(c.durationMs ? { durationMs: Math.max(1, c.durationMs * target / segment.durationMs) } : {}) };
      }
      edits.segments[segment.id] = { durationMs: target };
    });
  };
  return <fieldset className="clip-properties" aria-label={tr('inspector.segmentTiming', { ply: segment.ply })} disabled={locked}><label>{tr('inspector.targetDuration')}<NumberField label={tr('inspector.segmentDuration')} value={Number(duration)} min={1} max={60000} change={value => setDuration(String(value))} cancel={value => setDuration(String(value))} /></label>
    <div className="property-actions"><Button icon="last_page" size="sm" onClick={() => apply(false)}>{tr('inspector.adjustTail')}</Button><Button icon="swap_horiz" size="sm" disabled={scaleLocked} onClick={() => apply(true)}>{tr('inspector.scaleSegment')}</Button></div></fieldset>;
}
