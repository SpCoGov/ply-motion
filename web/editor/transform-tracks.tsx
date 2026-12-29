import { tr, localizedTable } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { selectKey, setAutoKey } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { beginEdit, finishEdit, editProject, editVisual } from '../app/edits.ts';
import { properties, sampleTrack, trackIndex, trackVelocity, positionEasing, velocityEasing, trackState, effectTrack, propertyTrack } from '../lib/editing.ts';
import { snapTime } from '../lib/playback.ts';
import type { MotionAxis, Overlay } from '../lib/types.ts';
import { editOverlayValues, overlayLimits, writeOverlayTracks } from '../lib/overlay-motion.ts';
import { useEditor, usePanelTime, type SceneObject, type Keyframe, type Easing } from './store';
import { KeyframeNavigation, PropertyPlayhead, PropertyTimeHeader, PropertyTimeRange } from './property-timeline';
import { NumberField } from './ui/number-field';
import { writeMotionTracks, writePropertyTracks, motionTargetAt, sampleObjectMotion, type PropertyTarget } from '../lib/object-properties.ts';
import { Button } from './ui/button';
import { Action, showContextMenu } from './ui/context-menu';
import { KeyframeIcon } from './ui/keyframe-icon';
import { propertyKeyActions, showPropertyMenu } from './timeline-menu';

type Subject = { object: SceneObject; target?: PropertyTarget; overlay?: Overlay; draft?: Overlay; locked: boolean };

function initialRange(total: number, target?: PropertyTarget, overlay?: Overlay) {
  if (overlay) return [overlay.startMs, overlay.startMs + overlay.durationMs];
  if (!target?.motion) return [0, total];
  if (!target.entries?.length) return [target.start, target.start + target.duration];
  // Show all moves of this piece without squeezing a short animation into
  // the first few pixels of a long game. Reset still shows the entire project.
  const first = target.entries[0], last = target.entries.at(-1)!;
  const start = Math.max(0, Math.floor((first.start - 100) / 500) * 500);
  const end = Math.min(total, Math.ceil((last.start + last.duration + 100) / 500) * 500);
  return [Math.max(0, Math.min(start, total - 1000)), Math.min(total, Math.max(end, start + 1000))];
}

export function TransformTracks({ api, ...subject }: Subject & { api: IDockviewPanelProps['api'] }) {
  const { object, target, overlay, locked } = subject;
  const time = usePanelTime(api), duration = useEditor(s => s.durationMs), auto = useEditor(s => s.autoKey), fps = useEditor(s => s.project!.output.fps);
  const selectedTime = useEditor(s => s.selectedKeyTime), selectedProperty = useEditor(s => s.selectedProperty), editing = useEditor(s => s.editing);
  const total = Math.max(1, duration, ...Object.values(object.tracks || {}).map(keys => keys.at(-1)?.time ?? 0));
  const [start, end] = initialRange(total, target, overlay);
  const [range, setRange] = useState([start, end]), minSpan = Math.min(total, 2000 / fps);
  const previousTotal = useRef(total);
  useEffect(() => {
    const before = previousTotal.current; previousTotal.current = total;
    setRange(r => r[0] === 0 && Math.abs(r[1] - before) < .0001 ? [0, total] : r);
  }, [total]);
  useEffect(() => {
    if (overlay || target?.motion) setRange([start, end]);
  }, [start, end]);
  const from = Math.min(range[0], total - minSpan), to = Math.min(total, Math.max(from + minSpan, range[1]));
  const lastSelection = useRef<string | null>(null);
  useEffect(() => {
    if (editing) return;
    const selection = `${selectedProperty}:${selectedTime}`;
    if (lastSelection.current === selection) return; // Follow a new selection without undoing manual scrolling.
    lastSelection.current = selection;
    if (selectedTime !== null && (selectedTime < from || selectedTime > to)) {
      const start = Math.max(0, Math.min(total - (to - from), selectedTime - (to - from) / 2)); setRange([start, start + to - from]);
    }
  }, [selectedTime, selectedProperty, editing, from, to, total]);
  const [showTime, setShowTime] = useState(false);
  const rowsId = api.id + '-property-time-rows';
  return <div className="effect-controls" id={rowsId} data-folded={!showTime}>
    <PropertyTimeHeader label={tr('panel.properties')} time={time} from={from} to={to} total={total} fps={fps} reset={() => setRange([0, total])}>
      <Button size="sm" variant="ghost" icon={showTime ? 'expand_more' : 'chevron_right'} aria-expanded={showTime}
        aria-controls={rowsId} className="time-toggle" onClick={() => setShowTime(!showTime)}>{tr('properties.keys')}</Button>
      <label className="auto-key"><input type="checkbox" disabled={locked} checked={auto} onChange={e => setAutoKey(e.target.checked)} />{tr('keyframe.auto')}</label>
    </PropertyTimeHeader>
    {['position', 'scale', ...(!overlay && !target?.motion ? ['stretch'] : []), 'rotation', 'opacity'].map(property => <Property showTime={showTime} reveal={() => setShowTime(true)} key={property} time={time} {...subject} property={property} from={from} to={to} />)}
    <PropertyTimeRange label={tr('inspector.timeline')} controls={rowsId} total={total} from={from} to={to} minSpan={minSpan} setRange={setRange} />
  </div>;
}

const overlayLabels: Record<string, string> = localizedTable(() => ({ x: tr('overlay.x'), y: tr('overlay.y'), scale: tr('overlay.scale'), rotation: tr('overlay.rotation'), opacity: tr('overlay.opacity') }));

function Property({ showTime, reveal, object, target, property, from, to, time, overlay, draft, locked: parentLocked }: Subject & { showTime: boolean; reveal: () => void; time: number; property: string; from: number; to: number }) {
  const [curve, setExpanded] = useState(false);
  const expanded = showTime && curve;
  const duration = useEditor(s => s.durationMs), fps = useEditor(s => s.project!.output.fps);
  const auto = useEditor(s => s.autoKey);
  const position = property === 'position', members = position ? ['x', 'y'] : [property];
  const p = overlay && position ? { ...properties.x, unit: '', min: overlayLimits.x[0], max: overlayLimits.x[1], step: 1 }
    : overlay && property === 'scale' ? { ...properties.scale, min: overlayLimits.scale[0] } : properties[members[0]];
  const label = position ? (overlay ? tr('common.location') : tr('transform.position')) : p.label;
  const locked = useEditor(s => parentLocked || !overlay && members.some(axis => trackState(s.project!, propertyTrack(object.id, axis)).locked) || !!target?.clip && trackState(s.project!, effectTrack(object.id, target.clip.effect)).locked);
  const hidden = useEditor(s => overlay ? overlay.hidden : members.some(axis => trackState(s.project, propertyTrack(object.id, axis)).hidden));
  const menu = (event: React.MouseEvent) => {
    const { project, fileBusy, editing } = useEditor.getState();
    if (overlay || fileBusy || editing || (event.target as Element).closest('input,textarea,[aria-haspopup="menu"]')) return;
    const ids = members.map(axis => propertyTrack(object.id, axis));
    const parent = trackState(project, object.id);
    const isLocked = ids.some(id => trackState(project, id).locked);
    const toggle = (key: 'locked' | 'hidden', value: boolean) => editProject(edits => {
      const states = edits.trackStates ||= {};
      for (const id of ids) states[id] = { ...states[id], [key]: value };
    });
    showContextMenu(event, label, <>
      <Action icon={isLocked ? 'lock_open' : 'lock'} label={isLocked ? tr('inspector.unlock') : tr('inspector.lock')}
        disabled={parent.locked} run={() => toggle('locked', !isLocked)} />
      <Action icon={hidden ? 'visibility' : 'visibility_off'} label={hidden ? tr('inspector.showAnimation') : tr('inspector.hideAnimation')}
        disabled={parent.hidden} run={() => toggle('hidden', !hidden)} />
    </>);
  };
  const selectedProperty = useEditor(s => s.selectedProperty), selectedTime = useEditor(s => s.selectedKeyTime);
  const { tracks, frames, times, axisFrames } = useMemo(() => {
    const tracks = Object.fromEntries(members.map(axis => [axis, object.tracks?.[axis] || []]));
    const frames = Object.values(tracks).flat(), times = [...new Set(frames.map(k => k.time))].sort((a, b) => a - b);
    const axisFrames = position ? times.map((time, i) => {
      const end = times[i + 1] ?? time;
      const distance = (axis: string) => Math.abs(sampleTrack(tracks[axis], end, object.visual[axis]) - sampleTrack(tracks[axis], time, object.visual[axis]));
      const axis = distance('x') >= distance('y') ? 'x' : 'y';
      return { time, value: 0, easing: tracks[axis][trackIndex(tracks[axis], time)]?.easing || 'linear' };
    }) : tracks[property];
    return { tracks, frames, times, axisFrames };
  }, [object, property]);
  const selected = selectedProperty === property && selectedTime !== null ? times.find(t => Math.abs(t - selectedTime) < .0001) ?? null : null;
  const index = axisFrames.findIndex(k => k.time === selected);
  const sameMotion = (a: Keyframe, b: Keyframe) => !target?.entries || motionTargetAt(target, a.time).clip?.id === motionTargetAt(target, b.time).clip?.id;
  const segmentIndex = index >= 0 && index < axisFrames.length - 1 && sameMotion(axisFrames[index], axisFrames[index + 1]) ? index : index - 1;
  const segment = index >= 0 && segmentIndex >= 0 && axisFrames.length > 1 && sameMotion(axisFrames[segmentIndex], axisFrames[segmentIndex + 1]) ? { a: axisFrames[segmentIndex], b: axisFrames[segmentIndex + 1] } : null;
  const handles = index < 0 ? [] : [index > 0 ? { a: axisFrames[index - 1], b: axisFrames[index], control: 2, side: tr('curve.incoming') } : null,
    index < axisFrames.length - 1 ? { a: axisFrames[index], b: axisFrames[index + 1], control: 0, side: tr('curve.outgoing') } : null].filter(h => h !== null).filter(h => sameMotion(h.a, h.b));
  const lower = overlay?.startMs ?? (target?.motion ? target.start : 0);
  const upper = overlay ? overlay.startMs + overlay.durationMs : target?.motion ? target.start + target.duration : Math.max(duration, ...times);
  const clampTime = (t: number) => Math.max(lower, Math.min(upper, snapTime(t, fps)));
  const addTarget = target?.entries ? motionTargetAt(target, time) : target;
  // A clamped or frame-rounded edit time is not necessarily the playhead.
  const here = times.find(t => Math.abs(t - time) < .0001);
  const keyHere = here !== undefined, at = here ?? time;
  const outside = addTarget?.motion
    ? time < addTarget.start - .0001 || time > addTarget.start + addTarget.duration + .0001
    : time < lower - .0001 || time > upper + .0001;
  const hasFrames = target?.entries ? frames.some(k => k.time >= lower - .0001 && k.time <= upper + .0001) : !!frames.length;
  const disabled = locked || (auto && outside) || (overlay ? outside && hasFrames : hasFrames && selected === null && !auto);
  const sample = (axis: string, t: number) => {
    if (target?.entries) return sampleObjectMotion(target, axis, t);
    const v = sampleTrack(tracks[axis], t, object.visual[axis], overlay ? .0001 : 0);
    return overlay ? Math.max(p.min, Math.min(p.max, v)) : v;
  };
  const value = (axis: string) => draft?.[axis as MotionAxis] ?? sample(axis, !overlay && !auto && selected !== null ? selected : time);
  const setTracks = (next: Record<string, Keyframe[]>, owner = target) => editProject(e => {
    if (overlay) writeOverlayTracks(e.overlays!.find(o => o.id === overlay.id)!, next);
    else writePropertyTracks(e, object, owner, next);
  });
  const changeValue = (axis: string, v: number) => {
    if (overlay) {
      editProject(e => editOverlayValues(e.overlays!.find(o => o.id === overlay.id)!, { [axis]: v }, time, auto));
      if (hasFrames || auto) selectKey(property, at);
      return;
    }
    if (!target?.motion) { editVisual(object.id, axis, v); return; }
    const t = !auto && selected !== null ? selected : at;
    if (!hasFrames && !auto) editProject(e => writeMotionTracks(e, target, { [axis]: [] }, { [axis]: v }));
    else {
      setTracks(Object.fromEntries(members.map(member => [member, [...tracks[member].filter(k => Math.abs(k.time - t) >= .0001),
        { time: t, value: member === axis ? v : sampleTrack(tracks[member], t, object.visual[member]), easing: tracks[member].find(k => Math.abs(k.time - t) < .0001)?.easing || 'linear' }].sort((a, b) => a.time - b.time)])), auto ? addTarget : target);
      selectKey(property, t);
    }
  };
  const add = () => {
    if (outside) return;
    if (keyHere) { selectKey(property, at); return; }
    setTracks(Object.fromEntries(members.map(axis => [axis, tracks[axis].some(k => Math.abs(k.time - at) < .0001) ? tracks[axis] : [...tracks[axis], { time: at, value: sample(axis, at), easing: 'linear' }]])), addTarget);
    selectKey(property, at);
  };
  const remove = (key: number) => {
    if (!overlay) return propertyKeyActions(object, target, property, key).remove();
    if (locked) return;
    setTracks(Object.fromEntries(members.map(axis => [axis, tracks[axis].filter(k => k.time !== key)])));
    selectKey(property, null);
  };
  const changeKey = (patch: Partial<Keyframe>) => {
    if (selected === null || patch.time !== undefined && times.some(t => t !== selected && Math.abs(t - patch.time!) < .0001)) return;
    setTracks(Object.fromEntries(members.map(axis => [axis, tracks[axis].map(k => k.time === selected ? { ...k, ...patch } : k)])));
    if (patch.time !== undefined) selectKey(property, patch.time);
  };
  const select = (t: number) => { selectKey(property, t); seekTime(t); };
  const keyMenu = (event: React.MouseEvent, t: number) => {
    if (!overlay) return showPropertyMenu(event, object, property, label, t);
    showContextMenu(event, tr('keyframe.forLabel', { label }), <>
      <Action icon="timeline" label={tr('keyframe.locate')} run={() => select(t)} />
      <Action icon="delete" label={tr('keyframe.delete')} danger disabled={locked} run={() => remove(t)} />
    </>);
  };
  const makeStatic = () => {
    const empty = Object.fromEntries(members.map(axis => [axis, []]));
    const values = Object.fromEntries(members.map(axis => [axis, value(axis)]));
    editProject(e => {
      if (overlay) {
        const o = e.overlays!.find(o => o.id === overlay.id)!;
        writeOverlayTracks(o, empty);
        Object.assign(o, values);
      } else if (target?.motion) writeMotionTracks(e, target, empty, values);
      else {
        const o = e.objects[object.id] ||= {};
        Object.assign(o.visual ||= {}, values);
        for (const axis of members) if (o.tracks) delete o.tracks[axis];
      }
    });
    selectKey(property, null);
  };
  const setEasing = (a: Keyframe, b: Keyframe, easing: Easing, link: boolean | 0 | 2 = true) => setTracks(position ? positionEasing(tracks, object.visual, a.time, b.time, easing, link) : { [property]: axisFrames.map(k => k.time === a.time ? { ...k, easing } : k) });
  const distance = (a: Keyframe, b: Keyframe) => Math.hypot(...members.map(axis => sampleTrack(tracks[axis], b.time, object.visual[axis]) - sampleTrack(tracks[axis], a.time, object.visual[axis])));
  const speed = (t: number, side: 'before' | 'after' = 'after') => Math.hypot(...members.map(axis => trackVelocity(tracks[axis], t, side)));
  const samples = Math.max(2, Math.min(100, Math.floor(300 / Math.max(1, times.length - 1))));
  const speedCurves = expanded && position ? times.slice(0, -1).map((a, i) => Array.from({ length: samples + 1 }, (_, j) => { const time = a + (times[i + 1] - a) * j / samples; return { time, value: speed(time, j === samples ? 'before' : 'after') }; })) : [];
  const drag = useRef<{ x: number; y: number; key: Keyframe; tracks: Record<string, Keyframe[]>; times: number[]; low: number; high: number; end: number; width: number; height: number; timeOnly: boolean; handle?: { b: Keyframe; control: number; easing: number[]; average: number; speed: number } } | null>(null);
  const [minValue, maxValue] = useMemo(() => {
    let min = p.value, max = p.value;
    if (expanded && !position) axisFrames.forEach((a, i) => {
      const b = axisFrames[i + 1], curve = a.easing;
      min = Math.min(min, a.value); max = Math.max(max, a.value);
      if (b && Array.isArray(curve)) for (const j of [1, 3]) {
        const v = a.value + (b.value - a.value) * curve[j];
        min = Math.min(min, v); max = Math.max(max, v);
      }
    });
    return [min, max];
  }, [axisFrames, p.value, expanded, position]);
  const low = drag.current?.low ?? (position ? 0 : minValue - (property === 'rotation' ? 30 : .5));
  const high = drag.current?.high ?? (position ? speedCurves.reduce((max, keys) => keys.reduce((max, k) => Math.max(max, k.value), max), 1) * 1.25 : maxValue + (property === 'rotation' ? 30 : .5));
  const end = drag.current?.end ?? (to - from);
  const point = (t: number, v: number) => `${12 + (t - from) / end * 276},${108 - (v - low) / (high - low) * 96}`;
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current; if (!d || !useEditor.getState().editing) return;
    if (d.handle) {
      const { b, control, easing } = d.handle, next = [...easing], span = b.value - d.key.value;
      next[control] = Math.max(position ? .001 : 0, Math.min(position ? .999 : 1, easing[control] + (e.clientX - d.x) / d.width * 300 / 276 * d.end / (b.time - d.key.time)));
      if (position) {
        const velocity = Math.max(0, d.handle.speed - (e.clientY - d.y) / d.height * 128 / 96 * (d.high - d.low)), influence = control === 0 ? next[0] : 1 - next[2];
        setTracks(positionEasing(d.tracks, object.visual, d.key.time, b.time, velocityEasing(easing, control, d.handle.average, velocity, influence), e.ctrlKey || e.metaKey ? false : control === 0 ? 0 : 2));
      } else { if (span) next[control + 1] = Math.max(-10, Math.min(10, easing[control + 1] - (e.clientY - d.y) / d.height * 128 / 96 * (d.high - d.low) / span)); setTracks({ [property]: d.tracks[property].map(k => k.time === d.key.time ? { ...k, easing: next } : k) }); }
      return;
    }
    const index = d.times.indexOf(d.key.time), prev = d.times[index - 1], next = d.times[index + 1];
    const t = Math.max(lower, prev !== undefined ? prev + .001 : lower, Math.min(upper, next !== undefined ? next - .001 : upper, snapTime(d.key.time + (e.clientX - d.x) / d.width * 300 / 276 * d.end, fps)));
    const v = Math.max(target?.motion && property === 'scale' ? 0 : p.min, Math.min(p.max, d.key.value - (e.clientY - d.y) / d.height * 128 / 96 * (d.high - d.low)));
    setTracks(Object.fromEntries(members.map(axis => [axis, d.tracks[axis].map(k => k.time === d.key.time ? { ...k, time: t, ...(!position && !d.timeOnly ? { value: v } : {}) } : k)]))); selectKey(property, t);
  };
  const startDrag = (e: PointerEvent<SVGCircleElement | HTMLButtonElement>, key: Keyframe, handle?: { b: Keyframe; control: number; easing: number[]; average: number; speed: number }) => {
    const owner = target?.entries ? motionTargetAt(target, key.time) : target, project = useEditor.getState().project!;
    if (e.button !== 0 || locked || !overlay && members.some(axis => trackState(project, propertyTrack(object.id, axis)).locked) || owner?.clip && trackState(project, effectTrack(object.id, owner.clip.effect)).locked) return;
    e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur();
    if (e.currentTarget instanceof HTMLButtonElement) e.currentTarget.focus({ preventScroll: true });
    const cell = e.currentTarget.closest<HTMLDivElement>('.effect-time-cell')!, r = cell.getBoundingClientRect();
    if (!handle) select(key.time);
    beginEdit(); drag.current = { x: e.clientX, y: e.clientY, key, tracks, times, low, high, end, width: r.width, height: r.height, timeOnly: cell.classList.contains('property-key-lane'), handle }; cell.setPointerCapture(e.pointerId);
  };
  const finish = (cancel = false) => { if (drag.current) { drag.current = null; finishEdit(cancel); if (cancel) selectKey(property, null); } };
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); finish(true); } };
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('keydown', escape, true); finish(true); };
  }, []);
  const handlers = { onPointerMove: move, onPointerUp: () => finish(), onPointerCancel: () => finish(true), onLostPointerCapture: () => finish(true) };
  // The curve stretches to fill its dock. Keep the buttons outside its SVG
  // so the glyphs stay square at every zoom level and panel width.
  const marker = (k: Keyframe, i: number, graph = false) => {
    const left = (4 + (k.time - from) / end * 92) + '%';
    const top = graph ? (108 - (k.value - low) / (high - low) * 96) / 128 * 100 + '%' : '50%';
    // Dense runs can be closer than the hit area. Keep the glyph at 12px
    // while making the closest key under the pointer win.
    const spacing = Math.min(k.time - (axisFrames[i - 1]?.time ?? -Infinity), (axisFrames[i + 1]?.time ?? Infinity) - k.time);
    const width = Number.isFinite(spacing) ? `clamp(1px, ${spacing / end * 92}%, 16px)` : undefined;
    return <Button key={i} variant="plain" icon={<KeyframeIcon size={12} />} className="property-point" style={{ left, top, width }}
      data-motion-clip={target?.entries ? motionTargetAt(target, k.time).clip?.id : undefined}
      data-time={k.time} tabIndex={k.time < from || k.time > to ? -1 : 0}
      aria-pressed={selected === k.time} aria-label={tr(graph ? 'keyframe.valueIndex' : 'keyframe.index', { label, index: i + 1 })} aria-haspopup="menu"
      title={tr('unit.shortSeconds', { value: (k.time / 1000).toFixed(3) })} onContextMenu={e => keyMenu(e, k.time)}
      onClick={e => { if (!e.detail || locked) select(k.time); }} onPointerDown={e => startDrag(e, k)}
      onKeyDown={e => {
        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
        e.preventDefault(); e.stopPropagation();
        if (!locked && !e.repeat) remove(k.time);
      }} />;
  };
  const easing = segment?.a.easing || 'linear';
  return <div className="property property-curve" data-property={property} data-expanded={expanded} data-hidden={hidden}><div className="inspector-row property-row" onContextMenu={menu}><div className="property-value">
    <Button icon={expanded ? 'expand_more' : 'chevron_right'} variant="ghost" size="sm" className="curve-toggle" aria-label={tr(expanded ? 'curve.collapse' : 'curve.expand', { label })} aria-expanded={expanded} onClick={() => { finish(true); if (!expanded) reveal(); setExpanded(!expanded); }} /><label>{label}<small>{p.unit}</small></label>
    <span className={`property-numbers${members.length > 1 ? ' position-numbers' : ''}`}>{members.map(axis => <span key={axis}>{members.length > 1 && <small>{axis.toUpperCase()}</small>}<NumberField label={overlay ? overlayLabels[axis] : properties[axis].label} value={value(axis)} min={target?.motion && property === 'scale' ? 0 : p.min} max={p.max} step={p.step} disabled={disabled} change={v => changeValue(axis, v)} /></span>)}</span>
    <KeyframeNavigation label={label} times={times} time={time} navigate={select} record={add} disabled={locked || outside} /></div>
    <div className="effect-time-cell property-key-lane" role="group" aria-label={tr('keyframe.timeline', { label })} {...handlers}>
      {axisFrames.map((k, i) => marker(k, i))}
      <PropertyPlayhead time={time} from={from} to={to} /></div></div>
    {expanded && <div className="inspector-row property-expanded"><div className="property-settings">
      <div className="curve-toolbar"><span>{position ? (overlay ? tr('curve.unitsPerSecond') : tr('curve.squaresPerSecond')) : tr('curve.labelValue', { label })}</span>
        {position && index > 0 && index < axisFrames.length - 1 && <Button icon="swap_horiz" size="sm" className="link-velocity" disabled={locked || Math.abs(speed(selected!, 'before') - speed(selected!)) < .000001} onClick={() => setEasing(segment!.a, segment!.b, Array.isArray(easing) ? easing : [1 / 3, 1 / 3, 2 / 3, 2 / 3], 0)}>{tr('curve.linkVelocity')}</Button>}
        {segment && <label>{tr(index === axisFrames.length - 1 ? position ? 'curve.previousTime' : 'curve.previous' : position ? 'curve.nextTime' : 'curve.next')}<select aria-label={tr('curve.interpolation', { label })} disabled={locked} value={Array.isArray(easing) ? 'bezier' : easing} onChange={e => setEasing(segment.a, segment.b, e.target.value === 'bezier' ? position ? [1 / 3, 0, 2 / 3, 1] : [.25, .1, .25, 1] : e.target.value as Easing)}><option value="linear">{tr('easing.linear')}</option><option value="hold">{tr('easing.hold')}</option><option value="bezier">{tr('easing.bezier')}</option></select></label>}</div>
      {selected !== null && <fieldset disabled={locked} className="keyframe-properties"><label>{tr('time.ms')}<NumberField label={tr('keyframe.timeFor', { label })} value={selected} min={lower} max={upper} step={1000 / fps} change={t => changeKey({ time: clampTime(t) })} cancel={t => selectKey(property, t)} /></label>
        <Button icon="delete" size="sm" className="delete-key" onClick={() => remove(selected)}>{tr('keyframe.delete')}</Button></fieldset>}
      <div className="property-mode">{frames.length > 0 && <Button icon="pause" variant="ghost" size="sm" disabled={locked} onClick={makeStatic}>{target?.entries ? tr('curve.staticMove') : tr('curve.static')}</Button>}</div>
      </div><div className="effect-time-cell property-graph" {...handlers}><svg viewBox="0 0 300 128" preserveAspectRatio="none" aria-label={tr(position ? 'curve.speed' : 'curve.value', { label })}>
        <path d="M12 8V108H288" fill="none" stroke="#555555" />
        {position ? <path className="position-speed-curve" fill="none" stroke="var(--accent)" strokeWidth="2" d={speedCurves.length ? speedCurves.map(keys => keys.map((k, i) => `${i ? 'L' : 'M'}${point(k.time, k.value)}`).join(' ')).join(' ') : `M${point(from, 0)}L${point(to, 0)}`} /> : <>
          <polyline fill="none" stroke="var(--accent)" strokeWidth="2" points={Array.from({ length: 101 }, (_, i) => point(from + end * i / 100, sample(property, from + end * i / 100))).join(' ')} />
        </>}
        {handles.map(({ a, b, control, side }) => {
          const curve = Array.isArray(a.easing) ? a.easing : [1 / 3, 1 / 3, 2 / 3, 2 / 3], anchor = control === 0 ? a : b;
          const average = distance(a, b) * 1000 / (b.time - a.time), velocity = speed(anchor.time, control === 0 ? 'after' : 'before'), influence = control === 0 ? curve[0] : 1 - curve[2], disabled = locked || position && !average;
          const [x, y] = point(a.time + (b.time - a.time) * curve[control], position ? velocity : a.value + (b.value - a.value) * curve[control + 1]).split(',');
          return <g key={side} className="curve-handle"><path d={`M${point(anchor.time, position ? velocity : anchor.value)}L${x},${y}`} fill="none" stroke="var(--accent)" strokeDasharray="3 2" />
            {position && <path d={`M${12 + (anchor.time - from) / end * 276},${y}h.001`} stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
            <path d={`M${x},${y}h.001`} stroke="var(--accent)" strokeWidth="11" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            <path d={`M${x},${y}h.001`} stroke="var(--bg)" strokeWidth="8" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            <circle cx={x} cy={y} r={6} fill="transparent"
              role="slider" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label={tr('curve.handle', { label, side })} aria-valuemin={0} aria-valuemax={1} aria-valuenow={position ? influence : curve[control]} aria-valuetext={position ? tr('curve.speedDescription', { speed: velocity.toFixed(2), unit: overlay ? tr('unit.units') : tr('unit.square'), influence: (influence * 100).toFixed(1) }) : tr('curve.timeDescription', { time: curve[control].toFixed(2), value: curve[control + 1].toFixed(2) })}
              onPointerDown={e => { if (!disabled) startDrag(e, a, { b, control, easing: curve, average, speed: velocity }); }}
              onKeyDown={e => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return; e.preventDefault(); e.stopPropagation(); if (disabled) return; const horizontal = ['ArrowLeft', 'ArrowRight'].includes(e.key), delta = (['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : -1) * (e.shiftKey ? .1 : .02);
                if (position) setEasing(a, b, velocityEasing(curve, control, average, Math.max(0, velocity + (horizontal ? 0 : high * delta)), influence + (horizontal ? delta * (control === 0 ? 1 : -1) : 0)), e.ctrlKey || e.metaKey ? false : control === 0 ? 0 : 2);
                else { const next = [...curve], i = horizontal ? control : control + 1; if (!horizontal && a.value === b.value) return; next[i] = Math.max(horizontal ? 0 : -10, Math.min(horizontal ? 1 : 10, next[i] + delta)); setEasing(a, b, next); }
              }} /></g>;
        })}
      </svg>{!position && axisFrames.map((k, i) => marker(k, i, true))}<PropertyPlayhead time={time} from={from} to={to} /></div></div>}
  </div>;
}
