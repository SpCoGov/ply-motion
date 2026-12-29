import { useEffect, useRef, type PointerEvent } from 'react';
import { selectShake, setFollow } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { beginEdit, deleteTimelineSelection, editProject, finishEdit, scheduleDrag } from '../app/edits.ts';
import { tr } from '../lib/i18n';
import { snapToBoundary } from '../lib/playback';
import type { CameraShake } from '../lib/types';
import { useEditor } from './store';
import { useShortcuts } from './shortcut-store';
import { Button } from './ui/button';
import { Action, showContextMenu } from './ui/context-menu';
import { seconds } from './timeline-menu';
import type { AnnotationView } from './annotation-track';

export type ShakeViewport = AnnotationView & { left: number; right: number; hold: (value: AnnotationView | null) => void };

type Edge = 'move' | 'left' | 'right';
type Drag = {
  clip: CameraShake; edge: Edge; x: number; scroll: number; scale: number; el: HTMLElement;
  playhead: number; boundaries: number[]; moved: boolean;
};

export function shakeRows(shakes: CameraShake[]) {
  const ends: number[] = [];
  const clips = [...shakes].sort((a, b) => a.startMs - b.startMs).map(clip => {
    let row = ends.findIndex(end => end <= clip.startMs);
    if (row === -1) row = ends.length;
    ends[row] = clip.startMs + clip.durationMs;
    return { clip, row };
  });
  return { clips, rows: ends.length };
}

function adjust(clip: CameraShake, edge: Edge, delta: number) {
  const clamp = (ms: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(ms * 1000) / 1000));
  const end = clip.startMs + clip.durationMs;
  if (edge === 'left') {
    const startMs = clamp(clip.startMs + delta, Math.max(0, end - 10000), end - 1);
    return { startMs, durationMs: end - startMs };
  }
  if (edge === 'right') return { startMs: clip.startMs, durationMs: clamp(clip.durationMs + delta, 1, Math.min(10000, 120000000 - clip.startMs)) };
  return { startMs: clamp(clip.startMs + delta, 0, 120000000 - clip.durationMs), durationMs: clip.durationMs };
}

export function ShakeClips({ layout, start, duration, scale, left, right, locked, hold }: ShakeViewport & {
  layout: ReturnType<typeof shakeRows>; locked: boolean;
}) {
  const inspection = useEditor(s => s.inspection);
  const snap = useShortcuts(s => s.snap);
  const drag = useRef<Drag | null>(null);
  const end = (cancel = false) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.moved) { finishEdit(cancel); hold(null); }
    if (cancel) seekTime(d.playhead);
    else if (!d.moved) seekTime(d.clip.startMs);
  };
  useEffect(() => {
    const stop = () => end(true);
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); stop(); }
    };
    window.addEventListener('blur', stop);
    window.addEventListener('keydown', escape, true);
    return () => { window.removeEventListener('blur', stop); window.removeEventListener('keydown', escape, true); stop(); };
  }, []);
  const begin = (event: PointerEvent<HTMLButtonElement>, clip: CameraShake) => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    const { project, timeMs, fileBusy, editing } = useEditor.getState();
    if (editing || fileBusy) return;
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    selectShake(clip.id, additive);
    if (additive) return;
    if (locked) { seekTime(clip.startMs); return; }
    const el = event.currentTarget.closest<HTMLElement>('.timeline-scroll')!;
    const edge = (event.target as HTMLElement).getAttribute('data-edge');
    drag.current = { clip, el, x: event.clientX, scroll: el.scrollLeft, scale, moved: false, playhead: timeMs,
      edge: edge === 'left' || edge === 'right' ? edge : 'move',
      boundaries: [0, timeMs, ...project.edits.beats || [], ...project.edits.camera!.keys.map(k => k.time),
        ...layout.clips.filter(c => c.clip !== clip).flatMap(({ clip: s }) => [s.startMs, s.startMs + s.durationMs])] };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved) {
      if (Math.abs(event.clientX - d.x) < 3) return;
      d.moved = true; beginEdit(); setFollow(false);
      // Trimming the last clip can change sequence length. Preserve pixels per second during this gesture.
      hold({ start, duration, scale: d.scale });
    }
    if (!useEditor.getState().editing) return end(true);
    let delta = (event.clientX - d.x + d.el.scrollLeft - d.scroll) / d.scale;
    const anchor = d.clip.startMs + (d.edge === 'right' ? d.clip.durationMs : 0);
    if (snap && !event.altKey) delta = snapToBoundary(anchor + delta, useEditor.getState().project.output.fps, d.scale, d.boundaries) - anchor;
    const next = adjust(d.clip, d.edge, delta);
    scheduleDrag(() => {
      if (!editProject(e => Object.assign(e.camera!.shakes.find(s => s.id === d.clip.id)!, next), true))
        seekTime(next.startMs + (d.edge === 'right' ? next.durationMs : 0));
    });
  };
  return layout.clips.map(({ clip, row }) => {
    const { startMs, durationMs, id } = clip;
    if ((startMs > right || startMs + durationMs < left) && drag.current?.clip.id !== id) return null;
    const selected = inspection?.kind === 'shakes' && inspection.ids.includes(id);
    const label = tr('camera.shake');
    const range = tr('annotation.interval', { start: seconds(startMs), end: seconds(startMs + durationMs), duration: seconds(durationMs) });
    const remove = () => {
      if (locked) return;
      if (!selected) selectShake(id);
      deleteTimelineSelection();
    };
    return <Button key={id} variant="plain" icon="timeline" className={'timeline-clip shake-marker' + (selected ? ' selected' : '')}
      data-shake-id={id} data-time={startMs} aria-pressed={selected} aria-label={tr('unit.msAt', { label, time: startMs.toFixed(1) })}
      title={range} aria-description={range} aria-haspopup="menu"
      style={{ left: (startMs - start) * scale, width: Math.max(9, durationMs * scale),
        top: 'calc(' + 100 * (row + 1) / (layout.rows + 1) + '% + 4px)', height: 'calc(' + 100 / (layout.rows + 1) + '% - 8px)' }}
      onPointerDown={e => begin(e, clip)} onPointerMove={move} onPointerUp={() => end()}
      onPointerCancel={() => end(true)} onLostPointerCapture={() => end(true)}
      onClick={e => { if (!e.detail) { selectShake(id, e.ctrlKey || e.metaKey || e.shiftKey); seekTime(startMs); } }}
      onContextMenu={e => {
        if (!selected) selectShake(id);
        showContextMenu(e, label, <>
          <Action icon="timeline" label={tr('timeline.movePlayhead')} run={() => seekTime(startMs)} />
          <Action icon="delete" danger label={tr('common.delete')} shortcut="Del" disabled={locked} run={remove} />
        </>, range);
      }}
      onKeyDown={e => {
        if (!['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        if (locked || drag.current) return;
        if (e.key === 'Delete' || e.key === 'Backspace') return remove();
        const next = adjust(clip, 'move', (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
        selectShake(id);
        if (!editProject(edits => Object.assign(edits.camera!.shakes.find(s => s.id === id)!, next))) seekTime(next.startMs);
      }}>
      <span className="marker-label">{tr('camera.shakeShort')}</span>
      <span data-edge="left" /><span data-edge="right" />
    </Button>;
  });
}
