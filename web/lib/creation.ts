import { tr } from './i18n.ts';
import { mixFields, validMix } from './audio-envelope.ts';
import { layerOrder, overlayKey } from './layers.ts';
import type { Project, Overlay, Composition, AudioEnvelope } from './types.ts';
import { textKeys, validateText } from './text-format.ts';
import { layoutText, alignedLeft } from './text-layout.ts';
import { overlaySource, sampleOverlay, validateOverlayMotion } from './overlay-motion.ts';

export const COMPOSITION: Composition = { x: 0, y: 0, scale: 1, rotation: 0, background: '#1b1b1b', coordinates: true };
export function newOverlay(time: number, assetId?: string): Overlay {
  return { id: crypto.randomUUID(), kind: assetId ? 'image' : 'text', text: assetId ? '' : tr('text.placeholder'), ...(assetId ? { assetId } : { fontWeight: 400 }), startMs: time, durationMs: 3000,
    x: 500, y: 100, width: 800, fontSize: 40, color: '#ffffff', align: 'center', opacity: 1, rotation: 0, fadeInMs: 0, fadeOutMs: 0, hidden: false, locked: false };
}
// Coordinates use a 1000-unit canvas width; font and image size stay proportional on export.
export function envelopeAt(time: number, duration: number, fadeIn = 0, fadeOut = 0) {
  if (time < 0 || time >= duration) return 0;
  return Math.min(1, fadeIn > 0 ? time / fadeIn : 1, fadeOut > 0 ? (duration - time) / fadeOut : 1);
}
export function validateCreation(project: Project) {
  const fail = () => { throw new Error(tr('project.invalidComposition')); };
  const number = (v: unknown, min: number, max: number) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(); };
  const fields = (v: unknown, keys: string[]) => { if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) fail(); };
  const color = (v: unknown) => { if (typeof v !== 'string' || !/^#[\da-f]{6}$/i.test(v)) fail(); };
  const envelope = (v: AudioEnvelope) => {
    fields(v, ['volume', 'offsetMs', ...mixFields]);
    if (!validMix(v, project.edits)) fail();
  };
  const { composition, overlays, audio, coordinates } = project.edits;
  if (coordinates !== undefined) {
    fields(coordinates, ['x', 'y', 'scale', 'rotation', 'opacity']); number(coordinates.x, -32, 32); number(coordinates.y, -32, 32); number(coordinates.scale, .1, 10); number(coordinates.rotation, -3600, 3600); number(coordinates.opacity, 0, 1);
  }
  if (composition !== undefined) {
    fields(composition, Object.keys(COMPOSITION)); number(composition.x, -2000, 2000); number(composition.y, -2000, 2000);
    number(composition.scale, .1, 3); number(composition.rotation, -3600, 3600); color(composition.background);
    if (typeof composition.coordinates !== 'boolean') fail();
  }
  if (audio !== undefined) {
    fields(audio, [...project.clips.filter(c => c.effect === 'sound').map(c => c.id), ...project.edits.copies.filter(c => project.clips.find(s => s.id === c.sourceId)?.effect === 'sound').map(c => c.id)]);
    for (const value of Object.values(audio)) envelope(value);
  }
  if (overlays !== undefined) {
    if (!Array.isArray(overlays) || overlays.length > 100) fail();
    const ids = new Set<string>();
    let keyCount = 0;
    for (const o of overlays) {
      fields(o, ['id', 'kind', 'text', 'assetId', 'startMs', 'durationMs', 'x', 'y', 'width', 'fontSize', 'color', 'align', 'opacity', 'rotation', 'fadeInMs', 'fadeOutMs', 'hidden', 'locked',
        'scale', 'tracks', ...(o?.kind === 'text' ? [...textKeys, 'lineHeight', 'runs'] : [])]);
      if (typeof o.id !== 'string' || !/^[\w-]{1,80}$/.test(o.id) || ids.has(o.id)) fail(); ids.add(o.id);
      if (!['text', 'image'].includes(o.kind) || typeof o.text !== 'string' || o.text.length > 2000 || !['left', 'center', 'right'].includes(o.align) || typeof o.hidden !== 'boolean' || typeof o.locked !== 'boolean') fail();
      if (o.kind === 'image' && !project.edits.assets?.some(a => a.id === o.assetId && a.kind === 'image')) fail();
      if ((keyCount += validateOverlayMotion(o, fail)) > 100000) fail();
      if (o.kind === 'text') {
        if (o.assetId !== undefined) fail();
        validateText(o, fail);
      }
      number(o.startMs, 0, 120000000); number(o.durationMs, 1, 600000); number(o.startMs + o.durationMs, 1, 120000000);
      number(o.x, -2000, 3000); number(o.y, -2000, 3000); number(o.width, 1, 3000); number(o.fontSize, 1, 300);
      number(o.opacity, 0, 1); number(o.rotation, -3600, 3600); number(o.fadeInMs, 0, 600000); number(o.fadeOutMs, 0, 600000); color(o.color);
    }
  }
}
export function activeOverlays(project: Project, time: number, draft?: Overlay) {
  const items: { o: Overlay; alpha: number; z: number }[] = [];
  if (!project.edits.overlays?.length || project.edits.trackStates?.annotations?.hidden) return items;
  const order = layerOrder(project);
  for (const original of project.edits.overlays) {
    const placement = order.get(overlayKey(original.id))!;
    if (original.hidden || placement.row?.hidden) continue;
    const fade = envelopeAt(time - original.startMs, original.durationMs, original.fadeInMs, original.fadeOutMs);
    if (!fade) continue;
    const o = draft?.id === original.id ? draft : sampleOverlay(original, time);
    const alpha = o.opacity * fade;
    if (alpha && o.scale !== 0) items.push({ o, alpha, z: placement.z });
  }
  return items.sort((a, b) => a.z - b.z);
}

// A frame can interleave canvas-fixed text/images with camera-space board layers.
export function frameOverlays(items: ReturnType<typeof activeOverlays>, measure: (o: Overlay) => OverlayLayout) {
  if (!items.length) return;
  let next = 0;
  return {
    items,
    get z() { return items[next]?.z ?? Infinity; },
    paintBefore(z: number) {
      while (next < items.length && items[next].z < z) {
        const { o, alpha } = items[next++];
        measure(o).paint(alpha);
      }
    },
  };
}

export type FrameSize = { width: number; height: number };
export type OverlayLayout = ReturnType<typeof measureOverlay>;
export type OverlayBox = Pick<OverlayLayout, 'x' | 'y' | 'rotation' | 'left' | 'top' | 'width' | 'height' | 'item'>;

const textLayouts = new WeakMap<Overlay, { unit: number; value: ReturnType<typeof layoutText> }>();
function measuredText(ctx: CanvasRenderingContext2D, item: Overlay, unit: number) {
  const source = overlaySource(item), cached = textLayouts.get(source);
  if (cached?.unit === unit) return cached.value;
  const value = layoutText(ctx, source, unit);
  textLayouts.set(source, { unit, value });
  return value;
}

// The editor, the board tiles and the video renderer all measure and paint
// exactly the same contents in output pixels. Transforms use the text anchor.
export function measureOverlay(ctx: CanvasRenderingContext2D, project: Project, images: Map<string, HTMLImageElement>,
  o: Overlay, frame: FrameSize = ctx.canvas) {
  const unit = frame.width / 1000, x = o.x * unit, y = o.y * frame.height / 1000;
  const angle = o.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const text = o.kind === 'text' ? measuredText(ctx, o, unit) : undefined;
  const source = o.kind === 'image' && project.edits.assets?.find(a => a.id === o.assetId)?.source;
  const image = source && source.kind === 'embedded' ? images.get(source.data) : undefined;
  if (!text && !image) throw new Error(tr('overlay.missingImage'));
  const scale = o.scale ?? 1;
  const width = (text?.width ?? o.width * unit) * scale;
  const height = text ? text.height * scale : width * image!.naturalHeight / image!.naturalWidth;
  const left = text ? text.left * scale : alignedLeft(o, width), top = (text?.top ?? 0) * scale;
  return {
    item: o, x, y, rotation: o.rotation, width, height, left, top,
    paint(alpha: number, target = ctx) {
      target.save(); target.globalAlpha *= alpha; target.translate(x, y); target.rotate(angle);
      if (text) { target.scale(scale, scale); text.paint(target); }
      else target.drawImage(image!, left, 0, width, height);
      target.restore();
    },
    contains(px: number, py: number, sample?: CanvasRenderingContext2D) {
      const u = (px - x) * cos + (py - y) * sin, v = (py - y) * cos - (px - x) * sin;
      if (u < left || u >= left + width || v < top || v >= top + height) return false;
      if (text) return text.contains(u / scale, v / scale);
      if (!sample) return true;
      sample.clearRect(0, 0, 1, 1);
      sample.drawImage(image!, .5 - (u - left), .5 - v, width, height);
      return sample.getImageData(0, 0, 1, 1).data[3] > 0;
    },
  };
}
