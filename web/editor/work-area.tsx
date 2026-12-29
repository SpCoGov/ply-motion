import { tr, localizedTable } from '../lib/i18n.ts';
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { toggleLoop } from '../app/transport.ts';
import { beginEdit, editProject, finishEdit, scheduleDrag } from '../app/edits.ts';
import { changeWorkArea, setWorkPoint } from '../app/timeline-marks.ts';
import { MAX_TIMELINE_MS } from '../lib/annotations';
import { adjacentFrame, snapToBoundary } from '../lib/playback';
import { ariaShortcut, shortcutHint } from '../lib/shortcuts';
import type { WorkArea } from '../lib/types';
import { workBounds, type WorkPoint } from '../lib/work-area';
import { useShortcuts } from './shortcut-store';
import { useEditor } from './store';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';
import './work-area.css';

const seconds = (time: number) => (time / 1000).toFixed(3);
const clamp = (time: number, min: number, max: number) => Math.max(min, Math.min(max, time));
const points = ['inMs', 'outMs'] as const;
const labels = localizedTable(() => ({ inMs: tr('range.in'), outMs: tr('range.out') }));

export function WorkAreaFields({ start, end }: { start: number; end: number }) {
  const keys = useShortcuts(s => s.bindings);
  return <div className="work-fields" aria-label={tr('range.name')}>
    {points.map(point => {
      const left = point === 'inMs', label = labels[point], binding = left ? keys.markIn : keys.markOut;
      return <div key={point}>
        <Button icon={left ? 'first_page' : 'last_page'} size="sm" variant="ghost" aria-label={tr(left ? 'range.markIn' : 'range.markOut')}
          title={tr(left ? 'range.markIn' : 'range.markOut') + ' ' + shortcutHint(binding)} aria-keyshortcuts={ariaShortcut(binding)}
          onClick={() => setWorkPoint(point)}>{label}</Button>
        <NumberField label={tr('range.seconds', { label })} min={left ? 0 : (start + 1) / 1000}
          max={(left ? end - 1 : MAX_TIMELINE_MS) / 1000} value={(left ? start : end) / 1000} step={.05}
          change={value => editProject(edits => { edits.workArea = { ...edits.workArea, [point]: value * 1000 }; }, true)} />
      </div>;
    })}
    <span>{tr('unit.seconds')}</span>
  </div>;
}

export function WorkAreaTools({ duration, marked, fit }: { duration: number; marked: boolean; fit: () => void }) {
  const loop = useEditor(s => s.loopPlayback), keys = useShortcuts(s => s.bindings);
  return <div className="track-name work-tools">
    <div><span>{tr('time.secondsHeader')}</span><span className="work-duration" title={tr('range.duration')}>{tr('unit.shortSeconds', { value: seconds(duration) })}</span></div>
    <div>
      <Button size="sm" icon="swap_horiz" variant="ghost" title={tr('timeline.fit') + ' ' + shortcutHint(keys.fit)} aria-label={tr('timeline.fit')} onClick={fit}>{tr('timeline.fitShort')}</Button>
      <Button size="sm" icon="restart_alt" variant="ghost" title={tr('range.clear') + ' ' + shortcutHint(keys.clearRange)}
        aria-label={tr('range.clear')} disabled={!marked} onClick={() => changeWorkArea()} />
      <Button size="sm" icon="replay" variant="ghost" title={tr('range.loopCurrent')} aria-label={tr('range.loop')} aria-pressed={loop}
        onClick={toggleLoop}>{tr('range.loopShort')}</Button>
    </div>
  </div>;
}

type Drag = {
  pointer: number; point: WorkPoint | 'both'; x: number; left: number; scale: number;
  start: number; end: number; duration: number; area?: WorkArea;
  clientX: number; alt: boolean; moved: boolean; frame?: number;
};

export function WorkAreaBar({ area, duration, scale, fps, scroll, beats, hold, keepScale }: {
  area?: WorkArea; duration: number; scale: number; fps: number; scroll: RefObject<HTMLDivElement | null>;
  beats: number[]; hold: (view: { start: number; duration: number; scale: number } | null) => void;
  keepScale: (scale: number) => void;
}) {
  const { start, end } = workBounds(area, duration);
  const { bindings, snap } = useShortcuts();
  const drag = useRef<Drag | null>(null);
  const [active, setActive] = useState<Drag['point']>();
  const bar = useRef<HTMLDivElement>(null);
  const finish = (cancel = false) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    if (bar.current?.hasPointerCapture(d.pointer)) bar.current.releasePointerCapture(d.pointer);
    if (d.moved) {
      finishEdit(cancel);
      if (!cancel && useEditor.getState().durationMs > d.duration) keepScale(d.scale);
      hold(null);
    }
    setActive(undefined);
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); finish(true); }
    };
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('keydown', escape, true); finish(true); };
  }, []);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current || !scroll.current) return;
    const point = (event.target as HTMLElement).closest<HTMLElement>('[data-work-point]')?.dataset.workPoint as Drag['point'] | undefined;
    if (!point) return;
    event.preventDefault();
    scroll.current.focus({ preventScroll: true });
    if (useEditor.getState().editing) return;
    drag.current = { pointer: event.pointerId, point, start, end, duration, area, scale,
      x: event.clientX, clientX: event.clientX, alt: event.altKey, left: scroll.current.scrollLeft, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const update = (d: Drag) => {
    const el = scroll.current;
    if (d !== drag.current || !el || !useEditor.getState().editing) { finish(true); return; }
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    const rect = el.getBoundingClientRect();
    const edge = d.clientX - rect.left;
    const gutter = bar.current!.offsetLeft;
    const pan = edge > el.clientWidth - 14 ? 12 : edge < gutter + 14 ? -12 : 0;
    const delta = (d.clientX - d.x + el.scrollLeft - d.left) / d.scale;
    const raw = (d.point === 'outMs' ? d.end : d.start) + delta;
    const target = snap && !d.alt ? snapToBoundary(raw, fps, d.scale, [0, d.duration, ...beats], d.point === 'both' ? d.end - d.start : 0) : raw;
    const min = Math.min(1000 / fps, d.end - d.start);
    let next: WorkArea;
    if (d.point === 'inMs') next = { ...d.area, inMs: clamp(target, 0, d.end - min) };
    else if (d.point === 'outMs') next = { ...d.area, outMs: clamp(target, d.start + min, MAX_TIMELINE_MS) };
    else {
      const length = d.end - d.start, inMs = clamp(target, 0, MAX_TIMELINE_MS - length);
      next = { inMs, outMs: inMs + length };
    }
    // Hold the scale while extending the tail, even when the ruler was fitted to the window.
    const length = Math.max(d.duration, next.outMs ?? 0);
    scheduleDrag(() => {
      hold({ start: 0, duration: length, scale: d.scale });
      editProject(edits => { edits.workArea = next; }, true);
    });
    if (pan && (pan < 0 ? el.scrollLeft > 0 : length < MAX_TIMELINE_MS)) {
      d.frame = requestAnimationFrame(() => {
        const before = el.scrollLeft;
        el.scrollLeft += pan;
        if (el.scrollLeft !== before || length * d.scale + gutter > el.scrollWidth + 1) update(d);
      });
    }
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    if (!d.moved) {
      if (Math.abs(event.clientX - d.x) < 3) return;
      d.moved = true; beginEdit(); setActive(d.point);
    }
    d.clientX = event.clientX; d.alt = event.altKey;
    update(d);
  };
  return <div className="work-bar" ref={bar} data-marked={!!area} data-dragging={!!active}
    onPointerDown={down} onPointerMove={move} onPointerUp={() => finish()} onLostPointerCapture={() => finish(true)}
    onPointerCancel={() => finish(true)} onDoubleClick={() => changeWorkArea()}>
    <div className="work-fill" data-work-point="both" style={{ left: start * scale, width: (end - start) * scale }}
      title={tr('range.bounds', { start: seconds(start), end: seconds(end) })} />
    {points.map(point => {
      const left = point === 'inMs', value = left ? start : end;
      const min = left ? 0 : start + 1, max = left ? end - 1 : MAX_TIMELINE_MS;
      const narrow = (end - start) * scale < 28;
      return <div key={point} tabIndex={0} role="slider" aria-label={tr('range.handle', { label: labels[point] })} className="work-handle"
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={tr('time.secondsLabel', { value: seconds(value) })}
        data-work-point={point} data-active={active === point}
        title={tr('range.hint', { label: labels[point], time: seconds(value), shortcut: shortcutHint(left ? bindings.markIn : bindings.markOut) })}
        style={{ left: narrow ? (left ? Math.max(0, value * scale - 14) : Math.max(14, value * scale)) : value * scale - (left ? 0 : 14) }}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault(); e.stopPropagation();
          setWorkPoint(point, clamp(adjacentFrame(value, e.key === 'ArrowRight' ? 1 : -1, fps), min, max));
        }} />;
    })}
  </div>;
}
