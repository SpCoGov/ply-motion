import { tr, localizedTable } from '../lib/i18n.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { selectCamera, selectObject, selectTimelineItems, setFollow } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { beginEdit, scheduleDrag, finishEdit, editProject, deleteTimelineSelection } from '../app/edits.ts';
import { shortcutCommand, useShortcuts } from './shortcut-store';
import { snapToBoundary } from '../lib/playback.ts';
import { useEditor, type Clip } from './store';
import { editable, clipTimeLimit, trackState, effectTrack, clipTrack } from '../lib/editing.ts';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';
import type { SceneRenderer } from './layer-headers';
import { TrackRow } from './track-row';
import { effectNames as names, objectName } from '../lib/chess-labels.ts';
import { pieceSource } from '../lib/board.ts';
import type { Color, PieceSymbol } from '../lib/types.ts';
import { TimelineScrollbar } from './timeline-scrollbar';
import { WorkAreaBar, WorkAreaFields, WorkAreaTools } from './work-area';
import { workBounds } from '../lib/work-area';
import { projectTimeMap } from '../lib/project.ts';
import { activeAudioIds, soundBuffers, type SoundBuffers } from '../lib/audio.ts';
import { AudioMeter } from './audio-meter';
import { AnnotationTrack, type AnnotationView } from './annotation-track';
import { CameraTracks } from './camera-tracks';
import { MusicTrack } from './music-track';
import { useTimelineMedia } from './timeline-media';
import { MoveSegments } from './move-segments';
import { showClipMenu, showTimeMenu } from './timeline-menu';

const LABEL = 150;
const groups = localizedTable(() => ({ w: tr('chess.whitePieces'), b: tr('chess.blackPieces') }));
const clipName = (clip: Clip) => clip.effect === 'sound' ? clip.params.sound === 'capture' ? tr('audio.captureSound') : tr('audio.moveSound') : names[clip.effect];

function Timecode() {
  const time = useEditor(s => s.timeMs), duration = useEditor(s => s.durationMs);
  const seek = (seconds: number) => {
    // A decimal like 1.019 must land on 1019 ms, not just before the boundary.
    const ms = seconds * 1000;
    seekTime(Math.abs(ms - Math.round(ms)) < 1e-7 ? Math.round(ms) : ms);
    window.dispatchEvent(new Event('plymotion-reveal-time'));
  };
  return <div className="timeline-transport" role="group" aria-label={tr('timeline.timecode')}>
    <NumberField id="timePosition" label={tr('playback.time')}
      value={time / 1000} min={0} max={Math.ceil(duration) / 1000} digits={3} step={.001} dragStep={.05} change={seek} cancel={seek} />
    <span aria-hidden="true">/</span><output aria-label={tr('timeline.totalDuration')}>{tr('unit.shortSeconds', { value: (duration / 1000).toFixed(3) })}</output>
  </div>;
}

export function TimelinePanel() {
  const snap = useShortcuts(s => s.snap);
  const project = useEditor(s => s.project)!, ply = useEditor(s => s.ply);
  const chesscom = useEditor(s => s.chesscom);
  const pieceIcon = (type: PieceSymbol, color: Color) => <img className="piece-icon" src={pieceSource(type, color, chesscom)} alt="" draggable={false} />;
  const [waveforms, setWaveforms] = useState<SoundBuffers>({});
  const selected = useEditor(s => s.selectedObjectId), selectedClips = useEditor(s => s.selectedClipIds), follow = useEditor(s => s.follow);
  const selectedBeats = useEditor(s => s.selectedBeatTimes);
  const [zoomScale, setScale] = useState(.12), [scope, setScope] = useState<'all' | 'move'>('all');
  const [heldView, holdView] = useState<AnnotationView | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState({ left: 0, width: 1000 });
  const scroll = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), ruler = useRef<HTMLDivElement>(null);
  const dragging = useRef(false), zoomAnchor = useRef<{ time: number; x: number } | null>(null);
  const clipDrag = useRef<{ x: number; scroll: number; mode: string; clips: Clip[]; active: Clip; scale: number; boundaries: number[]; moved: boolean } | null>(null);
  const [selectionBox, setSelectionBox] = useState<{ left: number; top: number; width: number; height: number; ids: (string | number)[] } | null>(null);
  const selectionFrame = useRef(0), selectionDrag = useRef<{ x: number; y: number; clientX: number; clientY: number; pointer: number; moved: boolean; base: (string | number)[]; ids: (string | number)[];
    targets: { id: string | number; left: number; right: number; top: number; bottom: number }[] } | null>(null);
  const highlighted = selectionBox?.ids || selectedClips;
  const model = useMemo(() => {
    const map = projectTimeMap(project);
    const byMove = new Map(project.segments.map(s => [s.id, [] as typeof project.clips]));
    const starts = new Map(project.segments.map((s, i) => [s.id, map.ranges[i].start]));
    const independent = [];
    for (const clip of project.clips) {
      // A deferred badge exit can be visible long after its source segment has scrolled away.
      if (clip.moveId === null || clip.spanControlled) independent.push({ ...clip, at: (starts.get(clip.moveId ?? '') ?? 0) + clip.startMs });
      else byMove.get(clip.moveId)!.push(clip);
    }
    return { map, byMove, independent };
  }, [project]);
  const current = model.map.ranges[Math.max(0, ply - 1)];
  const start = heldView?.start ?? (scope === 'move' ? current?.start || 0 : 0);
  const duration = heldView?.duration ?? (scope === 'move' ? (current?.end || 0) - start : model.map.duration);
  const area = project.edits.workArea, bounds = workBounds(area, model.map.duration);
  const viewport = Math.max(1, view.width - LABEL);
  // Keep space to extend the end while keeping the last clip visible at maximum scroll.
  const tailPixels = scope === 'all' ? viewport / 11 : 0;
  const minScale = (viewport - tailPixels) / Math.max(1, duration), maxScale = Math.max(.4, minScale * 32);
  const scale = heldView?.scale ?? Math.max(minScale, Math.min(maxScale, zoomScale));
  const extent = duration + tailPixels / scale;
  const width = Math.max(viewport, extent * scale);
  const visibleFrom = Math.min(Math.max(0, extent - viewport / scale), view.left / scale);
  const visibleTo = Math.min(extent, visibleFrom + viewport / scale);
  const minSpan = Math.min(extent, Math.max(viewport / maxScale, extent * 28 / viewport));
  const leftTime = start + Math.max(0, view.left - 20) / scale;
  const rightTime = start + (view.left + view.width - LABEL + 20) / scale;
  const beats = trackState(project, 'beats').hidden ? [] : project.edits.beats || [];
  const rulerBeats = beats.filter(t => t >= leftTime && t <= rightTime && t <= start + duration);
  const ranges = model.map.ranges.filter(r => r.end >= leftTime && r.start <= rightTime && r.end > start && r.start < start + duration);
  const clips = [...ranges.flatMap(range => model.byMove.get(project.segments[range.index].id)!.map(clip => ({ ...clip, at: range.start + clip.startMs }))),
    ...model.independent]
    .filter(clip => clip.effect !== 'land' && !clip.hidden && clip.at + clip.durationMs >= start && clip.at <= start + duration && (clip.at + clip.durationMs >= leftTime && clip.at <= rightTime || clipDrag.current?.clips.some(c => c.id === clip.id)));
  const toggle = (id: string) => setOpen(values => { const next = new Set(values); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const focus = useEditor(s => s.inspection);
  useLayoutEffect(() => {
    if (focus?.kind !== 'shakes' && focus?.kind !== 'camera') return;
    const area = scroll.current!, track = area.querySelector<HTMLElement>('[data-track-id="camera"]');
    if (!track) return;
    const target = focus.kind === 'shakes' ? track.querySelector<HTMLElement>('[data-shake-id="' + CSS.escape(focus.ids.at(-1)!) + '"]') : null;
    const row = (target ?? track).getBoundingClientRect(), bounds = area.getBoundingClientRect();
    const top = bounds.top + ruler.current!.parentElement!.clientHeight;
    if (row.top < top) area.scrollTop += row.top - top;
    else if (row.bottom > bounds.bottom) area.scrollTop += row.bottom - bounds.bottom + 4;
  }, [focus]);
  const audioIds = [...activeAudioIds(project.edits)].join(',');
  useEffect(() => {
    let active = true;
    setWaveforms({});
    soundBuffers(project).then(buffers => { if (active) setWaveforms(buffers); }).catch(console.error);
    return () => { active = false; };
  }, [project.edits.assets, audioIds]);
  useEffect(() => {
    const object = project.objects.find(o => o.id === selected);
    if (object && object.kind !== 'audio') setOpen(values => new Set([...values, object.group, object.id]));
  }, [selected]);
  useLayoutEffect(() => {
    if (!selected) return;
    const el = scroll.current!, row = el.querySelector(`[data-object-track="${CSS.escape(selected)}"]`);
    if (!row) return;
    const box = row.getBoundingClientRect(), area = el.getBoundingClientRect();
    const rulerHeight = ruler.current!.parentElement!.clientHeight;
    if (box.top < area.top + rulerHeight) el.scrollTop += box.top - area.top - rulerHeight;
    else if (box.bottom > area.bottom) el.scrollTop += box.bottom - area.bottom;
  }, [selected, open]);
  useLayoutEffect(() => {
    const el = scroll.current!;
    const observe = new ResizeObserver(() => setView({ left: el.scrollLeft, width: el.clientWidth })); observe.observe(el);
    return () => observe.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (zoomAnchor.current) {
      scroll.current!.scrollLeft = (zoomAnchor.current.time - start) * scale - zoomAnchor.current.x;
      zoomAnchor.current = null;
    }
    setView({ left: scroll.current!.scrollLeft, width: scroll.current!.clientWidth });
  }, [scale, start, duration]);
  useEffect(() => {
    const update = () => {
      const state = useEditor.getState(), x = (state.timeMs - start) * scale;
      if (head.current) { head.current.style.left = `${LABEL + x}px`; head.current.hidden = x < 0 || state.timeMs > start + duration; }
      ruler.current?.setAttribute('aria-valuenow', String(state.timeMs));
      ruler.current?.setAttribute('aria-valuetext', tr('time.secondsLabel', { value: (state.timeMs / 1000).toFixed(3) }));
      const el = scroll.current!;
      const revealBeat = !state.playing && !state.editing && state.selectedBeatTimes.includes(state.timeMs);
      if ((state.playing && state.follow || revealBeat) && !dragging.current && (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - LABEL - 40)) el.scrollLeft = Math.max(0, x - 40);
    };
    update(); return useEditor.subscribe(update);
  }, [scale, start, duration]);
  const zoom = (value: number, x = (view.width - LABEL) / 2) => {
    value = Math.max(minScale, Math.min(viewport / Math.max(1, minSpan), value));
    if (value === scale) return;
    zoomAnchor.current = { time: start + (scroll.current!.scrollLeft + x) / scale, x };
    setScale(value);
  };
  const setViewport = (from: number, to: number) => {
    if (to <= from) return;
    setFollow(false);
    if (from === 0 && to === extent) {
      zoomAnchor.current = null;
      scroll.current!.scrollLeft = 0;
      setScale(0);
      return;
    }
    const nextScale = viewport / (to - from);
    if (Math.abs(nextScale - scale) < 1e-10) scroll.current!.scrollLeft = from * scale;
    else { zoomAnchor.current = { time: start + from, x: 0 }; setScale(nextScale); }
  };
  useEffect(() => {
    const el = scroll.current!;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();
        zoom(scale * (event.deltaY > 0 ? .9 : 1.1), Math.max(0, event.clientX - el.getBoundingClientRect().left - LABEL));
      } else if (follow) setFollow(false);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    const keyboardZoom = (event: Event) => {
      const command = (event as CustomEvent).detail;
      if (command === 'fit') { setViewport(0, extent); return; }
      const x = (useEditor.getState().timeMs - start) * scale - el.scrollLeft;
      zoom(scale * (command === 'zoomIn' ? 1.25 : .8), x < 0 || x > viewport ? viewport / 2 : x);
    };
    window.addEventListener('plymotion-zoom', keyboardZoom);
    const reveal = () => {
      const x = (useEditor.getState().timeMs - start) * scale;
      if (x < el.scrollLeft + 15 || x > el.scrollLeft + viewport - 15) el.scrollLeft = Math.max(0, x - viewport / 2);
    };
    window.addEventListener('plymotion-reveal-time', reveal);
    return () => { el.removeEventListener('wheel', wheel); window.removeEventListener('plymotion-zoom', keyboardZoom); window.removeEventListener('plymotion-reveal-time', reveal); };
  }, [scale, start, follow, viewport, minSpan, extent]);
  const timeAt = (x: number, alt = false, limit = duration) => {
    const el = scroll.current!, offset = x - el.getBoundingClientRect().left - LABEL + el.scrollLeft;
    const raw = start + offset / scale;
    const time = snap && !alt ? snapToBoundary(raw, project.output.fps, scale, rulerBeats) : raw;
    return Math.max(start, Math.min(start + limit, time));
  };
  const mediaDrop = useTimelineMedia(start, scale, LABEL, (x, alt) => timeAt(x, alt, extent));
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const el = scroll.current!, rect = el.getBoundingClientRect();
    if (event.clientX > rect.right - 16) el.scrollLeft += 24;
    else if (event.clientX < rect.left + LABEL + 16) el.scrollLeft -= 24;
    seekTime(timeAt(event.clientX, event.altKey));
  };
  const pickClip = (clip: typeof clips[number], additive: boolean) => {
    selectObject(clip.objectId, clip.id, additive);
    // Seeking a deselected clip can switch the inspector back to its move.
    if (!additive || !selectedClips.includes(clip.id)) seekTime(clip.at);
  };
  const startClip = (event: PointerEvent<HTMLButtonElement>, clip: typeof clips[number]) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    if (additive || !editable(clip, project)) { pickClip(clip, additive); return; }
    if (!selectedClips.includes(clip.id)) selectObject(clip.objectId, clip.id);
    const mode = (event.target as HTMLElement).dataset.edge || 'move';
    const selected = mode === 'move' ? project.clips.filter(c => useEditor.getState().selectedClipIds.includes(c.id) && editable(c, project) && (c.moveId === null) === (clip.moveId === null)) : [clip];
    beginEdit(); setFollow(false); event.currentTarget.setPointerCapture(event.pointerId);
    const boundaries = project.clips.filter(c => c.moveId === clip.moveId && !selected.some(s => s.id === c.id)).flatMap(c => [c.startMs, c.startMs + c.durationMs]);
    // Clip coordinates are relative to the move. Snap a dragged chess move's
    // landing to a beat, and other clips (e.g. sound) by their leading edge.
    const origin = clip.at - clip.startMs + (mode === 'move' && clip.effect === 'move' ? clip.durationMs : 0);
    for (const beat of beats) boundaries.push(beat - origin);
    clipDrag.current = { x: event.clientX, scroll: scroll.current!.scrollLeft, mode, clips: selected, active: clip, scale, moved: false, boundaries };
  };
  const moveClip = (event: PointerEvent<HTMLButtonElement>) => {
    const d = clipDrag.current, el = scroll.current!; if (!d || !useEditor.getState().editing) return;
    if (Math.abs(event.clientX - d.x) < 2 && !d.moved) return;
    d.moved = true;
    const rect = el.getBoundingClientRect();
    if (event.clientX > rect.right - 16) el.scrollLeft += 20;
    else if (event.clientX < rect.left + LABEL + 16) el.scrollLeft -= 20;
    let delta = (event.clientX - d.x + el.scrollLeft - d.scroll) / d.scale;
    const anchor = d.mode === 'right' ? d.active.startMs + d.active.durationMs : d.active.startMs;
    if (snap && !event.altKey) delta = snapToBoundary(anchor + delta, project.output.fps, d.scale, d.boundaries) - anchor;
    const frame = 1000 / project.output.fps;
    if (d.mode === 'move') delta = Math.max(-Math.min(...d.clips.map(c => c.startMs)), Math.min(delta, ...d.clips.map(c => clipTimeLimit(c) - c.startMs - c.durationMs)));
    else if (d.mode === 'left') delta = Math.max(-d.active.startMs, Math.min(delta, d.active.durationMs - frame));
    else delta = Math.max(frame - d.active.durationMs, Math.min(delta, clipTimeLimit(d.active) - anchor, 60000 - d.active.durationMs));
    scheduleDrag(() => editProject(edits => {
      for (const c of d.clips) edits.clips[c.id] = { ...edits.clips[c.id],
        startMs: c.startMs + (d.mode === 'right' ? 0 : delta),
        durationMs: c.durationMs + (d.mode === 'right' ? delta : d.mode === 'left' ? -delta : 0) };
    }, true));
  };
  const endClip = (cancel = false) => { const d = clipDrag.current; if (d) { clipDrag.current = null; finishEdit(cancel); if (!cancel && !d.moved) { const range = model.map.ranges[project.segments.findIndex(s => s.id === d.active.moveId)]; seekTime((range?.start || 0) + d.active.startMs); } } };
  useEffect(() => () => endClip(true), []);
  const updateSelection = () => {
    const d = selectionDrag.current, el = scroll.current; if (!d || !el) return;
    const r = el.getBoundingClientRect(), rulerHeight = ruler.current!.parentElement!.clientHeight;
    const x = Math.max(r.left + LABEL, Math.min(r.left + el.clientWidth, d.clientX)) - r.left + el.scrollLeft;
    const y = Math.max(r.top + rulerHeight, Math.min(r.top + el.clientHeight, d.clientY)) - r.top + el.scrollTop;
    if (!d.moved && Math.hypot(x - d.x, y - d.y) < 3) return;
    d.moved = true;
    const left = Math.min(d.x, x), top = Math.min(d.y, y), right = Math.max(d.x, x), bottom = Math.max(d.y, y);
    d.ids = [...new Set([...d.base, ...d.targets.filter(t => t.left <= right && t.right >= left && t.top <= bottom && t.bottom >= top).map(t => t.id)])];
    setSelectionBox({ left, top, width: right - left, height: bottom - top, ids: d.ids });
  };
  const endSelection = (cancel = false) => {
    const d = selectionDrag.current; if (!d) return;
    selectionDrag.current = null; cancelAnimationFrame(selectionFrame.current); setSelectionBox(null);
    if (scroll.current?.hasPointerCapture(d.pointer)) scroll.current.releasePointerCapture(d.pointer);
    if (!cancel) selectTimelineItems(d.ids.filter((id): id is string => typeof id === 'string'), d.ids.filter((id): id is number => typeof id === 'number'));
  };
  useEffect(() => () => endSelection(true), [project, scale, start, open]);
  const startSelection = (event: PointerEvent<HTMLDivElement>) => {
    const el = event.currentTarget, r = el.getBoundingClientRect();
    if (event.button === 0 && (event.target as Element).matches('.camera-lane, .camera-keys')) {
      event.preventDefault(); el.focus({ preventScroll: true });
      selectCamera();
      return;
    }
    if (event.button !== 0 || event.clientX < r.left + LABEL || event.clientX >= r.left + el.clientWidth || (event.target as Element).closest('button,input,select,.track-name,.timeline-ruler,.timeline-playhead')) return;
    event.preventDefault(); el.focus({ preventScroll: true }); setFollow(false);
    const content = el.querySelector('.timeline-content')!.getBoundingClientRect();
    const starts = new Map(project.segments.map((s, i) => [s.id, model.map.ranges[i].start]));
    // Include offscreen time ranges so edge scrolling works with virtualized clip buttons.
    const candidates = project.clips.filter(c => c.effect !== 'land' && !c.hidden && !trackState(project, clipTrack(project, c)).locked)
      .map(c => ({ clip: c, at: (c.moveId ? starts.get(c.moveId)! : 0) + c.startMs }))
      .filter(c => c.at + c.clip.durationMs >= start && c.at <= start + duration);
    const targets: NonNullable<typeof selectionDrag.current>['targets'] = [...el.querySelectorAll<HTMLElement>('[data-clip-object]')].flatMap(lane => {
      const row = lane.getBoundingClientRect();
      return candidates.filter(c => c.clip.objectId === lane.dataset.clipObject &&
        (!lane.dataset.audioTrack || (project.edits.audio?.[c.clip.id]?.trackId ?? 'audio:sfx') === lane.dataset.audioTrack) && (!lane.dataset.clipEffect || c.clip.effect === lane.dataset.clipEffect)).map(({ clip, at }) => {
        const left = row.left - content.left + (at - start) * scale;
        return { id: clip.id, left, right: left + Math.max(3, clip.durationMs * scale), top: row.top - content.top + 5, bottom: row.bottom - content.top - 5 };
      });
    });
    const beatLane = el.querySelector<HTMLElement>('[data-track-id="beats"] .track-lane'), beatState = trackState(project, 'beats');
    if (beatLane && !beatState.locked && !beatState.hidden) {
      const row = beatLane.getBoundingClientRect(), centerY = row.top - content.top + beatLane.clientHeight / 2;
      for (const time of project.edits.beats || []) if (time >= start && time <= start + duration) {
        const centerX = row.left - content.left + (time - start) * scale;
        targets.push({ id: time, left: centerX - 7, right: centerX + 7, top: centerY - 13, bottom: centerY + 13 });
      }
    }
    const base = event.shiftKey || event.ctrlKey || event.metaKey ? [...selectedClips, ...selectedBeats] : [];
    selectionDrag.current = { x: event.clientX - r.left + el.scrollLeft, y: event.clientY - r.top + el.scrollTop,
      clientX: event.clientX, clientY: event.clientY, pointer: event.pointerId, moved: false, base, ids: base, targets };
    el.setPointerCapture(event.pointerId);
    const scrollSelection = () => {
      const d = selectionDrag.current; if (!d) return;
      const area = el.getBoundingClientRect(), x = el.scrollLeft, y = el.scrollTop;
      if (d.moved) {
        el.scrollLeft += d.clientX > area.right - 16 ? 16 : d.clientX < area.left + LABEL + 16 ? -16 : 0;
        el.scrollTop += d.clientY > area.bottom - 16 ? 12 : d.clientY < area.top + ruler.current!.parentElement!.clientHeight + 16 ? -12 : 0;
        if (x !== el.scrollLeft || y !== el.scrollTop) updateSelection();
      }
      selectionFrame.current = requestAnimationFrame(scrollSelection);
    };
    selectionFrame.current = requestAnimationFrame(scrollSelection);
  };
  const bars = (items: typeof clips, detail: boolean) => items.map(clip => {
    const state = trackState(project, effectTrack(clip.objectId, clip.effect)), active = highlighted.includes(clip.id);
    const icon = clip.params.piece ? pieceIcon(clip.params.piece.type, clip.params.piece.color) : 'timeline';
    return <Button variant="plain" icon={icon} key={clip.id} data-clip-id={clip.id} data-locked={state.locked} data-disabled={state.hidden || state.muted}
      className={`timeline-clip event-${clip.effect}${active ? ' selected' : ''}${clip.kind === 'event' ? ' is-event' : ''}`} aria-pressed={active}
      aria-label={tr('clip.at', { name: clipName(clip), time: (clip.at / 1000).toFixed(3) })} aria-description={tr('clip.duration', { duration: clip.durationMs.toFixed(1) })}
      aria-haspopup="menu" onContextMenu={event => showClipMenu(event, clip, clipName(clip))}
      style={{ left: (clip.at - start) * scale, width: Math.max(clip.durationMs * scale, 3) }}
      onPointerDown={e => startClip(e, clip)} onPointerMove={moveClip} onPointerUp={() => endClip()} onPointerCancel={() => endClip(true)} onLostPointerCapture={() => endClip(true)}
      onClick={e => { if (e.detail === 0) pickClip(clip, e.shiftKey || e.ctrlKey || e.metaKey); }}>
      {detail && clip.effect !== 'sound' && <span>{clipName(clip)}</span>}
      {editable(clip, project) && (clip.effect !== 'sound' || clip.durationMs * scale >= 18) && <><i className="clip-edge left" data-edge="left" /><i className="clip-edge right" data-edge="right" /></>}
    </Button>;
  });
  const renderScene: SceneRenderer = (row, { grip, actions, moving, onHeightChange }) => {
    const { id, expanded } = row;
    const common = { track: id, extraActions: actions, 'data-moving': moving, onHeightChange };
    if (row.kind === 'group') {
      const color = id.slice(6) as Color, name = groups[color];
      return <TrackRow {...common} label={name} className="track-group" header={
        <Button {...grip} variant="ghost" size="sm" icon={expanded ? 'expand_more' : 'chevron_right'}
          aria-expanded={expanded} onClick={() => toggle(color)}>{name}</Button>}>
        <div className="track-lane" />
      </TrackRow>;
    }
    const object = project.objects.find(o => o.id === id)!, label = objectName(object);
    const items = clips.filter(c => c.objectId === id);
    return <div className="scene-object" data-parent={row.parent} data-last={row.last} data-expanded={expanded}>
      <TrackRow {...common} label={label} className={selected === id ? 'selected-track' : ''} data-object-track={id}
        header={<>
          <Button variant="ghost" size="sm" icon={expanded ? 'expand_more' : 'chevron_right'} aria-label={tr('common.expand', { label })}
            aria-expanded={expanded} onClick={() => toggle(id)} />
          <Button {...grip} variant="ghost" size="sm" icon={object.initialType && object.color ? pieceIcon(object.initialType, object.color) : 'dashboard'}
            aria-pressed={focus?.kind === 'objects' ? focus.ids.includes(id) : selected === id} onClick={event => selectObject(id, null, event.ctrlKey || event.metaKey || event.shiftKey)}><span>{label}</span></Button>
        </>}>
        <div className="track-lane" data-clip-object={expanded ? undefined : id}>
          {!expanded && bars(items, false)}
        </div>
      </TrackRow>
      {row.effects.map(effect => <TrackRow key={effect} track={effectTrack(id, effect)} label={`${label} ${names[effect]}`}
        className="effect-row" header={names[effect]} onHeightChange={onHeightChange}>
        <div className="track-lane" data-clip-object={id} data-clip-effect={effect}>{bars(items.filter(c => c.effect === effect), true)}</div>
      </TrackRow>)}
    </div>;
  };
  const tickStep = scale >= .2 ? 250 : scale >= .08 ? 1000 : Math.ceil(60 / scale / 5000) * 5000;
  const ticks = Array.from({ length: Math.max(0, Math.ceil((rightTime - leftTime) / tickStep) + 1) }, (_, i) => Math.ceil(leftTime / tickStep) * tickStep + i * tickStep).filter(t => t <= start + extent);
  return <div className="panel-body timeline-panel" tabIndex={-1} onKeyDown={e => {
    if ((e.target as HTMLElement).closest('input,select')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endSelection(true); endClip(true); }
    if (selectionDrag.current) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteTimelineSelection(); }
  }}><div className="timeline-toolbar"><Timecode />
    <AudioMeter id="master" />
    <label><input aria-label={tr('playback.follow')} type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />{tr('playback.follow')}</label>
    <WorkAreaFields {...bounds} /></div>
    <div ref={scroll} id="timeline-scroll-area" className="timeline-scroll" tabIndex={-1} onPointerDown={startSelection} {...mediaDrop.events}
      onContextMenu={event => {
        if ((event.target as Element).closest('button,input,select,.track-name')) return;
        showTimeMenu(event, timeAt(event.clientX, event.altKey, extent), () => setViewport(0, extent), scope, () => {
          setScope(scope === 'all' ? 'move' : 'all');
          scroll.current!.scrollLeft = 0;
        });
      }}
      onPointerMove={e => { if (selectionDrag.current) { selectionDrag.current.clientX = e.clientX; selectionDrag.current.clientY = e.clientY; updateSelection(); } }}
      onPointerUp={() => endSelection()} onPointerCancel={() => endSelection(true)} onLostPointerCapture={() => endSelection(true)}
      onScroll={e => { setView({ left: e.currentTarget.scrollLeft, width: e.currentTarget.clientWidth }); updateSelection(); }}>
      <div className="timeline-content" style={{ width: width + LABEL }}>
        {mediaDrop.guide}
        <div className="timeline-row timeline-ruler">
          <WorkAreaTools duration={bounds.end - bounds.start} marked={!!area} fit={() => setViewport(0, extent)} />
          <div ref={ruler} className="track-lane" role="slider" tabIndex={0}
          aria-label={tr('timeline.playheadLabel')} aria-valuemin={start} aria-valuemax={start + duration}
          onKeyDown={e => { const command = shortcutCommand(e.nativeEvent); if (command === 'first' || command === 'last') { e.preventDefault(); e.stopPropagation(); seekTime(command === 'first' ? start : start + duration); } }}
          onPointerDown={e => { if (e.button !== 0) return; dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); drag(e); }}
          onPointerMove={e => { if (dragging.current) drag(e); }} onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }}>
          {ticks.map(t => <span key={t} style={{ left: (t - start) * scale }}>{(t / 1000).toFixed(tickStep < 1000 ? 2 : 0)}</span>)}
          {rulerBeats.map(t => <i key={t} aria-hidden="true" className="ruler-beat" data-selected={selectedBeats.includes(t)} style={{ left: (t - start) * scale }} />)}
          </div>
          {scope === 'all' && <WorkAreaBar area={area} duration={model.map.duration} scale={scale} fps={project.output.fps}
            scroll={scroll} beats={beats} hold={holdView} keepScale={setScale} />}
        </div>
        <MoveSegments map={model.map} start={start} duration={duration} scale={scale} left={leftTime} right={rightTime}
          scroll={scroll} beats={beats} hold={holdView} keepScale={setScale} pieceIcon={pieceIcon} />
        <AnnotationTrack map={model.map} start={start} duration={duration} scale={scale} left={start + visibleFrom} right={start + visibleTo} scroll={scroll} hold={holdView}
          openObjects={open} renderScene={renderScene} />
        <CameraTracks duration={duration} hold={holdView} start={start} scale={scale} left={leftTime} right={rightTime} selectedBeats={selectionBox ? selectionBox.ids.filter((id): id is number => typeof id === 'number') : selectedBeats} />
        <MusicTrack highlighted={highlighted} hold={holdView} duration={duration} start={start} scale={scale} left={leftTime} right={rightTime} waveforms={waveforms} />
        <div ref={head} className="timeline-playhead" aria-hidden="true"
          onPointerDown={e => { if (e.button !== 0) return; dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); drag(e); }}
          onPointerMove={e => { if (dragging.current) drag(e); }} onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }} />
        {selectionBox && <div className="timeline-selection-box" aria-hidden="true" style={{ left: selectionBox.left, top: selectionBox.top, width: selectionBox.width, height: selectionBox.height }} />}
      </div>
    </div>
    <TimelineScrollbar total={extent} from={visibleFrom} to={visibleTo} minSpan={minSpan} onChange={setViewport} />
  </div>;
}

