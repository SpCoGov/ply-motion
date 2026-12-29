import { tr } from '../lib/i18n.ts';
import { useLayoutEffect, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { selectPropertySource } from '../app/selection.ts';
import { viewAnnotation } from '../app/transport.ts';
import { editProject, finishEdit } from '../app/edits.ts';
import { effectTrack, properties, propertyTrack, trackState } from '../lib/editing.ts';
import { layerOrder, nagKey } from '../lib/layers.ts';
import { nagImage } from '../lib/glyphs.ts';
import { displayNag, nagInfo } from '../lib/nags.ts';
import {
  NAG_PRESETS, NAG_PARTICLES, NAG_PARTICLE_PREFIX, nagPreset, nagPresetId, nagParticles, nagParticleId,
  type NagPhase, type NagParticle,
} from '../lib/nag-presets.ts';
import type { Clip, Motion, MotionEdit } from '../lib/types.ts';
import { ClipTiming } from './clip-timing';
import { useEditor } from './store';
import { TransformTracks } from './transform-tracks';
import { Button } from './ui/button';

type PanelApi = IDockviewPanelProps['api'];
type Props = { current: Clip; parts?: Motion[]; api?: PanelApi };

// scrollIntoView also moves Dockview's overflow-hidden workspace. Only the
// annotation panel should move when jumping between the palette and effects.
export function revealNagSection(element: HTMLElement | null | undefined, align: 'start' | 'center' | 'fit') {
  const panel = element?.closest<HTMLElement>('.annotation-panel');
  if (!element || !panel) return;
  const rect = element.getBoundingClientRect(), viewport = panel.getBoundingClientRect();
  const start = rect.top - viewport.top - 12, end = rect.bottom - viewport.bottom + 12;
  if (align === 'fit') panel.scrollTop += Math.max(0, Math.min(start, end));
  else {
    panel.scrollTop += align === 'center' ? (start + end) / 2 : start;
    element.focus({ preventScroll: true });
  }
}

function updateMotions(clip: Clip, change: (motions: Record<string, MotionEdit>) => void) {
  finishEdit();
  return editProject(edits => {
    const patch = edits.clips[clip.id] ||= {};
    const motions = patch.motions ||= {};
    change(motions);
    if (!Object.keys(motions).length) delete patch.motions;
    if (!Object.keys(patch).length) delete edits.clips[clip.id];
  });
}

// The palette and clip inspector edit the same pair of animation clips. A copied effect has its own motion overrides.
export function NagEffects({ current, parts, api }: Props) {
  const project = useEditor(s => s.project);
  const editingClip = useEditor(s => s.propertyTarget?.clip?.id);
  const [expanded, setExpanded] = useState<string | null>(null);
  const segment = project.segments.find(s => s.id === current.moveId);
  if (!segment) return null;
  const id = 'badge:' + segment.snapshot.pieces[0].to;
  const badge = !parts || parts.some(part => part.id === id) ? id : parts.find(part => part.id.startsWith('badge:'))?.id;
  if (!badge) return null;
  const clips = current.copied ? [current] : (['nag', 'nag-exit'] as const).flatMap(effect => {
    const clip = project.clips.find(c => c.moveId === segment.id && c.effect === effect && !c.copied);
    return clip && clip.durationMs > 0 && !(clip.spanControlled && clip.hidden) ? [clip] : [];
  });
  if (!clips.length) return null;
  const cls = displayNag(segment.snapshot.cls);
  const rowLocked = !!layerOrder(project).get(nagKey(segment.id))?.row?.locked;
  const axesLocked = Object.keys(properties).some(axis => trackState(project, propertyTrack(current.objectId, axis)).locked);
  return <div className="nag-effects" role="group" aria-label={tr('nag.animation')} tabIndex={-1}>
    {api && <div className="nag-effects-heading">
      <h3>{tr('nag.markerAnimation')}{current.copied && tr('common.copySuffix')}</h3>
      {cls && <Button icon={<img alt="" src={nagImage(cls)} />} size="sm" variant="ghost" aria-label={tr('nag.changeIcon')}
        onClick={event => {
          const tile = event.currentTarget.closest('.annotation-panel')?.querySelector<HTMLButtonElement>('.nag-main [aria-pressed=true]');
          revealNagSection(tile, 'center');
        }}>{segment.snapshot.pieces[0].to} · {nagInfo(cls).label}</Button>}
    </div>}
    {clips.map(clip => {
      const phase = clip.effect as NagPhase, enter = phase === 'nag', name = enter ? tr('nag.enter') : tr('nag.exit');
      const label = tr('nag.named', { name });
      const motions = project.edits.clips[clip.id]?.motions || {};
      const preset = nagPresetId(phase, motions[badge]), particle = nagParticleId(motions);
      const locked = rowLocked || trackState(project, effectTrack(clip.objectId, phase)).locked;
      const open = expanded === clip.id && editingClip === clip.id;
      const locate = () => viewAnnotation(segment.id, clip.startMs + clip.durationMs / 2);
      const change = (update: (parts: Record<string, MotionEdit>) => void) => {
        if (!updateMotions(clip, update) && api) locate();
      };
      const toggle = () => {
        if (open) { setExpanded(null); return; }
        selectPropertySource({ clipId: clip.id, motionId: badge });
        setExpanded(clip.id);
        locate();
      };
      return <div key={clip.id} className="nag-phase">
        <div className="nag-phase-controls">
          <label>{tr('nag.effect', { name })}<select aria-label={tr('nag.preset', { label })} value={preset} disabled={locked || axesLocked} onChange={event => {
            const value = event.target.value;
            change(parts => {
              if (value === 'default') delete parts[badge];
              else parts[badge] = nagPreset(phase, value);
            });
          }}>
            <option value="default">{enter ? tr('nag.defaultEnter') : tr('nag.defaultExit')}</option>
            {preset === 'custom' && <option value="custom" disabled>{tr('common.custom')}</option>}
            {Object.entries(NAG_PRESETS[phase]).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>{tr('nag.particles', { label: name })}<select aria-label={tr('nag.particles', { label })} value={particle} disabled={locked || axesLocked} onChange={event => {
            const value = event.target.value;
            change(parts => {
              for (const id of Object.keys(parts)) if (id.startsWith(NAG_PARTICLE_PREFIX)) delete parts[id];
              if (value !== 'none') Object.assign(parts, nagParticles(value as NagParticle));
            });
          }}>
            <option value="none">{tr('nag.noParticles')}</option>
            {particle === 'custom' && <option value="custom" disabled>{tr('common.custom')}</option>}
            {Object.entries(NAG_PARTICLES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          {api && <Button icon="chevron_right" variant="ghost" size="sm" aria-label={tr('keyframe.forLabel', { label })} aria-expanded={open}
            disabled={clip.hidden} onClick={toggle}>{tr('keyframe.name')}</Button>}
        </div>
        {api && open && <NagMotion api={api} clip={clip} label={label} locked={locked} />}
      </div>;
    })}
  </div>;
}

function NagMotion({ api, clip, label, locked }: { api: PanelApi; clip: Clip; label: string; locked: boolean }) {
  const target = useEditor(s => s.propertyTarget);
  const body = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => { revealNagSection(body.current?.parentElement, 'fit'); }, [clip.id]);
  return <fieldset ref={body} className="nag-motion" aria-label={tr('nag.motion', { label })} disabled={locked}>
    <div className="nag-timing"><ClipTiming clip={clip} prefix={label} /></div>
    {target?.clip?.id === clip.id && target.motion && <>
      {target.parts.length > 1 && <label>{tr('inspector.part')}<select aria-label={tr('nag.part', { label })} value={target.motion.id}
        onChange={event => selectPropertySource({ clipId: clip.id, motionId: event.target.value })}>
        {target.parts.map(part => <option key={part.id} value={part.id}>{part.label}</option>)}
      </select></label>}
      <TransformTracks key={target.key} api={api} object={target.object} target={target} locked={locked} />
    </>}
  </fieldset>;
}
