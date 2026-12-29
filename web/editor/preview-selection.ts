import type { FrameSize, OverlayBox } from '../lib/creation.ts';
import { trackState } from '../lib/editing.ts';
import { layerOrder, overlayKey } from '../lib/layers.ts';
import { materialIconMask } from '../lib/material-icons.ts';
import { applyPose, gestureItem, overlayGesture, type Handle, type OverlayPose } from '../lib/overlay-transform.ts';
import type { Overlay, Project } from '../lib/types.ts';

export type SelectionActions = {
  autoKey: () => boolean;
  available: () => boolean;
  select: (id: string | null, drag?: boolean, frameTime?: number) => void;
  draft?: (o?: Overlay) => void;
  commit: (id: string, pose: OverlayPose) => boolean;
};

export type OverlayView = {
  project: Project;
  canvas: FrameSize;
  frameTime: () => number;
  overlayBounds: (id: string) => OverlayBox | undefined;
  overlayAt: (x: number, y: number) => Overlay | null;
  measure: (o: Overlay) => OverlayBox;
  previewOverlay: (draft?: Overlay) => void;
};

export function overlayLocked(project: Project, item: Overlay) {
  return item.locked || trackState(project, 'annotations').locked ||
    !!layerOrder(project).get(overlayKey(item.id))?.row?.locked;
}

// Committing can replace the renderer between pointerup and the native click.
// Keep the guard on the stable panel, even if its listeners are replaced.
const dragged = new WeakSet<HTMLElement>();

// Board, camera and independent previews share the same input coordinates.
// Editor chrome is never painted into a video frame.
export function attachOverlaySelection(host: HTMLElement, view: OverlayView, actions: SelectionActions, surface: HTMLElement) {
  const outline = document.createElement('div');
  outline.className = 'preview-selection';
  outline.setAttribute('aria-hidden', 'true');
  outline.hidden = true;
  for (const handle of ['nw', 'ne', 'se', 'sw', 'rotate']) {
    const node = document.createElement('span');
    node.dataset.handle = handle;
    if (handle === 'rotate') {
      const icon = document.createElement('span');
      icon.className = 'material-icon';
      icon.style.maskImage = materialIconMask('rotate_right');
      node.append(icon);
    }
    outline.append(node);
  }
  host.append(outline);
  const board = surface === host;
  let current: string | null = null, playing = false;
  let box: OverlayBox | undefined, hoverTimer: number | undefined, cancelDrag: (() => void) | undefined;
  const itemById = (id: string | null) => view.project.edits.overlays?.find(o => o.id === id);

  const fit = () => {
    const rect = surface.getBoundingClientRect();
    const scale = Math.min(rect.width / view.canvas.width, rect.height / view.canvas.height);
    const left = rect.left + (rect.width - view.canvas.width * scale) / 2;
    const top = rect.top + (rect.height - view.canvas.height * scale) / 2;
    return { scale, left, top };
  };
  const position = () => {
    if (!box?.width) { outline.hidden = true; return; }
    const { scale, left, top } = fit();
    if (!scale) { outline.hidden = true; return; }
    const parent = host.getBoundingClientRect();
    outline.hidden = false;
    Object.assign(outline.style, {
      left: `${left - parent.left + box.x * scale}px`, top: `${top - parent.top + box.y * scale}px`,
      width: `${box.width * scale}px`, height: `${box.height * scale}px`,
      transform: `rotate(${box.rotation}deg) translate(${box.left * scale}px,${box.top * scale}px)`,
    });
    // Put the rotation handle on the opposite edge when the top one is clipped.
    const a = box.rotation * Math.PI / 180;
    const cx = (box.x + (box.left + box.width / 2) * Math.cos(a)) * scale + left;
    const cy = (box.y + (box.left + box.width / 2) * Math.sin(a)) * scale + top;
    const dy = box.top * scale - 28;
    const rx = cx - Math.sin(a) * dy, ry = cy + Math.cos(a) * dy;
    outline.dataset.below = String(rx < parent.left + 10 || rx > parent.right - 10 || ry < parent.top + 10 || ry > parent.bottom - 10);
    const cursors = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];
    const index = (Math.round(box.rotation / 45) % 4 + 4) % 4;
    outline.style.setProperty('--nw-cursor', cursors[index]);
    outline.style.setProperty('--ne-cursor', cursors[(index + 2) % 4]);
  };
  const hit = (event: MouseEvent) => {
    const { scale, left, top } = fit();
    if (!scale) return null;
    return view.overlayAt((event.clientX - left) / scale, (event.clientY - top) / scale);
  };
  const handleAt = (event: MouseEvent) =>
    (event.target as HTMLElement).closest<HTMLElement>('.preview-selection [data-handle]')?.dataset.handle as Handle | undefined;
  const leave = () => {
    clearTimeout(hoverTimer);
    surface.classList.remove('over-overlay');
  };
  const click = (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented) return;
    if (dragged.delete(host) || handleAt(event)) {
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (!actions.available()) return;
    clearTimeout(hoverTimer);
    const item = hit(event);
    if (item && board) event.stopPropagation();
    if (item || current) actions.select(item?.id ?? null, false, playing ? view.frameTime() : undefined);
  };
  const hover = (event: PointerEvent) => {
    clearTimeout(hoverTimer);
    if (playing || event.buttons || cancelDrag || handleAt(event)) return;
    hoverTimer = window.setTimeout(() => {
      const item = hit(event);
      surface.classList.toggle('over-overlay', !!item && !overlayLocked(view.project, item));
    }, 70);
  };
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary || cancelDrag) return;
    dragged.delete(host);
    leave();
    // NumberField owns an edit until blur, which normally happens after
    // pointerdown. Accept the typed value before checking for an active edit.
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && field.matches('.overlay-inspector .scrub-number:not([readonly])')) field.blur();
    if (!actions.available()) return;
    const handle = handleAt(event) ?? 'move';
    const hitItem = handle === 'move' ? hit(event) : itemById(current);
    if (!hitItem || overlayLocked(view.project, hitItem)) return;
    const original = view.overlayBounds(hitItem.id);
    if (!original?.width) return;
    const auto = actions.autoKey(), item = gestureItem(original.item, auto);
    // A stopped camera can display a frame just before the raw playhead.
    // Pin a gesture to the pose under the pointer. Comparing against a later
    // pose would create a rotation key even on a pure translation.
    const at = playing || auto || item.tracks ? view.frameTime() : undefined;
    const { scale, left, top } = fit();
    if (!scale) return;
    const point = (e: MouseEvent) => ({ x: (e.clientX - left) / scale, y: (e.clientY - top) / scale });
    const poseAt = overlayGesture(item, original, view.canvas, handle, point(event), view.measure);
    const pointer = event.pointerId, job = new AbortController(), options = { capture: true, signal: job.signal };
    let moving = false, frame = 0, pose: OverlayPose;
    const paint = (draft?: Overlay) => {
      view.previewOverlay(draft);
      box = view.overlayBounds(item.id);
      position();
    };
    const stop = (commit: boolean) => {
      if (job.signal.aborted) return;
      job.abort(); cancelDrag = undefined;
      if (host.hasPointerCapture(pointer)) host.releasePointerCapture(pointer);
      if (!moving) return;
      cancelAnimationFrame(frame);
      delete host.dataset.transform;
      actions.draft?.();
      if (!commit || !actions.available() || !actions.commit(item.id, pose)) paint();
    };
    const cancel = () => stop(false);
    cancelDrag = cancel;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (!moving) {
        if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 3) return;
        if (!actions.available()) return cancel();
        moving = true;
        dragged.add(host);
        host.setPointerCapture(pointer);
        host.dataset.transform = handle;
        actions.select(item.id, true, at);
        if (job.signal.aborted) return;
      }
      e.preventDefault();
      pose = poseAt(point(e), e.shiftKey);
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        const draft = applyPose(item, pose);
        paint(draft); actions.draft?.(draft);
      });
    };
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointer) return;
      if (moving) {
        pose = poseAt(point(e), e.shiftKey);
        paint(applyPose(item, pose));
      }
      stop(true);
    }, options);
    window.addEventListener('pointercancel', e => { if (e.pointerId === pointer) cancel(); }, options);
    host.addEventListener('lostpointercapture', e => { if (e.pointerId === pointer) cancel(); }, options);
    // Capturing blur would also cancel when the text field loses focus to us.
    window.addEventListener('blur', cancel, { signal: job.signal });
    window.addEventListener('dragstart', e => e.preventDefault(), options);
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    }, options);
  };
  const resize = new ResizeObserver(position);
  resize.observe(host); resize.observe(surface);
  host.addEventListener('click', click, board);
  host.addEventListener('pointerdown', down, true);
  surface.addEventListener('pointermove', hover);
  surface.addEventListener('pointerleave', leave);
  return {
    sync(id: string | null, isPlaying: boolean) {
      current = id;
      if (!playing && isPlaying) { cancelDrag?.(); leave(); }
      playing = isPlaying;
      const next = !playing && id ? view.overlayBounds(id) : undefined;
      if (box === next) return;
      const item = itemById(id);
      outline.dataset.locked = String(!item || overlayLocked(view.project, item));
      box = next; position();
    },
    dispose() {
      cancelDrag?.();
      host.removeEventListener('click', click, board);
      host.removeEventListener('pointerdown', down, true);
      surface.removeEventListener('pointermove', hover);
      surface.removeEventListener('pointerleave', leave);
      leave(); resize.disconnect(); outline.remove();
    },
  };
}
