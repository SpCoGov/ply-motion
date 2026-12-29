import { useMemo, type ComponentProps, type ReactNode } from 'react';
import { getCurrentProject } from '../app/state.ts';
import { selectCamera } from '../app/selection.ts';
import { showAnnotations } from '../app/annotations.ts';
import { deleteTimelineSelection, editProject, editVisual } from '../app/edits.ts';
import { openVideoExport } from '../app/video-export.ts';
import { tr } from '../lib/i18n';
import { audioItems, audioLocked, changeAudioRate, writeAudio, type AudioItem } from '../lib/audio-edit';
import { levelAt, setVolumeKey } from '../lib/audio-envelope';
import { clipTimeLimit, clipTrack, editable, properties, propertyTrack, sampleTrack, trackState } from '../lib/editing';
import { overlayAxes, overlayLimits, editOverlayValues, sampleOverlay } from '../lib/overlay-motion';
import { annotationTrack, setAnnotationRange } from '../lib/annotation-track';
import { projectTimeMap } from '../lib/project';
import { editAnnotations, MAX_SPAN_MS, MAX_TIMELINE_MS } from '../lib/annotations';
import { formattedRanges, formatText } from '../lib/text-format';
import { FontPicker } from './font-picker';
import { ColorField } from './ui/color-field';
import type { CameraShake, Clip, SceneObject, Overlay, TextFormat } from '../lib/types';
import { useEditor } from './store';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';

export function PropertyGroup({ title, count, disabled, children }: {
  title: string; count?: number; disabled?: boolean; children?: ReactNode;
}) {
  return <div className="panel-body inspector selection-properties" aria-label={title}>
    <h3>{title}{count && count > 1 ? <small>{tr('properties.selected', { count })}</small> : null}</h3>
    <fieldset disabled={disabled} className="clip-properties">{children}</fieldset>
  </div>;
}

export function SharedField({ values, unit, ...props }: Omit<ComponentProps<typeof NumberField>, 'value'> & { values: number[]; unit?: string }) {
  return <label><span>{props.label}</span><span className="shared-value"><NumberField {...props} value={values[0]}
    mixed={values.some(n => Math.abs(n - values[0]) > .000001)} />{unit && <small>{unit}</small>}</span></label>;
}

export function ProjectProperties() {
  const project = useEditor(s => s.project), duration = useEditor(s => s.durationMs), name = useEditor(s => s.projectName);
  return <PropertyGroup title={name}>
    <div className="selection-summary">{tr('camera.outputSize', { width: project.output.width, height: project.output.height, fps: project.output.fps })}</div>
    <div className="selection-summary">{tr('timing.duration')} · {tr('unit.shortSeconds', { value: (duration / 1000).toFixed(3) })}</div>
    <div className="property-actions"><Button icon="settings" size="sm" variant="ghost" onClick={openVideoExport}>{tr('video.outputSettings')}</Button>
      <Button icon="timeline" size="sm" variant="ghost" onClick={selectCamera}>{tr('panel.camera')}</Button>
      <Button icon="dashboard" size="sm" variant="ghost" disabled={!project.segments.length} onClick={showAnnotations}>{tr('panel.annotations')}</Button></div>
  </PropertyGroup>;
}

export function ShakeProperties({ items }: { items: CameraShake[] }) {
  const locked = useEditor(s => trackState(s.project, 'camera').locked);
  const update = (key: 'startMs' | 'durationMs' | 'strength' | 'frequencyHz', value: number) => {
    const ids = new Set(items.map(s => s.id));
    editProject(e => { for (const clip of e.camera!.shakes) if (ids.has(clip.id)) clip[key] = value; });
  };
  return <PropertyGroup title={tr('camera.shake')} count={items.length}>
    <fieldset className="clip-properties" disabled={locked}>
      <SharedField label={tr('timing.start')} values={items.map(s => s.startMs / 1000)} min={0} max={Math.min(...items.map(s => 120000 - s.durationMs / 1000))}
        step={.001} dragStep={.025} unit={tr('unit.seconds')} change={v => update('startMs', v * 1000)} />
      <SharedField label={tr('camera.shakeDuration')} values={items.map(s => s.durationMs / 1000)} min={.001} max={Math.min(10, ...items.map(s => 120000 - s.startMs / 1000))}
        step={.001} dragStep={.025} unit={tr('unit.seconds')} change={v => update('durationMs', v * 1000)} />
      <SharedField label={tr('camera.shakeStrength')} values={items.map(s => s.strength)} min={0} max={.5} step={.01}
        unit={tr('unit.square')} change={v => update('strength', v)} />
      <SharedField label={tr('properties.frequency')} values={items.map(s => s.frequencyHz ?? 12)} min={1} max={60} step={.5}
        unit="Hz" change={v => update('frequencyHz', v)} />
    </fieldset>
    <div className="property-actions">
      <Button size="sm" icon="timeline" variant="ghost" onClick={selectCamera}>{tr('panel.camera')}</Button>
      <Button size="sm" icon="delete" variant="ghost" disabled={locked} onClick={deleteTimelineSelection}>{tr('common.delete')}</Button>
    </div>
  </PropertyGroup>;
}

export function SharedClips({ clips }: { clips: Clip[] }) {
  const project = useEditor(s => s.project);
  const hasTiming = clips.every(c => editable(c));
  const local = clips.every(c => !!c.moveId === !!clips[0].moveId);
  const locked = clips.some(c => trackState(project, clipTrack(project, c)).locked);
  const easing = clips.map(c => Array.isArray(c.easing) ? 'bezier' : c.easing || 'default');
  const mixed = easing.some(value => value !== easing[0]);
  return <PropertyGroup title={tr('properties.common')} count={clips.length} disabled={locked}>
    {!hasTiming ? <p className="muted">{tr('properties.noCommon')}</p> : <>
      {local && <SharedField label={tr('timing.startMs')} values={clips.map(c => c.startMs)} min={0}
        max={Math.min(...clips.map(c => clipTimeLimit(c) - c.durationMs))} change={value => editProject(e => {
          for (const c of clips) (e.clips[c.id] ||= {}).startMs = value;
        })} />}
      <SharedField label={tr('timing.durationMs')} values={clips.map(c => c.durationMs)} min={1}
        max={Math.min(60000, ...clips.map(c => clipTimeLimit(c) - c.startMs))} change={value => editProject(e => {
          for (const c of clips) (e.clips[c.id] ||= {}).durationMs = value;
        })} />
      {clips.every(c => c.effect !== 'sound') && <label>{tr('clip.easing')}<select value={mixed ? '' : easing[0]}
        onChange={event => editProject(e => {
          const value = event.target.value;
          for (const c of clips) {
            const patch = e.clips[c.id] ||= {};
            if (value === 'default') delete patch.easing;
            else patch.easing = value === 'bezier' ? [.25, .1, .25, 1] : value === 'hold' ? 'hold' : 'linear';
          }
        })}>
        {mixed && <option disabled value="">—</option>}
        <option value="default">{tr('easing.original')}</option><option value="linear">{tr('easing.linear')}</option>
        <option value="hold">{tr('easing.hold')}</option><option value="bezier">{tr('easing.bezier')}</option>
      </select></label>}
    </>}
  </PropertyGroup>;
}

export function SharedObjects({ objects }: { objects: SceneObject[] }) {
  const project = useEditor(s => s.project), time = useEditor(s => s.timeMs);
  return <PropertyGroup title={tr('inspector.transform')} count={objects.length}>
    {Object.entries(properties).map(([axis, p]) =>
      <SharedField key={axis} label={p.label} min={p.min} max={p.max} step={p.step} unit={p.unit}
        disabled={objects.some(o => trackState(project, propertyTrack(o.id, axis)).locked)}
        values={objects.map(o => sampleTrack(o.tracks?.[axis] || [], time, o.visual[axis] ?? p.value))}
        change={value => editVisual(objects.map(o => o.id), axis, value)} />)}
  </PropertyGroup>;
}

function SharedText({ layers, update }: { layers: Overlay[]; update: (fn: (layer: Overlay) => void) => void }) {
  const styles = layers.flatMap(o => formattedRanges(o).map(r => r.style));
  const first = styles[0];
  const mixed = (key: keyof TextFormat) => styles.some(s => s[key] !== first[key]);
  const apply = (patch: Partial<TextFormat>) => update(o => formatText(o, { start: 0, end: o.text.length }, patch));
  return <>
    <FontPicker value={mixed('fontFamily') ? '' : first.fontFamily} mixed={mixed('fontFamily')} change={fontFamily => apply({ fontFamily })} />
    <SharedField label={tr('text.fontSize')} values={styles.map(s => s.fontSize)} min={1} max={300} change={fontSize => apply({ fontSize })} />
    <label>{tr('text.color')}{mixed('color') && <span>—</span>}
      <ColorField label={tr('text.color')} value={first.color} change={color => apply({ color })} /></label>
    <SharedField label={tr('text.strokeWidth')} values={styles.map(s => s.strokeWidth)} min={0} max={50} step={.25} change={strokeWidth => apply({ strokeWidth })} />
    <SharedField label={tr('text.letterSpacing')} values={styles.map(s => s.letterSpacing)} min={-50} max={200} step={.25} change={letterSpacing => apply({ letterSpacing })} />
    <SharedField label={tr('text.lineHeight')} values={layers.map(o => o.lineHeight ?? 1.2)} min={.5} max={5} step={.05}
      change={value => update(o => { o.lineHeight = value; })} />
  </>;
}

export function SharedLayers({ ids }: { ids: string[] }) {
  const project = useEditor(s => s.project), time = useEditor(s => s.timeMs), auto = useEditor(s => s.autoKey);
  const bars = useMemo(() => annotationTrack(project, projectTimeMap(project)).bars.filter(b => ids.includes(b.key)), [project, ids]);
  const layers = bars.flatMap(b => b.kind === 'overlay' ? [b.overlay] : []);
  const values = layers.map(o => sampleOverlay(o, time));
  const layerIds = new Set(layers.map(o => o.id));
  const update = (change: (layer: Overlay) => void) => editProject(e => {
    for (const layer of e.overlays!) if (layerIds.has(layer.id)) change(layer);
  });
  const nags = bars.filter(b => b.kind === 'nag');
  if (!bars.length) return null;
  const lengths = bars.map(b => b.end - b.start);
  return <PropertyGroup title={tr('properties.common')} count={bars.length} disabled={bars.some(b => b.locked)}>
    {lengths.every(t => t <= MAX_SPAN_MS) && <SharedField label={tr('timing.start')} values={bars.map(b => b.start / 1000)}
      min={0} max={(MAX_TIMELINE_MS - Math.max(...lengths)) / 1000} unit={tr('unit.seconds')} step={.001} dragStep={.025}
      change={v => editProject(e => { for (const b of bars) setAnnotationRange(e, b, { start: v * 1000, end: v * 1000 + (b.end - b.start) }); })} />}
    <SharedField label={tr('timing.duration')} values={lengths.map(n => n / 1000)} unit={tr('unit.seconds')}
      min={.001} max={Math.min(MAX_SPAN_MS, ...bars.map(b => MAX_TIMELINE_MS - b.start)) / 1000} step={.001} dragStep={.025}
      change={v => editProject(e => { for (const b of bars) setAnnotationRange(e, b, { start: b.start, end: b.start + v * 1000 }); })} />
    {nags.length === bars.length && <SharedField label={tr('nag.size')} unit="%" values={nags.map(b => (project.edits.annotations?.[b.moveId]?.nagSize ?? 1) * 100)}
      min={10} max={400} disabled={trackState(project, 'board').locked}
      change={v => editProject(e => {
        for (const b of nags) editAnnotations(e, b.moveId, a => {
          if (v === 100) delete a.nagSize; else a.nagSize = v / 100;
        });
      })} />}
    {layers.length === bars.length && <>
      {layers.every(o => o.kind === 'text') && <SharedText layers={layers} update={update} />}
      <SharedField label={tr('overlay.width')} values={layers.map(o => o.width)} min={1} max={3000}
        change={v => update(o => { o.width = v; })} />
      {(['fadeInMs', 'fadeOutMs'] as const).map(key => <SharedField key={key} label={key === 'fadeInMs' ? tr('audio.fadeIn') : tr('audio.fadeOut')}
        values={layers.map(o => o[key] / 1000)} unit={tr('unit.seconds')} min={0} max={600} step={.001} dragStep={.025}
        change={v => update(o => { o[key] = v * 1000; })} />)}
      {overlayAxes.map(axis => <SharedField key={axis} label={properties[axis].label} values={values.map(o => o[axis] ?? 1)}
      min={overlayLimits[axis][0]} max={overlayLimits[axis][1]} step={properties[axis].step}
      change={v => update(layer => editOverlayValues(layer, { [axis]: v }, time, auto))} />)}
    </>}
  </PropertyGroup>;
}

export function AudioProperties({ ids, singleSound = false }: { ids: string[]; singleSound?: boolean }) {
  const project = useEditor(s => s.project), at = useEditor(s => s.timeMs);
  const all = useMemo(() => audioItems(getCurrentProject()), [project]);
  const items = all.filter(item => ids.includes(item.id));
  if (!items.length) return null;
  const update = (next: (item: AudioItem) => AudioItem) => editProject(e => {
    for (const item of items) writeAudio(e, next(item), item);
  });
  const local = (c: AudioItem) => Math.min(c.durationMs, Math.max(0, at - c.startMs));
  const fields = <>
    {!singleSound && <SharedField label={tr('timing.startFor', { label: tr('clip.name') })} unit={tr('unit.ms')} values={items.map(c => c.startMs)}
      min={0} max={120000000 - Math.max(...items.map(c => c.durationMs))}
      change={startMs => update(c => ({ ...c, startMs }))} />}
    {!singleSound && <SharedField label={tr('audio.volume')} values={items.map(c => levelAt(c.mix, local(c)))} min={0} max={1} step={.05}
      change={volume => update(c => {
        const mix = structuredClone(c.mix);
        if (mix.volumeKeys?.length) setVolumeKey(mix, { time: local(c), value: volume });
        else mix.volume = volume;
        return { ...c, mix };
      })} />}
    <SharedField label={tr('audio.gainDb')} values={items.map(c => c.mix.gainDb ?? 0)} min={-60} max={36} step={.5}
      change={gainDb => update(c => ({ ...c, mix: { ...c.mix, gainDb } }))} />
    <SharedField label={tr('audio.speedPercent')} values={items.map(c => (c.mix.rate ?? 1) * 100)} min={10} max={800}
      change={v => update(c => changeAudioRate(c, v / 100))} />
    <label>{tr('audio.keepPitch')}<input type="checkbox" checked={items.every(c => c.mix.preservePitch !== false)}
      ref={el => { if (el) el.indeterminate = items.some(c => c.mix.preservePitch === false) && items.some(c => c.mix.preservePitch !== false); }}
      onChange={event => update(c => ({ ...c, mix: { ...c.mix, preservePitch: event.target.checked } }))} /></label>
    {!singleSound && (['fadeInMs', 'fadeOutMs'] as const).map(key => <SharedField key={key}
      label={key === 'fadeInMs' ? tr('audio.fadeIn') : tr('audio.fadeOut')} unit={tr('unit.seconds')}
      values={items.map(c => (c.mix[key] ?? 0) / 1000)} min={0} max={Math.min(...items.map(c => c.durationMs / 1000))} step={.001} dragStep={.025}
      change={v => update(c => {
        const mix = { ...c.mix, [key]: v * 1000 };
        delete mix[key === 'fadeInMs' ? 'fadeStart' : 'fadeEnd'];
        return { ...c, mix };
      })} />)}
  </>;
  if (singleSound) return fields;
  return <PropertyGroup title={items.length > 1 ? tr('properties.common') : items[0].name} count={items.length}
    disabled={items.some(c => audioLocked(project, c.track))}>{fields}</PropertyGroup>;
}
