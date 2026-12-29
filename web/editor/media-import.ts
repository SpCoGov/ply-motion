import { tr } from '../lib/i18n.ts';
import { audioLocked } from '../lib/audio-edit.ts';
import { create } from 'zustand';
import { message } from '../app/dom.ts';
import { openOverlay } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import { openCurrentProject } from '../app/project-files.ts';
import { assignMusic, importAudio, importMedia, MAX_EMBEDDED_DATA, MAX_MEDIA_BYTES, mediaKind } from '../lib/assets.ts';
import { customBuffers } from '../lib/audio.ts';
import type { BeatMode } from '../lib/beat-detection.ts';
import { newOverlay } from '../lib/creation.ts';
import { trackState } from '../lib/editing.ts';
import { overlayKey } from '../lib/layers.ts';
import type { Asset, Overlay } from '../lib/types.ts';
import { same } from '../lib/value.ts';
import { analyzeBeats } from './audio-beats';
import { insertOverlays, useLayerTarget } from './layer-target';
import { addAudioClip, importToLibrary, useLibraryImport, type MediaPlacement } from './media-library';
import { useEditor } from './store';

// A drop can start the import before Dockview has mounted the music panel.
const defaults = { mode: 'pulse' as BeatMode | 'fixed', job: null as AbortController | null, status: '' };
export const useMusicImport = create(() => defaults);
export const setMusicStatus = (status: string) => useMusicImport.setState({ status });
export function resetMusicImport() {
  useMusicImport.getState().job?.abort();
  useMusicImport.setState(defaults);
}

type ImportRequest = { images?: File[]; music?: File | 'redetect'; reveal?: (key: string) => void; placement?: MediaPlacement };

// Decode the whole batch before committing one undoable edit. A bad file
// or cancelled detection must leave the previous music and overlays intact.
export async function importEditorMedia({ images = [], music, reveal, placement }: ImportRequest) {
  const { project, game, timeMs, fileBusy, editing } = useEditor.getState();
  const { mode, job: running } = useMusicImport.getState();
  if (fileBusy || editing) return message(tr('media.finishBeforeImport'));
  if (music && running) return message(tr('music.busy'));
  const target = placement?.target ?? useLayerTarget.getState().key;
  const previous = project.edits.music;
  const detect = music && mode !== 'fixed' && !(placement && previous);
  const priorAsset = project.edits.assets?.find(a => a.id === previous?.assetId);
  const job = new AbortController(), { signal } = job;
  const file = music === 'redetect' ? undefined : music;
  if (music) useMusicImport.setState({ job, status: file && file.size > MAX_MEDIA_BYTES ? tr('media.compressing') : tr('music.reading') });
  try {
    if (images.length && trackState(project, 'annotations').locked) throw new Error(tr('marker.unlockTrack'));
    if (file && audioLocked(project, placement?.audioTrack ?? (placement ? 'music' : previous?.trackId ?? 'music'))) throw new Error(tr('music.unlockTrack'));
    if (detect && trackState(project, 'beats').locked) throw new Error(tr('beat.unlockTrack'));
    if (images.length + (project.edits.overlays?.length || 0) > 100) throw new Error(tr('overlay.limit'));
    const items: { asset: Asset; overlay: Overlay }[] = [];
    let time = placement?.timeMs ?? timeMs, size = 0;
    for (const image of images) {
      const asset = await importMedia(image, 'image');
      signal.throwIfAborted();
      if (asset.source.kind === 'embedded') size += asset.source.data.length;
      if (size > MAX_EMBEDDED_DATA) throw new Error(tr('media.imageImportLimit'));
      const overlay = newOverlay(time, asset.id);
      items.push({ overlay, asset });
      time += overlay.durationMs;
    }
    const imported = file && await importAudio(file, 'music', signal);
    let points: number[] | undefined;
    if (detect) {
      const buffer = imported?.buffer ?? (previous && (await customBuffers(project, signal))[previous.assetId]);
      if (!buffer) throw new Error(tr('music.requirePlayable'));
      setMusicStatus(tr('beat.detecting'));
      points = await analyzeBeats(buffer, signal, mode);
    }
    signal.throwIfAborted();
    const current = useEditor.getState(), latest = current.project.edits;
    if (current.game !== game || current.fileBusy || current.editing || (items.length && current.project !== project))
      throw new Error(tr('media.importAgain'));
    if (music && (!same(latest.beats, project.edits.beats) || !same(latest.music, previous) ||
        !same(latest.assets?.find(a => a.id === previous?.assetId), priorAsset)))
      throw new Error(tr('beat.changed'));
    let count = 0;
    const error = editProject(edits => {
      if (imported) {
        if (placement) addAudioClip(edits, imported.asset, placement.timeMs, placement.audioTrack);
        else assignMusic(edits, imported.asset);
      }
      if (items.length) insertOverlays(edits, items, target);
      if (points && edits.music) {
        const { startMs, offsetMs, durationMs, rate = 1 } = edits.music;
        edits.beats = points.filter(t => t >= offsetMs && t < offsetMs + durationMs * rate).map(t => (t - offsetMs) / rate + startMs);
        count = edits.beats.length;
      }
    });
    if (error) { if (music) setMusicStatus(error); return; }
    if (music) {
      const summary = file && file.size > MAX_MEDIA_BYTES ? tr('music.compressed') : '';
      setMusicStatus(summary + (points ? tr('beat.detected', { count, hint: count ? '' : tr('beat.noCandidates') }) : tr('music.imported')));
    }
    if (items.length) {
      reveal?.(overlayKey(items[0].overlay.id));
      if (!music) openOverlay(items[0].overlay.id, 'insert');
      if (items.length > 1 || music) message(tr('media.imagesInserted', { location: placement ? tr('timeline.dropPosition') : tr('timeline.playhead'), count: items.length }));
    }
  } catch (error) {
    if (signal.aborted) return;
    const text = error instanceof Error ? error.message : String(error);
    if (music) setMusicStatus(text);
    if (!music || !document.getElementById('music-settings')?.getClientRects().length) message(text);
  } finally {
    if (useMusicImport.getState().job === job) useMusicImport.setState({ job: null });
  }
}

export function dropMediaFiles(files: File[], placement?: MediaPlacement) {
  if (!files.length) return message(tr('media.dropTypes'));
  const images: File[] = [];
  let music: File | undefined;
  for (const file of files) {
    const kind = mediaKind(file);
    if (!kind) return message(tr('media.unsupportedDrop', { name: file.name }));
    if (kind === 'image') images.push(file);
    else if (music) return message(tr('music.dropOne'));
    else music = file;
  }
  if (music) window.dispatchEvent(new Event('plymotion-music'));
  void importEditorMedia({ images, music, placement });
}

export function installFileDrops(showAssets: () => void) {
  const bin = (target: EventTarget | null) => target instanceof Element ? target.closest('.assets-panel,[data-tab-panel-id="assets"]') : null;
  let highlighted: Element | null = null;
  const highlight = (target: Element | null) => {
    if (target === highlighted) return;
    highlighted?.classList.remove('media-drop-active');
    highlighted = target;
    highlighted?.classList.add('media-drop-active');
  };
  const leave = (event: DragEvent) => { if (highlighted && bin(event.relatedTarget) !== highlighted) highlight(null); };
  const over = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    highlight(bin(event.target));
    if (event.target instanceof Element && event.target.closest('.timeline-scroll')) return;
    event.preventDefault(); event.stopPropagation();
    const { fileBusy, editing } = useEditor.getState();
    event.dataTransfer.dropEffect = fileBusy || editing ? 'none' : 'copy';
  };
  const drop = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    highlight(null);
    // Let a material picker handle its own fields. Never edit behind a dialog.
    if (document.querySelector('dialog:modal')) return;
    const files = [...event.dataTransfer.files];
    const { fileBusy, editing } = useEditor.getState();
    if (fileBusy || editing) return message(tr('media.finishBeforeDrop'));
    if (files.some(file => /\.plymotion$/i.test(file.name))) {
      event.stopPropagation();
      if (files.length !== 1) return message(tr('project.dropOne'));
      return void openCurrentProject(files[0]);
    }
    if (event.target instanceof Element && event.target.closest('.timeline-scroll')) return;
    event.stopPropagation();
    if (bin(event.target)) {
      showAssets();
      return void importToLibrary(files);
    }
    dropMediaFiles(files);
  };
  const unsubscribe = useEditor.subscribe((state, previous) => {
    if (state.game !== previous.game) useLibraryImport.getState().job?.abort();
  });
  window.addEventListener('dragleave', leave, true);
  window.addEventListener('dragenter', over, true);
  window.addEventListener('dragover', over, true);
  window.addEventListener('drop', drop, true);
  return () => {
    unsubscribe();
    window.removeEventListener('dragleave', leave, true);
    window.removeEventListener('dragenter', over, true);
    window.removeEventListener('dragover', over, true);
    window.removeEventListener('drop', drop, true);
  };
}
