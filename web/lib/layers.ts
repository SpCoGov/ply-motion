import { tr } from './i18n.ts';
import type { Edits, Project, SquareMark, VisualLayer } from './types.ts';

export type LayerBand = VisualLayer['band'];
// Bands retain the automatic placement of older projects. A specific piece
// anchor takes precedence when a V row is placed inside the object stack.
export const layerBands: LayerBand[] = ['screen', 'badge', 'front', 'back', 'underlay'];
type Anchor = Pick<VisualLayer, 'band' | 'before'>;
export type LayerPosition = Anchor & { index: number };
export const belowPieces = (ids: string[], row: Anchor) => layerGap(ids, row) > ids.findIndex(id => id !== 'board');

function defaultOrder(project: Project) {
  return ['w', 'b', 'scene'].flatMap(group => project.objects.filter(o => o.group === group).map(o => o.id));
}
export const nativeOrder = (project: Project) => project.edits.objectOrder ?? defaultOrder(project);

export function layerGap(ids: string[], row: Anchor) {
  if (row.before) return ids.indexOf(row.before);
  return row.band === 'back' ? ids.indexOf('board') : row.band === 'underlay' ? ids.length : 0;
}

export function atGap(ids: string[], gap: number, index: number): LayerPosition {
  if (gap === 0) return { index, band: 'front' };
  if (gap === ids.length) return { index, band: 'underlay' };
  const board = ids.indexOf('board');
  if (gap === board) return { index, band: 'back' };
  return { index, band: gap < board ? 'back' : 'underlay', before: ids[gap] };
}

export function compareLayers(ids: string[], a: Anchor, b: Anchor) {
  return layerGap(ids, a) - layerGap(ids, b) || layerBands.indexOf(a.band) - layerBands.indexOf(b.band);
}

// Shortcuts in the context menu use the current positions of the real objects.
export function besidePlane(rows: VisualLayer[], plane: 'pieces' | 'board', below: boolean, ids: string[]): LayerPosition {
  const objects = ids.filter(id => (id === 'board') === (plane === 'board'));
  const target = ids.indexOf(below ? objects.at(-1)! : objects[0]);
  const first = rows.findIndex(row => layerGap(ids, row) > target);
  return atGap(ids, target + Number(below), first < 0 ? rows.length : first);
}
export const minLayerHeight = 28, maxLayerHeight = 240, maxLayerName = 48;
export const newLayerId = () => 'v:' + crypto.randomUUID();
const layerPlane = { screen: 90000000, badge: 80000000, front: 60000000, back: 10000000, underlay: -10000000 };
const markBand = (m: SquareMark): LayerBand =>
  m.shape === 'fill' || m.shape === 'image' && m.behind ? 'back' : 'front';
export const overlayKey = (id: string) => 'overlay/' + id;
export const nagKey = (id: string) => id + '/nag';

type Placement = { band: LayerBand; z: number; row?: VisualLayer };
const placements = new WeakMap<Edits, Map<string, Placement>>();

// The timeline, board DOM, preview and export all read this same order. Default
// items retain their paint order. A split caused by a timing edit uses it too.
export function layerOrder(project: Project) {
  const { edits } = project;
  const cached = placements.get(edits);
  if (cached) return cached;
  const items = new Map<string, Placement>();
  const groups = new Map<string, VisualLayer>();
  for (const row of edits.visualLayers || []) for (const key of row.keys) groups.set(key, row);
  const members = new Map<VisualLayer, string[]>();
  let priority = 0;
  const add = (key: string, band: LayerBand) => {
    const row = groups.get(key);
    if (!row) items.set(key, { band, z: layerPlane[band] + 2 * ++priority });
    else if (!row.id) {
      if (!members.has(row)) members.set(row, []);
      members.get(row)!.push(key);
    }
  };
  for (const { id } of project.segments) {
    add(nagKey(id), 'badge');
    for (const m of edits.annotations?.[id]?.marks || []) add(id + '/' + m.id, markBand(m));
  }
  for (const o of edits.overlays || []) add(overlayKey(o.id), 'screen');
  const anchored = new Map<string, string[]>();
  let depth = 0;
  for (const row of edits.visualLayers || []) {
    // Preserve the legacy creation order until a user edits the track layout.
    const keys = row.id ? row.keys : (members.get(row) || []).reverse();
    for (const key of keys) {
      items.set(key, { band: row.band, z: layerPlane[row.band] - 2 * ++depth, row });
      if (row.before) {
        if (!anchored.has(row.before)) anchored.set(row.before, []);
        anchored.get(row.before)!.push(key);
      }
    }
  }
  // Both still and moving sprites have the same identity. Reserve the adjacent
  // z value for particles. The board grid itself is composited at zero.
  let z = 50000000;
  for (const id of nativeOrder(project)) {
    if (id === 'board') { z = 0; continue; }
    for (const key of anchored.get(id) ?? []) items.get(key)!.z = z -= 2;
    z -= 2;
    items.set(id, { band: z > 0 ? 'front' : 'underlay', z });
  }
  placements.set(edits, items);
  return items;
}

export function validateLayers(project: Project) {
  const { visualLayers: rows, objectOrder } = project.edits;
  const fail = () => { throw new Error(tr('project.invalidLayers')); };
  if (objectOrder !== undefined) {
    const remaining = new Set(defaultOrder(project));
    if (!Array.isArray(objectOrder) || objectOrder.length !== remaining.size || objectOrder.some(id => !remaining.delete(id))) fail();
  }
  if (rows === undefined) return;
  if (!Array.isArray(rows)) fail();
  const order = nativeOrder(project);
  const available = new Set<string>();
  for (const { id } of project.segments) {
    available.add(nagKey(id));
    for (const mark of project.edits.annotations?.[id]?.marks || []) available.add(id + '/' + mark.id);
  }
  for (const o of project.edits.overlays || []) available.add(overlayKey(o.id));
  const ids = new Set<string>();
  let last: VisualLayer | undefined;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Object.keys(row).some(k => !['id', 'name', 'height', 'band', 'before', 'keys', 'locked', 'hidden'].includes(k)) ||
      !Array.isArray(row.keys) || !layerBands.includes(row.band) || last && compareLayers(order, row, last) < 0 ||
      row.before !== undefined && (!order.includes(row.before) || row.before === 'board' ||
        row.band !== (order.indexOf(row.before) < order.indexOf('board') ? 'back' : 'underlay')) ||
      row.id === undefined && (!row.keys.length || row.name !== undefined || row.height !== undefined) ||
      row.name !== undefined && (typeof row.name !== 'string' || !row.name.trim() || row.name.length > maxLayerName || /[\x00-\x1f\x7f]/.test(row.name)) ||
      row.height !== undefined && (!Number.isInteger(row.height) || row.height < minLayerHeight || row.height > maxLayerHeight) ||
      row.hidden !== undefined && typeof row.hidden !== 'boolean' || row.locked !== undefined && typeof row.locked !== 'boolean') fail();
    if (row.id !== undefined) {
      if (typeof row.id !== 'string' || !/^v:[\w-]{1,80}$/.test(row.id) || ids.has(row.id)) fail();
      ids.add(row.id);
    }
    last = row;
    for (const key of row.keys) if (!available.delete(key)) fail();
  }
}

// Remove references only when the corresponding object was actually deleted.
// A disabled or temporarily unavailable NAG keeps its place.
export function forgetLayers(edits: Edits, keys: Set<string>) {
  if (!edits.visualLayers || !keys.size) return;
  for (const row of edits.visualLayers) row.keys = row.keys.filter(key => !keys.has(key));
  edits.visualLayers = edits.visualLayers.filter(row => row.id || row.keys.length);
  if (!edits.visualLayers.length) delete edits.visualLayers;
}

export function reconcileLayers(before: Edits, edits: Edits) {
  if (!edits.visualLayers) return;
  const removed = new Set<string>();
  for (const o of before.overlays || []) if (!edits.overlays?.some(next => next.id === o.id)) removed.add(overlayKey(o.id));
  for (const [id, a] of Object.entries(before.annotations || {})) {
    const next = edits.annotations?.[id]?.marks;
    for (const mark of a.marks || []) {
      const current = next?.find(m => m.id === mark.id);
      if (!current) removed.add(id + '/' + mark.id);
    }
  }
  forgetLayers(edits, removed);
}
