import type { FrameSize, OverlayBox } from './creation.ts';
import type { Overlay, TextFormat } from './types.ts';
import { editOverlayValues, sampleOverlay } from './overlay-motion.ts';

export type Handle = 'move' | 'rotate' | 'nw' | 'ne' | 'sw' | 'se';
export type Point = { x: number; y: number };
export type OverlayPose = Point & { rotation: number; scale: number };
export function validPose(pose: OverlayPose) {
  return !!pose && [pose.x, pose.y, pose.rotation, pose.scale].every(Number.isFinite) && pose.scale > 0;
}
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const round = (v: number) => Math.round(v * 1e6) / 1e6;
const rotate = (x: number, y: number, degrees: number) => {
  const r = degrees * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  return { x: cos * x - sin * y, y: sin * x + cos * y };
};

function scaleLimits(o: Overlay) {
  if (o.scale === 0) return { min: 1, max: 1 };
  if (o.scale !== undefined) return { min: Math.min(1, .01 / o.scale), max: 10 / o.scale };
  if (o.kind === 'image') return { min: 1 / o.width, max: 3000 / o.width };
  const sizes = [o.fontSize, ...(o.runs || []).map(r => r.style.fontSize ?? o.fontSize)];
  return { min: 1 / Math.min(o.width, ...sizes), max: 300 / Math.max(...sizes) };
}

function scaledStyle(style: Partial<TextFormat>, factor: number) {
  const next = { ...style };
  if (style.fontSize !== undefined) next.fontSize = clamp(round(style.fontSize * factor), 1, 300);
  if (style.letterSpacing !== undefined) next.letterSpacing = clamp(round(style.letterSpacing * factor), -50, 200);
  if (style.strokeWidth !== undefined) next.strokeWidth = clamp(round(style.strokeWidth * factor), 0, 50);
  return next;
}

// The detached preview sends only a numeric pose. Rebuild the edit from the
// authoritative object, never from text, asset IDs or locks supplied by a peer.
export function applyPose(o: Overlay, pose: OverlayPose): Overlay {
  const next = { ...o, x: clamp(round(pose.x), -2000, 3000), y: clamp(round(pose.y), -2000, 3000),
    rotation: clamp(round(pose.rotation), -3600, 3600) };
  if (pose.scale === 1) return next;
  if (o.scale !== undefined) {
    next.scale = clamp(round(o.scale * pose.scale), 0, 10);
    return next;
  }
  const { min, max } = scaleLimits(o);
  const scale = clamp(pose.scale, min, max);
  next.width = clamp(round(o.width * scale), 1, 3000);
  if (o.kind === 'text') {
    const { fontSize, letterSpacing, strokeWidth } = o;
    const style = scaledStyle({ fontSize, letterSpacing, strokeWidth }, scale);
    next.fontSize = style.fontSize!;
    if (style.letterSpacing !== undefined) next.letterSpacing = style.letterSpacing;
    if (style.strokeWidth !== undefined) next.strokeWidth = style.strokeWidth;
    if (o.runs) next.runs = o.runs.map(r => ({ ...r, style: scaledStyle(r.style, scale) }));
  }
  return next;
}

// Static corner drags still resize the underlying typography or image. On an
// animated scale track they must preserve the original dimensions and runs.
export function gestureItem(item: Overlay, auto: boolean) {
  return auto && item.scale === undefined ? { ...item, scale: 1 } : item;
}

export function commitPose(original: Overlay, pose: OverlayPose, time: number, auto: boolean) {
  const current = gestureItem(sampleOverlay(original, time), auto);
  const draft = applyPose(current, pose);
  const result = current.scale === undefined && pose.scale !== 1
    ? applyPose(original, { x: original.x, y: original.y, rotation: original.rotation, scale: pose.scale })
    : original;
  const changed = (a: number, b: number) => Math.abs(a - b) > .000001;
  editOverlayValues(result, {
    ...(changed(draft.x, current.x) || changed(draft.y, current.y) ? { x: draft.x, y: draft.y } : {}),
    ...(changed(draft.rotation, current.rotation) ? { rotation: draft.rotation } : {}),
    ...(draft.scale !== undefined && changed(draft.scale, current.scale ?? 1) ? { scale: draft.scale } : {}),
  }, time, auto);
  return result;
}

// Work in unscaled output pixels, not the two independent 0..1000 axes.
// The centre (rotation) or the diagonally opposite corner (scale) is pinned.
export function overlayGesture(o: Overlay, box: OverlayBox, frame: FrameSize, handle: Handle, start: Point,
  measure: (o: Overlay) => OverlayBox) {
  const east = handle.endsWith('e'), south = handle.startsWith('s');
  const origin = (b: OverlayBox, rotation: number) => rotate(
    b.left + b.width * (handle === 'rotate' ? .5 : east ? 0 : 1),
    b.top + b.height * (handle === 'rotate' ? .5 : south ? 0 : 1), rotation);
  const offset = origin(box, o.rotation);
  const pin = { x: box.x + offset.x, y: box.y + offset.y };
  const angle = (p: Point) => Math.atan2(p.y - pin.y, p.x - pin.x) * 180 / Math.PI;
  let last = angle(start), rotation = o.rotation;
  const limits = scaleLimits(o);

  return (point: Point, shift: boolean): OverlayPose => {
    let dx = point.x - start.x, dy = point.y - start.y;
    if (handle === 'move') {
      if (shift) { if (Math.abs(dx) < Math.abs(dy)) dx = 0; else dy = 0; }
      return { x: o.x + dx * 1000 / frame.width, y: o.y + dy * 1000 / frame.height, scale: 1, rotation };
    }
    let scale = 1, turn = o.rotation, next = box;
    if (handle === 'rotate') {
      const a = angle(point);
      rotation += (a - last + 540) % 360 - 180;
      last = a;
      turn = clamp(shift ? Math.round(rotation / 15) * 15 : rotation, -3600, 3600);
    } else {
      const local = rotate(dx, dy, -o.rotation);
      const w = east ? box.width : -box.width, h = south ? box.height : -box.height;
      scale = clamp(1 + (local.x * w + local.y * h) / (w * w + h * h), limits.min, limits.max);
      next = measure(applyPose(o, { ...o, scale }));
    }
    const anchor = origin(next, turn);
    return { x: (pin.x - anchor.x) * 1000 / frame.width, y: (pin.y - anchor.y) * 1000 / frame.height, rotation: turn, scale };
  };
}
