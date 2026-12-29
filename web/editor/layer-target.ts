import { create } from 'zustand';
import { addVisualKey, annotationTrack, type VisualTrack } from '../lib/annotation-track.ts';
import { storeAsset } from '../lib/assets.ts';
import { overlayKey } from '../lib/layers.ts';
import { projectTimeMap } from '../lib/project.ts';
import type { Asset, Edits, Overlay } from '../lib/types.ts';
import { useEditor } from './store';

// Targeting is an editor selection, not a document edit. Until the first
// layout change, a legacy auto row is identified by a clip it contains.
export const useLayerTarget = create<{ key?: string }>(() => ({}));
export const setLayerTarget = (key?: string) => useLayerTarget.setState({ key });
export function targetIndex(track: VisualTrack, key?: string) {
  return key ? track.rows.findIndex(r => r.id === key || r.keys.includes(key)) : -1;
}

export function placeOnTarget(edits: Edits, key: string) {
  assignTarget(edits, [key], useLayerTarget.getState().key);
}

function assignTarget(edits: Edits, keys: string[], target: string | undefined) {
  if (!target) return;
  const added = keys.filter(key => !edits.visualLayers?.some(row => row.keys.includes(key)));
  if (!added.length) return;
  const { project } = useEditor.getState();
  const track = annotationTrack(project, projectTimeMap(project));
  const index = targetIndex(track, target);
  if (index >= 0) addVisualKey(edits, track, index, ...added);
}

export function insertOverlay(edits: Edits, overlay: Overlay) {
  insertOverlays(edits, [{ overlay }], useLayerTarget.getState().key);
}

export function insertOverlays(edits: Edits, items: { overlay: Overlay; asset?: Asset }[], target: string | undefined) {
  for (const { overlay, asset } of items) {
    if (asset) overlay.assetId = storeAsset(edits, asset, 'image');
    (edits.overlays ||= []).push(overlay);
  }
  assignTarget(edits, items.map(({ overlay }) => overlayKey(overlay.id)), target);
}
