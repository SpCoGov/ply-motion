import { tr } from '../lib/i18n.ts';
import { audioLocked } from '../lib/audio-edit.ts';
import { create } from 'zustand';
import { message } from '../app/dom.ts';
import { openOverlay } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import { checkMediaBudget, cleanAssets, importAudio, importMedia, MAX_EMBEDDED_DATA, mediaKind, musicFromAsset, storeAsset } from '../lib/assets.ts';
import { newOverlay } from '../lib/creation.ts';
import { trackState } from '../lib/editing.ts';
import type { Asset, Edits } from '../lib/types.ts';
import { insertOverlays, useLayerTarget } from './layer-target';
import { useEditor } from './store';

export const LIBRARY_TYPE = 'application/x-plymotion-asset';
export type MediaPlacement = { timeMs: number; target?: string; audioTrack?: string };
export const useLibraryImport = create<{ job?: AbortController; progress: string }>(() => ({ progress: '' }));

export function addAudioClip(edits: Edits, asset: Asset, at: number, track = 'music') {
  const clip = musicFromAsset(edits, asset, at);
  if (track !== 'music') clip.trackId = track;
  if (!edits.music) edits.music = clip;
  else (edits.audioClips ||= []).push({ ...clip, id: crypto.randomUUID() });
}

export function removeLibraryItem(id: string) {
  editProject(edits => {
    edits.library = edits.library?.filter(key => key !== id);
    if (!edits.library?.length) delete edits.library;
    cleanAssets(edits);
  });
}

export async function importToLibrary(files: File[]) {
  const { game, fileBusy, editing } = useEditor.getState();
  if (!files.length) return;
  if (fileBusy || editing || useLibraryImport.getState().job) return message(tr('media.wait'));
  const unsupported = files.find(file => !mediaKind(file));
  if (unsupported) return message(tr('media.unsupportedDrop', { name: unsupported.name }));
  const job = new AbortController();
  try {
    const assets: Asset[] = [];
    let size = 0;
    for (const [i, file] of files.entries()) {
      useLibraryImport.setState({ job, progress: tr('media.progress', { current: i + 1, total: files.length }) });
      const asset = mediaKind(file) === 'image' ? await importMedia(file, 'image') : (await importAudio(file, 'music', job.signal)).asset;
      job.signal.throwIfAborted();
      if (asset.source.kind === 'embedded') size += asset.source.data.length;
      if (size > MAX_EMBEDDED_DATA) throw new Error(tr('media.importLimit'));
      assets.push(asset);
    }
    const current = useEditor.getState();
    if (current.game !== game || current.fileBusy || current.editing) throw new Error(tr('media.busy'));
    const before = current.project.edits.library?.length || 0;
    let added = 0;
    const error = editProject(edits => {
      const ids = new Set(edits.library);
      for (const asset of assets) ids.add(storeAsset(edits, asset, asset.kind === 'image' ? 'image' : 'audio'));
      edits.library = [...ids];
      added = ids.size - before;
      checkMediaBudget(edits);
    });
    if (!error) message(added ? tr('media.imported', { count: added }) : tr('media.alreadyImported'));
  } catch (error) {
    if (!job.signal.aborted) message(error instanceof Error ? error.message : String(error));
  } finally {
    useLibraryImport.setState({ job: undefined, progress: '' });
  }
}

export function placeLibraryItem(id: string, placement?: MediaPlacement) {
  const { project, timeMs, fileBusy, editing } = useEditor.getState();
  if (fileBusy || editing) return;
  const asset = project.edits.assets?.find(a => a.id === id);
  if (!asset || !project.edits.library?.includes(id)) return message(tr('media.noLongerPresent'));
  const at = placement?.timeMs ?? timeMs;
  if (asset.kind === 'image') {
    if (trackState(project, 'annotations').locked) return message(tr('marker.unlockTrack'));
    const overlay = newOverlay(at, id);
    const target = placement?.target ?? useLayerTarget.getState().key;
    if (!editProject(edits => insertOverlays(edits, [{ overlay }], target))) openOverlay(overlay.id, 'insert');
  } else {
    const track = placement?.audioTrack ?? 'music';
    if (audioLocked(project, track)) return message(tr('music.unlockTrack'));
    if (!editProject(edits => addAudioClip(edits, asset, at, track))) {
      requestAnimationFrame(() => document.querySelector('[data-track-id="' + CSS.escape(track) + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
  }
}
