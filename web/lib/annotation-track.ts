import { tr } from './i18n.ts';
import { editAnnotations, MAX_SPAN_MS, MAX_TIMELINE_MS, nagTiming, spanEnd, spanStart } from './annotations.ts';
import { editedProject, effectTrack, trackState } from './editing.ts';
import { displayNag } from './nags.ts';
import type { TimeMap } from './playback.ts';
import { atGap, belowPieces, besidePlane, compareLayers, layerBands, layerGap, layerOrder, nativeOrder, newLayerId, overlayKey, type LayerBand, type LayerPosition } from './layers.ts';
import type { AnnotationSpan, Clip, Edits, NagId, Overlay, Project, SquareMark, VisualLayer } from './types.ts';
import { same } from './value.ts';

export type AnnotationRange = { start: number; end: number };
export type AnnotationEdge = 'left' | 'move' | 'right';
export type AnnotationBar = AnnotationRange & {
  key: string; origin: number; lane: number; slot: number; maxStartMs: number;
  span?: AnnotationSpan; locked: boolean; hidden: boolean;
} & (
  | ({ moveId: string; ply: number; square: string } & (
    { kind: 'nag'; cls: NagId; clipId: string } | { kind: 'mark'; mark: SquareMark }
  ))
  | { kind: 'overlay'; overlay: Overlay }
);

// The piece tracks represent animation phases. This track represents the whole
// visible interval, including the hold, across subsequent moves and sound tails.
export function annotationTrack(source: Project, map: TimeMap) {
  const project = editedProject(source);
  const bars: AnnotationBar[] = [];
  const entries = new Map<string, Clip>(), exits = new Map<string, Clip>();
  for (const c of project.clips) if (c.moveId && !c.copied) {
    if (c.effect === 'nag') entries.set(c.moveId, c);
    if (c.effect === 'nag-exit') exits.set(c.moveId, c);
  }
  const locked = trackState(project, 'annotations').locked;
  for (const { index, start: origin, end } of map.ranges) {
    const { id: moveId, ply, snapshot, objectId } = project.segments[index];
    const edits = project.edits.annotations?.[moveId];
    const cls = displayNag(snapshot.cls);
    if (!cls && !edits?.marks?.length) continue;
    const sceneEnd = Math.max(end, map.ranges[index + 1]?.start ?? map.duration);
    const until = (span: AnnotationSpan, start: number) => Math.min(map.duration, origin + spanEnd(span, map, index, start));
    const nag = entries.get(moveId), exit = exits.get(moveId);
    if (cls && nag && exit && !nag.hidden && nag.durationMs) {
      const span = edits?.nagSpan;
      const enterState = trackState(project, effectTrack(objectId, 'nag'));
      const exitState = trackState(project, effectTrack(objectId, 'nag-exit'));
      const finish = span ? until(span, nag.startMs) : !exit.hidden && !exitState.hidden
        ? origin + exit.startMs + exit.durationMs : sceneEnd;
      const { maxStartMs } = nagTiming(project.edits, nag, exit);
      if (finish > origin + nag.startMs) bars.push({ kind: 'nag', maxStartMs, key: moveId + '/nag', clipId: nag.id, cls, square: snapshot.pieces[0].to,
        moveId, ply, origin, lane: 0, slot: 0, span, start: origin + nag.startMs, end: finish,
        locked: locked || enterState.locked || exitState.locked, hidden: enterState.hidden });
    }
    for (const mark of edits?.marks || []) {
      const local = spanStart(mark.span, origin, mark.startMs ?? 0), start = origin + local;
      const finish = mark.span ? until(mark.span, local) : mark.durationMs === undefined ? sceneEnd : start + mark.durationMs;
      if (finish <= start) continue;
      bars.push({ kind: 'mark', key: moveId + '/' + mark.id, mark, square: mark.square, moveId, ply, origin,
        lane: 0, slot: 0, maxStartMs: 60000 - (mark.durationMs ?? 1), span: mark.span, start, end: finish, locked, hidden: !!mark.hidden });
    }
  }
  const master = project.edits.trackStates?.annotations;
  for (const overlay of project.edits.overlays || []) bars.push({
    kind: 'overlay', overlay, key: overlayKey(overlay.id), start: overlay.startMs, end: overlay.startMs + overlay.durationMs,
    origin: 0, lane: 0, slot: 0, maxStartMs: MAX_TIMELINE_MS - overlay.durationMs,
    locked: locked || overlay.locked, hidden: !!master?.hidden || overlay.hidden,
  });
  bars.sort((a, b) => a.start - b.start);
  const native = nativeOrder(project);
  const lockedObjects = new Set(native.filter(id => trackState(project, id).locked));
  const objects = new Map(project.objects.map(o => [o.id, o]));
  const effects = new Map<string, Set<string>>();
  for (const c of project.clips) {
    if (c.effect === 'land' || c.hidden) continue;
    if (!effects.has(c.objectId)) effects.set(c.objectId, new Set());
    effects.get(c.objectId)!.add(c.effect);
  }
  const { rows, compact } = packLayers(project, bars);
  const original = [...rows];
  rows.sort((a, b) => compareLayers(native, a, b));
  const index = new Map(rows.map((row, i) => [row, i]));
  for (const b of bars) b.lane = index.get(original[b.lane])!;
  const slots = rows.map(() => 1);
  for (const b of bars) slots[b.lane] = Math.max(slots[b.lane], b.slot + 1);
  return { bars, rows, slots, compact, lanes: Math.max(1, rows.length), native, lockedObjects, objects, effects };
}

export type VisualTrack = ReturnType<typeof annotationTrack>;
const overlaps = (a: AnnotationRange, b: AnnotationRange) => a.start < b.end - 1e-7 && b.start < a.end - 1e-7;

// Paint order can require one level per move even when only two neighbouring
// badges overlap. Reuse the first free line, leaving the logical slots intact.
type CompactStack = { slots: Map<string, number>; height: number };
function compactSlots(bars: AnnotationBar[], depth: number): CompactStack | undefined {
  if (depth <= 2) return;
  const ends: number[] = [], slots = new Map<string, number>();
  for (const b of [...bars].sort((a, b) => a.start - b.start || a.slot - b.slot)) {
    let slot = ends.findIndex(end => end <= b.start + 1e-7);
    if (slot === -1) slot = ends.length;
    ends[slot] = b.end;
    slots.set(b.key, slot);
  }
  if (ends.length < depth && (ends.length * 2 <= depth || bars.every(b => b.kind === 'nag')))
    return { slots, height: ends.length };
}

// Pack the whole project, not the visible window. Reserve the highest available
// row consistent with the paint order of *all* intersecting clips.
function packLayers(project: Project, bars: AnnotationBar[]) {
  const order = layerOrder(project);
  const groups = new Map<VisualLayer | LayerBand, AnnotationBar[]>();
  for (const bar of bars) {
    const { band, row } = order.get(bar.key)!;
    const group = row || band;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(bar);
    bar.locked ||= !!row?.locked;
    bar.hidden ||= !!row?.hidden;
  }
  const rows: VisualLayer[] = [];
  const compact = new Map<VisualLayer, CompactStack>();
  const pack = (band: LayerBand, row?: VisualLayer) => {
    const items = groups.get(row || band) || [];
    if (!items.length && !row?.id) return;
    const lanes: (AnnotationRange & { items: AnnotationBar[] })[] = [];
    items.sort((a, b) => order.get(b.key)!.z - order.get(a.key)!.z);
    for (const bar of items) {
      let lane = lanes.length;
      while (lane > 0) {
        const prior = lanes[lane - 1];
        if (overlaps(prior, bar) && prior.items.some(other => overlaps(other, bar))) break;
        lane--;
      }
      const interval = lanes[lane] ||= { start: bar.start, end: bar.end, items: [] };
      interval.items.push(bar);
      interval.start = Math.min(interval.start, bar.start);
      interval.end = Math.max(interval.end, bar.end);
      bar.lane = rows.length;
      bar.slot = lane;
    }
    // Only group auto badges when doing so saves space. Genuinely concurrent
    // layers keep separate visibility controls. Manual V tracks never split.
    const badges = band === 'badge' && items.every(b => b.kind === 'nag');
    const packed = row?.id || badges ? compactSlots(items, lanes.length) : undefined;
    if (row?.id || packed) {
      const layer = row?.id ? row : { ...row, band, keys: items.map(b => b.key) };
      if (packed) compact.set(layer, packed);
      rows.push(layer);
    } else for (const lane of lanes) {
      for (const bar of lane.items) { bar.lane = rows.length; bar.slot = 0; }
      rows.push({ ...row, band, keys: lane.items.map(b => b.key) });
    }
  };
  for (const band of layerBands) {
    pack(band);
    for (const row of project.edits.visualLayers || []) if (row.band === band) pack(band, row);
  }
  return { rows, compact };
}

// Attach dormant keys to their original rows BEFORE moving a live clip. Keep
// separate indices for displayed rows and the full saved order so temporarily
// suppressed badges never follow a different clip to its new destination.
function editableRows(edits: Edits, track: VisualTrack) {
  // applyEdit already owns a writable copy of the saved rows. Most pointer
  // updates need no further copies once every track has a stable identity.
  const saved = edits.visualLayers;
  if (saved?.length === track.rows.length && saved.every((r, i) => r.id && r.id === track.rows[i].id))
    return { visible: [...saved], all: saved };
  const visible = structuredClone(track.rows);
  for (const row of visible) row.id ??= newLayerId();
  const all = [...visible];
  const byId = new Map(visible.map(row => [row.id, row]));
  const byKey = new Map<string, VisualLayer>();
  for (const row of visible) for (const key of row.keys) byKey.set(key, row);
  let next: VisualLayer | undefined;
  for (const old of [...edits.visualLayers || []].reverse()) {
    if (old.id) {
      next = byId.get(old.id);
      continue;
    }
    const dormant = old.keys.filter(key => !byKey.has(key));
    const live = old.keys.find(key => byKey.has(key));
    if (live) {
      next = byKey.get(live)!;
      next.keys.push(...dormant);
    } else {
      // With no live neighbour, keep this row at the end of its original band.
      const index = next && !compareLayers(track.native, next, old) ? all.indexOf(next) :
        all.findIndex(row => compareLayers(track.native, row, old) > 0);
      next = old;
      all.splice(index === -1 ? all.length : index, 0, old);
    }
  }
  return { visible, all };
}

export function toggleVisualRow(edits: Edits, track: VisualTrack, index: number, field: 'locked' | 'hidden') {
  const { visible, all } = editableRows(edits, track);
  if (visible[index][field]) delete visible[index][field];
  else visible[index][field] = true;
  edits.visualLayers = all;
}

export function configureVisualRow(edits: Edits, track: VisualTrack, index: number, patch: Pick<VisualLayer, 'name' | 'height'>) {
  const { visible, all } = editableRows(edits, track);
  const row = visible[index];
  if ('name' in patch) {
    if (patch.name?.trim()) row.name = patch.name.trim();
    else delete row.name;
  }
  if ('height' in patch) {
    if (patch.height === undefined) delete row.height;
    else row.height = patch.height;
  }
  edits.visualLayers = all;
}

// An invisible legacy NAG can sit between two visible rows. Keep its plane
// intact when inserting in the gap, including above the first visible track.
function insertInPlane(order: string[], rows: VisualLayer[], at: number, row: VisualLayer) {
  // A gap can contain several legacy bands (notably when the board or
  // a formerly interior piece becomes the first object). Respect the exact
  // visible seam within it before stepping over a dormant row.
  let prior = at - 1, next = at;
  while (prior >= 0 && !rows[prior].id) prior--;
  while (next < rows.length && !rows[next].id) next++;
  const gap = layerGap(order, row), left = rows[prior], right = rows[next];
  if (left && layerGap(order, left) === gap && compareLayers(order, left, row) > 0) place(row, left);
  if (right && layerGap(order, right) === gap && compareLayers(order, row, right) > 0) place(row, right);
  while (at > 0 && compareLayers(order, rows[at - 1], row) > 0) at--;
  while (at < rows.length && compareLayers(order, rows[at], row) < 0) at++;
  rows.splice(at, 0, row);
}

function place(row: VisualLayer, { band, before }: Pick<VisualLayer, 'band' | 'before'>) {
  row.band = band;
  if (before) row.before = before;
  else delete row.before;
  return row;
}

export function insertVisualRow(edits: Edits, track: VisualTrack, index: number, id = newLayerId(), band?: LayerBand, before?: string) {
  const { visible, all } = editableRows(edits, track);
  const row = visible[index];
  const target = band ? { band, before } : (index ? row ?? visible.at(-1) : undefined) ?? { band: 'screen' as const };
  insertInPlane(track.native, all, row ? all.indexOf(row) : all.length, place({ id, band: 'screen', keys: [] }, target));
  edits.visualLayers = all;
}

const lockedRow = () => { throw new Error(tr('track.unlockFirst')); };

// Older projects can have a whole run of auto-generated rows pinned by a
// later track edit. Join them only on request. Use the saved order so even
// dormant keys keep their depth, and never cross a customized or mixed row.
export function nagRowMerge(edits: Edits, track: VisualTrack, id?: string) {
  const rows = edits.visualLayers;
  if (!rows || !id) return;
  const locked = new Set(track.bars.filter(b => b.locked).map(b => b.key));
  const eligible = (row?: VisualLayer) => row?.id && row.band === 'badge' && !row.name && !row.height &&
    !row.locked && !row.hidden && row.keys.length && row.keys.every(k => k.endsWith('/nag') && !locked.has(k));
  let first = rows.findIndex(r => r.id === id);
  if (!eligible(rows[first])) return;
  let end = first + 1;
  while (eligible(rows[first - 1])) first--;
  while (eligible(rows[end])) end++;
  if (end === first + 1) return;
  return (next: Edits) => {
    const layers = next.visualLayers;
    if (!layers || !same(layers.slice(first, end), rows.slice(first, end)))
      throw new Error(tr('track.reselect'));
    const keys = layers.slice(first, end).flatMap(r => r.keys);
    layers.splice(first, end - first, { id, band: 'badge', keys });
  };
}

export function deleteVisualRow(edits: Edits, track: VisualTrack, index: number) {
  const { visible, all } = editableRows(edits, track);
  const row = visible[index];
  if (row.locked) lockedRow();
  if (track.bars.some(b => b.lane === index)) throw new Error(tr('track.onlyEmpty'));
  all.splice(all.indexOf(row), 1);
  if (all.length) edits.visualLayers = all;
  else delete edits.visualLayers;
}

// A numeric target is another V track. A position is a gap in the original
// order. The gap also identifies the side of the pieces or board at that spot.
export function moveVisualRow(edits: Edits, track: VisualTrack, index: number, target: number | LayerPosition) {
  const { visible, all } = editableRows(edits, track);
  const row = visible[index];
  if (row.locked || track.bars.some(b => b.lane === index && b.locked)) lockedRow();
  const gap = typeof target === 'number'
    ? { index: Math.max(0, Math.min(visible.length, target + Number(index < target))),
        band: visible[target]?.band ?? (target < 0 ? 'screen' : 'underlay'), before: visible[target]?.before }
    : target;
  if (row.band === gap.band && row.before === gap.before && (gap.index === index || gap.index === index + 1)) return;
  const from = all.indexOf(row);
  const at = visible[gap.index] ? all.indexOf(visible[gap.index]) : all.length;
  all.splice(from, 1);
  insertInPlane(track.native, all, at - Number(from < at), place(row, gap));
  edits.visualLayers = all;
}

// Move a contiguous object block through the same gaps as clips. Counting
// objects and V rows separately distinguishes both sides of an empty track
// without creating any placeholder layers in the project.
export function moveSceneObjects(edits: Edits, track: VisualTrack, ids: string[], gap: LayerPosition) {
  const { native, lockedObjects } = track;
  const from = native.indexOf(ids[0]), count = ids.length;
  if (!count || from < 0 || ids.some((id, i) => id !== native[from + i])) throw new Error(tr('track.noncontiguous'));
  if (ids.some(id => lockedObjects.has(id))) lockedRow();
  const removed = (i: number) => i - Math.max(0, Math.min(count, i - from));
  const order = [...native];
  order.splice(from, count);
  const target = layerGap(native, gap);
  order.splice(removed(target), 0, ...ids);
  if (order.some((id, i) => id !== native[i])) edits.objectOrder = order;
  const { visible, all } = editableRows(edits, track);
  const at = visible[gap.index] ? all.indexOf(visible[gap.index]) : all.length;
  let changed = false;
  for (let i = 0; i < all.length; i++) {
    const row = all[i];
    // A suppressed legacy row can be missing from the visible index.
    const old = layerGap(native, row);
    const below = old > target || old === target && i >= at;
    const next = removed(old) + (below ? count : 0);
    if (layerGap(order, row) === next && (!row.before || next > 0 &&
        row.band === (next < order.indexOf('board') ? 'back' : 'underlay'))) continue;
    place(row, atGap(order, next, i));
    changed = true;
  }
  if (changed) edits.visualLayers = all;
}

export function switchVisualSide(edits: Edits, track: VisualTrack, index: number) {
  moveVisualRow(edits, track, index, besidePlane(track.rows, 'pieces', !belowPieces(track.native, track.rows[index]), track.native));
}

export function addVisualKey(edits: Edits, track: VisualTrack, index: number, ...keys: string[]) {
  const { visible, all } = editableRows(edits, track);
  if (visible[index].locked) lockedRow();
  visible[index].keys.unshift(...keys);
  edits.visualLayers = all;
}

export type VisualDrop = { index: number; slot?: number; insert?: boolean; band?: LayerBand; before?: string; below?: boolean };

// A pointer drop addresses the V track under the cursor, even if it is
// occupied. Drag up to place the clip above an existing one, down to place
// it below. A seam explicitly requests a new track.
export function dropVisualBar(edits: Edits, track: VisualTrack, bar: AnnotationBar, drop: VisualDrop, range: AnnotationRange = bar) {
  if (bar.locked) lockedRow();
  const { index, insert, slot = 0 } = drop;
  const same = !insert && index === bar.lane && slot === bar.slot && drop.below === undefined;
  if (same && Math.abs(bar.start - range.start) < 1e-7 && Math.abs(bar.end - range.end) < 1e-7) return;
  const { visible, all } = editableRows(edits, track);
  const source = visible[bar.lane], destination = visible[index];
  if (!same) {
    source.keys = source.keys.filter(key => key !== bar.key);
    if (insert) {
      const target = drop.band ? { band: drop.band, before: drop.before }
        : index === 0 ? { band: 'screen' as const } : visible[index > bar.lane ? index - 1 : index];
      const at = !index ? 0 : destination ? all.indexOf(destination) : all.length;
      insertInPlane(track.native, all, at, place({ id: newLayerId(), band: 'screen', keys: [bar.key] }, target));
    } else {
      if (destination.locked) lockedRow();
      const down = drop.below ?? (index > bar.lane || (index === bar.lane && slot > bar.slot));
      const anchors = track.bars.filter(b => b.lane === index && b.slot === slot && b.key !== bar.key && overlaps(b, range));
      const positions = anchors.map(b => destination.keys.indexOf(b.key));
      const at = !positions.length ? 0 : down ? Math.max(...positions) + 1 : Math.min(...positions);
      destination.keys.splice(at, 0, bar.key);
    }
  }
  edits.visualLayers = all;
  setAnnotationRange(edits, bar, range);
}

// Keyboard/menu layer commands move relative to other clips. When a single
// clip owns its track, reorder that track instead of leaving a trail of blanks.
export function moveVisualBar(edits: Edits, track: VisualTrack, bar: AnnotationBar, target: number | LayerPosition) {
  if (bar.locked) lockedRow();
  if (typeof target !== 'number') {
    if (track.rows[bar.lane].keys.length === 1) moveVisualRow(edits, track, bar.lane, target);
    else dropVisualBar(edits, track, bar, { ...target, insert: true });
    return;
  }
  if (target === bar.lane) return;
  const other = track.rows[target];
  if (other && !other.locked && !track.bars.some(b => b.lane === target && overlaps(bar, b))) {
    dropVisualBar(edits, track, bar, { index: target });
    return;
  }
  const { visible } = editableRows(edits, track);
  if (visible[bar.lane].keys.length === 1) {
    moveVisualRow(edits, track, bar.lane, target);
    return;
  }
  const index = Math.max(0, Math.min(track.rows.length, target + Number(target > bar.lane)));
  dropVisualBar(edits, track, bar, { index, insert: true, band: target >= track.rows.length ? 'underlay' : undefined });
}

// Work in absolute timeline time. Keep each mark tied to its source move and
// retain any old blocking duration for restoring the default timing.
export function dragAnnotation(bar: AnnotationBar, edge: AnnotationEdge, target: number, fps: number): AnnotationRange {
  const { start, end } = bar;
  const min = Math.min(end - start, 1000 / fps);
  const maxStart = edge === 'left' ? end - min : MAX_TIMELINE_MS - (end - start);
  // A step-based or to-end range can exceed the maximum timed span.
  // Never silently truncate a long clip when moving its body.
  if (end - start > MAX_SPAN_MS + 1e-7) {
    const trimmed = edge === 'right' ? target - start : edge === 'left' ? end - Math.min(maxStart, target) : Infinity;
    if (trimmed > MAX_SPAN_MS) return { start, end };
  }
  if (edge === 'right') return { start, end: Math.min(MAX_TIMELINE_MS, start + MAX_SPAN_MS, Math.max(start + min, target)) };
  if (edge === 'left') return { start: Math.min(maxStart, Math.max(0, end - MAX_SPAN_MS, target)), end };
  const next = Math.max(0, Math.min(maxStart, target));
  return { start: next, end: next + (end - start) };
}

export function setAnnotationRange(edits: Edits, bar: AnnotationBar, range: AnnotationRange) {
  if (bar.locked) throw new Error(tr('track.unlockFirst'));
  const changedStart = Math.abs(bar.start - range.start) > 1e-7;
  if (!changedStart && Math.abs(bar.end - range.end) <= 1e-7) return;
  const duration = range.end - range.start;
  const durationMs = bar.span?.mode === 'time' && Math.abs(bar.span.durationMs - duration) < 1e-7
    ? bar.span.durationMs : Math.min(MAX_SPAN_MS, Math.max(1, duration));
  if (bar.kind === 'overlay') {
    const overlay = edits.overlays!.find(o => o.id === bar.overlay.id)!;
    overlay.startMs = range.start;
    overlay.durationMs = durationMs;
    return;
  }
  const start = range.start - bar.origin;
  const independent = start < 0 || start > bar.maxStartMs || bar.span?.mode === 'time' && bar.span.timelineStartMs !== undefined;
  const span: AnnotationSpan = { mode: 'time', durationMs, ...(independent ? { timelineStartMs: range.start } : {}) };
  editAnnotations(edits, bar.moveId, a => {
    if (bar.kind === 'nag') {
      a.nagSpan = span;
      if (changedStart && !independent) (edits.clips[bar.clipId] ||= {}).startMs = start;
    } else {
      const mark = a.marks!.find(m => m.id === bar.mark.id)!;
      mark.span = span;
      if (changedStart && !independent) mark.startMs = start;
    }
  });
}
