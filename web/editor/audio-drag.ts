import { tr } from '../lib/i18n.ts';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { setFollow } from '../app/selection.ts';
import { beginEdit, editProject, finishEdit, scheduleDrag } from '../app/edits.ts';
import { audioBounds, audioLocked, duplicateAudio, trimAudio, writeAudio, type AudioItem } from '../lib/audio-edit.ts';
import { audioEnd, levelAt, setVolumeKey } from '../lib/audio-envelope.ts';
import { snapToBoundary } from '../lib/playback.ts';
import { gainText, volumeAtY, volumeY } from './audio-controls';
import type { AnnotationView } from './annotation-track';
import { useShortcuts } from './shortcut-store';
import { useEditor } from './store';
import { seconds } from './timeline-menu';

export type AudioView = AnnotationView & { hold: (view: AnnotationView | null) => void };
type Drag = {
  c: AudioItem; action: string; index: number; x: number; y: number; h: number; local: number;
  el: HTMLElement; scroll: number; scale: number; moved: boolean; copy: boolean; blocked?: boolean;
  boundaries: number[]; next?: AudioItem;
};
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
export function cutAt(c: AudioItem, side: 'left' | 'right', time: number) {
  const [min, max] = audioBounds(c, side);
  const t = clamp(time, min, max);
  return side === 'left' ? trimAudio(c, t, audioEnd(c)) : trimAudio(c, c.startMs, t);
}

export function adjustHandle(c: AudioItem, action: string, i: number, dx: number, dy: number, local: number) {
  const mix = { ...c.mix };
  let label = '';
  if (action === 'fadeInMs' || action === 'fadeOutMs') {
    const left = action === 'fadeInMs';
    const t = clamp((mix[action] || 0) + (left ? dx : -dx), 0, c.durationMs);
    mix[action] = t;
    delete mix[left ? 'fadeStart' : 'fadeEnd'];
    label = tr(left ? 'audio.fadeInTime' : 'audio.fadeOutTime', { time: seconds(t) });
  } else if (action === 'key') {
    const k = mix.volumeKeys![i];
    const time = clamp(k.time + dx, 0, c.durationMs);
    const value = volumeAtY(volumeY(k.value) / 100 + dy);
    setVolumeKey(mix, { time, value }, k.time);
    label = seconds(time) + ' · ' + gainText(value);
  } else {
    const delta = -dy / .76;
    if (mix.volumeKeys?.length) mix.volumeKeys = mix.volumeKeys.map(k => ({ ...k, value: clamp(k.value + delta, 0, 1) }));
    else mix.volume = clamp((mix.volume ?? 1) + delta, 0, 1);
    label = gainText(levelAt(mix, local));
  }
  return { next: { ...c, mix }, label };
}

export function useAudioDrag(view: AudioView, items: AudioItem[], select: (c: AudioItem) => void) {
  const game = useEditor(s => s.game);
  const ref = useRef<Drag | null>(null), scrollFrame = useRef(0);
  const [preview, setPreview] = useState<{ x: number; y: number; text: string; ghost?: AudioItem; blocked?: boolean }>();
  const end = (cancel = false) => {
    const d = ref.current;
    if (!d) return;
    ref.current = null;
    cancelAnimationFrame(scrollFrame.current);
    const next = d.next;
    if (d.blocked || !useEditor.getState().editing) cancel = true;
    if (!cancel && next && d.action === 'move') {
      if (editProject(e => writeAudio(e, next, d.copy ? undefined : d.c), true)) cancel = true;
    }
    finishEdit(cancel);
    view.hold(null);
    setPreview(undefined);
    if (next && !cancel && d.action === 'move') {
      select(next);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-audio-id="' + CSS.escape(next.id) + '"] .audio-body')?.focus({ preventScroll: true }));
    }
  };
  useEffect(() => {
    const cancel = () => end(true);
    window.addEventListener('blur', cancel);
    return () => { window.removeEventListener('blur', cancel); cancel(); };
  }, [game]);
  const start = (e: PointerEvent<HTMLDivElement>, c: AudioItem) => {
    const el = e.currentTarget.closest<HTMLElement>('.timeline-scroll')!;
    const handle = (e.target as Element).closest<HTMLElement>('[data-audio-action],[data-edge]')?.dataset;
    const action = handle?.audioAction || handle?.edge || 'move';
    const box = e.currentTarget.getBoundingClientRect();
    const local = clamp((e.clientX - box.left) / view.scale, 0, c.durationMs);
    if (action === 'volume' && (e.ctrlKey || e.metaKey)) {
      const mix = { ...c.mix };
      setVolumeKey(mix, { time: local, value: levelAt(mix, local) });
      editProject(edits => writeAudio(edits, { ...c, mix }, c));
      return;
    }
    const { project, timeMs } = useEditor.getState();
    const boundaries = [timeMs, ...(project.edits.beats || []), ...items.filter(a => a.id !== c.id).flatMap(a => [a.startMs, audioEnd(a)])];
    beginEdit(); setFollow(false);
    view.hold({ start: view.start, duration: view.duration, scale: view.scale });
    // Keep double-clicks on the actual key or fade handle after pointer capture.
    const control = (e.target as Element).closest('button[data-audio-action]');
    (control || e.currentTarget).setPointerCapture(e.pointerId);
    ref.current = { c, action, index: Number(handle?.index), local, h: box.height, x: e.clientX, y: e.clientY,
      el, scroll: el.scrollLeft, scale: view.scale, copy: action === 'move' && e.altKey, moved: false, boundaries };
  };
  const move = (e: PointerEvent) => {
    const d = ref.current; if (!d) return;
    const { project, editing } = useEditor.getState();
    if (!editing) return end(true);
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return;
    d.moved = true;
    const { el, c, action, scale } = d;
    const rect = el.getBoundingClientRect(), left = el.scrollLeft, top = el.scrollTop;
    cancelAnimationFrame(scrollFrame.current);
    if (action !== 'volume') {
      if (e.clientX > rect.right - 16) el.scrollLeft += 18;
      else if (e.clientX < rect.left + 166) el.scrollLeft -= 18;
    }
    if (action === 'move') {
      if (e.clientY > rect.bottom - 10) el.scrollTop += 12;
      else if (e.clientY < rect.top + 52) el.scrollTop -= 12;
    }
    // Keep scrolling when the pointer rests against the edge of a small dock.
    if (left !== el.scrollLeft || top !== el.scrollTop)
      scrollFrame.current = requestAnimationFrame(() => { if (ref.current === d) move(e); });
    const dx = (e.clientX - d.x + el.scrollLeft - d.scroll) / scale;
    let text: string, next: AudioItem;
    if (action === 'move' || action === 'left' || action === 'right') {
      const time = (action === 'right' ? audioEnd(c) : c.startMs) + dx;
      const t = e.altKey || !useShortcuts.getState().snap ? Math.round(time * 1000) / 1000
        : snapToBoundary(time, project.output.fps, scale, d.boundaries, action === 'move' ? c.durationMs : 0);
      if (action === 'move') {
        const track = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.audio-track')?.dataset.trackId;
        d.blocked = !track || audioLocked(project, track);
        const startMs = e.shiftKey || Math.abs(dx * scale) < 2 ? c.startMs : clamp(t, 0, 120000000 - c.durationMs);
        next = d.copy ? duplicateAudio(c, startMs, track, d.next?.id) : { ...c, startMs, track: track || c.track };
        text = d.blocked ? (track ? tr('audio.trackLocked') : tr('audio.dragToTrack')) : (d.copy ? tr('common.copyPrefix') : '') + seconds(startMs);
      } else {
        next = cutAt(c, action, t);
        text = seconds(next.durationMs);
      }
    } else {
      const result = adjustHandle(c, action, d.index, dx, (e.clientY - d.y) / d.h, d.local);
      next = result.next; text = result.label;
    }
    d.next = next;
    setPreview({ x: Math.max(4, Math.min(innerWidth - 164, e.clientX + 12)), y: Math.max(4, e.clientY - 35),
      text, ghost: action === 'move' ? next : undefined, blocked: d.blocked });
    if (action !== 'move') scheduleDrag(() => { if (editProject(edits => writeAudio(edits, next, c), true)) end(true); });
  };
  return { start, preview, move, end, dragging: ref };
}
