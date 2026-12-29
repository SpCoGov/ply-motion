import { tr } from '../lib/i18n.ts';
import { Fragment, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactElement, type RefObject } from 'react';
import { message } from '../app/dom.ts';
import { selectMoveRange } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { beginEdit, editProject, finishEdit, scheduleDrag } from '../app/edits.ts';
import { MAX_TIMELINE_MS } from '../lib/annotations';
import { snapToBoundary, type TimeMap } from '../lib/playback';
import { pauseBefore, prepareRipple } from '../lib/ripple';
import type { Color, PieceSymbol } from '../lib/types';
import type { AnnotationView } from './annotation-track';
import { showMoveMenu } from './board-menu';
import { MovePauseDialog, PauseActions } from './move-pause';
import { useShortcuts } from './shortcut-store';
import { useEditor } from './store';
import { TrackRow } from './track-row';
import { Button } from './ui/button';

type Drag = {
  ripple: ReturnType<typeof prepareRipple>; view: AnnotationView; button: HTMLButtonElement; pointer: number;
  x: number; clientX: number; left: number; alt: boolean; moved: boolean; frame?: number; boundaries: number[];
};

export function MoveSegments({ map, start, duration, scale, left, right, scroll, beats, hold, keepScale, pieceIcon }: AnnotationView & {
  map: TimeMap; left: number; right: number; scroll: RefObject<HTMLDivElement | null>; beats: number[];
  hold: (view: AnnotationView | null) => void; keepScale: (scale: number) => void;
  pieceIcon: (type: PieceSymbol, color: Color) => ReactElement;
}) {
  const project = useEditor(s => s.project), ply = useEditor(s => s.ply);
  const selection = useEditor(s => s.selectedMoves);
  const snap = useShortcuts(s => s.snap);
  const drag = useRef<Drag | null>(null), suppressClick = useRef(false);
  const [active, setActive] = useState<number | null>(null);
  const [dialogIndex, setDialogIndex] = useState<number | null>(null);
  const menu = (e: MouseEvent, index: number) => showMoveMenu(e, index, <PauseActions index={index} open={() => setDialogIndex(index)} />);
  const finish = (cancel = false) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    if (d.button.hasPointerCapture(d.pointer)) d.button.releasePointerCapture(d.pointer);
    if (d.moved) {
      finishEdit(cancel);
      if (!cancel && useEditor.getState().durationMs > d.view.duration) keepScale(d.view.scale);
      hold(null);
      setActive(null);
    }
  };
  useEffect(() => {
    const cancel = () => finish(true);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !drag.current) return;
      event.preventDefault(); event.stopPropagation(); cancel();
    };
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);
  const down = (event: PointerEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0 || drag.current || !scroll.current) return;
    suppressClick.current = false;
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { fileBusy, editing } = useEditor.getState();
    if (fileBusy || editing) return;
    const ripple = prepareRipple(project, index);
    const origin = ripple.start - ripple.pause;
    drag.current = { ripple, view: { start, duration, scale }, pointer: event.pointerId, button: event.currentTarget,
      x: event.clientX, clientX: event.clientX, left: scroll.current.scrollLeft, alt: event.altKey, moved: false,
      boundaries: beats.map(t => t - origin) };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const update = (d: Drag) => {
    const el = scroll.current;
    if (d !== drag.current || !el || !useEditor.getState().editing) { finish(true); return; }
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    const { view, ripple } = d;
    const raw = ripple.pause + (d.clientX - d.x + el.scrollLeft - d.left) / view.scale;
    // Snap either the start or the landing to a beat. The frame grid measures
    // the pause itself, even when the previous move ends between frames.
    const target = snap && !d.alt ? snapToBoundary(raw, project.output.fps, view.scale, d.boundaries, ripple.land) : raw;
    const pause = raw <= 0 || (snap && !d.alt && raw * view.scale < 5) ? 0 : Math.max(0, target);
    const length = view.duration + Math.max(0, pause - ripple.pause);
    scheduleDrag(() => {
      const error = editProject(edits => ripple.apply(edits, pause), true);
      if (error) { finish(true); return; }
      hold({ ...view, duration: length });
    });
    const x = d.clientX - el.getBoundingClientRect().left;
    const pan = x > el.clientWidth - 14 ? 12 : x < d.button.parentElement!.offsetLeft + 14 ? -12 : 0;
    if (pan && (pan < 0 ? el.scrollLeft > 0 && pause > 0 : length < MAX_TIMELINE_MS)) {
      d.frame = requestAnimationFrame(() => {
        const before = el.scrollLeft;
        el.scrollLeft += pan;
        if (el.scrollLeft !== before) update(d);
      });
    }
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer) return;
    if (!d.moved) {
      if (Math.abs(event.clientX - d.x) < 3) return;
      suppressClick.current = true;
      if (d.ripple.locked) { message(d.ripple.locked); finish(true); return; }
      d.moved = true;
      beginEdit(); setActive(d.ripple.index);
    }
    d.clientX = event.clientX; d.alt = event.altKey;
    update(d);
  };
  return <><TrackRow track="segments" label={tr('segment.name')} header={tr('segment.heading', { count: project.segments.length })}>
    <div className="track-lane segment-lane" data-dragging={active !== null}>
      {map.ranges.map(range => {
        const i = range.index, moving = i === active;
        // Beat-aligned animations can overlap, but the headers must not.
        const next = map.ranges[i + 1], pause = pauseBefore(project, map, i);
        const end = next ? Math.min(range.end, next.start - pauseBefore(project, map, i + 1)) : range.end;
        const gapStart = range.start - pause;
        if (!moving && (end <= start || end < left || Math.min(gapStart, range.start) > right || range.start >= start + duration)) return null;
        const segment = project.segments[i], piece = segment.snapshot.pieces[0];
        const label = segment.ply + '. ' + useEditor.getState().moves[i].san;
        const seconds = tr('unit.shortSeconds', { value: (pause / 1000).toFixed(3) });
        const x = (range.start - start) * scale, gap = (range.start - Math.max(start, gapStart)) * scale;
        return <Fragment key={segment.id}>
          {gap > 1 && <Button variant="plain" className="segment-gap" icon="pause" iconSize={13}
            style={{ left: x - gap, width: gap }} aria-label={tr('pause.beforeMove', { ply: segment.ply, time: seconds })}
            title={tr('pause.timeLabel', { time: seconds })} onClick={() => setDialogIndex(i)} onContextMenu={e => menu(e, i)}>
            {gap >= 64 && <span>{seconds}</span>}
          </Button>}
          <Button variant="plain" icon={pieceIcon(piece.type, piece.color)}
            className={'timeline-segment' + (ply === segment.ply ? ' active' : '')} data-dragging={moving}
            style={{ left: x, width: (end - range.start) * scale }}
            aria-description={tr('pause.dragHint', { time: seconds })}
            aria-label={label} aria-pressed={selection.has(segment.id)} aria-haspopup="menu" data-annotated={!!project.edits.annotations?.[segment.id]}
            onContextMenu={event => menu(event, i)} onPointerDown={e => down(e, i)} onPointerMove={move}
            onPointerUp={() => finish()} onPointerCancel={() => finish(true)} onLostPointerCapture={() => finish(true)}
            onClick={event => {
              if (event.detail && suppressClick.current) return;
              selectMoveRange(i,event);
              if (event.ctrlKey || event.metaKey || event.shiftKey) return;
              seekTime(range.start);
            }}><span>{label}</span></Button>
          {moving && <output className="segment-pause-hint" style={{ left: Math.min(Math.max((left - start) * scale + 22, x), (right - start) * scale - 140) }}>
            {tr('pause.timeLabel', { time: seconds })}
          </output>}
        </Fragment>;
      })}
    </div>
  </TrackRow>
  {dialogIndex !== null && <MovePauseDialog index={dialogIndex} onClose={() => setDialogIndex(null)} />}
  </>;
}
