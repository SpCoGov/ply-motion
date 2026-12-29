import { tr } from '../lib/i18n.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { selectVisualLayers, selectTimelineItems, setFollow } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { openAnnotations, openOverlay } from '../app/annotations.ts';
import { beginEdit, editProject, finishEdit, scheduleDrag } from '../app/edits.ts';
import { annotationTrack, dragAnnotation, dropVisualBar, insertVisualRow, moveVisualBar, setAnnotationRange,
  type AnnotationBar, type AnnotationEdge, type AnnotationRange, type VisualTrack } from '../lib/annotation-track.ts';
import { cleanAssets } from '../lib/assets.ts';
import { editAnnotations, MAX_SPAN_MS } from '../lib/annotations.ts';
import type { AnnotationSpan } from '../lib/types.ts';
import { effectTrack, trackState } from '../lib/editing.ts';
import { newLayerId, overlayKey, type LayerBand } from '../lib/layers.ts';
import { nagImage } from '../lib/glyphs.ts';
import { nagInfo } from '../lib/nags.ts';
import { snapToBoundary, type TimeMap } from '../lib/playback.ts';
import { useShortcuts } from './shortcut-store';
import { markPreviewTime, nagControls, newMark, removeMark, setMarkSpan, setNagSpan } from './annotation-actions';
import { LayerActions, LayerTools } from './layer-controls';
import { LayerHeaders, type SceneRenderer } from './layer-headers';
import { adjacentLayer, hitLayer, layerLayout, logicalDrop, revealLayer, scrollLayers, type LayerHit, type LayerLayout, type LayerReorder, type LayerResize } from './layer-layout';
import { setLayerTarget, targetIndex, useLayerTarget } from './layer-target';
import { MarkIcon, shapeNames } from './mark-icon';
import { useEditor } from './store';
import { storedTrackHeight, TrackRow } from './track-row';
import { Button } from './ui/button';
import { Action, Divider, showContextMenu } from './ui/context-menu';
import { AnimationActions } from './animation-actions';
import './annotation-track.css';

export type AnnotationView = { start: number; duration: number; scale: number };
type Props = AnnotationView & {
  openObjects: Set<string>; renderScene: SceneRenderer;
  map: TimeMap; left: number; right: number; scroll: RefObject<HTMLDivElement | null>;
  hold: (view: AnnotationView | null) => void;
};
type Drag = {
  bar: AnnotationBar; edge: AnnotationEdge; pointer: number; x: number; scroll: number; scale: number;
  boundaries: number[]; moved: boolean; track: VisualTrack; layout: LayerLayout;
  y: number; activeSlot?: number; scrollTop: number; frame?: number; drop?: LayerHit; range?: AnnotationRange; invalid?: boolean;
};
const seconds = (t: number) => (t / 1000).toFixed(3);
const lengthLabel = ({ start, end }: { start: number; end: number }) =>
  tr('annotation.interval', { start: seconds(start), end: seconds(end), duration: seconds(end - start) });

export function AnnotationTrack({ map, start, duration, scale, left, right, scroll, hold, openObjects, renderScene }: Props) {
  const project = useEditor(s => s.project), busy = useEditor(s => s.fileBusy);
  const current = useMemo(() => annotationTrack(project, map), [project, map]);
  const [expanded, setExpanded] = useState(true);
  const [hint, setHint] = useState<{ x: number; y: number; text: string } | null>(null);
  const lane = useRef<HTMLDivElement>(null), drag = useRef<Drag | null>(null);
  const reveal = useRef<string | null>(null);
  const [baseHeight] = useState(() => storedTrackHeight('annotations'));
  const [unpacked, setUnpacked] = useState(() => new Set<string>());
  const toggleStack = (id: string) => setUnpacked(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [resize, setResize] = useState<LayerResize>();
  const [reorder, setReorder] = useState<LayerReorder>();
  const selection = useLayerTarget(s => s.key);
  const inspection = useEditor(s => s.inspection);
  const annotation = useEditor(s => s.annotationRequest);
  const overlayRequest = useEditor(s => s.overlayRequest);
  const selectedKeys = inspection?.kind === 'layers' ? inspection.ids : overlayRequest ? [overlayKey(overlayRequest.id)] :
    inspection?.kind === 'annotations' && annotation ? [annotation.moveId + '/' + (annotation.itemId || 'nag')] : [];
  useLayoutEffect(() => {
    if (expanded && overlayRequest && overlayRequest.source !== 'timeline') reveal.current = overlayKey(overlayRequest.id);
  }, [overlayRequest, expanded]);
  const game = useEditor(s => s.game);
  useEffect(() => {
    setUnpacked(new Set());
    return () => setLayerTarget();
  }, [game]);
  const track = drag.current?.track ?? reorder?.track ?? current;
  const { bars, lanes } = track;
  const selected = targetIndex(track, selection);
  const select = (i: number) => setLayerTarget(track.rows[i]?.id ?? track.rows[i]?.keys[0]);
  useLayoutEffect(() => {
    if (!selection || drag.current) return;
    const row = track.rows[selected];
    if (!row || row.id && row.id !== selection) setLayerTarget(row?.id);
  }, [track, selection, selected]);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const layout = useMemo(() => layerLayout(track, baseHeight, resize, unpacked, {
    open: openObjects, hideTracks: !expanded, height: id => heights[id] ?? storedTrackHeight(id),
  }), [track, baseHeight, resize, unpacked, openObjects, expanded, heights]);
  const master = trackState(project, 'annotations');
  const drop = drag.current?.drop;
  const target = drop?.insert ? undefined : drop?.index;
  const insert = (index: number, band?: LayerBand, before?: string) => {
    const id = newLayerId();
    if (editProject(e => insertVisualRow(e, track, index, id, band, before))) return;
    setLayerTarget(id);
    setExpanded(true);
    reveal.current = id;
  };
  const showBar = (key: string) => { reveal.current = key; setExpanded(true); };
  const changeLayer = (bar: AnnotationBar, to: number, step = false) => {
    const nextSlot = bar.slot + Math.sign(to - bar.lane);
    const within = step && track.bars.some(b => b.lane === bar.lane && b.slot === nextSlot &&
      b.start < bar.end && b.end > bar.start);
    if (!editProject(edits => {
      if (within) dropVisualBar(edits, track, bar, { index: bar.lane, slot: nextSlot });
      else moveVisualBar(edits, track, bar, step ? adjacentLayer(layout, bar.lane, Math.sign(to - bar.lane)) : to);
    })) showBar(bar.key);
  };
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!view || !reveal.current) return;
    const key = CSS.escape(reveal.current);
    const el = lane.current?.parentElement?.querySelector(`[data-annotation-key="${key}"],[data-layer-id="${key}"]`);
    reveal.current = null;
    if (el) revealLayer(view, el);
  });
  const add = () => {
    const segment = project.segments[Math.max(0, useEditor.getState().ply - 1)];
    const action = newMark(segment, segment.snapshot.pieces[0].to);
    if (!editProject(e => editAnnotations(e, segment.id, a => action.change(a, e)))) {
      showBar(segment.id + '/' + action.id);
      openAnnotations(segment.id, { section: 'marks', fromTrack: true, itemId: action.id, at: action.at });
    }
  };
  const open = (bar: AnnotationBar) => {
    if (bar.kind === 'overlay') return openOverlay(bar.overlay.id);
    const segment = project.segments[bar.ply - 1];
    openAnnotations(bar.moveId, bar.kind === 'nag' ? { section: 'move', fromTrack: true, at: nagControls(project, segment).at } :
      { section: 'marks', fromTrack: true, itemId: bar.mark.id, at: markPreviewTime(segment, bar.mark, project) });
  };
  const setMode = (bar: Exclude<AnnotationBar, { kind: 'overlay' }>, span?: AnnotationSpan) => {
    const error = editProject(edits => editAnnotations(edits, bar.moveId, a => {
      if (bar.kind === 'nag') setNagSpan(a, span);
      else setMarkSpan(a.marks!.find(m => m.id === bar.mark.id)!, span);
    }));
    // A timed mark can be the only thing extending the project past its start.
    // If extending to the end removes that tail, keep its start control and warning accessible.
    if (!error && span?.mode === 'end' && bar.start >= useEditor.getState().durationMs) open(bar);
  };
  const remove = (bar: AnnotationBar) => editProject(edits => {
    if (bar.kind === 'overlay') {
      edits.overlays = edits.overlays!.filter(o => o.id !== bar.overlay.id);
      cleanAssets(edits);
    } else editAnnotations(edits, bar.moveId, a => {
      if (bar.kind === 'nag') a.nag = null;
      else removeMark(a, edits, bar.mark);
    });
  });
  const stop = (cancel = false) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    if (lane.current?.hasPointerCapture(d.pointer)) lane.current.releasePointerCapture(d.pointer);
    hold(null);
    setHint(null);
    if (d.moved) {
      cancel ||= !!d.invalid;
      if (!cancel) { reveal.current = d.bar.key; setExpanded(true); }
      finishEdit(cancel);
    } else if (!cancel) open(d.bar);
  };
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); stop(true); }
    };
    const blur = () => stop(true);
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', escape, true);
    return () => { window.removeEventListener('blur', blur); window.removeEventListener('keydown', escape, true); stop(true); };
  }, []);
  const begin = (e: PointerEvent<HTMLButtonElement>, bar: AnnotationBar) => {
    if (e.button !== 0 || busy || drag.current) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    if (useEditor.getState().editing) return;
    if (e.ctrlKey || e.metaKey) {
      const keys = selectedKeys.includes(bar.key) ? selectedKeys.filter(k => k !== bar.key) : [...selectedKeys, bar.key];
      const remaining = bars.filter(b => keys.includes(b.key));
      return remaining.length === 1 ? open(remaining[0]) : selectVisualLayers(remaining.map(b => b.key));
    }
    if (bar.kind !== 'overlay' || overlayRequest?.id !== bar.overlay.id) selectTimelineItems([]);
    if (bar.locked) { open(bar); return; }
    const side = (e.target as Element).getAttribute('data-edge');
    // Capture on the lane: an item can change rows or leave the visible window.
    lane.current!.setPointerCapture(e.pointerId);
    drag.current = { bar, edge: side === 'left' || side === 'right' ? side : 'move', pointer: e.pointerId,
      x: e.clientX, scroll: scroll.current!.scrollLeft, scale, moved: false, layout,
      y: e.clientY, scrollTop: scroll.current!.scrollTop, track,
      boundaries: [0, map.duration, ...map.ranges.map(r => r.start), ...bars.filter(b => b !== bar).flatMap(b => [b.start, b.end]),
        ...(trackState(project, 'beats').hidden ? [] : project.edits.beats || [])] };
  };
  const preview = (d: Drag, x: number, y: number, alt: boolean, shift: boolean) => {
    const view = scroll.current, el = lane.current;
    if (!view || !el || d !== drag.current) return;
    if (!useEditor.getState().editing) { stop(true); return; }
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    const viewport = view.getBoundingClientRect();
    const before = view.scrollLeft;
    const vertical = d.edge === 'move' && Math.abs(y - d.y) >= 5;
    const scrolling = vertical && scrollLayers(view, el, y);
    if (!shift && Math.abs(x - d.x) > 5) {
      if (x > viewport.left + view.clientWidth - 14) view.scrollLeft += 14;
      else if (x < el.getBoundingClientRect().left + view.scrollLeft + 14) view.scrollLeft -= 14;
    }
    if (scrolling || before !== view.scrollLeft) d.frame = requestAnimationFrame(() => preview(d, x, y, alt, shift));

    const bar = d.bar, dx = x - d.x + view.scrollLeft - d.scroll;
    const across = vertical || d.edge === 'move' && view.scrollTop !== d.scrollTop;
    const hit = across ? hitLayer(d.layout, y - el.getBoundingClientRect().top, true, bar.lane) : undefined;
    d.activeSlot = hit?.slot;
    const anchor = d.edge === 'right' ? bar.end : bar.start;
    const raw = anchor + dx / d.scale;
    const preserve = d.edge === 'move' && (shift || !alt && vertical && Math.abs(dx) <= 5);
    const time = alt || preserve || !useShortcuts.getState().snap ? Math.round(raw)
      : snapToBoundary(raw, project.output.fps, d.scale, d.boundaries, d.edge === 'move' ? bar.end - bar.start : 0);
    const range = preserve || !dx ? bar : dragAnnotation(bar, d.edge, time, project.output.fps);
    const drop = hit ? logicalDrop(d.layout, hit, start + (x - el.getBoundingClientRect().left) / d.scale, bar, range)
      : { index: bar.lane, slot: bar.slot };
    const invalid = !drop.insert && !!d.track.rows[drop.index]?.locked;
    if (d.drop?.index !== drop.index || d.drop.slot !== drop.slot || d.drop.insert !== drop.insert || d.drop.below !== drop.below ||
      d.drop.band !== drop.band || d.drop.before !== drop.before || d.drop.line !== drop.line ||
      d.range?.start !== range.start || d.range.end !== range.end) {
      d.drop = drop; d.range = range; d.invalid = invalid;
      scheduleDrag(() => editProject(edits => {
        if (!invalid) dropVisualBar(edits, d.track, bar, drop, range);
      }, true));
    }
    const label = invalid ? tr('common.locked') : drop.insert ? tr('track.new') : 'V' + (d.track.lanes - drop.index);
    const text = range.end - range.start > MAX_SPAN_MS + 1e-7 && !preserve ? tr('timing.overLimit') :
      label + ' · ' + tr('time.span', { start: seconds(range.start), end: seconds(range.end) });
    setHint({ x, y, text });
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.x) < 4 && (d.edge !== 'move' || Math.abs(e.clientY - d.y) < 5)) return;
      d.moved = true;
      hold({ start, duration, scale });
      beginEdit();
    }
    if (!e.shiftKey && Math.abs(e.clientX - d.x) > 5 && useEditor.getState().follow) setFollow(false);
    preview(d, e.clientX, e.clientY, e.altKey, e.shiftKey);
  };
  const showRows = expanded;
  const seam = drop?.line ?? reorder?.line;
  return <div className="annotation-track">
    <TrackRow track="annotations" label={tr('annotation.marker')} bodyHeight={0} headingHeight={28} header={<>
    <Button variant="ghost" size="sm" icon={expanded ? 'expand_more' : 'chevron_right'}
      aria-expanded={expanded} aria-label={expanded ? tr('annotation.collapse') : tr('annotation.expandAll')} onClick={() => setExpanded(!expanded)} />
    <Button variant="ghost" size="sm" className="track-label" icon="add" aria-label={tr('annotation.addAtMove')}
      disabled={busy || !project.segments.length || master.locked || track.rows[selected]?.locked} onClick={add}>
      <span>{track.rows.length > 0 ? tr('annotation.trackCount', { count: lanes }) : tr('annotation.marker')}</span></Button>
    </>}>
      <div className="layer-toolbar"><LayerTools disabled={busy || master.locked} locked={!!track.rows[selected]?.locked} reveal={showBar} insert={() => insert(0)} /></div>
    </TrackRow>
    <div className="layer-stack">
      <LayerHeaders track={track} seam={seam} disabled={busy || master.locked} target={target} layout={layout} toggleStack={toggleStack}
        scroll={scroll} selected={selected} select={select} insert={insert} reorder={setReorder} resize={setResize}
        invalid={drag.current?.invalid} moving={reorder?.from} renderScene={renderScene}
        onHeightChange={(id, height) => setHeights(prev => ({ ...prev, [id]: height }))} />
      <div className="layer-overlay" ref={lane} onPointerMove={move} data-disabled={master.hidden}
        onPointerUp={e => { if (e.pointerId === drag.current?.pointer) stop(); }}
        onPointerCancel={() => stop(true)} onLostPointerCapture={e => { if (e.target === lane.current) stop(true); }}>
        {showRows && bars.map(bar => {
          const active = drag.current?.bar.key === bar.key && !!drag.current?.moved;
          const row = active && target !== undefined ? target : bar.lane;
          const { top, unit, display } = layout.rows[row];
          const slot = (active ? drag.current?.activeSlot : undefined) ?? display?.get(bar.key) ?? bar.slot;
          const interval = active ? drag.current?.range ?? bar : bar;
          if (!active && (bar.end <= left || bar.start >= right)) return null;
          const overlay = bar.kind === 'overlay' ? bar.overlay : null;
          const image = overlay?.kind === 'image' && project.edits.assets?.find(a => a.id === overlay.assetId)?.source;
          const name = bar.kind === 'nag' ? nagInfo(bar.cls).label : bar.kind === 'mark' ? shapeNames[bar.mark.shape] :
            bar.overlay.kind === 'image' ? tr('overlay.outputImage') : bar.overlay.text.trim().slice(0, 48) || tr('overlay.text');
          const label = bar.kind === 'overlay' ? (bar.overlay.kind === 'image' ? name : tr('overlay.outputText', { name })) : tr('annotation.barLabel', { ply: bar.ply, square: bar.square, name });
          const icon = bar.kind === 'nag' ? <img src={nagImage(bar.cls)} alt="" draggable={false} /> :
            bar.kind === 'mark' ? <MarkIcon mark={bar.mark} project={project} /> :
            image && image.kind === 'embedded' ? <img src={image.data} alt="" draggable={false} /> : 'description';
          // Keep the icon and label readable when the head of a long span is offscreen.
          const from = Math.max(left, interval.start), to = Math.min(right, interval.end);
          // Scroll positions round to CSS pixels even when the last frame does not.
          const cutLeft = (left - interval.start) * scale > .5, cutRight = (interval.end - right) * scale > .5;
          const width = Math.max(4, (to - from) * scale);
          const locked = busy || bar.locked;
          const canRemove = !locked && (bar.kind !== 'nag' || !trackState(project, effectTrack(project.segments[bar.ply - 1].objectId, 'target')).locked);
          const mode = overlay ? tr('annotation.byTime') : bar.span?.mode === 'moves' ? tr('annotation.moveCount', { count: bar.span.steps }) : bar.span?.mode === 'end' ? tr('annotation.toEnd') :
            bar.span ? tr('annotation.byTime') : tr('annotation.defaultTiming');
          return <Button key={bar.key} variant="plain" icon={icon} className="annotation-bar" aria-label={label} aria-haspopup="menu"
            aria-pressed={selectedKeys.includes(bar.key)}
            data-annotation-key={bar.key} data-kind={bar.kind} data-overlay={overlay?.kind} data-locked={locked} data-hidden={bar.hidden} data-dragging={active} data-invalid={active && drag.current?.invalid} data-slot={slot}
            data-cut-left={cutLeft} data-cut-right={cutRight} data-lane={row} data-mode={overlay ? 'time' : bar.span?.mode || 'wait'}
            style={{ left: (from - start) * scale, width, top: top + slot * unit + 4, height: unit - 7 }}
            aria-description={mode + ' · ' + lengthLabel(bar) + (locked ? tr('track.lockedSuffix') : '')}
            onPointerDown={e => begin(e, bar)} onClick={e => { if (e.detail === 0 && !busy) open(bar); }}
            onKeyDown={e => {
              if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault(); e.stopPropagation();
                if (!drag.current && canRemove) remove(bar);
              } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
                e.preventDefault(); e.stopPropagation();
                if (drag.current || locked) return;
                changeLayer(bar, e.key === 'Home' ? -1 : e.key === 'End' ? lanes : row + (e.key === 'ArrowUp' ? -1 : 1), e.key.startsWith('Arrow'));
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault(); e.stopPropagation();
                if (drag.current || locked) return;
                const edge = e.shiftKey ? 'right' : e.altKey ? 'left' : 'move';
                const time = (edge === 'right' ? bar.end : bar.start) + (e.key === 'ArrowLeft' ? -1 : 1) * 1000 / project.output.fps;
                editProject(edits => setAnnotationRange(edits, bar, dragAnnotation(bar, edge, time, project.output.fps)));
              }
            }}
            onContextMenu={e => {
              if (busy || useEditor.getState().editing) return;
              showContextMenu(e, label, <>
                <Action icon="tune" label={overlay ? overlay.kind === 'text' ? tr('overlay.editText') : tr('overlay.editImage') : tr('marker.edit')} run={() => open(bar)} />
                <Action icon="first_page" label={overlay ? tr('clip.goToStart') : tr('marker.goToStart')} run={() => seekTime(bar.start)} />
                <Action icon="last_page" label={overlay ? tr('clip.goToEnd') : tr('marker.goToEnd')} run={() => seekTime(bar.end)} />
                <Divider />
                {bar.kind === 'nag' && <AnimationActions clip={project.clips.find(c => c.id === bar.clipId)} />}
                <LayerActions bar={bar} track={track} disabled={locked} move={(to, step) => changeLayer(bar, to, step)} />
                <Divider />
                {bar.kind !== 'overlay' && <>
                  <Action icon="last_page" label={tr('annotation.extendToEnd')} disabled={locked || bar.span?.mode === 'end'}
                    run={() => setMode(bar, { mode: 'end' })} />
                  <Action icon="restart_alt" label={tr('annotation.resetTiming')} disabled={locked || !bar.span} run={() => setMode(bar)} />
                </>}
                <Action icon="delete" label={overlay ? tr('overlay.delete') : tr('marker.delete')} shortcut="Del" danger disabled={!canRemove} run={() => remove(bar)} />
              </>, lengthLabel(bar));
            }}>
            {width >= 46 && <span className="annotation-caption">{bar.kind === 'overlay' ? name : bar.square}{!overlay && width >= 96 && ' · ' + name}</span>}
            {width >= 155 && (overlay || bar.span) && <span className="annotation-duration">{overlay || bar.span?.mode === 'time' ? tr('unit.shortSeconds', { value: seconds(interval.end - interval.start) }) : mode}</span>}
            {!locked && <>
              {!cutLeft && <i className="clip-edge left" data-edge="left" />}
              {!cutRight && <i className="clip-edge right" data-edge="right" />}
            </>}
          </Button>;
        })}
      </div>
    </div>
    {hint && createPortal(<div className="annotation-drag-hint" style={{
      left: Math.min(window.innerWidth - 218, Math.max(6, hint.x - 106)), top: Math.max(6, hint.y - 42)
    }}>{hint.text}</div>, document.body)}
  </div>;
}
