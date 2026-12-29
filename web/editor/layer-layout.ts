import type { AnnotationBar, AnnotationRange, VisualDrop, VisualTrack } from '../lib/annotation-track.ts';
import { atGap, layerGap, type LayerPosition } from '../lib/layers.ts';
import { effectTrack } from '../lib/editing.ts';

type Bounds = { index: number; top: number; bottom: number; height: number };
export type SceneRow = Bounds & {
  kind: 'object' | 'group'; id: string; members: string[]; start: number;
  headerHeight: number; effects: string[]; parent?: string; last: boolean; expanded: boolean;
};
type StackRow = SceneRow | (Bounds & { kind: 'track' });
export type LayerHit = VisualDrop & { line?: number };
export type LayerResize = { index: number; height: number };
export type LayerReorder = { from: number | string; line?: number; track: VisualTrack };

type SceneView = { open?: Set<string>; height?: (id: string) => number; hideTracks?: boolean };

// Keep the original side header on its contiguous block. A piece dragged
// outside that block is a full, independent row at its actual paint position.
function sideBlocks(track: VisualTrack, gaps: number[]) {
  const breaks = new Set(gaps), blocks = new Map<string, { start: number; end: number }>();
  for (let i = 0; i < track.native.length;) {
    const color = track.objects.get(track.native[i])?.color;
    if (!color) { i++; continue; }
    const start = i++;
    while (i < track.native.length && !breaks.has(i) && track.objects.get(track.native[i])?.color === color) i++;
    const old = blocks.get(color);
    if (!old || i - start > old.end - old.start) blocks.set(color, { start, end: i });
  }
  return new Map([...blocks].map(([color, block]) => [block.start, { color, ...block }]));
}

export function layerLayout(track: VisualTrack, base: number, resize?: LayerResize, expanded?: Set<string>, view: SceneView = {}) {
  let total = 0, cursor = 0;
  const stack: StackRow[] = [];
  const gaps = track.rows.map(r => layerGap(track.native, r));
  const blocks = sideBlocks(track, gaps);
  const size = view.height ?? (() => 36);
  const addObjects = (index: number, until: number) => {
    while (cursor < until) {
      const block = blocks.get(cursor);
      const end = block?.end ?? cursor + 1;
      if (block) {
        const id = 'group:' + block.color, height = size(id), isOpen = !!view.open?.has(block.color);
        stack.push({ kind: 'group', id, members: track.native.slice(cursor, end), start: cursor, index,
          top: total, height, bottom: total + height, headerHeight: height, effects: [], last: true, expanded: isOpen });
        total += height;
        if (!isOpen) { cursor = end; continue; }
      }
      for (; cursor < end; cursor++) {
        const id = track.native[cursor], headerHeight = size(id), isOpen = !!view.open?.has(id);
        const effects = isOpen ? [...track.effects.get(id) ?? []] : [];
        const height = effects.reduce((sum, effect) => sum + size(effectTrack(id, effect)), headerHeight);
        stack.push({ kind: 'object', id, members: [id], start: cursor, index, top: total, height,
          bottom: total + height, headerHeight, effects, parent: block?.color, last: cursor === end - 1, expanded: isOpen });
        total += height;
      }
    }
  };
  const groups = track.rows.map(() => [] as AnnotationBar[]);
  for (const bar of track.bars) groups[bar.lane].push(bar);
  const rows = track.rows.map((row, index) => {
    addObjects(index, gaps[index]);
    const bars = groups[index].sort((a, b) => a.start - b.start || a.slot - b.slot);
    const compact = track.compact.get(row);
    const stackId = row.id ?? row.keys[0];
    const packed = expanded?.has(stackId) ? undefined : compact;
    const top = total, slots = packed?.height ?? track.slots[index];
    const unit = resize?.index === index ? resize.height : row.height ?? base;
    const height = view.hideTracks ? 0 : slots * unit;
    total += height;
    if (!view.hideTracks) stack.push({ kind: 'track', index, top, height, bottom: total });
    return { index, top, height, bottom: total, stackIndex: stack.length - 1, unit, slots, bars, display: packed?.slots,
      stackId, canExpand: !!compact, empty: !bars.length, locked: !!row.locked || bars.some(b => b.locked) };
  });
  addObjects(rows.length, track.native.length);
  return { rows, stack, total, track };
}

export type LayerLayout = ReturnType<typeof layerLayout>;

const atHeight = (layout: LayerLayout, y: number) => layout.stack.find(r => r.bottom > y) ?? layout.stack.at(-1)!;

export function sideOf(layout: LayerLayout, row: StackRow, below: boolean): LayerPosition {
  if (row.kind === 'track') {
    const { band, before } = layout.track.rows[row.index];
    return { index: row.index + Number(below), band, before };
  }
  return atGap(layout.track.native, row.start + (below ? row.members.length : 0), row.index);
}

// Expanded effect lanes are part of their object's drag target. They never
// accept another track in the middle of the parent/child relationship.
function lowerHalf(row: StackRow, y: number, from: number) {
  const distance = y - row.top - (row.kind === 'track' ? row.height : row.headerHeight) / 2;
  return Math.abs(distance) <= 2 ? row.top > from : distance > 0;
}

function dropSide(layout: LayerLayout, row: StackRow, below: boolean) {
  const after = below && !(row.kind === 'group' && row.expanded);
  return { gap: sideOf(layout, row, after), line: below ? row.bottom : row.top };
}

export function reorderAt(track: VisualTrack, layout: LayerLayout, from: number | SceneRow, y: number) {
  const row = atHeight(layout, y);
  const origin = typeof from === 'number' ? layout.rows[from] : from;
  const target = dropSide(layout, row, lowerHalf(row, y, origin.top));
  const { gap } = target;
  if (typeof from === 'number') {
    if (layerGap(track.native, track.rows[from]) === layerGap(track.native, gap) &&
        (gap.index === from || gap.index === from + 1)) return;
  } else {
    const at = layerGap(track.native, gap);
    if (gap.index === from.index && at >= from.start && at <= from.start + from.members.length) return;
  }
  return target;
}

// Keyboard moves skip the extra header over an expanded set of children.
function neighbour(layout: LayerLayout, index: number, step: number, source?: SceneRow) {
  for (let i = index + step; layout.stack[i]; i += step) {
    const other = layout.stack[i];
    if (other.kind === 'group' && other.expanded) continue;
    if (source && other.kind === 'object' && source.members.includes(other.id)) continue;
    return other;
  }
}

export function adjacentLayer(layout: LayerLayout, index: number, step: number) {
  const other = neighbour(layout, layout.rows[index].stackIndex, step);
  if (!other) return index + step;
  return other.kind === 'track' ? other.index : sideOf(layout, other, step > 0);
}

export function adjacentObject(layout: LayerLayout, source: SceneRow, step: number) {
  const other = neighbour(layout, layout.stack.indexOf(source), step, source);
  if (other) return sideOf(layout, other, step > 0);
}

// Both drags use the geometry from pointer-down. The preview must not move
// a target out from underneath the pointer as the project updates.
export function hitLayer(layout: LayerLayout, y: number, seams = true, source?: number): LayerHit {
  const item = atHeight(layout, y);
  if (item.kind !== 'track' || seams && (y < item.top + 4 || y >= item.bottom - 4)) {
    const below = lowerHalf(item, y, source === undefined ? -Infinity : layout.rows[source].top);
    const { gap, line } = dropSide(layout, item, below);
    return { ...gap, insert: true, line };
  }
  const row = layout.rows[item.index];
  const slot = Math.min(row.slots - 1, Math.max(0, Math.floor((y - row.top) / row.unit)));
  return { index: row.index, slot };
}

// On a compact track the same screen slot can contain clips at different
// depths. Prefer the clip under the pointer, then the closest overlapping edge.
// Use the direction of the gesture even when logical depths run the other way.
export function logicalDrop(layout: LayerLayout, hit: LayerHit, time: number, source: AnnotationBar, range: AnnotationRange): LayerHit {
  const row = layout.rows[hit.index];
  if (hit.insert || !row.display) return hit;
  const from = row.display.get(source.key);
  const fallback = { index: hit.index, slot: from === undefined ? 0 : source.slot };
  if (hit.slot === from) return fallback;
  let closest: AnnotationBar | undefined, distance = Infinity;
  for (const b of row.bars) {
    if (b.start >= range.end - 1e-7) break;
    if (b.end <= range.start + 1e-7 || row.display.get(b.key) !== hit.slot) continue;
    const gap = Math.max(b.start - time, time - b.end, 0);
    if (gap < distance) { closest = b; distance = gap; }
    if (gap === 0) break;
  }
  if (!closest) return fallback;
  return { index: hit.index, slot: closest.slot, below: from === undefined ? hit.index > source.lane : hit.slot! > from };
}

export function revealLayer(view: HTMLElement, item: Element) {
  const box = item.getBoundingClientRect(), area = view.getBoundingClientRect();
  const top = area.top + view.querySelector('.timeline-ruler')!.clientHeight, bottom = area.top + view.clientHeight;
  if (box.height > bottom - top) {
    if (box.top >= bottom || box.bottom <= top) view.scrollTop += (box.top + box.bottom - top - bottom) / 2;
  } else if (box.top < top) view.scrollTop += box.top - top - 2;
  else if (box.bottom > bottom) view.scrollTop += box.bottom - bottom + 2;
}

export function scrollLayers(view: HTMLElement, stack: HTMLElement, y: number) {
  const viewport = view.getBoundingClientRect(), rect = stack.getBoundingClientRect();
  const top = viewport.top + view.querySelector('.timeline-ruler')!.clientHeight;
  const bottom = viewport.top + view.clientHeight;
  const before = view.scrollTop;
  if (y < top + 10 && rect.top < top) view.scrollTop -= Math.min(10, Math.ceil(top - rect.top));
  else if (y > bottom - 10 && rect.bottom > bottom) view.scrollTop += Math.min(10, Math.ceil(rect.bottom - bottom));
  return view.scrollTop !== before;
}
